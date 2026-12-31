# ForgeStride（铁步）V1.0 — E2E Testing Infrastructure (`TEST_INFRA.md`)

> **Track**: E2E Testing Track (Opaque-Box, Requirement-Driven, Progressive Testability)  
> **Status**: **M8 Live Verification Complete — `192/192` E2E PASS** (real `@forgestride/api` + PostgreSQL 16; `365/365` workspace unit/integration tests PASS post-JWT-canonical fix).  
> **Authoritative Specs**: `.agents/teamwork/ORIGINAL_REQUEST.md`, `PROJECT.md`, `docs/PRD.md`, `docs/SCIENCE_ALGORITHMS.md`, `docs/ARCHITECTURE_AND_SCHEMA.md`, `docs/ROADMAP_V1.md`.  
> **Scope Boundary**: Tests target **public entry points only** (HTTP REST `/v1/*` + `/health`, `@forgestride/shared-types`, `@forgestride/shared-types/exercises.seed.json`, `@forgestride/science-engine`, `pnpm --filter @forgestride/mobile exec expo config --type public --json`, and real files on disk). Zero private/internal module imports, zero local facade mocks, zero `.skip` / `.todo` / tautologies.

---

## 1. Progressive-Testability Status Note

At M8 Phase 1 verification, **M1–M7 have all landed** in the working tree and **all `192/192` E2E tests (`27/27` suites, `0` failed, `0` skipped, `0` todo) PASS** against a live ephemeral `@forgestride/api` HTTP server backed by PostgreSQL 16 (`exercises=150`, `_prisma_migrations=1`). Every HTTP API test in `tests/e2e/` validates responses directly against the exported M1 Zod schemas from `@forgestride/shared-types`.

Cross-track adjudications resolved during M8 Phase 1:
- **`[F-32]` GPX elevation deadband (Option 2 ratified)**: `DEFAULT_ELEVATION_DEADBAND_M = 3.0` is preserved intact in `@forgestride/science-engine`; `t1-cardio-parsers-dedup.test.ts` asserts both default hysteresis (`18.9m`) and explicit `{ elevationDeadbandM: 0 }` (`20.0m`).
- **`[F-08]` Light-mode WCAG 2.1 `>= 4.5:1`**: `LIGHT_TOKENS.semanticCardio` updated to `#03629A` (`semanticCardioText` retained), `packages/science-engine/src/muscles.ts` `getHeatmapBand` colors aligned (`colorLight`: `#03629A` / `#3C6200` / `#8A4B00` / `#B91C1C`, `colorDark`: `#FF6B6D`), `docs/PRD.md §4.1` synced, and `apps/mobile/src/__tests__/theme-wcag.test.ts` tightened to `>= 4.5:1`.
- **`[F-01]` Apple mock token prefix**: `t1-auth-profile-entitlements.test.ts:47` default changed from `mock-apple-` to `mock-apple:` matching `apps/api/src/services/apple-auth.ts:76`.
- **`[F-63]` Export archive JSON key**: `t1-mobile-poster-body-compliance.test.ts` and `t4-progression-body-gdpr.test.ts` assert the canonical `bodyNutritionLogs` key returned by `export-service.ts:188`.
- **`[F-13]` Primary-muscle filter**: `t1-exercises-templates.test.ts` `muscle=lats` expectation updated from `barbell_row` (primary `mid_back`, secondary `lats`) to `pull_up` (primary `lats`); read-only `GET /v1/exercises` queries share a scoped `beforeAll` session.
- **`[F-29]` HealthKit writeback opt-in & idempotency**: `apps/api/src/routes/sessions.ts` now enforces session ownership (`404` first), `user.healthkitWriteEnabled` (`403 HEALTHKIT_WRITE_DISABLED`), and `COALESCE("healthkit_exported_at", ...)` idempotency when `exportedAt` is omitted.

Production auth rate limits in `apps/api/src/routes/auth.ts` (`smsSendBurstMax=10`, `smsSendHourlyMax=20`, `OTP_HOURLY_IP_CAP=20`) remain intact; live E2E runs inject raised IP limits / per-request synthetic RFC 2544 IPs strictly inside the ephemeral `$TMP` harness while keeping all per-phone cooldowns, 5-fail OTP lockout, refresh replay revocation, and JWT checks active.

---

## 2. Standalone Runner Commands

Because `.npmrc` sets `node-linker=hoisted` yet the active `node_modules/.modules.yaml` uses `nodeLinker: "isolated"`, `tests/e2e/` carries its own standalone `vitest.config.ts`, `tsconfig.json` (relative paths, no `baseUrl`, no root `@types/node`), and minimal `globals.d.ts` — wired via `typecheck:e2e` (`package.json:7`) and `test:e2e` (`package.json:9`) with **zero edits** to `pnpm-workspace.yaml` or any workspace package.

```bash
# 1. Strict TypeScript check (MUST exit 0 with 0 errors)
pnpm exec tsc --noEmit -p tests/e2e/tsconfig.json

# 2. Run full E2E suite (Tiers 1–4)
pnpm exec vitest run --config tests/e2e/vitest.config.ts

# 3. Run against a live API server (M2/M4/M8)
API_BASE_URL=http://127.0.0.1:3000 E2E_MOCK_OTP=123456 \
  pnpm exec vitest run --config tests/e2e/vitest.config.ts

# 4. Run a single tier or file
pnpm exec vitest run --config tests/e2e/vitest.config.ts tier2/t2-science-boundaries.test.ts

# 5. Expo public config check (standalone CLI)
pnpm --filter @forgestride/mobile exec expo config --type public --json
```

Environment variables:
| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `API_BASE_URL` | `http://127.0.0.1:3000` | Base URL for HTTP REST `/health` and `/v1/*` calls |
| `E2E_MOCK_OTP` | `123456` | Dev/test OTP used when `ALLOW_AUTH_MOCKS=true` (non-prod) |
| `E2E_MOCK_APPLE_TOKEN` | generated UUID | Optional mock Apple identity token for `POST /v1/auth/apple` |

---

## 3. Directory Layout

```text
tests/e2e/
├── vitest.config.ts                               # Standalone Vitest 5 config (regex-anchored public aliases, fileParallelism: false)
├── tsconfig.json                                  # Standalone TS 6 config (extends ../../tsconfig.base.json, relative paths)
├── globals.d.ts                                   # Minimal strict declarations for process + narrow node:{fs,path,crypto,child_process,url} (incl. sep, fileURLToPath)
├── helpers/
│   ├── api-client.ts                              # Dynamic trimmed API_BASE_URL HTTP REST client (+json parse, assertRequestId, assertSchema, expectErrorEnvelope)
│   ├── auth.ts                                    # SMS OTP ({ phone }), Apple mock login, run-unique CN phone, UTF-8 safe HS256 JWT check (canonical 43rd base64url char, integer iat/exp), refresh/logout/delete
│   ├── mobile-ast-checks.ts                       # Pure TS-AST checks for F-09 (>=44pt top-level touch targets, conditionals/spreads/shorthand/computed/numeric vars/block locals) & F-24 (outbox enum/referenced statuses, outer *1000, let/class/shadowing/anti-spoof backoff)
│   ├── public-exports.ts                          # Dynamic public-barrel loader for M3 exports
│   ├── repo-paths.ts                              # REPO_ROOT via fileURLToPath, TS-AST stripCodeComments/stripCommentsAndStringLiterals, strict XML plist parser (rejects nested/CDATA/self-closing <key>, non-ws <plist> text, duplicate API keys, illegal XML 1.0 numeric refs), cached expo config
│   ├── wcag.ts                                    # WCAG 2.1 luminance (#RGB/#RRGGBB), validated alpha compositing, pure TS-AST top-level tokens.ts parser (zero regex fallback)
│   └── test-data.ts                               # Golden A/B inputs, formatDateInTimeZone, constants (18 muscles, 10 sports, 7 PRs, 11 features, 11 analytics, 39 PII keys)
├── fixtures/
│   ├── fit-builder.ts                             # Zero-dep Garmin FIT v2.0 binary generator (CRC-16/ARC, strict uint32/uint16/uint8 bounds incl. numLaps 1..65535 & max date 2126-02-06T06:28:15.000Z + corrupt variants)
│   ├── gpx-builder.ts                             # Zero-dep GPX 1.1 XML generator (TrackPointExtension v1/v2, bare hr, minimal, empty, malformed)
│   └── gps-tracks.ts                              # Synthetic Shanghai 10km tempo, 5km easy, collinear (<8m), L-shape (>8m), dense 3600-pt zig-zag
├── tier1/
│   ├── t1-auth-profile-entitlements.test.ts       # F-01..F-06, F-62, F-64
│   ├── t1-exercises-templates.test.ts             # F-11..F-16
│   ├── t1-strength-sync-sessions.test.ts          # F-17..F-27, F-29, F-61
│   ├── t1-cardio-parsers-dedup.test.ts            # F-28, F-30..F-35
│   ├── t1-science-insights.test.ts                # F-36..F-54
│   └── t1-mobile-poster-body-compliance.test.ts   # F-07..F-10, F-55..F-60, F-63, F-65, F-66
├── tier2/
│   ├── t2-science-boundaries.test.ts              # All numerical, tier-gap, HRR/Karvonen, load cap, EWMA, INT_01-05, ±0.5% milestone & ratio boundaries
│   ├── t2-parsers-seed-boundaries.test.ts         # Seed Zod rejections, FIT CRC-16/ARC vectors, corrupt FIT/GPX, SHA-256 NIST vectors, DP <4KB, dedup edges
│   └── t2-api-security-mobile-boundaries.test.ts  # 401/403/429, OTP lockout, refresh replay, mass assignment, PII rejection, WCAG 2.1, >=44pt, Outbox, Poster, Expo
├── tier3/
│   └── t3-cross-feature-matrix.test.ts            # 8 cross-feature pairwise integration checks
└── tier4/
    ├── t4-golden-athletes.test.ts                 # Scenarios 1–3 (Golden A, Golden B, HYROX prep)
    ├── t4-offline-and-dedup.test.ts               # Scenarios 4–5 (Offline 6-exercise sync, FIT+HealthKit dedup & undo)
    └── t4-progression-body-gdpr.test.ts           # Scenarios 6–8 (90d progression+sticker, cut cycle+AU, GDPR export+deletion)
```

---

## 4. Complete 66-Feature Mapping Matrix (`F-01` – `F-66`)

| ID | Feature | Primary Test File(s) | Test Title / Coverage Scope |
| :- | :--- | :--- | :--- |
| F-01 | Sign in with Apple (`POST /v1/auth/apple`) | `tier1/t1-auth-profile-entitlements.test.ts`<br>`tier2/t2-api-security-mobile-boundaries.test.ts` | `[F-01] Sign in with Apple creates new founding_free user...`; `[F-01..F-04] Unauthenticated protected endpoints return 401...` |
| F-02 | SMS OTP send + rate limit | `tier1/t1-auth-profile-entitlements.test.ts`<br>`tier2/t2-api-security-mobile-boundaries.test.ts` | `[F-02] SMS OTP send accepts valid CN E.164 phone...`; `[F-02][F-03] SMS OTP enforces 60s send cooldown (429)...` |
| F-03 | SMS OTP verify/signup + masked phone | `tier1/t1-auth-profile-entitlements.test.ts`<br>`tier2/t2-api-security-mobile-boundaries.test.ts` | `[F-03] SMS OTP verify creates masked phone user...`; 5-fail lockout & OTP reuse rejection |
| F-04 | 30-day Refresh Token rotation & logout | `tier1/t1-auth-profile-entitlements.test.ts`<br>`tier2/t2-api-security-mobile-boundaries.test.ts` | `[F-04] Refresh token rotates...`; `[F-04] Refresh token replay after rotation returns 401...` |
| F-05 | Onboarding physiology wizard + disclaimer | `tier1/t1-auth-profile-entitlements.test.ts` | `[F-05] Onboarding physiology schema validates realistic profiles and PATCH /v1/users/me...` |
| F-06 | Onboarding HealthKit auth prompt with skip | `tier1/t1-auth-profile-entitlements.test.ts` | `[F-06] Onboarding HealthKit adapter exists with isAvailable...` |
| F-07 | 4-Tab bottom nav shell | `tier1/t1-mobile-poster-body-compliance.test.ts` | `[F-07] 4-Tab bottom nav shell exists with exact Chinese labels...` |
| F-08 | Dark Tactical & Swiss Light tokens + WCAG | `tier1/t1-mobile-poster-body-compliance.test.ts`<br>`tier2/t2-api-security-mobile-boundaries.test.ts`<br>`tier3/t3-cross-feature-matrix.test.ts` | `[F-08] Dark Tactical and Swiss Light design tokens match PRD §4.1`; `[F-08] WCAG 2.1 contrast ratio >= 4.5:1...`; Pair 7 |
| F-09 | `tabular-nums`, haptics, `≥44×44pt` targets | `tier1/t1-mobile-poster-body-compliance.test.ts`<br>`tier2/t2-api-security-mobile-boundaries.test.ts` | `[F-09] tabularNumsStyle is defined and HapticsAdapter exposes 4 tactile methods`; `[F-09] Touch targets across all 4 mobile tabs enforce minimum >= 44pt height` |
| F-10 | Two-layer scientific traceability drawer | `tier1/t1-mobile-poster-body-compliance.test.ts` | `[F-10] Two-layer TraceabilityDrawer component exists...` |
| F-11 | ~150 bilingual seed library + Zod validation | `tier1/t1-exercises-templates.test.ts`<br>`tier2/t2-parsers-seed-boundaries.test.ts` | `[F-11] exercises.seed.json validates...`; `[F-11] Seed library is expanded...`; `[F-11] Known W1 seed defects are fixed...`; 9 invalid-def + duplicate-id tests |
| F-12 | Exercise search (ZH/EN/aliases/pinyin) + ETag | `tier1/t1-exercises-templates.test.ts` | `[F-12] GET /v1/exercises?q=$query matches $expectedId and supports ETag / 304` (`it.each` × 5) |
| F-13 | Exercise filter (muscle, 8 eq, 5 cat) | `tier1/t1-exercises-templates.test.ts` | `[F-13] GET /v1/exercises supports filtering ($label)` (`it.each` × 13) |
| F-14 | Custom exercise create/edit/archive | `tier1/t1-exercises-templates.test.ts`<br>`tier2/t2-api-security-mobile-boundaries.test.ts` | `[F-14] Custom exercise create, edit, and archive lifecycle...`; `[F-14] Built-in system exercises are immutable (PATCH returns 403)` |
| F-15 | Workout template CRUD | `tier1/t1-exercises-templates.test.ts` | `[F-15] Workout template CRUD accepts built-in slug IDs, preserves UUID superset groups, and deletes cleanly` |
| F-16 | One-tap save session as template | `tier1/t1-exercises-templates.test.ts` | `[F-16] One-tap save historical strength session as template...` |
| F-17 | Quick-start & template live strength logger | `tier1/t1-strength-sync-sessions.test.ts` | `[F-17][F-18] Mobile active-workout store, draft persistence, and live logger screens exist` |
| F-18 | One-tap set completion + prefill | `tier1/t1-strength-sync-sessions.test.ts` | `[F-17][F-18] Mobile active-workout store, draft persistence, and live logger screens exist` |
| F-19 | Set types (`warmup`/`working`/`dropset`/`failure`) | `tier1/t1-strength-sync-sessions.test.ts`<br>`tier2/t2-science-boundaries.test.ts` | `[F-19] Set type $setType default RPE...` (`it.each` × 4); `[F-19] computeEpleyE1RM...` (`it.each` × 6) |
| F-20 | Superset grouping (`superset_group_id`) | `tier1/t1-strength-sync-sessions.test.ts` | `[F-20] Superset group ID persists through POST /v1/sync/mutations and GET /v1/sessions/:id` |
| F-21 | Weight modes (5) & unilateral label | `tier1/t1-strength-sync-sessions.test.ts`<br>`tier2/t2-science-boundaries.test.ts` | `[F-21] Weight mode $mode computes exact effective weight & volume` (`it.each` × 5); assisted clamp & 50-set saturation |
| F-22 | RPE (`6–10` / API `1–10`) & RIR dial | `tier1/t1-strength-sync-sessions.test.ts`<br>`tier2/t2-science-boundaries.test.ts` | `[F-22] RPE=$rpe maps to linear-interpolated multiplier...` (`it.each` × 7); `[F-22] computeRpeMultiplier...` (`it.each` × 8) |
| F-23 | Auto rest timer + bg notification adapter | `tier1/t1-strength-sync-sessions.test.ts` | `[F-23] Mobile notification adapter & rest timer module exist with schedule/cancel API` |
| F-24 | Offline `expo-sqlite` draft + Outbox queue | `tier1/t1-strength-sync-sessions.test.ts`<br>`tier2/t2-api-security-mobile-boundaries.test.ts` | `[F-24] Mobile expo-sqlite DDL defines the 4 required tables...`; `[F-24] Outbox queue source implements 2->4->8->16->32->60s...` |
| F-25 | Batch idempotent sync w/ LWW & DeadLetter | `tier1/t1-strength-sync-sessions.test.ts`<br>`tier2/t2-api-security-mobile-boundaries.test.ts` | `[F-25] POST /v1/sync/mutations validates all 4 SyncMutation kinds...`; DeadLetter & LWW conflict test |
| F-26 | Partial server recompute engine | `tier1/t1-strength-sync-sessions.test.ts`<br>`tier3/t3-cross-feature-matrix.test.ts` | `[F-26] Server recompute engine produces Golden A L_str=88.12 AU...`; Pair 1 |
| F-27 | Optimistic post-workout summary & PR badges | `tier1/t1-strength-sync-sessions.test.ts` | `[F-27] Optimistic local post-workout summary computes fatigue, e1RM, load, and strength PRs...` |
| F-28 | HealthKit incremental read adapter (5m throttle) | `tier1/t1-cardio-parsers-dedup.test.ts` | `[F-28] HealthKit adapter contract includes 5-minute foreground throttle...` |
| F-29 | HealthKit opt-in strength writeback | `tier1/t1-strength-sync-sessions.test.ts` | `[F-29] POST /v1/sessions/:id/healthkit-exported marks strength session exported idempotently` |
| F-30 | `Today` pending-sync cardio card | `tier1/t1-cardio-parsers-dedup.test.ts` | `[F-30] Today screen renders pending-sync cardio notification card...` |
| F-31 | Pure-TS `.fit` binary parser | `tier1/t1-cardio-parsers-dedup.test.ts`<br>`tier2/t2-parsers-seed-boundaries.test.ts` | `[F-31] Pure-TS .fit parser decodes synthetic Garmin FIT v2.0...`; CRC-16/ARC vectors, swim/cycle/row, 5 corrupt variants |
| F-32 | Pure-TS `.gpx` XML parser | `tier1/t1-cardio-parsers-dedup.test.ts`<br>`tier2/t2-parsers-seed-boundaries.test.ts` | `[F-32] Pure-TS .gpx parser decodes synthetic GPX 1.1...`; v2/minimal/empty/malformed/invalid coords |
| F-33 | Pure-TS SHA-256 + DP Polyline `<4KB` | `tier1/t1-cardio-parsers-dedup.test.ts`<br>`tier2/t2-parsers-seed-boundaries.test.ts` | `[F-33] Pure-TS sha256Hex...`; NIST FIPS 180-4 vectors; collinear, L-shape, dense 3600-pt `<4KB` |
| F-34 | Manual cardio backfill (10 subtypes) | `tier1/t1-cardio-parsers-dedup.test.ts` | `[F-34] SPORT_SUBTYPES includes all 10 subtypes...`; `[F-34] Manual cardio backfill syncs swim, elliptical, and other...` |
| F-35 | Cross-source cardio dedup + undo-merge | `tier1/t1-cardio-parsers-dedup.test.ts`<br>`tier2/t2-parsers-seed-boundaries.test.ts`<br>`tier3/t3-cross-feature-matrix.test.ts` | `[F-35] Cross-source cardio dedup check-duplicate...`; `300s/301s`, `5.0%/5.01%`, zero-duration guard, tie-breaks, soft-delete re-import; Pair 2 |
| F-36 | Front & back SVG 18-muscle heatmap | `tier1/t1-science-insights.test.ts` | `[F-36] MUSCLE_METADATA covers all 18 anatomical muscles... and mobile SVG binds them` |
| F-37 | Heatmap 3-view switcher | `tier1/t1-science-insights.test.ts` | `[F-37] GET /v1/insights/today supports combined, strength_only, and cardio_only...` |
| F-38 | Strength saturation & cardio allocation (+swim/elliptical) | `tier1/t1-science-insights.test.ts`<br>`tier2/t2-science-boundaries.test.ts` | `[F-38] Cardio muscle fatigue allocation...` (`it.each` × 7); HRR cutoffs, missing-distance defaults, Karvonen 5-zone binning |
| F-39 | 14d exp decay, 4-band colors, `hoursToReady90` | `tier1/t1-science-insights.test.ts` | `[F-39] 14d exponential decay recovery, 4-band colors, and hoursToReady90` |
| F-40 | Muscle detail bottom drawer (top 3) | `tier1/t1-science-insights.test.ts` | `[F-40][F-53] computeWeeklyMuscleVolume returns MEV/MAV/MRV... and top 3 contributors` |
| F-41 | Strength AU (cap 200) & 4-tier cardio AU (cap 250) | `tier1/t1-science-insights.test.ts`<br>`tier2/t2-science-boundaries.test.ts` | `[F-41] Strength load AU and 4-tier cardio load chain...`; Banister anchors, Edwards cap 250, rTSS-lite `[0.5, 1.3]`, sRPE cap 250, `L_str` cap 200 |
| F-42 | Dual-track load series (`7d/28d/90d`) | `tier1/t1-science-insights.test.ts` | `[F-42] GET /v1/insights/load-series?range=%s...` (`it.each` × 3) |
| F-43 | EWMA ACWR + `<14d` calibrating guard | `tier1/t1-science-insights.test.ts`<br>`tier2/t2-science-boundaries.test.ts` | `[F-43] EWMA ACWR calibrating guard...`; day 13 vs 14, CTL floor 25, exact cutoffs |
| F-44 | 5 interference rules (`INT_01`–`INT_05`) | `tier1/t1-science-insights.test.ts`<br>`tier2/t2-science-boundaries.test.ts` | `[F-44][F-45] evaluateInterferenceRules emits all 5 rules...`; inclusive/exclusive edge thresholds |
| F-45 | Same-day double training tip | `tier1/t1-science-insights.test.ts` | `[F-44][F-45] evaluateInterferenceRules emits all 5 rules...` (`INT_05_SAME_DAY_DOUBLE` `6h` spacing) |
| F-46 | Daniels/Gilbert VDOT (`≥3km`) | `tier1/t1-science-insights.test.ts`<br>`tier2/t2-science-boundaries.test.ts` | `[F-46] Daniels/Gilbert VDOT...`; `[F-46][F-51] VDOT 3km floor...` (`2999` vs `3000`) |
| F-47 | 6-axis hexagon radar + `applyRadarBenchmarkRatio` | `tier1/t1-science-insights.test.ts`<br>`tier2/t2-science-boundaries.test.ts` | `[F-47][F-48][F-49] Hexagon radar...`; `[F-47][F-48] Balance modifier edges... and applyRadarBenchmarkRatio` |
| F-48 | Balance modifier + 7 tiers + `resolveTier` fix | `tier1/t1-science-insights.test.ts`<br>`tier2/t2-science-boundaries.test.ts` | `[F-48] resolveTier($score) === $expected` (`it.each` × 16 incl. all 6 `.99995` gaps!) |
| F-49 | Radar progressive unlock UX | `tier1/t1-science-insights.test.ts`<br>`tier2/t2-science-boundaries.test.ts` | `[F-47][F-48][F-49]` provisional & strength-only; 0-axis null check |
| F-50 | Radar diagnosis + promotion targets | `tier1/t1-science-insights.test.ts` | `[F-50] GET /v1/insights/hexagon returns diagnosis and 2-3 promotion targets` |
| F-51 | 4-class PR detection (`±0.5%` & `EF`) | `tier1/t1-science-insights.test.ts`<br>`tier2/t2-science-boundaries.test.ts` | `[F-51] detectCardioPRs...`; `[F-46][F-51]` IEEE-754-safe `5k`/`10k`/`half` bounds & EF edges |
| F-52 | Single-exercise trend (`slug` & UUID) | `tier1/t1-science-insights.test.ts`<br>`tier3/t3-cross-feature-matrix.test.ts` | `[F-52][F-54] Single-exercise trend...`; Pair 5 |
| F-53 | Weekly MEV/MAV/MRV + cardio equiv sets | `tier1/t1-science-insights.test.ts` | `[F-40][F-53] computeWeeklyMuscleVolume...`; `GET /v1/insights/muscle-volume?week=current` |
| F-54 | PR archive endpoint (`GET /v1/insights/prs`) | `tier1/t1-science-insights.test.ts` | `[F-52][F-54] Single-exercise trend... and PR archive endpoints` |
| F-55 | Poster Studio: 4 content types | `tier1/t1-mobile-poster-body-compliance.test.ts` | `[F-55][F-56][F-57][F-58] Poster Studio screen & renderer...` |
| F-56 | Poster Studio: 3 skins (incl. true alpha PNG) | `tier1/t1-mobile-poster-body-compliance.test.ts`<br>`tier4/t4-progression-body-gdpr.test.ts` | `[F-55][F-56][F-57][F-58]`; Scenario 6 |
| F-57 | Poster Studio: 3 locked ratios + cleanup | `tier1/t1-mobile-poster-body-compliance.test.ts`<br>`tier2/t2-api-security-mobile-boundaries.test.ts` | `[F-55]..[F-58]`; `[F-57][F-58] Poster renderer locks exact pixel sizes...` |
| F-58 | Poster Studio: font gate, watermark, save/share | `tier1/t1-mobile-poster-body-compliance.test.ts`<br>`tier2/t2-api-security-mobile-boundaries.test.ts` | `[F-55]..[F-58]`; `[F-57][F-58] Poster renderer locks exact pixel sizes...` |
| F-59 | Body & nutrition logs (`PUT/GET /v1/body-logs`) | `tier1/t1-mobile-poster-body-compliance.test.ts`<br>`tier4/t4-progression-body-gdpr.test.ts` | `[F-59] Body & nutrition log schema and PUT/GET /v1/body-logs...`; Scenario 7 |
| F-60 | Dual-axis body/nutrition vs load AU chart | `tier1/t1-mobile-poster-body-compliance.test.ts` | `[F-60] Dual-axis body/nutrition vs weekly load AU insights screen exists` |
| F-61 | History cursor pagination & detail | `tier1/t1-strength-sync-sessions.test.ts` | `[F-61] GET /v1/sessions supports cursor pagination (limit/type)...` |
| F-62 | Profile CRUD, 11 `FEATURE_KEYS`, `FREE_TIER_LIMITS` | `tier1/t1-auth-profile-entitlements.test.ts`<br>`tier2/t2-api-security-mobile-boundaries.test.ts`<br>`tier3/t3-cross-feature-matrix.test.ts` | `[F-62] FEATURE_KEYS...`; `[F-62] GET/PATCH /v1/users/me...`; mass-assignment guard; Pair 6 |
| F-63 | Raw data export (`json` & `csv`) | `tier1/t1-mobile-poster-body-compliance.test.ts`<br>`tier4/t4-progression-body-gdpr.test.ts` | `[F-63] GET /v1/export/archive supports both json and csv...`; Scenario 8 |
| F-64 | Account deletion (`DELETE /v1/users/me`) | `tier1/t1-auth-profile-entitlements.test.ts`<br>`tier3/t3-cross-feature-matrix.test.ts`<br>`tier4/t4-progression-body-gdpr.test.ts` | `[F-64] DELETE /v1/users/me...`; Pair 8; Scenario 8 |
| F-65 | Compliance artifacts (`PrivacyInfo.xcprivacy`, plist, deploy, runbooks) | `tier1/t1-mobile-poster-body-compliance.test.ts`<br>`tier2/t2-api-security-mobile-boundaries.test.ts` | `[F-65] Compliance artifacts exist...`; `[F-65] Expo public config includes HealthKit & Sign-in with Apple...` |
| F-66 | 11-event analytics + PII/HealthKit rejection | `tier1/t1-mobile-poster-body-compliance.test.ts`<br>`tier2/t2-api-security-mobile-boundaries.test.ts` | `[F-66] POST /v1/analytics/events accepts all 11...`; `[F-66] POST /v1/analytics/events rejects unknown events, all 39 forbidden keys + 5 PII strings` |

---

## 5. Tier 4 Real-World Athlete Scenario Index

| # | File | Scenario |
| :-: | :--- | :--- |
| 1 | `tier4/t4-golden-athletes.test.ts` | Golden A — 75kg male hybrid athlete week (Wed legs → Thu 10km tempo → `INT_01` danger → Gold `62.93`) via pure engine + live API |
| 2 | `tier4/t4-golden-athletes.test.ts` | Golden B — 55kg female beginner cold-start week (day 6 `calibrating`, `acwrDisplay: null`, 0 warnings) |
| 3 | `tier4/t4-golden-athletes.test.ts` | HYROX station prep week (`farmers_carry`, `sled_push`, `wall_ball` + `hyrox` cardio subtype) |
| 4 | `tier4/t4-offline-and-dedup.test.ts` | Basement gym offline 6-exercise session (12 sets) force-kill & reconnect idempotent FIFO sync (0% loss) |
| 5 | `tier4/t4-offline-and-dedup.test.ts` | Garmin `.fit` + Apple Health duplicate 10km run → SHA-256 `externalId` → auto-merge → undo-merge |
| 6 | `tier4/t4-progression-body-gdpr.test.ts` | 90-day progression promoting Hexagon tier (Gold → Platinum+) + transparent PNG sticker spec |
| 7 | `tier4/t4-progression-body-gdpr.test.ts` | Body/nutrition 7-day cut cycle correlated with weekly hybrid load AU |
| 8 | `tier4/t4-progression-body-gdpr.test.ts` | Full GDPR / App Store portability export (JSON + CSV, zero raw phone leak) + permanent account deletion |

---

## 6. Coverage Thresholds & Quality Rules

- **Feature coverage**: 100% (`66/66` features `F-01`–`F-66`).
- **Equivalence-class breadth**: Parameterized `it.each` tables covering set types, 5 weight modes, RPE anchors, HRR cutoffs, cardio subtypes, tier cutoffs, exercise search/filter, and schema rejections.
- **Pairwise combinations (Tier 3)**: 8 genuine multi-feature interactions.
- **End-to-end journeys (Tier 4)**: 8 real-world athlete scenarios.
- **Zero cheating**: Zero `expect(true).toBe(true)`, zero empty test bodies, zero `.skip` / `.todo` / `.only`, zero swallowed `catch` blocks turning failures into passes, zero fake in-test Outbox/Dedup/API/PosterRenderer re-implementations.
- **Type safety**: `pnpm exec tsc --noEmit -p tests/e2e/tsconfig.json` strictly exits `0` with `strict: true` and `noUncheckedIndexedAccess: true`.

---

## 7. Spec-vs-Code Discrepancies & Contract Ambiguities Register (All 19)

| # | Area | Discrepancy / Ambiguity | Authoritative Location / Resolution |
| :-: | :--- | :--- | :--- |
| 1 | **WCAG 2.1 contrast (`F-08`)** | Originally `DARK_TOKENS.textMuted` (`#636A78`), `LIGHT_TOKENS.{textSecondary,textMuted,brandAccent,semanticCardio,semanticCaution,semanticDanger}`, and `getHeatmapBand()` colors failed `>= 4.5:1` on dark/light surfaces and `0x22` badges. | **RESOLVED (M6/M8)**: `tokens.ts`, `muscles.ts`, `PRD.md §4.1`, `t1-mobile-poster-body-compliance.test.ts:87`, and `theme-wcag.test.ts` all aligned to `>= 4.5:1` (`LIGHT_TOKENS.semanticCardio=#03629A`, `dark semanticDanger=#FF6B6D`, etc.). |
| 2 | **Touch target `<44pt` (`F-09`)** | `infoBtn` previously used `minHeight: 36` (< `44×44pt`). | **RESOLVED (M5/M6)**: `t2 [F-09]` passes across all 4 mobile tabs. |
| 3 | **`resolveTier()` boundary bug (`F-48`)** | `maxScore` uses `.9999` with `<=`, causing gap values (`24.99995`, `39.99995`, `54.99995`, `69.99995`, `81.99995`, `91.99995`) to fall through to `apex`. | **RESOLVED (M3)**: Fixed by contiguous `<` bounds in `PROJECT.md §3 #1` (`radar.ts:215-224`). |
| 4 | **`exercises.seed.json` (`F-11`)** | 25/150 exercises in W1; `"gldd"` typo on `barbell_back_squat`; `leg_press.radarAxis` was `null`. | **RESOLVED (M1)**: 150 bilingual exercises, `"glsd"`, `leg_press.radarAxis === "lower_strength"`. |
| 5 | **`SPORT_SUBTYPES` (`F-34`, `F-38`)** | Only 8 subtypes in W1; missing `swim` and `elliptical`. | **RESOLVED (M1)**: All 10 subtypes live in `packages/shared-types/src/muscles.ts`. |
| 6 | **Dedup `dA/dB` ambiguity (`F-35`)** | `PROJECT.md §3 #12` abbreviates `|dA-dB|/max(dA,dB) <= 0.05` ambiguously; `PRD.md:142` & `ARCHITECTURE_AND_SCHEMA.md:312` explicitly specify **duration**, NOT distance (works for distance-less indoor cardio). Also PRD mentions pre-merge modal vs auto-merge toast + undo. | Resolved to **duration** (`durationSec`/`durationMin`) + auto-merge toast `"撤销合并/保留两条"` |
| 7 | **Analytics `source` enum (`F-66`)** | `PRD.md:286` writes `fit|gpx`, whereas `shared-types` & DB use `fit_file|gpx_file`. | `packages/shared-types/src/workouts.ts:58` (`fit_file|gpx_file`) |
| 8 | **Free poster skin limit (`F-56`, `F-62`)** | `PRD.md:272` states `暗黑/白瓷卡`; `PROJECT.md §3 #19` locks `posterSkins: ['cyber_dark']`. | `PROJECT.md §3 #19` (`['cyber_dark']`) |
| 9 | **Edwards TRIMP formula text (`F-41`)** | `SCIENCE_ALGORITHMS.md:282` and `cardio.ts:285` `formulaText` omit `/60`, while `cardio.ts:280` correctly divides seconds by `60`. | Code `/60 * 0.42` is authoritative (`PROJECT.md §3 #4`) |
| 10 | **Undocumented `cardio.ts` defaults** | `rpe=6.5` default, missing distance (`durationMin/6` run, `/12` hike), `hyrox`/`other` `90*γ`, HRR cutoffs `<0.70/<0.77/<0.89/>=0.89`. | Ratified in `PROJECT.md §3 #4` |
| 11 | **RPE input range (`F-22`)** | `ARCHITECTURE_AND_SCHEMA.md:209` says `6.0–10.0`; `shared-types` & `PROJECT.md §3 #7` accept `1.0–10.0` (UI dial `6.0–10.0`). | `packages/shared-types/src/workouts.ts:21` |
| 12 | **Arch doc schema/API drift** | Still cites `phone_e164` (now hash/encrypted/masked), 11 tables (now 11+3=14), `upsert_session` (now 4-kind union), omits `/auth/logout`, `/templates/from-session/:sessionId`, `/sessions/:id/healthkit-exported`, `/sessions/:id/undo-merge`, `/analytics/events`, `/health`, `category=`, `90d` trend alias, and abbreviates backoff `2→4→8→60s`. | `PROJECT.md §3, §6` |
| 13 | **`userInterfaceStyle` vs `ThemeProvider`** | `app.config.ts:81` sets `'automatic'`, whereas `ThemeProvider.tsx` defaults to `initialMode = 'dark'`, hydrates/persists `ui_theme_mode` in SQLite `sync_kv`, and syncs with `user.themeMode` (does not follow OS appearance scheme). | `apps/mobile/app.config.ts:81`, `apps/mobile/src/theme/ThemeProvider.tsx` |
| 14 | **Unused `turbo`** | `README.md:5` and `docs/PRD.md:4` now reflect M1–M7 completion (`today.tsx:39` and `train.tsx:25` are live React code); `turbo` remains unused in scripts due to shebang-less pnpm. | Informational |
| 15 | **`cardio_milestone` vs 7-enum (`F-51`)** | `SCIENCE_ALGORITHMS.md:169` says `cardio_ef / cardio_milestone`; locked enum is `e1rm`, `max_weight`, `session_volume`, `cardio_5k`, `cardio_10k`, `cardio_half`, `cardio_ef`. | `PROJECT.md §3 #11` |
| 16 | **Apple `PrivacyInfo.xcprivacy` keys (`F-65`)** | `ARCHITECTURE_AND_SCHEMA.md:376` lists non-existent `SQLite` key; real Apple Required Reason API categories are `NSPrivacyAccessedAPICategoryUserDefaults`, `NSPrivacyAccessedAPICategoryFileTimestamp`, plus standard RN/Expo `DiskSpace` and `SystemBootTime`. **RESOLVED (M7)**: `ios.entitlements` (`app.config.ts:87`), `ITSAppUsesNonExemptEncryption: false` (`app.config.ts:92`), `NSPhotoLibraryAddUsageDescription` (`app.config.ts:98`), and `apps/mobile/PrivacyInfo.xcprivacy` are all present and passing `[F-65]`. | Real Apple spec |
| 17 | **M1 internal drift: `supersetGroupId` (`F-15`, `F-20`)** | `packages/shared-types/src/workouts.ts:64` (`StrengthSetInputSchema.supersetGroupId`) allows `z.string().min(1).optional()`, whereas `packages/shared-types/src/api.ts:465,496,766` (`TemplateExerciseInputSchema`, `TemplateExerciseSchema`, `StrengthSetRecordSchema`) require `UuidSchema.nullable()`. E2E always sends RFC UUID v4 via `crypto.randomUUID()`. *(Note: Reviewers 1/2 cited `:30` on an earlier line reference; verified at `workouts.ts:64`.)* | Escalated to M1 owner; E2E uses UUIDs everywhere |
| 18 | **SMS returning-login vs 60s cooldown (`F-03`)** | `PROJECT.md §3 #15` enforces a 60s send cooldown per phone with no test bypass endpoint. `[F-03]` verifies `isNewUser: true`, exact masked last-4 digits, HS256 15m JWT, tampered-sig `401`, and immediate `429` cooldown; returning-user `isNewUser: false` is verified via Apple Sign-In in `[F-01]`. | `PROJECT.md §3 #15` |
| 19 | **M3 GPX elevation deadband (`F-32`)** | `packages/science-engine/src/parsers/cardio-parser-utils.ts:16` / `gpx-parser.ts:630-632` applies `DEFAULT_ELEVATION_DEADBAND_M = 3.0`. On `buildShanghai5kmEasyTrack(71)` (monotonic climb `10.0m → 30.0m`, `~0.2857m/step`, rounded to `0.1m`), `ElevationGainTracker(3.0)` fires at `i=11 (13.1m, +3.1)`, `i=22 (16.3m, +3.2)`, `i=33 (19.4m, +3.1)`, `i=44 (22.6m, +3.2)`, `i=55 (25.7m, +3.1)`, `i=66 (28.9m, +3.2)` → total **`18.9m`** (`1.1m` trailing climb `28.9m → 30.0m` stays below `3.0m` deadband and is never flushed). | **RESOLVED (M8 Option 2 ratified)**: `DEFAULT_ELEVATION_DEADBAND_M = 3.0` retained; `t1-cardio-parsers-dedup.test.ts` asserts BOTH default (`18.9m`) and explicit `{ elevationDeadbandM: 0 }` (`20.0m`). |

---

## 8. Manual iOS / TestFlight Verification Cases (Physical Hardware Only)

Because the CI/development environment is Linux (`no macOS / Xcode / iOS Simulator / physical iPhone`), the following capabilities MUST be verified manually on a real iPhone via TestFlight (`docs/runbooks/`):

| Case ID | Feature | Manual Verification Procedure | Pass Criteria |
| :-: | :-: | :--- | :--- |
| IOS-01 | F-28 | Complete an Apple Watch outdoor run with HR & GPS; foreground ForgeStride twice within 60s, then again after 6 min. | `HKAnchoredObjectQuery` imports run once with HR/GPS; 5-min throttle skips duplicate query within 60s; anchor persists across cold start. |
| IOS-02 | F-29 | Enable HealthKit writeback opt-in toggle in `我的`, finish a strength workout, open Apple Fitness / Health app. | Workout ring updates with exact duration & calories; `healthkit_exported_at` set on server; duplicate export prevented. |
| IOS-03 | F-01 | Sign in with Apple on physical iPhone (new Apple ID & returning Apple ID; Face ID prompt & Hide My Email). | Real Apple `identityToken` verifies against Apple JWKS; `isNewUser` toggles correctly; profile survives reinstall. |
| IOS-04 | F-56 | Export `transparent_overlay` sticker (`3:4`, `white` / `black` / `#C6FF00` + shadow toggle) via Skia Metal GPU snapshot; paste onto a dark photo in Xiaohongshu draft editor. | True alpha transparency preserved (no black/white box behind numbers), crisp font kerning, no halo artifacts. |
| IOS-05 | F-58 | Deny Photos permission, attempt save → verify guided error; grant Add-Only Photos permission → save `3:4` (`1242×1656`), `9:16` (`1080×1920`), `1:1` (`1080×1080`). | Image appears in iOS Photos with exact locked pixel dimensions (inspect via Shortcuts/iOS Info); share sheet works cleanly. |
| IOS-06 | F-23 | Start 90s rest timer after completing working set, lock iPhone screen / background app for 90s. | Local notification arrives at `t = 90s` with double-haptic alert; tapping notification returns directly to live workout screen. |
| IOS-07 | F-57 | Run Poster Studio export 5 consecutive times on older low-RAM iPhone (e.g., iPhone 12 / 13 mini, 4GB RAM) with `3:4` / `9:16` / `1:1`. | Zero OOM crash or watchdog kill; `Documents/Cache` temp PNG count returns to `0` after each export/cleanup. |
| IOS-08 | F-24 | Enable Airplane Mode, log 6 exercises (18 sets), force-kill app from App Switcher, relaunch offline, then disable Airplane Mode. | All 18 sets restore verbatim from `expo-sqlite` draft; FIFO Outbox flushes automatically on reconnect with 0% data loss. |
| IOS-09 | F-65 | Inspect Xcode Organizer / TestFlight App Privacy & Export Compliance upload warnings. | Zero ITMS-91053 / Missing Required Reason API errors; `PrivacyInfo.xcprivacy`, HealthKit & Apple Sign-In entitlements accepted. |

---

## 9. M8 Live Verification Snapshot (`192/192` E2E PASS) & Reconciled M3 Contract Shapes

- **Typecheck**: `pnpm run typecheck:e2e` (`tsc --noEmit -p tests/e2e/tsconfig.json`) → **exit `0`**; `pnpm -r --if-present run typecheck` → **4/4 exit `0`**.
- **Zero-cheat static audit**: verified across all `25` `.ts`/`.d.ts` files (`13` `*.test.ts` files) under `tests/e2e/`: zero `.skip`/`.todo`/`.only`, zero tautologies, zero direct `'zod'` imports, zero private `packages/*/src/*` imports, zero stray `.vitest/` artifacts.
- **Vitest progression**:
  - Pre-M3 baseline (no live API): `88 passed | 104 failed (192)`
  - Mid-M3 landing (no live API): `97 passed | 95 failed (192)`
  - Gen-1 Iteration 3 (no live API): `103 passed | 89 failed (192)`
  - Gen-2 Iteration 1–4 (no live API): `107 passed | 85 failed (192)`
  - M8 initial live run (default `10/min` & `20/hr` IP rate limits active): `134 passed | 58 failed (192)` (`55` IP `429` + `3` real: `[F-32]`, `[F-63]`, `[F-08]`)
  - **M8 Phase 1 live (current — ephemeral `$TMP` `@forgestride/api` + PG16)**: **`192 passed | 0 failed (192)`** (`27/27` suites, `0` skipped, `0` todo, exit `0`)!
- **Workspace unit & integration suite (post-fix)**:
  - `@forgestride/shared-types`: **`25/25`** (`2/2` files)
  - `@forgestride/science-engine`: **`76/76`** (`8/8` files)
  - `@forgestride/mobile`: **`184/184`** (`16/16` files)
  - `@forgestride/api`: **`80/80`** (`13/13` files, real PG16)
  - **Total**: **`365/365` workspace tests (`39/39` files) + `192/192` live E2E = `557/557` PASS**.
- **Per-file live E2E results (M8 Phase 1)**: `t1-auth-profile-entitlements` (`10/10`), `t1-cardio-parsers-dedup` (`8/8`), `t1-exercises-templates` (`24/24`), `t1-mobile-poster-body-compliance` (`10/10`), `t1-science-insights` (`22/22`), `t1-strength-sync-sessions` (`25/25`), `t2-api-security-mobile-boundaries` (`12/12`), `t2-parsers-seed-boundaries` (`17/17`), `t2-science-boundaries` (`48/48`), `t3-cross-feature-matrix` (`8/8`), `t4-golden-athletes` (`3/3`), `t4-offline-and-dedup` (`2/2`), `t4-progression-body-gdpr` (`3/3`).
- **Live issues uncovered & fixed at root cause in M8**:
  - `apps/api/src/routes/sessions.ts`: `POST /v1/sessions/:id/healthkit-exported` now verifies session ownership (`404` first), enforces `user.healthkitWriteEnabled` (`403 HEALTHKIT_WRITE_DISABLED`), and uses `COALESCE("healthkit_exported_at", ...)` for empty-body idempotency (explicit `exportedAt` updates still supported). Regression test added in `apps/api/src/__tests__/m4-sync-sessions-dedup.test.ts`.
  - `tests/e2e/tier1/t1-exercises-templates.test.ts`: `muscle=lats` expected slug fixed from `barbell_row` (primary `mid_back`, secondary `lats`) to `pull_up` (primary `lats`); read-only `GET /v1/exercises` queries share a scoped `beforeAll` auth token.
  - `tests/e2e/tier1/t1-auth-profile-entitlements.test.ts`: default mock Apple token fixed from `mock-apple-` to `mock-apple:`.
  - `tests/e2e/tier1/t1-mobile-poster-body-compliance.test.ts` & `tests/e2e/tier4/t4-progression-body-gdpr.test.ts`: JSON export assertions aligned strictly to canonical `bodyNutritionLogs`.
- **Gen-2 Iteration 2 targeted probes (ephemeral `mktemp -d`, auto-deleted via `trap`)**:
  - **`61/61` `tsx` probes passed**: `findTouchTargetViolations` (23 cases: conditionals, logical `??`/`&&`, spreads preserving override order, shorthand, computed string/template keys, numeric `const` indirection, callback-block locals, shadowing, non-null `!`, `shadowOffset`, non-touchable `<View>`, real 4 mobile tabs flagging only `today.tsx styles.infoBtn.minHeight=36`); `analyzeOutboxQueueSource` (30 cases: valid `enum`, outer `* 1000`, `BACKOFF[i] ?? 60`, ms/scaled-sec schedules, `let` reassignment, `static readonly` / `this.maxMs`, class expression, referenced union/array; spoofs rejected: `const EXP=3`, `EXP+1`, unscaled seconds array, constant index `SCHED[0]`/`SCHED[IDX]`, 3-arg `Math.min`, local/param shadowing, overwritten `let`, `console.log`, bare unused array/object, unreferenced union type); `repo-paths.ts` (7 cases: nested tag/CDATA-split `<key>` throw, non-ws direct `<plist>` text throw, duplicate `NSPrivacyAccessedAPIType(Reasons)` throw, illegal XML 1.0 numeric refs left un-decoded); `fit-builder.ts` (`numLaps: 65536` throws `RangeError`, `numLaps: 1` succeeds).
  - Verified live `LIGHT_TOKENS.semanticDanger` WCAG ratios via `wcag.ts`: `bgCanvas` `4.46:1`, `bgElevated` `4.18:1`, `bgSurface` `4.83:1`.
- **Reconciled prior adversarial checks**: Gen-1 Iteration 3 dumb `200 {}` server (`0` false positives), non-strict `[F-66]` stripping server (`CAUGHT`), all `13/13` `[C-3]` bypasses (`CAUGHT`, incl. `8/8` post-delete routes), and Monday `00:30` UTC & `Asia/Shanghai` 168h rollover sweep (`0` violations); Gen-2 Iteration 1 `wcag.ts`, `stripCodeComments` (`21/21` callers pass `fileName`), `auth.ts` (`1,000/1,000` HMAC-SHA256 digests), `api-client.ts` trim, and `fit-builder.ts` bounds (`2126-02-06T06:28:15.000Z`).
- **Contract note on `[F-04]` refresh response**: `packages/shared-types/src/api.ts:193-246` defines `RefreshRequestSchema` and `AuthTokenResponseSchema` (with `isNewUser`) but omits both a standalone `RefreshResponseSchema` and `refreshExpiresAt`, so `expiresInSec`/`user`/`refreshExpiresAt` remain conditionally validated when present while token rotation, HS256 900s JWT (`iat` ±120s, canonical 43-char base64url sig, integer `iat`/`exp`), logout, and replay `401` are asserted unconditionally.
- **M3 export contract appendix (reconciled to real `packages/science-engine/src/*` exports)**:

| Export (`@forgestride/science-engine`) | Real Exported Signature / Contract |
| :--- | :--- |
| `parseFitFile` | `(bytes: Uint8Array, options?: ParseFitOptions) => ParsedFitActivity` (`options?: { hrRest?: number; hrMax?: number; validateCrc?: boolean; allowTrailingBytes?: boolean; elevationDeadbandM?: number }`; `ParsedFitActivity extends ParsedCardioActivity` w/ `source: 'fit_file'`, `fileId?`, `lapCount`, `recordCount`, `sportSubtype`, `durationMin`, `distanceM`, `elevationGainM?`, `avgHr?`, `maxHr?`, `splits: CardioSplit[]`, `hrZonesSec: CardioHrZonesSec`, `routePolyline?`) |
| `parseGpxFile` | `(input: string \| Uint8Array, options?: ParseGpxOptions) => ParsedGpxActivity` (`options?: { hrRest?: number; hrMax?: number; elevationDeadbandM?: number }`; 2-arg function defaulting to `DEFAULT_ELEVATION_DEADBAND_M = 3.0` at `gpx-parser.ts:630-632`, see §7 #19 escalation; `ParsedGpxActivity extends ParsedCardioActivity` w/ `source: 'gpx_file'`, `creator?`, `segmentCount`, `trackPointCount`) |
| `sha256Hex` | `(input: Uint8Array \| string) => string` (64-char lowercase hex matching NIST FIPS 180-4) |
| `computeWeeklyMuscleVolume` | `(events: ReadonlyArray<WeeklyMuscleVolumeEvent>, options?: { weekStartMs?: number; weekEndMs?: number }) => WeeklyMuscleVolumeItem[]` (18 items; `sessionId`, `title`, `sessionType`, `startedAt`, `effectiveSetsByMuscle?`, `cardioImpactByMuscle?` → `muscleId`, `strengthEffectiveSets`, `cardioImpact`, `cardioEquivSets`, `totalEquivSets`, `mev`, `mavMin`, `mavMax`, `mrv`, `zoneStatus`, `formulaId: 'CARDIO_EQUIV_SETS_V1'`, `topContributors` max 3) |
| `detectCardioPRs` | `(candidate: CardioPrCandidate, priorBests?: CardioPriorBests) => DetectedCardioPR[]` (`{ sportSubtype, durationMin, durationSec?, distanceM?, avgHr?, hrr?, hrRest?, hrMax?, efficiencyFactor?, trackPoints?, splits? }`; returns `'cardio_5k' \| 'cardio_10k' \| 'cardio_half' \| 'cardio_ef'` w/ `value`, `previousValue`, `source: 'whole_run' \| 'track_window' \| 'splits' \| 'session_ef'`) |
| `binHrSamplesIntoZones` | `(samples: ReadonlyArray<HrZoneSampleInput>, hrRest: number, hrMax: number, options?: { maxGapSec?: number }) => CardioHrZonesSec` (`<0.60`, `[0.60,0.70)`, `[0.70,0.80)`, `[0.80,0.90)`, `>=0.90` HRR) |
| `applyRadarBenchmarkRatio` | `(value: number, ratio?: number \| null) => number` (`ratio == null ? value : value * ratio`) |
| `isFuzzyCardioDuplicate` | `(a: CardioDedupCandidate, b: CardioDedupCandidate) => boolean` (same subtype, `\|Δstart\| <= 300s`, `max(dA,dB) > 0 && \|dA-dB\|/max(dA,dB) <= 0.05`) |
| `selectCardioDedupWinner` | `(a: CardioDedupCandidate, b: CardioDedupCandidate) => { winner: CardioDedupCandidate; loser: CardioDedupCandidate }` (tier `fit_file / healthkit w/ HR > gpx_file > manual`; tie-break: has polyline → higher `hrSampleCount` / `avgHr` present → `fit_file > healthkit`) |
