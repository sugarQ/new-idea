# ForgeStride（铁步）— 系统架构、数据库设计与同步规范（V1.0）

> **架构策略**：TypeScript 全栈 Monorepo + **Cloud-First 搭配客户端轻量离线操作队列（Outbox）** + 运动科学算法独立纯 TS 包 + 客户端离屏渲染高清战报海报。

---

## 1. Monorepo 工程结构（pnpm + Turborepo）

```text
forgestride/
├── apps/
│   ├── mobile/                       # Expo + React Native (TypeScript, expo-dev-client)
│   │   ├── app/                      # Expo Router 页面（(tabs)/today, train, insights, profile）
│   │   ├── src/
│   │   │   ├── components/           # 热力图 SVG、双轨图表、雷达图、战报皮肤组件
│   │   │   ├── features/             # workout, cardio, insights, poster, body-nutrition, auth
│   │   │   ├── db/                   # expo-sqlite 草稿与 Outbox 离线队列表
│   │   │   ├── services/             # healthkit.ts, file-import.ts, api-client.ts, haptics.ts
│   │   │   ├── store/                # Zustand（实时训练态 / UI 主题态）
│   │   │   └── theme/                # Design Tokens（Dark Tactical / Swiss Light）
│   │   ├── app.config.ts             # HealthKit entitlements, PrivacyInfo.xcprivacy
│   │   └── package.json
│   └── api/                          # Node.js 22 + TypeScript + Hono
│       ├── prisma/
│       │   ├── schema.prisma         # PostgreSQL 16 核心表结构
│       │   └── seed.ts               # 约 150 个中英双语标准动作种子导入
│       ├── src/
│       │   ├── routes/               # auth, users, exercises, templates, sync, insights, body
│       │   ├── services/             # recompute-engine.ts, dedup.ts, sms-provider.ts, entitlement.ts
│       │   ├── middlewares/          # jwt-auth, rate-limit, request-id, error-handler
│       │   └── index.ts
│       └── Dockerfile
├── packages/
│   ├── science-engine/               # 纯 TS 算法核（零 RN/Node IO 依赖，100% 单测覆盖）
│   │   ├── src/
│   │   │   ├── muscles.ts            # 18 块标准肌群与衰减常数
│   │   │   ├── strength.ts           # W_eff, Epley e1RM, M_rpe, F_str, PR
│   │   │   ├── cardio.ts             # TRIMP, Edwards, rTSS-lite, sRPE, 冲击负荷
│   │   │   ├── hybrid-load.ts        # EWMA ATL/CTL/ACWR, 5 条干扰规则
│   │   │   ├── radar.ts              # VDOT, 6 维插值评分, 7 级段位
│   │   │   └── parsers/              # fit-parser.ts, gpx-parser.ts, polyline.ts
│   │   └── src/__tests__/golden.test.ts
│   └── shared-types/                 # 共享 Zod DTO、API 契约与 150 动作种子 JSON
│       ├── src/schemas/
│       └── data/exercises.seed.json
├── turbo.json
└── pnpm-workspace.yaml
```

### 1.1 系统分层架构图

```mermaid
flowchart TD
    subgraph Client["移动端 apps/mobile (Expo + React Native)"]
        UI["4-Tab UI 与 Skia/ViewShot 战报渲染"]
        Store["Zustand + TanStack Query"]
        LocalDB["expo-sqlite 本地草稿与 Outbox 队列"]
        HK["Apple HealthKit 增量同步 / 回写"]
        Parser["FIT / GPX 本地解析与 Polyline 抽稀"]
    end

    subgraph Shared["共享包 packages/*"]
        Science["science-engine (纯 TS 算法核)"]
        Types["shared-types (Zod DTO + 150 动作库)"]
    end

    subgraph Backend["服务端 apps/api (阿里云/腾讯云国内区)"]
        API["Hono REST API (JWT + Zod OpenAPI)"]
        Recompute["负载重算 / 去重 / PR 服务"]
        DB["RDS PostgreSQL 16"]
        SMS["国内短信网关 (OTP)"]
        AppleAuth["Apple JWKS 公钥校验"]
    end

    UI --> Store
    Store --> LocalDB
    UI --> Science
    Parser --> Science
    HK --> LocalDB
    LocalDB -->|"断网秒存 / 联网幂等批量推送"| API
    API --> Recompute
    Recompute --> Science
    Recompute --> DB
    API --> SMS
    API --> AppleAuth
    Types --> Client
    Types --> Backend
```

---

## 2. PostgreSQL 核心表结构（10 张核心表 + 1 张商业化预留表）

### 2.1 实体关系图（ER Diagram）

```mermaid
erDiagram
    users ||--o{ workout_sessions : "logs"
    users ||--o{ workout_templates : "owns"
    users ||--o{ exercises : "creates_custom"
    users ||--o{ daily_load_snapshots : "aggregates"
    users ||--o{ personal_records : "achieves"
    users ||--o{ body_nutrition_logs : "records"
    users ||--o{ entitlements_ledger : "holds"

    workout_templates ||--o{ workout_template_exercises : "contains"
    exercises ||--o{ workout_template_exercises : "referenced_by"

    workout_sessions ||--o{ strength_sets : "has"
    exercises ||--o{ strength_sets : "performed_in"
    workout_sessions ||--o| cardio_metrics : "extends"
    exercises ||--o{ personal_records : "scoped_to"
```

### 2.2 精确表结构与约束索引

所有主键使用 `UUID`（默认 `gen_random_uuid()`）；时间字段统一 `TIMESTAMPTZ`（UTC 存储，按用户 `timezone` 如 `Asia/Shanghai` 切分自然日）。

#### ① `users`（用户档案与权益预留）
| 字段名 | 类型 | 约束 / 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | PK | 用户唯一 ID |
| `phone_e164` | `VARCHAR(20)` | UNIQUE, NULL | 国内手机号（AES/SHA 脱敏索引） |
| `apple_sub` | `VARCHAR(128)` | UNIQUE, NULL | Sign in with Apple 唯一标识 |
| `nickname` | `VARCHAR(64)` | NOT NULL | 昵称 |
| `avatar_url` | `TEXT` | NULL | 头像（OSS 地址） |
| `sex` | `VARCHAR(16)` | NOT NULL DEFAULT `'unspecified'` | `male` / `female` / `unspecified` |
| `birth_year` | `SMALLINT` | NULL | 用于估算默认 `hr_max = 208 - 0.7 * age` |
| `height_cm` | `NUMERIC(5,1)` | NULL | 身高（cm） |
| `current_weight_kg` | `NUMERIC(5,2)` | NULL | 最新体重缓存（同步自 `body_nutrition_logs`） |
| `hr_rest` | `SMALLINT` | NOT NULL DEFAULT `60` | 静息心率（bpm） |
| `hr_max` | `SMALLINT` | NOT NULL DEFAULT `190` | 最大心率（bpm） |
| `threshold_pace_sec_per_km` | `SMALLINT` | NULL | 阈值配速参考（用于 rTSS-lite） |
| `protein_target_g_per_kg` | `NUMERIC(3,2)` | NOT NULL DEFAULT `1.80` | 每日蛋白质推荐系数 |
| `timezone` | `VARCHAR(64)` | NOT NULL DEFAULT `'Asia/Shanghai'` | 切分训练自然日时区 |
| `membership_tier` | `VARCHAR(32)` | NOT NULL DEFAULT `'founding_free'` | `founding_free` / `free` / `pro` |
| `membership_expires_at` | `TIMESTAMPTZ` | NULL | 未来 Pro 订阅到期时间（预留） |
| `created_at` / `updated_at` / `deleted_at` | `TIMESTAMPTZ` | NOT NULL / NULL | `deleted_at` 支持账号注销软删后定时擦除 |

#### ② `exercises`（约 150 个内置标准动作 + 用户自定义动作）
| 字段名 | 类型 | 约束 / 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | PK | 动作主键 |
| `slug` | `VARCHAR(80)` | UNIQUE, NULL | 内置动作唯一英文标识（如 `barbell_back_squat`） |
| `owner_user_id` | `UUID` | FK→`users.id`, NULL | `NULL` 为系统内置标准动作 |
| `name_zh` / `name_en` | `VARCHAR(100)` | NOT NULL | 中英双语名称 |
| `aliases` | `JSONB` | NOT NULL DEFAULT `'[]'` | 搜索别名与拼音首字母数组 |
| `category` | `VARCHAR(24)` | NOT NULL | `push` / `pull` / `lower` / `core` / `functional` |
| `equipment` | `VARCHAR(24)` | NOT NULL | `barbell` / `dumbbell` / `cable` / `machine` / `kettlebell` / `bodyweight` / `smith` / `erg` |
| `mechanics` | `VARCHAR(16)` | NOT NULL | `compound` / `isolation` |
| `is_unilateral` | `BOOLEAN` | NOT NULL DEFAULT `false` | 是否单侧交替动作 |
| `weight_mode` | `VARCHAR(24)` | NOT NULL | `total` / `per_hand` / `bodyweight` / `bodyweight_added` / `assisted` |
| `bodyweight_factor` | `NUMERIC(4,3)` | NOT NULL DEFAULT `0` | 自重参与系数（`0.000–1.000`） |
| `primary_muscles` | `JSONB` | NOT NULL | `[{ "muscleId": "quads", "weight": 1.0 }]` |
| `secondary_muscles` | `JSONB` | NOT NULL DEFAULT `'[]'` | 协同肌群权重（`0.30–0.50`） |
| `radar_axis` | `VARCHAR(32)` | NULL | 绑定的六边形维度 ID |
| `radar_benchmark_ratio` | `NUMERIC(4,3)` | NULL | 非主锚点动作折算系数 |
| `default_rest_sec` | `SMALLINT` | NOT NULL DEFAULT `90` | 默认组间休息秒数 |
| `is_archived` | `BOOLEAN` | NOT NULL DEFAULT `false` | 自定义动作归档标记（保护历史引用） |

- 索引：`CREATE INDEX idx_exercises_owner ON exercises (owner_user_id) WHERE is_archived = false;`

#### ③ `workout_templates` & ④ `workout_template_exercises`
- `workout_templates`：`id`, `user_id` (FK), `name`, `description`, `target_type` (`strength` / `hybrid`), `sort_order`, `created_at`, `updated_at`, `deleted_at`。
- `workout_template_exercises`：`id`, `template_id` (FK ON DELETE CASCADE), `exercise_id` (FK), `order_index`, `superset_group_id` (UUID, NULL), `target_sets`, `target_rep_min`, `target_rep_max`, `rest_sec`, `notes`。

#### ⑤ `workout_sessions`（力量与有氧统一主表）
| 字段名 | 类型 | 约束 / 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | PK | 服务端主键 |
| `user_id` | `UUID` | FK→`users.id`, NOT NULL | 归属用户 |
| `client_id` | `UUID` | NOT NULL | **端侧离线生成的幂等键** |
| `session_type` | `VARCHAR(16)` | NOT NULL | `strength` / `cardio` |
| `sport_subtype` | `VARCHAR(32)` | NULL | `run`/`trail_run`/`cycle`/`row`/`hike`/`incline_walk`/`hyrox`/`other` |
| `title` | `VARCHAR(120)` | NOT NULL | 标题（如「下肢力量分化 A」或「10km 节奏跑」） |
| `source` | `VARCHAR(24)` | NOT NULL | `manual` / `healthkit` / `fit_file` / `gpx_file` |
| `external_id` | `VARCHAR(160)` | NULL | HealthKit UUID 或文件 SHA-256 指纹 |
| `started_at` / `ended_at` | `TIMESTAMPTZ` | NOT NULL | 起止时间（UTC） |
| `duration_sec` | `INTEGER` | NOT NULL | 实际有效时长（秒） |
| `session_rpe` | `NUMERIC(3,1)` | NULL | 整体主观疲劳度（1.0–10.0） |
| `bodyweight_snapshot_kg` | `NUMERIC(5,2)` | NULL | 训练当日体重快照（防后期体重变化篡改历史相对力量与自重负荷） |
| `load_au` | `NUMERIC(6,2)` | NOT NULL DEFAULT `0` | `science-engine` 计算的综合负荷 AU |
| `load_confidence` | `VARCHAR(12)` | NOT NULL DEFAULT `'high'` | `high` / `medium` / `low` |
| `muscle_fatigue_json` | `JSONB` | NOT NULL DEFAULT `'{}'` | 本次对 18 肌群的初始疲劳快照 `{ muscleId: F_0 }` |
| `healthkit_exported_at` | `TIMESTAMPTZ` | NULL | 回写 Apple Health 时间戳 |
| `notes` | `TEXT` | NULL | 训练备注 |
| `client_updated_at` | `TIMESTAMPTZ` | NOT NULL | 冲突仲裁时间戳（LWW） |
| `deleted_at` | `TIMESTAMPTZ` | NULL | 软删除 |

- **关键幂等与去重索引**：
  - `CREATE UNIQUE INDEX uq_sessions_user_client ON workout_sessions (user_id, client_id);`
  - `CREATE UNIQUE INDEX uq_sessions_user_source_ext ON workout_sessions (user_id, source, external_id) WHERE external_id IS NOT NULL AND deleted_at IS NULL;`
  - `CREATE INDEX idx_sessions_user_time ON workout_sessions (user_id, started_at DESC) WHERE deleted_at IS NULL;`

#### ⑥ `strength_sets`（力量组明细）
| 字段名 | 类型 | 约束 / 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | PK | 主键 |
| `session_id` | `UUID` | FK→`workout_sessions.id` CASCADE | 所属训练课 |
| `client_id` | `UUID` | NOT NULL | 端侧幂等键 |
| `exercise_id` | `UUID` | FK→`exercises.id` | 动作 ID |
| `order_index` | `SMALLINT` | NOT NULL | 课内动作组顺序 |
| `set_index` | `SMALLINT` | NOT NULL | 同一动作内第几组 |
| `superset_group_id` | `UUID` | NULL | 超级组分组键 |
| `set_type` | `VARCHAR(16)` | NOT NULL DEFAULT `'working'` | `warmup` / `working` / `dropset` / `failure` |
| `weight_input_kg` | `NUMERIC(6,2)` | NOT NULL DEFAULT `0` | 用户录入原始重量 |
| `weight_effective_kg` | `NUMERIC(6,2)` | NOT NULL DEFAULT `0` | 计算后的 `W_eff` |
| `reps` | `SMALLINT` | NOT NULL | 次数 |
| `rpe` | `NUMERIC(3,1)` | NULL | 选填（`6.0–10.0`） |
| `e1rm_kg` | `NUMERIC(6,2)` | NULL | 官方纯 Epley e1RM（仅 `working` 且 `1–15` 次） |
| `is_completed` | `BOOLEAN` | NOT NULL DEFAULT `true` | 是否已完成勾选 |
| `completed_at` | `TIMESTAMPTZ` | NULL | 完成时刻 |
- 索引：`UNIQUE(session_id, client_id)`；`CREATE INDEX idx_sets_exercise_session ON strength_sets (exercise_id, session_id);`

#### ⑦ `cardio_metrics`（有氧扩展指标，1:1 挂载于 `workout_sessions`）
| 字段名 | 类型 | 约束 / 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `session_id` | `UUID` | PK, FK→`workout_sessions.id` CASCADE | 一对一关联主表 |
| `distance_m` | `INTEGER` | NULL | 距离（米） |
| `elevation_gain_m` | `NUMERIC(6,1)` | NULL | 累计爬升（米） |
| `avg_hr` / `max_hr` | `SMALLINT` | NULL | 平均/最大心率（bpm） |
| `avg_pace_sec_per_km` | `NUMERIC(6,2)` | NULL | 平均配速（秒/公里） |
| `avg_cadence` | `SMALLINT` | NULL | 平均步频/踏频 |
| `calories_kcal` | `INTEGER` | NULL | 活动消耗千卡 |
| `trimp_score` | `NUMERIC(6,2)` | NULL | Banister/Edwards TRIMP 原始分 |
| `efficiency_factor` | `NUMERIC(5,4)` | NULL | 有氧效率 `EF = (m/min) / avg_hr` |
| `estimated_vdot` | `NUMERIC(5,2)` | NULL | 本次若 `>= 3km` 跑步估算的 VDOT |
| `hr_zones_sec` | `JSONB` | NULL | `{"z1":0,"z2":1800,"z3":600,"z4":0,"z5":0}` |
| `splits_json` | `JSONB` | NULL | 每公里配速/心率分段摘要 |
| `route_polyline` | `TEXT` | NULL | Douglas-Peucker 抽稀后的 Encoded Polyline（控制 `< 4KB`） |

#### ⑧ `daily_load_snapshots`（日双轨负荷物化快照）
| 字段名 | 类型 | 约束 / 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `user_id` | `UUID` | PK(复合), FK→`users.id` | 用户 ID |
| `local_date` | `DATE` | PK(复合) | 按用户 `timezone` 切分的本地自然日 |
| `strength_load_au` | `NUMERIC(6,2)` | NOT NULL DEFAULT `0` | 当日力量总 AU |
| `cardio_load_au` | `NUMERIC(6,2)` | NOT NULL DEFAULT `0` | 当日有氧总 AU |
| `total_load_au` | `NUMERIC(6,2)` | NOT NULL DEFAULT `0` | 当日综合 AU |
| `atl_7d` / `ctl_28d` | `NUMERIC(6,2)` | NOT NULL | EWMA 7d 疲劳 / 28d 体能 |
| `acwr` | `NUMERIC(5,3)` | NULL | 急慢性负荷比（冷启动期存 `NULL` 或标记态） |
| `acwr_status` | `VARCHAR(16)` | NOT NULL | `calibrating` / `undertraining` / `optimal` / `caution` / `danger` |
| `resting_hr` | `SMALLINT` | NULL | 从 HealthKit 同步的当日静息心率 |
| `hrv_sdnn_ms` | `NUMERIC(5,1)` | NULL | 从 HealthKit 同步的当日 HRV |
| `active_warnings_json` | `JSONB` | NOT NULL DEFAULT `'[]'` | 当日触发的干扰效应规则列表 |
| `updated_at` | `TIMESTAMPTZ` | NOT NULL | 快照刷新时间 |

#### ⑨ `personal_records`（PR 成就历史表）
- `id` (UUID PK), `user_id` (FK), `session_id` (FK), `exercise_id` (FK, NULL — 有氧 PR 时为空), `record_type` (`e1rm` / `max_weight` / `session_volume` / `cardio_5k` / `cardio_10k` / `cardio_half` / `cardio_ef`), `value` (`NUMERIC(10,4)`), `previous_value` (`NUMERIC(10,4)`, NULL), `achieved_at` (`TIMESTAMPTZ`), `is_current` (`BOOLEAN`)。
- 索引：`CREATE INDEX idx_pr_user_current ON personal_records (user_id, record_type, exercise_id) WHERE is_current = true;`

#### ⑩ `body_nutrition_logs`（轻量体重 / 体脂 / 蛋白质面板）
- `id` (UUID PK), `user_id` (FK), `local_date` (`DATE`), `weight_kg` (`NUMERIC(5,2)`, NULL), `body_fat_pct` (`NUMERIC(4,1)`, NULL), `protein_grams` (`SMALLINT`, NULL), `protein_status` (`VARCHAR(12)`, NULL：`low`/`target`/`high`), `source` (`manual`/`healthkit`), `updated_at` (`TIMESTAMPTZ`)。
- 索引：`UNIQUE(user_id, local_date)`。

#### ⑪ `entitlements_ledger`（商业化权益流水预留表）
- `id` (UUID PK), `user_id` (FK), `provider` (`founding_grant`/`apple_iap`/`wechat_pay`/`promo`), `product_id` (`VARCHAR(64)`), `status` (`active`/`expired`/`revoked`/`refunded`), `external_tx_id` (`VARCHAR(128)` UNIQUE), `starts_at`, `expires_at`, `created_at`。

---

## 3. Cloud-First + 健身房弱网离线操作队列状态机

地下室/信号差的健身房是力量记录 App 的头号杀手。采用 **「本地草稿秒落 + FIFO Outbox 持久化队列 + 服务端幂等批量合并」**：

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> EditingLocal: "修改重量/次数/勾选组/导入有氧"
    EditingLocal --> Enqueued: "原子写入 expo-sqlite 草稿 + Outbox (status=pending)"
    Enqueued --> Flushing: "检测网络可用 / App 回前台 / 手动下拉"
    Flushing --> Synced: "POST /v1/sync/mutations 返回 200 (client_id 幂等)"
    Flushing --> RetryWait: "超时/5xx/断网 (指数退避 2s→4s→8s→60s)"
    RetryWait --> Flushing: "网络恢复或重试计时到期"
    Flushing --> ConflictResolved: "服务端存在更新的 client_updated_at (返回最新态)"
    ConflictResolved --> Synced: "客户端按服务端版本覆盖本地缓存"
    Flushing --> DeadLetter: "4xx 数据校验错误 (记录告警，不阻塞后续队列)"
    Synced --> Idle: "更新 TanStack Query 缓存与快照"
```

**关键可靠性设计**：
1. **零丢失保证**：`client_id` 在用户点开「开始训练」或勾选组时立即于端侧生成 UUID；即使请求发出后服务端已入库但手机突然断网丢了响应，重试相同 `client_id` 不会产生重复训练课。
2. **局部重算高效化**：每次 `/v1/sync/mutations` 落库后，后端只从「本次变更影响的最早 `local_date`」向后重算 `daily_load_snapshots`（通常仅需 1–14 天），并增量刷新涉及动作的 `personal_records`。
3. **无感乐观更新**：客户端在提交期间直接调用共享包 `packages/science-engine` 在本地内存预计算本次热力图、PR 徽章与战报数据，保证完赛页零等待。

---

## 4. Apple HealthKit 与 FIT / GPX 数据管道

### 4.1 Apple HealthKit 权限清单与策略
- **读取权限（Read）**：
  - `HKWorkoutType`（跑步、越野跑、骑行、划船、徒步、椭圆机、综合体能）
  - `HKQuantityTypeIdentifier.heartRate`（心率样本序列，用于精准分段 TRIMP 与 5 区间）
  - `HKQuantityTypeIdentifier.distanceWalkingRunning` / `distanceCycling`
  - `HKQuantityTypeIdentifier.activeEnergyBurned`
  - `HKQuantityTypeIdentifier.restingHeartRate` / `heartRateVariabilitySDNN`
  - `HKQuantityTypeIdentifier.bodyMass`（体重自动关联）
- **写入权限（Write，可选开关）**：`HKWorkoutType` + `activeEnergyBurned`（允许将 ForgeStride 内完成的「力量训练」回写苹果健康闭合三环）。
- **增量同步**：端侧持久化每个数据类型的 `HKQueryAnchor`，通过 `HKAnchoredObjectQuery` 仅拉取新增/删除样本；同时在用户从后台切回前台时节流触发（最小间隔 5 分钟）。
- **Apple 审核红线**：绝不将 HealthKit 读取的任何数据用于广告、营销推送、画像售卖或第三方共享，仅存储在用户自己的云端训练档案中用于科学分析。

### 4.2 `.fit` / `.gpx` 本地解析管道
1. 用户通过 iOS/Android 文件选择器选取 `.fit`（佳明/高驰/华为导出）或 `.gpx` 文件，**直接在手机端**由 `packages/science-engine/src/parsers/` 解析：
   - `.fit`：基于轻量纯 JS/TS 二进制解析（如 `fit-file-parser` 封装或自研精简 Decoder，仅解码 `file_id`, `session`, `lap`, `record` 消息）。
   - `.gpx`：轻量 XML 解析 `<trkpt lat lon><ele><time><extensions><hr>`。
2. 端侧计算文件 `SHA-256` 作为 `external_id`；提取汇总指标、每公里 splits、5 区间心率停留秒数；对 GPS 轨迹执行 **Douglas-Peucker 抽稀**（容差 `ε = 8m`，最多保留 `300` 个关键点）并编码为 **Polyline**，将单条记录压缩至 `< 4KB`，极大降低服务端数据库体积与流量成本。

### 4.3 跨源去重策略
1. **精确去重（自动）**：相同 `(user_id, source, external_id)` 直接忽略。
2. **模糊冲突检测（半自动）**：不同来源（例如 `healthkit` 与 `fit_file`，或 `manual` 与 `healthkit`）满足：
   - `session_type === 'cardio'` 且运动子类型一致
   - `|started_at_A - started_at_B| <= 5 分钟`
   - `|duration_A - duration_B| / max(duration_A, duration_B) <= 5%`
   → 默认保留**数据精度最高的一方**（优先级：`fit_file / healthkit(含心率轨迹) > gpx_file > manual`），并在 UI 轻量 toast 提示「已智能合并同一次有氧记录」，提供「撤销合并/保留两条」入口。

---

## 5. 核心 REST API 契约清单（Base: `/v1`）

| 模块 | 方法与路径 | 说明 / 关键载荷与响应 |
| :--- | :--- | :--- |
| **认证** | `POST /auth/sms/send` | 发送国内短信验证码（带手机号+IP 限流与防刷校验） |
| | `POST /auth/sms/verify` | 验证码登录/注册，返回 `{ accessToken, refreshToken, user, isNewUser }` |
| | `POST /auth/apple` | 校验 Apple `identityToken` JWT，登录或绑定 |
| | `POST /auth/refresh` | 刷新 Access Token（30 天滑动 Refresh Token） |
| **用户** | `GET /users/me` / `PATCH /users/me` | 查询/更新体测档案（性别/体重/心率/阈值配速/蛋白质系数） |
| | `DELETE /users/me` | **App Store 必选**：发起账号注销与数据清理流程 |
| **动作库** | `GET /exercises?q=&muscle=&equipment=` | 拉取内置 150 + 用户自定义动作列表（支持 ETag/版本号增量缓存） |
| | `POST /exercises` / `PATCH /exercises/:id` | 创建/编辑/归档自定义动作 |
| **模板** | `GET /templates` / `POST /templates` / `PATCH /templates/:id` / `DELETE /templates/:id` | 管理分化训练模板 |
| **同步与训练** | `POST /sync/mutations` | **核心批量幂等接口**：接收 Outbox 操作数组（`upsert_session` / `delete_session` / `upsert_body_log`），返回逐条 `ack` + 最新 `dailyLoadDelta` + `newPRs` |
| | `GET /sessions?cursor=&limit=&type=` | 游标分页查询历史训练 |
| | `GET /sessions/:id` | 查询单次训练完整明细（含组数据或 `cardio_metrics` 与轨迹） |
| | `POST /cardio/check-duplicate` | 导入前预检时间窗潜在重复记录 |
| **科学洞察** | `GET /insights/today` | 聚合 `今日` 页所需全部数据：今日 ACWR 状态灯、18 肌群当前恢复%、激活干扰预警列表、本周双轨汇总 |
| | `GET /insights/load-series?range=28d` | 返回近 `7d / 28d / 90d` 每日 `strength_load_au`、`cardio_load_au`、`atl_7d`、`ctl_28d`、`acwr` |
| | `GET /insights/muscle-volume?week=current` | 返回 18 肌群本周有效组数、有氧冲击折算及近 7 天 Top 3 贡献训练 |
| | `GET /insights/hexagon` | 返回 6 维雷达得分、总分、7 级段位、`isProvisional`、偏科诊断与晋级靶标 |
| | `GET /insights/exercises/:id/trend?range=90d` | 返回单动作 `e1RM`、最大重量、容量时间序列 |
| | `GET /insights/prs` | 返回全部当前 PR 与历史突破记录 |
| **身体营养** | `GET /body-logs?range=90d` / `PUT /body-logs/:localDate` | 查询/幂等写入体重、体脂率、每日蛋白质克数或状态 |
| **导出** | `GET /export/archive?format=json` | 导出用户全量原始数据（JSON/CSV），保障数据可携带权 |

---

## 6. 小红书高分辨率战报与透明 PNG 客户端渲染架构

**技术选型**：全部在**移动端本地离屏渲染**，零服务端 headless Chrome / GPU 费用、零图床带宽成本、断网环境同样秒出高清图。
- **主方案**：`@shopify/react-native-skia`（绘制带微噪点纹理、渐变热力图、精细雷达图、GPS Polyline 轨迹与严格抗锯齿矢量文字）导出 `makeImageSnapshot()` → `encodeToBase64(ImageFormat.PNG, 100)`；透明贴纸模式将 Canvas 底层设为 `Color.transparent` 即可原生保留 Alpha 透明通道。
- **备选降级方案**：复杂排版长图（如周/月复盘）使用 `react-native-view-shot`（设置 `format: 'png'`, `quality: 1.0`, `result: 'tmpfile'`，`transparent: true` 导出贴纸，配合显式固定宽度 × `pixelRatio` 达到 `1242 × 1656 px`）。
- **防踩坑清单**：
  - 严格锁定导出画布像素尺寸，避免低端机型按设备 DPI 放大引发 OOM 崩溃。
  - 每次导出写入临时目录后立即调起 `expo-media-library` 保存相册或 `expo-sharing` 分享，并及时清理旧临时 PNG 缓存。
  - 自定义字体在 App 启动阶段异步预加载完毕后才允许激活导出按钮，杜绝海报文字回退成默认丑字体。

---

## 7. 国内云部署与合规上线清单

### 7.1 起步部署架构（低成本、稳健、易扩容）
- **云厂商**：阿里云或腾讯云**中国大陆区域**（华东/华南节点，确保国内访问低延迟 + 支持 APP 备案）。
- **计算层**：单台 `2 vCPU / 4 GB` ECS 运行 Docker Compose（Caddy/Nginx 自动 TLS 终止 + Node 22 Hono API 容器 + 每日定时备份脚本）。
- **数据层**：托管型 **RDS PostgreSQL 16**（入门单节点起步，自动快照备份，日后流量上来平滑升配主备高可用）。
- **配套云服务**：阿里云/腾讯云短信服务（OTP 登录验证码）、对象存储 OSS（仅存用户头像与反馈截图，预计流量极小）。
- **预估早期月成本**：内测期约 `¥250–¥450 / 月`（含服务器、入门 RDS 与域名）。

### 7.2 国内上线与 App Store 合规清单
1. **主体与备案（必须在开发第 1–2 周同步启动！）**：
   - 个体户或有限责任公司营业执照（已具备/随时可办）。
   - 域名注册实名认证 + **ICP 备案**（通常 10–20 个工作日）。
   - **工信部移动互联网应用程序（APP）备案**（国内上架必经流程，通常在 ICP 完成后 7–15 个工作日）。
   - 若后续接国内安卓应用商店，同步准备软件著作权登记（软著）。
2. **Apple App Store 审核要点**：
   - **Sign in with Apple**：因支持第三方/手机号快捷体系，同步提供 Apple 一键登录确保体验与审核顺畅。
   - **账号注销**：`我的 → 账号与安全 → 注销账号` 提供闭环二次确认与真实删除机制（Guideline 5.1.1(v)）。
   - **HealthKit 隐私声明**：`Info.plist` 中用中文清晰描述读取心率、运动与体重仅用于肌群恢复与训练负荷计算；隐私政策页明确承诺不用于广告与第三方共享。
   - **隐私清单**：打包 `PrivacyInfo.xcprivacy` 声明 `Required Reason API`（如 `UserDefaults` / `FileTimestamp` / `SQLite`）。
   - **免责声明**：在算法溯源抽屉及引导页明确说明“本应用提供运动科学训练参考与负荷分析，不构成医疗诊断或康复建议”。

---

## 8. 关联文档
- 产品需求与设计规范：[PRD.md](./PRD.md)
- 数学公式与黄金算例：[SCIENCE_ALGORITHMS.md](./SCIENCE_ALGORITHMS.md)
- 8 周全职研发路线图：[ROADMAP_V1.md](./ROADMAP_V1.md)
