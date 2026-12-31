# Project: ForgeStride（铁步）V1.0

> **Single Source of Truth** — Created after Step 0 Survey (`spec_miner_survey_1`, `spec_miner_survey_2`, `explorer_survey_3`).  
> **Baseline**: W1 committed and pushed to `origin/main` at `b3cc1aa` (`1284bc7` docs + `b3cc1aa` monorepo/shared-types/science-engine/mobile shell).  
> **Authoritative Specs**: `.agents/teamwork/ORIGINAL_REQUEST.md`, `README.md`, `docs/PRD.md`, `docs/SCIENCE_ALGORITHMS.md`, `docs/ARCHITECTURE_AND_SCHEMA.md`, `docs/ROADMAP_V1.md`.

---

## 1. Environment & Non-Negotiable Constraints

1. **Product name**: Keep **ForgeStride（铁步）** — do NOT rename.
2. **Untouched file**: Do NOT modify or delete `/home/antigravity/sugarQ/new-idea/test` (7 bytes, `测试`).
3. **Git hygiene**: `.agents/` is NOT in `.gitignore`. NEVER run `git add -A` or commit `.agents/` metadata files. Stage explicit paths only. User authorized pushing verified changes directly to `main`.
4. **pnpm / Turbo quirk**: `/opt/nvm/current/bin/pnpm` (`12.21.0`) is intentionally shebang-less (`sh` script), so `turbo` raises `Exec format error`. Keep root `package.json` scripts using `pnpm -r --if-present run ...` and `.npmrc` keeping `node-linker=hoisted`.
5. **Expo config command**: Always run from `apps/mobile` or via `pnpm --filter @forgestride/mobile exec expo config --type public` (NEVER `npx --prefix apps/mobile` from root).
6. **Linux VM reality**: No macOS / Xcode / iOS Simulator / physical iPhone. Native iOS capabilities (HealthKit `HKAnchoredObjectQuery`, Sign in with Apple device token, Metal Skia GPU snapshot, Photos album save, background local notifications) sit behind injectable adapter interfaces with testable mocks/fakes and are documented in a macOS/TestFlight verification runbook.
7. **Database**: Docker Engine `29.10.0` + Compose `v5.8.0` are running and accessible to `antigravity`. Use real **PostgreSQL 16** (`postgres:16-alpine`) via `apps/api/docker-compose.yml` for migrations, seeding, and API integration tests.
8. **Version pins**: Existing W1 stack uses `expo ~58.1.5`, `expo-router ~58.1.2`, `react 19.3.0`, `react-native 0.88.2`, `typescript ~6.0.3`, `zod ^4.6.7`, `vitest ^5.1.2`. For `apps/api`, pin matching `prisma` + `@prisma/client` (e.g., `6.19.3` — do NOT mix `prisma@8.0.2` with `@prisma/client@7.10.1`), use `@hono/zod-validator@0.9.3` (Zod v4 compatible), and install `tsx` (`^4.23.18`) for running Node 22 against extensionless `.ts` workspace exports.

---

## 2. Architecture & Code Layout

```
/home/antigravity/sugarQ/new-idea/
├── package.json                       # pnpm -r --if-present run {typecheck,test,build,lint} (+ test:e2e)
├── pnpm-workspace.yaml                # apps/*, packages/*
├── tsconfig.base.json                 # ES2022, ESNext, bundler, strict, noUncheckedIndexedAccess
├── .npmrc                             # node-linker=hoisted
├── test                               # UNTOUCHED legacy file
├── docs/                              # V1.0 design specs (PRD, SCIENCE_ALGORITHMS, ARCHITECTURE_AND_SCHEMA, ROADMAP_V1)
├── packages/
│   ├── shared-types/                  # @forgestride/shared-types (Zod v4, pure TS, zero runtime IO)
│   │   ├── data/exercises.seed.json   # ~150 bilingual standard exercises (expanded from 25)
│   │   └── src/
│   │       ├── muscles.ts             # 18 muscles, radar axes, weight modes, set types, sport subtypes (incl. swim, elliptical), tiers
│   │       ├── exercises.ts           # ExerciseDefinitionSchema, ExerciseSeedListSchema, search/filter DTOs
│   │       ├── workouts.ts            # Session/Set/Cardio/Body/SyncMutation schemas, 11 FEATURE_KEYS, canAccessFeature
│   │       ├── api.ts                 # [NEW M1] REST API request/response/error/pagination/analytics/export/auth DTOs
│   │       ├── index.ts
│   │       └── __tests__/             # Vitest seed & contract validation tests
│   └── science-engine/                # @forgestride/science-engine (pure TS, zero RN/DOM/Node IO)
│       └── src/
│           ├── types.ts
│           ├── muscles.ts             # MUSCLE_METADATA (18 muscles, T_rec, tau, k_m, MEV/MAV/MRV), getHeatmapBand
│           ├── strength.ts            # W_eff, V_set, Epley e1RM, M_rpe, F_str, L_str, detectStrengthPRs
│           ├── cardio.ts              # Banister/Edwards/rTSS-lite/sRPE, gamma_int, cardio fatigue (+ swim/elliptical), HR zone binning, EF, detectCardioPRs
│           ├── recovery.ts            # 14d exp decay, 3-view filter, hoursToReady90, weekly MEV/MAV/MRV & cardio equiv sets helper
│           ├── hybrid-load.ts         # EWMA ATL/CTL/ACWR, CTL floor 25, cold start 14d, INT_01..INT_05
│           ├── radar.ts               # VDOT, 6-axis scoring, radarBenchmarkRatio conversion, balance modifier, fixed resolveTier
│           ├── dedup.ts               # [NEW M3] pure-TS fuzzy cardio dedup comparator (±5m, ±5%, source precedence)
│           ├── parsers/
│           │   ├── polyline.ts        # Douglas-Peucker + Google Encoded Polyline (<4KB)
│           │   ├── fit-parser.ts      # [NEW M3] pure-TS binary FIT parser (file_id/session/lap/record) + splits + 5-zone HR
│           │   ├── gpx-parser.ts      # [NEW M3] pure-TS XML GPX parser (trkpt/ele/time/hr) + splits + 5-zone HR
│           │   └── sha256.ts          # [NEW M3] pure-TS SHA-256 helper (zero Node/RN deps) for external_id fingerprinting
│           └── __tests__/             # Golden A/B, edge cases, FIT/GPX synthetic fixtures, dedup, cardio PRs, volume
├── apps/
│   ├── api/                           # [NEW M2/M4/M7] @forgestride/api (Node 22 + Hono + Prisma + PG16)
│   │   ├── package.json
│   │   ├── tsconfig.json              # Node 22 ESM overrides (keep workspace .ts resolution clean via tsx)
│   │   ├── docker-compose.yml         # PG16 dev/test compose (+ deploy/ prod compose + Caddyfile + backup script in M7)
│   │   ├── Dockerfile
│   │   ├── prisma/
│   │   │   ├── schema.prisma          # 11 domain tables + 3 auth/ops tables
│   │   │   ├── migrations/
│   │   │   └── seed.ts                # Idempotent ~150 bilingual exercise seed (+ dev demo fixture helper)
│   │   ├── src/
│   │   │   ├── config/env.ts          # Strict env parsing (dev/test mock flags rejected in production!)
│   │   │   ├── db/prisma.ts
│   │   │   ├── lib/crypto.ts          # JWT HS256/EdDSA sign/verify, SHA-256 HMAC phone_hash, AES-256-GCM phone_encrypted, OTP hash
│   │   │   ├── middlewares/           # request-id, error-handler, rate-limit, jwt-auth
│   │   │   ├── services/              # sms-provider, apple-auth, entitlement, recompute-engine, dedup, export-service
│   │   │   ├── routes/                # health, auth, users, exercises, templates, sync, sessions, cardio, insights, body, export, analytics
│   │   │   ├── app.ts                 # Hono app factory (for in-process testing + server.ts)
│   │   │   └── index.ts               # @hono/node-server entrypoint
│   │   └── src/__tests__/             # Real PG16 integration tests
│   └── mobile/                        # @forgestride/mobile (Expo 58 + RN 0.88.2 + React 19.3 + expo-router)
│       ├── app.config.ts              # HealthKit entitlements, Apple Sign-In plugin, Chinese Info.plist strings
│       ├── PrivacyInfo.xcprivacy      # [NEW M7] Apple Required Reason APIs
│       ├── app/
│       │   ├── _layout.tsx            # SafeArea + Theme + QueryClient + SQLite init + Auth gate
│       │   ├── index.tsx
│       │   ├── onboarding.tsx         # [NEW M5] Physiology wizard + disclaimer + HealthKit prompt
│       │   ├── auth.tsx               # [NEW M5] Apple Sign-In + SMS OTP login
│       │   ├── (tabs)/                # today, train, insights, profile
│       │   ├── workout/[sessionId].tsx / live.tsx / summary.tsx
│       │   ├── template/[id].tsx
│       │   ├── exercises/index.tsx / create.tsx
│       │   ├── cardio/import.tsx / manual.tsx
│       │   ├── history/[id].tsx
│       │   ├── insights/load.tsx / heatmap.tsx / hexagon.tsx / exercise/[id].tsx / body.tsx / prs.tsx
│       │   └── poster/studio.tsx
│       └── src/
│           ├── theme/                 # tokens.ts (Dark Tactical & Swiss Light), ThemeProvider.tsx
│           ├── store/                 # Zustand stores (auth, activeWorkout, ui/theme, syncStatus)
│           ├── db/                    # expo-sqlite DDL, drafts repo, outbox queue state machine, exercise cache, sync_kv
│           ├── services/              # api-client, sync-engine, healthkit-adapter, haptics, notifications, apple-auth-adapter, poster-renderer, telemetry, crypto-adapter
│           ├── components/            # Shared UI: TraceabilityDrawer, MuscleHeatmapSvg, LoadChart, HexagonRadarChart, PosterCanvas, StatusBadge, TabularText
│           ├── features/              # auth, workout, cardio, insights, poster, body-nutrition, profile
│           └── __tests__/             # Vitest pure-logic tests (Outbox state machine, backoff, LWW, exercise search/pinyin, poster spec, adapters)
├── tests/e2e/                         # [NEW E2E Track] Opaque-box requirement-driven E2E suite (Tiers 1–4 + Tier 5)
└── docs/runbooks/                     # [NEW M7] macOS/Xcode/TestFlight Runbook + Legal doc templates (privacy/terms/disclaimer)
```

---

## 3. Locked Design Decisions (Resolving All 20+ Survey Gaps/Bugs)

| # | Topic | Locked Decision |
|:-:|-------|-----------------|
| 1 | `radar.ts` tier boundary bug | Fix `resolveTier()` with contiguous `<` upper bounds: `< 25` Iron, `< 40` Bronze, `< 55` Silver, `< 70` Gold, `< 82` Platinum, `< 92` Diamond, `>= 92` Apex. |
| 2 | `exercises.seed.json` defects | Fix `"gldd"` → `"glsd"` at line 255 (`barbell_back_squat`). Bind `leg_press` `radarAxis: 'lower_strength'` (consistent with `radarBenchmarkRatio: 0.55` and `SCIENCE_ALGORITHMS.md` §6.1). Expand from 25 → ~150 bilingual exercises covering all 5 categories, 8 equipments (`smith` and `erg` included), 18 primary muscles, HYROX moves, and pinyin initials aliases. |
| 3 | `SPORT_SUBTYPES` | Extend `SPORT_SUBTYPES` with `swim` and `elliptical` (10 total: `run`, `trail_run`, `cycle`, `row`, `hike`, `incline_walk`, `hyrox`, `swim`, `elliptical`, `other`). Add fatigue base/share formulas for `swim` (`(t/60)*85*γ`, `lats:0.30, mid_back:0.15, front_delts:0.20, triceps:0.10, core/abs:0.10, quads:0.10, calves:0.05`) and `elliptical` (`(t/60)*65*γ`, `quads:0.35, glutes:0.25, hamstrings:0.20, calves:0.15, front_delts:0.05`). |
| 4 | Undocumented `cardio.ts` defaults & HR zone binning | Ratify `rpe=6.5` default for HR-less `γ_int` & Tier 3 sRPE; `run` missing distance → `durationMin/6` km; `hike` → `durationMin/12` km; `hyrox`/`other` → `(t/60)*90*γ`; HRR cutoffs `<0.70 / <0.77 / <0.89 / >=0.89`; Edwards TRIMP = `(1*z1+2*z2+3*z3+4*z4+5*z5)/60 * 0.42` (dividing seconds by 60). Define Karvonen 5-zone sample binning: `z1: <0.60`, `z2: [0.60,0.70)`, `z3: [0.70,0.80)`, `z4: [0.80,0.90)`, `z5: >=0.90` HRR. |
| 5 | `SyncMutationSchema` | Keep the 4 discriminated-union kinds already in `shared-types`: `upsert_strength_session`, `upsert_cardio_session`, `delete_session`, `upsert_body_log` (each with `mutationId`, `clientUpdatedAt`, `payload`). |
| 6 | `exerciseId` slug ↔ UUID | API accepts EITHER built-in `slug` (e.g. `barbell_back_squat`) OR UUID `id` on all writes/queries (`strength_sets`, `workout_templates`, `GET /insights/exercises/:id/trend`). Resolves to internal `exercises.id` UUID. Exercise API DTO returns both `id` (UUID) and `slug` (`string \| null`). |
| 7 | `rpe` range | UI dial shows `6.0–10.0` (step `0.5`) / RIR `0–4`. `shared-types` & API accept `1.0–10.0` safely (`<= 5.0` → `M_rpe = 0.45`). |
| 8 | `users.phone_e164` PII | Replace raw `phone_e164 VARCHAR(20)` with `phone_hash VARCHAR(64) UNIQUE NULL` (HMAC-SHA256 hex), `phone_encrypted TEXT NULL` (AES-256-GCM base64), and `phone_masked VARCHAR(20) NULL` (e.g. `+86 138****1234`). |
| 9 | Auth/ops tables & extra columns | Keep all 11 domain tables + add 3 operational tables: `auth_refresh_tokens`, `sms_otp_codes`, `analytics_events`. Add columns: `exercises.{created_at, updated_at}`, `workout_sessions.{template_id, is_offline_created, merged_into_session_id, created_at, updated_at}`, `body_nutrition_logs.{client_updated_at, deleted_at}`, `users.{healthkit_write_enabled, theme_mode, watermark_default}`. Add idempotent uniqueness for `personal_records` (using non-null `exercise_key` or transaction delete+insert inside recompute + unique index on `(user_id, session_id, record_type, exercise_key)`). |
| 10 | `cardio_metrics.splits_json` | Schema: `Array<{ km: number; distanceM: number; durationSec: number; paceSecPerKm: number; avgHr?: number \| null; elevationGainM?: number \| null }>`. Raw `hr_samples` are processed into `trimp_score`, `avg_hr`, `max_hr`, `hr_zones_sec` and not stored long-term in PG16. |
| 11 | `personal_records.record_type` | Exact 7-value enum: `e1rm`, `max_weight`, `session_volume`, `cardio_5k`, `cardio_10k`, `cardio_half`, `cardio_ef`. |
| 12 | Cross-source cardio dedup UX & tie-break | Exact `(user_id, source, external_id)` where `external_id IS NOT NULL AND deleted_at IS NULL` silently ignores duplicate. Fuzzy (`session_type='cardio'`, same `sport_subtype`, `\|Δstart\| <= 300s`, `max(dA,dB) > 0 && \|dA-dB\|/max(dA,dB) <= 0.05`): auto-select winner (`fit_file` / `healthkit` w/ HR > `gpx_file` > `manual`; tie-break: has polyline → higher HR sample count / `avgHr` present → `fit_file` > `healthkit`). Mark loser `merged_into_session_id = winner.id` (hidden from normal lists/load) and expose `POST /v1/sessions/:id/undo-merge` to restore both! Mobile shows toast `"已智能合并同一次有氧记录"` with `"撤销合并/保留两条"`. |
| 13 | Weekly muscle volume & cardio conversion | Per-muscle `MEV/MAV/MRV` strictly from `MUSCLE_METADATA` (`SCIENCE_ALGORITHMS.md` §1). `computeWeeklyMuscleVolume()` returns `strengthEffectiveSets`, `cardioEquivSets` (`round1(sum(cardioImpact_m) / 20)`, `formulaId: 'CARDIO_EQUIV_SETS_V1'`), `totalEquivSets`, `mev`, `mavMin`, `mavMax`, `mrv`, `zoneStatus`, and `topContributors` (top 3). |
| 14 | `core_functional` radar & `W_eff=0` | Carry/sled radar input uses best session `W_eff` (not Epley rep-multiplied). Check `computeEpleyE1RM(0, ...)` — preserve existing passing tests in W1 (`edge-cases.test.ts`), and exclude `e1rm <= 0` from PR detection (`detectStrengthPRs` requires `e1rm > 0`). |
| 15 | Auth token/OTP defaults | Access token: JWT HS256 (secret from env, ≥32 chars), TTL `15 min`. Refresh token: opaque 32-byte random token stored as SHA-256 hash in `auth_refresh_tokens`, **30-day sliding window** with rotation on refresh. OTP: 6-digit numeric, 5-min TTL, 60s send cooldown per phone, max 5 failed verify attempts, rate-limit per phone & IP. Dev/test stubs (fixed OTP / mock Apple verifier) MUST be gated strictly behind `ALLOW_AUTH_MOCKS=true` and `NODE_ENV !== 'production'`. |
| 16 | REST conventions | Base path `/v1` (`GET /health` at root & `/v1/health`). `Authorization: Bearer <accessToken>`. `X-Request-Id` echo/generate. Error envelope: `{ error: { code, message, details?, requestId } }`. Cursor pagination: `{ items, nextCursor, hasMore }` (default `limit=20`, max `100`). Status codes: `200`, `201` (POST create), `204` (DELETE where empty), `304` (ETag hit), `400`/`422` (validation), `401` (auth), `403` (forbidden/entitlement/builtin immutable), `404` (not found), `409` (conflict), `429` (rate limit), `500`. |
| 17 | `POST /v1/sync/mutations` response | HTTP `200` with `{ results: Array<{ mutationId, status: 'accepted' \| 'conflict' \| 'rejected', clientId?, serverId?, errorCode?, errorMessage?, serverRecord? }>, dailyLoadDelta: DailyLoadSeriesRow[], newPRs: PersonalRecordDTO[] }`. Per-item `4xx`/validation errors return `status: 'rejected'` and MUST NOT fail or block subsequent items in the batch. |
| 18 | `expo-sqlite` DDL | 4 tables: `draft_sessions`, `outbox_mutations` (`mutation_id PK`, `seq INTEGER AUTOINCREMENT`, `kind`, `entity_client_id`, `payload_json`, `client_updated_at`, `status`, `attempt_count`, `next_retry_at`, `last_error`, `created_at`), `cached_exercises` (`id`, `slug`, `payload_json`, `etag`, `updated_at`), `sync_kv` (`key PK`, `value`). Crash recovery on init resets `status='flushing'` → `'pending'`. Backoff schedule: `2s → 4s → 8s → 16s → 32s → 60s` (cap `60s`). |
| 19 | Free/Founding entitlement limits | New users default to `membership_tier = 'founding_free'`. `canAccessFeature` stays source of truth for the 11 Pro keys. Add `FREE_TIER_LIMITS` constant (`maxTemplates: 3`, `loadHistoryDays: 7`, `bodyLogHistoryDays: 30`, `watermarkLocked: true`, `posterSkins: ['cyber_dark']`) enforced cleanly when `tier === 'free'`. |
| 20 | `apps/mobile` extra deps | Verify exact compatibility with Expo 58 / React 19.3 / RN 0.88.2 / TS 6.0.3 before installing: `zustand`, `@tanstack/react-query`, `expo-sqlite`, `react-native-svg`, `expo-haptics`, `expo-notifications`, `expo-document-picker`, `expo-apple-authentication`, `expo-secure-store`, `expo-crypto`, `expo-font`, `expo-media-library`, `expo-sharing`, `expo-file-system`, `@react-native-community/netinfo` (or `expo-network`), `@shopify/react-native-skia`, `react-native-view-shot`. If any native-only package fails peer resolution on RN 0.88 / React 19.3, use clean compatibility flags or well-isolated adapter stub + document exact upgrade/fallback note in `docs/runbooks/`. |

---

## 4. Feature Inventory (All 66 Features Assigned — Zero Unassigned)

| # | ID | Feature | Milestone | Source |
|:-:|----|---------|-----------|--------|
| 1 | F-01 | Sign in with Apple auth (`POST /v1/auth/apple`) & JWKS verifier | M2 (API), M5 (UI) | spec_miner_1 |
| 2 | F-02 | SMS OTP send with phone+IP rate limit (`POST /v1/auth/sms/send`) | M2 (API), M5 (UI) | spec_miner_1 |
| 3 | F-03 | SMS OTP verify/signup returning JWT pair & `isNewUser` | M2 (API), M5 (UI) | spec_miner_1 |
| 4 | F-04 | 30-day sliding Refresh Token rotation (`POST /v1/auth/refresh`) | M2 (API), M5 (client) | spec_miner_1 |
| 5 | F-05 | Onboarding physiology wizard + disclaimer | M5 | spec_miner_1 |
| 6 | F-06 | Onboarding HealthKit auth prompt with skip | M5 | spec_miner_1 |
| 7 | F-07 | 4-Tab bottom nav shell (`今日`/`训练`/`洞察`/`我的`) | W1 done, M5/M6 wire | spec_miner_1 |
| 8 | F-08 | Dark Tactical & Swiss Light dual-theme tokens | W1 base, M6 full audit | spec_miner_1 |
| 9 | F-09 | `tabular-nums`, haptics, `≥44×44pt` touch targets | M5/M6 | spec_miner_1 |
| 10 | F-10 | Two-layer scientific traceability drawer (`i` / `算法依据`) | M6 | spec_miner_1 |
| 11 | F-11 | ~150 bilingual exercise seed library + strict Zod validation | M1 (data+tests), M2 (DB seed) | spec_miner_1 |
| 12 | F-12 | Exercise search (ZH/EN/aliases/pinyin initials) + ETag | M2 (API), M5 (UI) | spec_miner_1 |
| 13 | F-13 | Exercise filter (primary muscle, 8 equipments, 5 categories) | M2 (API), M5 (UI) | spec_miner_1 |
| 14 | F-14 | Custom exercise create/edit/archive (`POST/PATCH /v1/exercises`) | M2 (API), M5 (UI) | spec_miner_1 |
| 15 | F-15 | Workout template CRUD (`GET/POST/PATCH/DELETE /v1/templates`) | M2 (API), M5 (UI) | spec_miner_1 |
| 16 | F-16 | One-tap save historical session as template | M4 (API), M5 (UI) | spec_miner_1 |
| 17 | F-17 | Free quick-start & template live strength session UI | M5 | spec_miner_1 |
| 18 | F-18 | One-tap set completion with prior-session prefill | M5 | spec_miner_1 |
| 19 | F-19 | Set types (`warmup`/`working`/`dropset`/`failure`) & defaults | M5 (UI), M4 (API) | spec_miner_1 |
| 20 | F-20 | Superset grouping (`superset_group_id`) visual connector & flow | M5 | spec_miner_1 |
| 21 | F-21 | Explicit weight-mode badge & unilateral rep label | M5 | spec_miner_1 |
| 22 | F-22 | Optional RPE (`6–10` step `0.5`) / RIR (`0–4`) quick dial | M5 | spec_miner_1 |
| 23 | F-23 | Auto rest timer (`+15s/-15s/skip`) + bg local notification | M5 | spec_miner_1 |
| 24 | F-24 | Offline `expo-sqlite` local draft + FIFO Outbox persistence | M5 | spec_miner_1 |
| 25 | F-25 | Batch idempotent sync (`POST /v1/sync/mutations`) w/ LWW/DeadLetter | M4 (API), M5 (client) | spec_miner_1 |
| 26 | F-26 | Partial server recompute engine (`daily_load_snapshots`, `personal_records`) | M4 | spec_miner_1 |
| 27 | F-27 | Post-workout summary w/ optimistic local compute & PR badges | M5 | spec_miner_1 |
| 28 | F-28 | Apple HealthKit incremental read adapter (`HKAnchoredObjectQuery`, 5m throttle) | M5 (adapter+mock), M7 (plist/runbook) | spec_miner_1 |
| 29 | F-29 | Apple HealthKit opt-in strength writeback (`healthkit_exported_at`) | M4 (API), M5 (adapter) | spec_miner_1 |
| 30 | F-30 | `Today` top pending-sync cardio notification card | M6 (wires M5 data) | spec_miner_1 |
| 31 | F-31 | On-device pure-TS `.fit` binary parser (`file_id`/`session`/`lap`/`record`) | M3 (parser), M5 (UI) | spec_miner_1 |
| 32 | F-32 | On-device pure-TS `.gpx` XML parser (`trkpt`/ele/time/hr) | M3 (parser), M5 (UI) | spec_miner_1 |
| 33 | F-33 | Pure-TS SHA-256 `external_id` + Douglas-Peucker Polyline `<4KB` | M3 | spec_miner_1 |
| 34 | F-34 | Manual cardio backfill form (incl. swim, elliptical, other) | M5 | spec_miner_1 |
| 35 | F-35 | Cross-source cardio dedup exact + fuzzy (`±5m`/`≤5%`) + undo-merge | M3 (pure), M4 (API), M5 (UI) | spec_miner_1 |
| 36 | F-36 | Front & back SVG 18-muscle anatomical heatmap component | M6 | spec_miner_1 |
| 37 | F-37 | Heatmap capsule switcher (`综合`/`仅力量`/`仅耐力冲击`) | M6 | spec_miner_1 |
| 38 | F-38 | Strength fatigue saturation & cardio allocation (incl. `swim`/`elliptical`) | M3 | spec_miner_1 |
| 39 | F-39 | 14d exp decay recovery %, 4-band colors & `hoursToReady90` | M3 (verified), M6 (UI) | spec_miner_1 |
| 40 | F-40 | Muscle detail bottom drawer (7d sets+cardio, top 3, traceability) | M6 | spec_miner_1 |
| 41 | F-41 | Strength load AU (cap 200) & 4-tier cardio load chain (cap 250) | M3 (verified), M4 (API) | spec_miner_1 |
| 42 | F-42 | Dual-track stacked load chart (`7d/28d/90d`) + ATL/CTL lines | M4 (API), M6 (UI) | spec_miner_1 |
| 43 | F-43 | EWMA ACWR status light + `<14d` cold-start calibrating guard | M4 (API), M6 (UI) | spec_miner_1 |
| 44 | F-44 | 5 interference rules (`INT_01`–`INT_05`) & actionable copy | M4 (API), M6 (UI) | spec_miner_1 |
| 45 | F-45 | Same-day double training ordering/spacing/nutrition tip | M4/M6 | spec_miner_1 |
| 46 | F-46 | Daniels/Gilbert VDOT (`≥3km` runs) | M3 (verified), M4 (API) | spec_miner_1 |
| 47 | F-47 | 6-axis hexagon radar scoring + `radarBenchmarkRatio` helper | M3 (helper), M4 (API), M6 (UI) | spec_miner_1 |
| 48 | F-48 | Balance modifier + 7-tier ranking + **`resolveTier` boundary bug fix** | M3 | spec_miner_1 |
| 49 | F-49 | Radar progressive unlock UX (dashed axes, CTAs, provisional tier) | M6 | spec_miner_1 |
| 50 | F-50 | Radar imbalance diagnosis + 2–3 promotion targets | M4 (API), M6 (UI) | spec_miner_1 |
| 51 | F-51 | 4-class PR detection (strength + cardio `5k/10k/half ±0.5%` & `EF`) | M3 (`detectCardioPRs`), M4 (DB) | spec_miner_1 |
| 52 | F-52 | Single-exercise trend (`e1RM`/`max_weight`/`volume`, `1M–ALL`) + sets table | M4 (API), M6 (UI) | spec_miner_1 |
| 53 | F-53 | Weekly effective sets vs MEV/MAV/MRV bars + cardio equiv sets | M3 (helper), M4 (API), M6 (UI) | spec_miner_1 |
| 54 | F-54 | PR archive endpoint & UI (`GET /v1/insights/prs`) | M4 (API), M6 (UI) | spec_miner_1 |
| 55 | F-55 | Poster Studio: 4 content types | M6 | spec_miner_1 |
| 56 | F-56 | Poster Studio: 3 skins (incl. true alpha PNG + 3 colors + shadow) | M6 | spec_miner_1 |
| 57 | F-57 | Poster Studio: 3 locked ratios (`1242×1656`, `1080×1920`, `1080×1080`) & cleanup | M6 | spec_miner_1 |
| 58 | F-58 | Poster Studio: font-preload gate, watermark toggle, save/share adapters | M6 | spec_miner_1 |
| 59 | F-59 | Body & nutrition logs (`PUT/GET /v1/body-logs`, 7d MA, lean mass, protein) | M4 (API), M6 (UI) | spec_miner_1 |
| 60 | F-60 | Dual-axis body/nutrition vs weekly hybrid load AU chart | M6 | spec_miner_1 |
| 61 | F-61 | History list (cursor pagination) & session detail w/ polyline | M4 (API), M5 (UI) | spec_miner_1 |
| 62 | F-62 | Profile CRUD (`GET/PATCH /v1/users/me`), Founding Beta, 11 `FEATURE_KEYS` + `FREE_TIER_LIMITS` | M1/M2 (API), M6 (UI) | spec_miner_1 |
| 63 | F-63 | Raw data export (`GET /v1/export/archive?format=json\|csv`) | M4 (API), M6 (UI) | spec_miner_1 |
| 64 | F-64 | Account deletion (`DELETE /v1/users/me`) w/ double confirm & soft delete | M2 (API), M6 (UI) | spec_miner_1 |
| 65 | F-65 | Compliance artifacts (`PrivacyInfo.xcprivacy`, HealthKit plist, legal pages, prod deploy & backup script) | M7 | spec_miner_1 |
| 66 | F-66 | 11-event analytics instrumentation & error monitoring hooks | M4 (API sink), M7 (mobile wiring + audit) | spec_miner_1 |

---

## 5. Milestones & Dependency Graph

| # | Name | Primary Scope | Dependencies | Status |
|:-:|------|--------------|--------------|--------|
| **M1** | Shared Contracts & 150-Exercise Seed | `packages/shared-types` (API DTOs, `sport_subtype` +`swim`/`elliptical`, `splits_json`, `personal_records` 7 enums, `FREE_TIER_LIMITS`, `exercises.seed.json` 25→~150 fixing `"gldd"`→`"glsd"` & `leg_press`, strict tests) | W1 (`b3cc1aa`) | `DONE` (5/5 Gate PASS, 39/39 tests, 150 exercises, `api.ts` closed analytics allowlist) |
| **M2** | Core API, PG16/Prisma Schema, Auth & Templates | `apps/api` scaffold (`docker-compose.yml` PG16, `Dockerfile`, `tsconfig.json`, `prisma/schema.prisma` 11+3 tables, migration, `seed.ts`), middlewares, SMS/Apple injectable services, `/health`, `/auth/*`, `/users/me`, `/exercises` (w/ ETag + `category`), `/templates`, `entitlement`. Real PG16 integration tests. | M1 | `DONE` (5/5 Gate PASS, real PG16 14 tables + 57 CHECKs + 150 seeded, 48 api tests / 137 total) |
| **M3** | Science Engine Parsers, Fixes & Pure Helpers | `packages/science-engine` (`resolveTier` bug fix, `swim`/`elliptical` cardio fatigue, Karvonen 5-zone HR binning, `detectCardioPRs`, `computeWeeklyMuscleVolume` w/ MEV/MAV/MRV & cardio equiv sets, `applyRadarBenchmarkRatio`, `dedup.ts`, `parsers/{fit-parser,gpx-parser,sha256}.ts`, Vitest fixtures & tests). | M1 | `DONE` (5/5 Gate PASS, 67 science-engine / 140 total tests, polyline Option C proven over 72M deltas) |
| **M4** | Sync, Recompute Engine, Insights, Body & Export API | `apps/api` (`POST /v1/sync/mutations` LWW+DeadLetter, `recompute-engine.ts`, `dedup.ts` + `POST /v1/cardio/check-duplicate` + undo-merge, `/v1/sessions` + healthkit-exported + save-as-template, 6 `/v1/insights/*`, `/v1/body-logs`, `/v1/export/archive` JSON+CSV, `/v1/analytics/events`). Real PG16 tests reproducing Golden A & B. | M2, M3 | `DONE` (5/5 Gate PASS, 73 api / 165 total tests, Golden A/B exact over real PG16) |
| **M5** | Mobile Data Layer, Auth & M1A/M1B Workflows | `apps/mobile` deps install, `expo-sqlite` DDL + Outbox 8-state queue + sync-engine, `api-client`, Zustand/TanStack Query, mockable adapters (HealthKit/Apple/Haptics/Notifications/Crypto), Auth + Onboarding screens, `train` Tab (search/filter/pinyin, custom exercises, templates, live strength logger, supersets, RPE/RIR dial, rest timer, summary), M1B cardio (manual, `.fit`/`.gpx` wired to M3, dedup toast+undo), History list/detail. | M1, M3, M4 | `DONE` (5/5 Gate PASS, 82 mobile / 247 total tests, 3,848 auth traces, 0 M5 E2E failures) |
| **M6** | Mobile M2–M6 Visuals, Poster Studio, Body & Dual Theme | `apps/mobile` 18-muscle front/back SVG heatmap (3-view + drawer), Traceability Drawer (`i`), dual-track load chart (`7d/28d/90d`) + ACWR + `INT_01`–`INT_05`, pending cardio card on `Today`, hexagon radar + 7-tier card + progressive unlock + targets, PR archive + exercise trend + MEV/MAV/MRV bars, Skia/ViewShot Poster Studio (4×3×3 + font gate + watermark + save/share adapters), body/nutrition panel + dual-axis chart, full Dark Tactical & Swiss Light audit, `profile` settings/export/deletion. | M4, M5 | `DONE` (5/5 Gate PASS, 121 mobile / 286 total tests, Skia 2.14.0 + ViewShot 6.1.1, all M6 E2E green) |
| **M7** | Compliance, Telemetry, Deploy Config & iOS Runbook | `apps/mobile/app.config.ts` (HealthKit entitlement, Apple plugin), `PrivacyInfo.xcprivacy`, 11-event telemetry wiring, `apps/api/deploy/` (prod Docker Compose + Caddy TLS + daily PG backup), `docs/runbooks/` (legal templates: privacy/terms/disclaimer, macOS/Xcode/TestFlight verification runbook), README/PRD stale status update. | M4, M6 | `DONE` (5/5 Gate PASS, 342/342 total tests, `t1/t2 [F-65]` PASS, `docker build` + Caddy 6/6 + 26/26 mutants killed) |
| **E2E** | E2E Testing Track (Opaque-Box, Parallel) | `TEST_INFRA.md`, `tests/e2e/` (Tiers 1–4 requirement-driven opaque-box suite runnable via `pnpm test:e2e`), publishes `TEST_READY.md`. | Starts after M1 contract lock (or immediately against `PROJECT.md`) | `DONE` (5/5 Gate PASS, `TEST_READY.md` published, 192 tests / 107 live green pre-M4) |
| **M8** | Final Milestone (E2E Tiers 1–4 Pass + Tier 5 Hardening + Push) | Phase 1: pass 100% E2E Tiers 1–4 sequentially. Phase 2: Tier 5 white-box Challenger adversarial hardening. Final clean `git status` check (no `.agents/`, `test` untouched), commit & push to `origin/main`. | M7, `TEST_READY.md` | `DONE` (557/557 PASS: 365/365 WS [39 files: shared-types 25/2, science-engine 76/8, api 80/13, mobile 184/16] + 192/192 live E2E [27 suites]; `auditor_final`, `auditor_release` & `auditor_jwt` CLEAN, `reviewer_final` & `reviewer_jwt` APPROVE; pushed to `origin/main`) |

```
M1 ──┬── M2 ───────────┐
     └── M3 ──┬────────┴── M4 ──┬── M5 ── M6 ── M7 ──┐
              └─────────────────┘                     ├── M8 (Final: E2E 1-4 + Tier 5 + Push)
E2E Testing Track (parallel, publishes TEST_READY.md) ┘
```

---

## 6. Interface Contracts

### 6.1 Cross-Cutting REST API Envelope (`/v1`)
- Auth: `Authorization: Bearer <accessToken>` (15-min HS256 JWT; claims `{ sub: userId, tier, iat, exp }`).
- Correlation: `X-Request-Id` (echoed if valid UUID/token, otherwise generated UUID v4).
- Error format:
  ```json
  { "error": { "code": "STRING_CODE", "message": "Human readable message", "details": {}, "requestId": "..." } }
  ```
- Cursor pagination (`GET /v1/sessions`):
  ```json
  { "items": [...], "nextCursor": "opaque-string-or-null", "hasMore": false }
  ```

### 6.2 All REST Endpoints
- Health: `GET /health`, `GET /v1/health`
- Auth: `POST /v1/auth/sms/send`, `POST /v1/auth/sms/verify`, `POST /v1/auth/apple`, `POST /v1/auth/refresh`, `POST /v1/auth/logout`
- Users: `GET /v1/users/me`, `PATCH /v1/users/me`, `DELETE /v1/users/me`
- Exercises: `GET /v1/exercises?q=&muscle=&equipment=&category=` (ETag / `If-None-Match` → `304`), `POST /v1/exercises`, `PATCH /v1/exercises/:id`
- Templates: `GET /v1/templates`, `POST /v1/templates`, `PATCH /v1/templates/:id`, `DELETE /v1/templates/:id`, `POST /v1/templates/from-session/:sessionId`
- Sync: `POST /v1/sync/mutations` (always `200` for authenticated valid-envelope array; per-item `accepted | conflict | rejected`)
- Sessions: `GET /v1/sessions?cursor=&limit=&type=`, `GET /v1/sessions/:id`, `POST /v1/sessions/:id/healthkit-exported`, `POST /v1/sessions/:id/undo-merge`
- Cardio: `POST /v1/cardio/check-duplicate`
- Insights: `GET /v1/insights/today?view=combined|strength_only|cardio_only`, `GET /v1/insights/load-series?range=7d|28d|90d`, `GET /v1/insights/muscle-volume?week=current|YYYY-Www|YYYY-MM-DD`, `GET /v1/insights/hexagon`, `GET /v1/insights/exercises/:id/trend?range=1M|3M|6M|1Y|ALL|90d`, `GET /v1/insights/prs`
- Body: `GET /v1/body-logs?range=30d|90d|1y|all`, `PUT /v1/body-logs/:localDate`
- Export: `GET /v1/export/archive?format=json|csv`
- Analytics: `POST /v1/analytics/events` (accepts single or batch of the 11 whitelisted event names, rejects HealthKit/PII leakage)

### 6.3 Database Tables (11 Domain + 3 Ops)
1. `users` (`phone_hash`, `phone_encrypted`, `phone_masked`, `apple_sub`, physiology cols, `healthkit_write_enabled`, `theme_mode`, `watermark_default`, `membership_tier`, timestamps, `deleted_at`)
2. `exercises` (`id`, `slug`, `owner_user_id`, bilingual names, `aliases`, `category`, `equipment`, `mechanics`, `is_unilateral`, `weight_mode`, `bodyweight_factor`, `primary_muscles`, `secondary_muscles`, `radar_axis`, `radar_benchmark_ratio`, `default_rest_sec`, `is_archived`, `created_at`, `updated_at`)
3. `workout_templates`
4. `workout_template_exercises`
5. `workout_sessions` (+ `template_id`, `is_offline_created`, `merged_into_session_id`, `created_at`, `updated_at`, partial unique `(user_id, source, external_id)` where `external_id IS NOT NULL AND deleted_at IS NULL`, unique `(user_id, client_id)`)
6. `strength_sets` (unique `(session_id, client_id)`)
7. `cardio_metrics` (1:1 PK `session_id`)
8. `daily_load_snapshots` (PK `(user_id, local_date)`)
9. `personal_records` (`record_type` 7-enum, `exercise_key` non-null string for idempotent unique index `(user_id, session_id, record_type, exercise_key)`)
10. `body_nutrition_logs` (unique `(user_id, local_date)`, + `client_updated_at`, `deleted_at`)
11. `entitlements_ledger` (`external_tx_id` unique)
12. `auth_refresh_tokens` (`id`, `user_id`, `token_hash` unique, `family_id`, `expires_at`, `revoked_at`, `created_at`)
13. `sms_otp_codes` (`id`, `phone_hash`, `code_hash`, `attempts`, `request_ip`, `expires_at`, `consumed_at`, `created_at`)
14. `analytics_events` (`id`, `user_id` nullable, `event_name`, `properties_json`, `occurred_at`, `created_at`)

### 6.4 Adapter Interfaces (Mobile, Mockable for Linux VM)
- `HealthKitAdapter`: `isAvailable()`, `requestPermissions()`, `queryIncrementalChanges(anchors)`, `exportStrengthWorkout(session)`
- `AppleAuthAdapter`: `isAvailable()`, `signIn()`
- `HapticsAdapter`: `impactLight()`, `timerComplete()`, `prSuccess()`, `selection()`
- `NotificationAdapter`: `requestPermissions()`, `scheduleRestTimer(seconds, title, body)`, `cancelRestTimer()`
- `PosterRendererAdapter`: `renderCard(spec)` → `{ base64Png?, tmpFileUri?, widthPx, heightPx, hasAlpha }`, `saveToPhotos(uri)`, `shareFile(uri)`, `cleanupTempFiles()`
- `CryptoAdapter`: `randomUuid()`, `sha256Hex(bytes)`
- `NetworkStatusAdapter`: `isOnline()`, `subscribe(cb)`
