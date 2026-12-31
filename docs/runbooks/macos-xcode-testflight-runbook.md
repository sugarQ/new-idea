# ForgeStride（铁步）macOS / Xcode / TestFlight 验证与生产上线 Runbook

> **背景**：研发与自动化 CI 运行于 Linux VM，无法执行 `xcodebuild`、iOS 模拟器或真机 HealthKit/Apple Sign-In/Skia Metal 验证。本手册覆盖 M7 之后在 macOS + 真机 iPhone + 阿里云/腾讯云大陆区生产环境完成 V1.0 TestFlight 上线的全部步骤。  
> **保持代号**：**ForgeStride（铁步）**，Bundle ID：`com.forgestride.app`。

---

## 1. 本地 macOS 准备与 `expo prebuild --platform ios`

### 1.1 前置环境
- macOS（建议 Apple Silicon）+ 最新正式版 Xcode（与 Expo SDK 58 匹配）+ CocoaPods + Node 22 + pnpm `12.21.0`。
- Apple Developer Program 账号（已为 `com.forgestride.app` 开通 **HealthKit** 与 **Sign in with Apple** Capabilities）。
- 检出仓库并安装依赖：
  ```bash
  pnpm install
  pnpm --filter @forgestride/mobile exec expo config --type public --json
  ```
  核对输出包含：
  - `ios.bundleIdentifier === "com.forgestride.app"`
  - `ios.usesAppleSignIn === true`
  - `ios.entitlements["com.apple.developer.healthkit"] === true`
  - `ios.entitlements["com.apple.developer.applesignin"] === ["Default"]`
  - `ios.infoPlist.ITSAppUsesNonExemptEncryption === false`
  - `ios.infoPlist.CFBundleAllowMixedLocalizations === true`
  - 中文 `NSHealthShareUsageDescription`（含“广告”红线声明）、`NSHealthUpdateUsageDescription`、`NSPhotoLibraryAddUsageDescription`、`NSPhotoLibraryUsageDescription`
  - `ios.privacyManifests`（`NSPrivacyTracking: false`，4 项 Required Reason API，7 项采集数据类型，无追踪/广告域名）

### 1.2 生成原生工程与检查 `PrivacyInfo.xcprivacy`
```bash
pnpm --filter @forgestride/mobile exec expo prebuild --platform ios --clean
```
在 Xcode 打开 `apps/mobile/ios/ForgeStride.xcworkspace`（具体 `.xcworkspace` 名以 Expo 生成结果为准）后逐项核验：
1. **Signing & Capabilities**：确认存在 `HealthKit` 与 `Sign in with Apple`；确认**未**误注入未使用的 `Push Notifications`（`enableRemoteNotifications: false` 已在 `app.config.ts` 声明）。
2. **Privacy Manifest**：确认 `PrivacyInfo.xcprivacy` 已加入 App Target 的 *Copy Bundle Resources*，且与 `apps/mobile/PrivacyInfo.xcprivacy` 完全一致：
   - `NSPrivacyTracking = false`
   - `NSPrivacyTrackingDomains = []`
   - `NSPrivacyAccessedAPITypes` 包含 `UserDefaults` (`CA92.1`)、`FileTimestamp` (`C617.1`)、`SystemBootTime` (`35F9.1`)、`DiskSpace` (`E174.1`)
   - *注*：若后续引入 Sentry / Bugsnag 等第三方崩溃 SDK，**必须在提审前**补加 `NSPrivacyCollectedDataTypeCrashData`（以及对应 SDK 的 `PrivacyInfo.xcprivacy`）！
3. **Info.plist 检查**：确认不含英文默认 `NSFaceIDUsageDescription`（`expo-secure-store` 未添加插件，不触发 Face ID）。
4. **Release Archive & 上传 TestFlight**：
   - 将 `EXPO_PUBLIC_API_BASE_URL` 指向生产 HTTPS 域名（如 `https://api.<your-domain>`）。
   - Scheme 选择 `Release`，`Product -> Archive` → *Distribute App -> App Store Connect -> Upload*。
   - 上传后确认 App Store Connect **未**报 `ITMS-91053`（Missing API declaration）或 `ITMS-90683`（Missing purpose string）。

---

## 2. 海报工坊自定义 `.ttf` 字体嵌入步骤

**当前状态（如实记录）**：`apps/mobile/app/poster/studio.tsx:146-147` 目前调用 `useFonts({})`（空映射，系统字体预加载占位），仓库内尚无 `.ttf` / `.otf` 字体资产或 `apps/mobile/assets/` 目录。

正式版嵌入步骤：
1. 选择可商用授权字体（如 `Inter` 拉丁/等宽数字 + `Noto Sans SC` 简体中文常用字子集化以控制包体 < 4 MB）。
2. 将静态 `.ttf` 放入 `apps/mobile/assets/fonts/`，在 `apps/mobile/app.config.ts` 的 `plugins` 中加入 `expo-font` 配置：
   ```ts
   ['expo-font', { fonts: ['./assets/fonts/Inter-Bold.ttf', './assets/fonts/NotoSansSC-Bold.ttf'] }]
   ```
3. 在 `apps/mobile/app/poster/studio.tsx` 中将 `useFonts({})` 替换为对应字重映射，并同步核对 `poster-renderer.ts` 中 Skia / ViewShot 使用的 `fontFamily` 名称。
4. 重新执行 `expo prebuild --platform ios` 并在真机复测 **IOS-04** 与 **IOS-05**（确认无中文豆腐块、数字等宽对齐、`transparent_overlay` 边缘清晰）。

---

## 3. 原生能力关键契约提醒

1. **HealthKit `HKAnchoredObjectQuery` 与回写**：
   - 当前 `app-runtime.ts` 默认挂载 `createUnavailableHealthKitAdapter()`。iOS 原生桥接实现需满足 `HealthKitAdapter` 接口（`isAvailable`、`requestPermissions`、`queryIncrementalChanges`、`exportStrengthWorkout`），并保持 `HealthKitSyncCoordinator` 5 分钟前台节流（`300_000 ms`）。
   - 仅在用户主动开启 `healthkit_write_enabled` 后调用回写，回写成功后调用 `POST /v1/sessions/:id/healthkit-exported` 记录 `healthkit_exported_at`。
2. **Sign in with Apple SHA-256 Nonce 契约**（`apps/api/src/services/apple-auth.ts`）：
   - 移动端生成高熵 `rawNonce`，向 Apple 请求传入 `sha256Hex(rawNonce)`；随后将 Apple `identityToken` 与 **原始 `rawNonce`** 提交至 `POST /v1/auth/apple`。
   - 服务端使用 `jose` 从 `https://appleid.apple.com/auth/keys` 拉取 JWKS 校验 `RS256`、`iss`、`aud = APPLE_BUNDLE_ID`、`exp`、`sub`，并对 `nonce` 做 SHA-256 后 timing-safe 比对。
   - **生产容器出网**：确保 API 容器所在 `edge` 网络可访问 `https://appleid.apple.com/auth/keys`。
3. **双主题配置差异 FYI**（`TEST_INFRA.md §7 #13`）：
   - `app.config.ts` 设置 `userInterfaceStyle: 'automatic'`，而 `ThemeProvider` 当前默认初始化为 `'dark'`（Dark Tactical）；后续若希望完全跟随系统浅/深色启动，可在 `ThemeProvider` 中结合 `useColorScheme()` 并避免首屏闪烁。

---

## 4. 全部 9 项 iOS 真机手工验收用例（`TEST_INFRA.md §8`）

| ID | 验收项 | 操作步骤 | 通过标准 |
| :-: | :--- | :--- | :--- |
| **IOS-01** | HealthKit 增量读取与 5 分钟节流 | 完成 1 次含 HR/GPS 的 Apple Watch 户外跑后授权 HealthKit，60s 内连续切换前后台 2 次，再等待 > 6 min 切回前台 | `HKAnchoredObjectQuery` 单次导入含 HR/GPS 的记录；60s 内 5 分钟节流跳过重复查询；冷启动重启后 anchor 持久化不丢 |
| **IOS-02** | HealthKit 力量回写与健身圆环 | 在「我的」开启回写开关，完成 1 节力量课，打开 Apple「健身」App | 健身圆环与时长/卡路里精确更新；服务端 `healthkit_exported_at` 落库；重复导出被阻止 |
| **IOS-03** | 真机 Sign in with Apple | 在真机用 Apple ID 登录（含新账号/老账号、Face ID 与隐藏邮箱），并重装 App 复测 | `POST /v1/auth/apple` 通过 JWKS + SHA-256 `rawNonce` 校验，`isNewUser` 切换正确，重装后档案保留且无邮箱落库 |
| **IOS-04** | Skia `transparent_overlay` 透明贴纸 | 导出「透明 PNG 贴纸」皮肤（白/黑/青柠字色+阴影），导入小红书图文编辑器叠加实拍图 | 背景真正 Alpha 透明无黑底/白底矩形，文字边缘清晰抗锯齿 |
| **IOS-05** | 相册写入拒权处理、导出分辨率与系统分享 | 先拒绝相册写入权限测试提示文案；再授权分别导出 `3:4`、`9:16`、`1:1` 并打开系统分享面板 | 拒权时友好提示不崩溃；导出图片实际像素严格等于 `1242×1656`、`1080×1920`、`1080×1080`；分享面板工作正常 |
| **IOS-06** | 锁屏组间休息 90s 本地通知 | 勾选一组触发 90s 倒计时后立即锁屏 | 约 90s 后收到本地横幅/声音/触觉提醒；点击回到 App 计时器与草稿状态正确 |
| **IOS-07** | 连续导出 5 张战报内存与临时文件清理 | 在 4 GB RAM 级老机型上连续导出 5 张不同比例/皮肤战报 | 无 OOM/闪退；`FileSystem.cacheDirectory` 临时海报 PNG 被正确清理无堆积 |
| **IOS-08** | 飞行模式地下室录组强杀恢复与联网 Flush | 开启飞行模式录入 6 动作 × 18 组并完成，强杀 App 重启，再关闭飞行模式 | 重启后草稿/Outbox 完整不丢；恢复网络后自动 Flush，服务端 PG16 完整入库 |
| **IOS-09** | App Privacy 与隐私清单零告警 | Xcode Archive → TestFlight 处理完成，查看 App Store Connect 构建详情与 Privacy 标签 | 无 `ITMS-91053` / `ITMS-90683` 告警；Privacy 标签与 `PrivacyInfo.xcprivacy` 完全一致 |

### 5 天真实健身房地下室 + 户外跑步实地压测（`ROADMAP_V1.md` W7）
- **D1–D2**：地下室弱网/断网环境真实力量课记录，验证单手录组手感、超级组切换、RPE 转盘、锁屏休息提醒及出馆自动同步。
- **D3**：户外路跑（Garmin/Apple Watch），分别验证 HealthKit 同步与 `.fit`/`.gpx` 文件导入的去重合并提示及「撤销合并」。
- **D4**：混合双练日（上午练腿 + 晚间节奏跑），核验 `INT_01`–`INT_05` 干扰预警、热力图三视图与 `i` 溯源抽屉。
- **D5**：导出 3 种皮肤 × 3 种比例战报并实测小红书发帖效果，复核电量消耗与内存表现。

---

## 5. TestFlight 外测审核备注模板

- **切勿在生产环境开启 `ALLOW_AUTH_MOCKS=true` 或设置 `MOCK_OTP_CODE`！**
- 审核演示账号建议：提前在生产数据库预置独立测试账号并配置受控的审核短信渠道（或单独白名单评审账号），在 App Store Connect *App Review Information* 中填写演示步骤。
- 审核说明要点（中/英）：
  - HealthKit 数据仅用于计算肌群恢复度、双轨训练负荷与有氧效率，绝不用于广告或第三方共享。
  - 若审核员无 Apple Watch / HealthKit 数据，可点击「跳过」进入并使用外部提供的测试 `.fit`/`.gpx` 文件或手动录入有氧体验完整功能。
  - 若需验证账号删除，请引导审核员至「我的 → 注销账号」（二次确认后立即生效并进入 30 天冷静期）。

---

## 6. 中国大陆上线合规与短信通道清单（`ROADMAP_V1.md §3.1`）

- [ ] 企业营业执照、对公账户及域名实名认证
- [ ] **域名 ICP 备案**（约 10–20 个工作日）
- [ ] **工信部 APP 备案**（绑定 `com.forgestride.app` 与大陆 ECS/RDS 公网 IP，约 7–15 个工作日）
- [ ] 静态托管可公网访问的《隐私政策》《用户服务协议》《运动科学免责声明》（模板见本目录）
- [ ] **短信签名与模板审核**（阿里云/腾讯云）：例如 `【铁步】您的登录验证码为 ${code}，5 分钟内有效，请勿泄露。`
- [ ] **代码缺口闭环**：`apps/api/src/services/sms-provider.ts` 当前在生产环境默认返回 `UnconfiguredSmsProvider`（调用直接抛错）。在开放生产短信 OTP 登录前，必须接入真实阿里云/腾讯云 SDK 适配器（Sign in with Apple 在生产环境已接入真实 JWKS 校验）。
- [ ] *V1.1 预留*：安卓国内应用商店上架前准备计算机软件著作权（软著）。

---

## 7. 生产部署、备份与恢复演练

1. **环境变量**：复制 `apps/api/deploy/.env.prod.example` 为 `apps/api/deploy/.env.prod`（`chmod 600`），用 `openssl rand -hex 32` 分别生成 **4 个互不相同**的密钥（`JWT_SECRET`、`PHONE_ENCRYPTION_KEY`、`PHONE_HASH_SECRET`、`OTP_HASH_SECRET`），确认 `ALLOW_AUTH_MOCKS=false`、`TRUST_PROXY=true` 且**完全不要定义 `MOCK_OTP_CODE`**。
2. **首次启动与迁移**：
   ```bash
   docker compose -f apps/api/deploy/docker-compose.prod.yml --env-file apps/api/deploy/.env.prod up -d postgres
   docker compose -f apps/api/deploy/docker-compose.prod.yml --env-file apps/api/deploy/.env.prod run --rm api prisma migrate deploy
   docker compose -f apps/api/deploy/docker-compose.prod.yml --env-file apps/api/deploy/.env.prod run --rm api tsx prisma/seed.ts
   docker compose -f apps/api/deploy/docker-compose.prod.yml --env-file apps/api/deploy/.env.prod up -d
   ```
   *注*：首次生产部署请确认写模式 `prisma migrate deploy` 在 `user: node` + `read_only: true` 根文件系统（仅挂载 `/tmp` tmpfs、无 `/home/node/.cache` 挂载）下顺利执行。
3. **冒烟检查**：`curl -fsS https://<DOMAIN>/health` 应返回 HTTP `200` 且 `"db":"up"`；确认宿主机未暴露 `5432` 或 `3000`。
4. **Caddy 备注**：直接暴露公网时 `Caddyfile` 仅通过 `header_up X-Real-IP {remote_host}` 与 `header_up X-Forwarded-For {remote_host}` 覆写客户端头（**切勿**同时添加 `header_up -X-Real-IP`，否则 Caddy 2 会先 `set` 后 `delete` 导致 `X-Real-Ip` 为空）；如前置阿里云 SLB/CDN，请按 `Caddyfile` 注释改为配置全局 `trusted_proxies` 并保留客户端跳数。另请抽查 `If-None-Match` 条件请求在 Caddy 下正常返回 `304`。
5. **每日备份与季度演练**：安装 `backup-pg.sh` crontab（`0 3 * * *`），并配置 OSS/COS 异地加密转储；每季度执行一次 `sha256sum -c` + `gzip -dc | psql` 隔离恢复演练。

---

## 8. 30 天注销用户物理硬删除 SQL 与 OTP 清理

> 直接对 `users` 执行 `DELETE` 会因 `workout_template_exercises.exercise_id`、`strength_sets.exercise_id`、`personal_records.exercise_id` 的 `ON DELETE RESTRICT` 外键约束触发 `23503` 错误。必须按下列事务顺序执行（先跑 Dry-run 查询核对数量）。  
> **并发与事务隔离提示**：在默认 `READ COMMITTED` 下，若用户在 `CREATE TEMP TABLE _purge_users` 与 `DELETE FROM users` 之间重新激活账号（将 `deleted_at` 置回 `NULL`），仍可能被误删。建议在低峰维护窗口执行，或在选取 `_purge_users` 前对目标 `users` 行加 `FOR UPDATE` 锁并二次确认 `deleted_at IS NOT NULL`。  
> **建议定时任务（crontab，紧随 `03:00` 备份后执行）**：
> - 30 天注销硬删除（每日 `03:45` 或每周维护窗口）：`45 3 * * * psql "$PROD_MAINTENANCE_URL" -v ON_ERROR_STOP=1 -f /opt/forgestride/ops/purge-deleted-users.sql >> /var/log/forgestride-purge.log 2>&1`
> - 过期 OTP 清理（每日 `04:00`，保留到期后 7 天记录）：`0 4 * * * psql "$PROD_MAINTENANCE_URL" -v ON_ERROR_STOP=1 -c "DELETE FROM sms_otp_codes WHERE expires_at < now() - interval '7 days';" >> /var/log/forgestride-otp-cleanup.log 2>&1`

```sql
-- Dry-run first:
-- SELECT id, phone_masked, deleted_at
-- FROM users
-- WHERE deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days';

BEGIN;

CREATE TEMP TABLE _purge_users ON COMMIT DROP AS
SELECT id, phone_hash
FROM users
WHERE deleted_at IS NOT NULL
  AND deleted_at <= now() - interval '30 days';

-- Optional safety guard: abort if another (non-purged) user references a purged user's custom exercise
DO $$
DECLARE
  v_cross_refs bigint;
BEGIN
  SELECT
    (SELECT count(*) FROM strength_sets ss
       JOIN workout_sessions ws ON ws.id = ss.session_id
       JOIN exercises e ON e.id = ss.exercise_id
      WHERE e.owner_user_id IN (SELECT id FROM _purge_users)
        AND ws.user_id NOT IN (SELECT id FROM _purge_users))
    + (SELECT count(*) FROM workout_template_exercises wte
         JOIN workout_templates wt ON wt.id = wte.template_id
         JOIN exercises e ON e.id = wte.exercise_id
        WHERE e.owner_user_id IN (SELECT id FROM _purge_users)
          AND wt.user_id NOT IN (SELECT id FROM _purge_users))
    + (SELECT count(*) FROM personal_records pr
         JOIN exercises e ON e.id = pr.exercise_id
        WHERE e.owner_user_id IN (SELECT id FROM _purge_users)
          AND pr.user_id NOT IN (SELECT id FROM _purge_users))
  INTO v_cross_refs;

  IF v_cross_refs > 0 THEN
    RAISE EXCEPTION 'Aborting purge: found % cross-tenant references to custom exercises', v_cross_refs;
  END IF;
END $$;

-- 1. Break self-referencing & template FKs targeting purged rows
UPDATE workout_sessions
SET merged_into_session_id = NULL
WHERE merged_into_session_id IN (
  SELECT id FROM workout_sessions WHERE user_id IN (SELECT id FROM _purge_users)
);

UPDATE workout_sessions
SET template_id = NULL
WHERE template_id IN (
  SELECT id FROM workout_templates WHERE user_id IN (SELECT id FROM _purge_users)
);

-- 2. Delete leaf tables holding ON DELETE RESTRICT FKs to exercises (and 1:1 cardio child)
DELETE FROM strength_sets
WHERE session_id IN (
  SELECT id FROM workout_sessions WHERE user_id IN (SELECT id FROM _purge_users)
);

DELETE FROM personal_records
WHERE user_id IN (SELECT id FROM _purge_users)
   OR session_id IN (
     SELECT id FROM workout_sessions WHERE user_id IN (SELECT id FROM _purge_users)
   );

DELETE FROM cardio_metrics
WHERE session_id IN (
  SELECT id FROM workout_sessions WHERE user_id IN (SELECT id FROM _purge_users)
);

DELETE FROM workout_template_exercises
WHERE template_id IN (
  SELECT id FROM workout_templates WHERE user_id IN (SELECT id FROM _purge_users)
);

-- 3. Delete parent domain tables (safe now that RESTRICT children are gone)
DELETE FROM workout_sessions
WHERE user_id IN (SELECT id FROM _purge_users);

DELETE FROM workout_templates
WHERE user_id IN (SELECT id FROM _purge_users);

DELETE FROM exercises
WHERE owner_user_id IN (SELECT id FROM _purge_users);

-- 4. Delete remaining user-owned domain & auth tables
DELETE FROM daily_load_snapshots
WHERE user_id IN (SELECT id FROM _purge_users);

DELETE FROM body_nutrition_logs
WHERE user_id IN (SELECT id FROM _purge_users);

-- Note: if paid apple_iap / wechat_pay rows exist in future V1.1+, review statutory tax/accounting
-- retention requirements before deleting financial ledger rows.
DELETE FROM entitlements_ledger
WHERE user_id IN (SELECT id FROM _purge_users);

DELETE FROM auth_refresh_tokens
WHERE user_id IN (SELECT id FROM _purge_users);

-- 5. Non-FK OTP table (linked only by phone_hash) & SET NULL anonymous analytics
DELETE FROM sms_otp_codes
WHERE phone_hash IN (
  SELECT phone_hash FROM _purge_users WHERE phone_hash IS NOT NULL
);

UPDATE analytics_events
SET user_id = NULL
WHERE user_id IN (SELECT id FROM _purge_users);

-- 6. Finally delete user rows
DELETE FROM users
WHERE id IN (SELECT id FROM _purge_users);

COMMIT;
```

### 7 天过期 OTP 清理 Cron SQL（保留到期后 7 天再删除）
```sql
DELETE FROM sms_otp_codes
WHERE expires_at < now() - interval '7 days';
```
