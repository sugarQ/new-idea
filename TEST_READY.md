# TEST_READY — ForgeStride（铁步）V1.0 Opaque-Box E2E Test Suite

> **Status**: **`M8 LIVE GREEN — 192/192 E2E PASS`** (`365/365` workspace unit/integration tests PASS; total **`557/557`** GREEN against real `@forgestride/api` + PostgreSQL 16)  
> **Scope**: Requirement-driven opaque-box E2E suite (`tests/e2e/` — `25` `.ts`/`.d.ts` files, `13` `*.test.ts` files, **`192`** test cases, **`66/66`** `F-01`–`F-66` feature traceability) + [`TEST_INFRA.md`](./TEST_INFRA.md).  
> **Note**: Historical Gen-2 test-readiness sign-off is retained in §1; §3 reflects the live M8 Phase 1 verification against PG16 (`exercises=150`, `_prisma_migrations=1`). Physical iPhone/TestFlight manual cases remain in `TEST_INFRA.md` §8.

---

## 1. Exact Gate Sign-Off (Gen-2 Iteration 4 — **5 / 5 GREEN**)

| Verifier | Role | Verdict | Evidence |
| :--- | :--- | :---: | :--- |
| `auditor_7` | Independent Integrity Auditor | **`CLEAN`** | `0` `.skip`/`.todo`/`.only`/tautologies/fakes/direct `'zod'`/private runtime imports/`any`; `66/66` traceable; `43/43` AST probes; `tsc` exit `0`; `107 passed \| 85 failed (192)`. |
| `reviewer_13` | Primary Reviewer (Full Suite) | **`APPROVE`** | `tsc` exit `0`; `107 passed \| 85 failed (192)` in `14.48s`; exact 13/13 per-file & 85-failure categorization match to `TEST_INFRA.md` §9; `77/79` probes + `4/4` real tabs. |
| `reviewer_14` | Secondary Reviewer (Targeted) | **`APPROVE`** | `77/77` targeted probes (`[C11-M1]`/`[R12-M1..M3]`); `t2-api-security-mobile-boundaries.test.ts` exact `0/12` (`today.tsx:216` only; `[F-24]` missing outbox). |
| `challenger_13` | Touch-Target AST Challenger | **`CONFIRMED`** | `106/106` + `19/19` probes; `14/14` `[C11-M1]` & `5/5` `[R12-M1]` fixed; exact distributivity restored; `0` blocking defects. |
| `challenger_14` | Outbox AST Challenger | **`CONFIRMED`** | `147` probes (`15/15` valid `Date.now()` pass, `31/31` corrupting reject, `14/14` regressions pass); `0` blocking defects. |

*(Prior iterations also independently confirmed `wcag.ts` 13/13 spoof rejections, `repo-paths.ts` XML/DTD/entity/dup-key 57/57 + 122/122 probes, `fit-builder.ts` `2126-02-06T06:28:15.000Z` & `numLaps [1,65535]`, `auth.ts` 1,000/1,000 canonical HMAC-SHA256, `api-client.ts` trimming, `21/21` `stripCodeComments` callers passing `fileName`, and dumb `200 {}` HTTP server `0` false positives.)*

---

## 2. How to Run

Do NOT invoke `turbo` (`/opt/nvm/current/bin/pnpm` lacks a shebang). Run from repository root `/home/antigravity/sugarQ/new-idea`:

```bash
# 1. Typecheck E2E suite (exit 0)
pnpm run typecheck:e2e

# 2. Full live run against real @forgestride/api + PostgreSQL 16 (M8)
API_BASE_URL=http://127.0.0.1:3000 E2E_MOCK_OTP=<ephemeral-6-digit-otp> \
  pnpm run test:e2e

# 3. Workspace checks (do NOT invoke turbo)
pnpm -r --if-present run typecheck
pnpm -r --if-present run test
pnpm -r --if-present run build
pnpm --filter @forgestride/mobile exec expo config --type public
```

When using `--reporter=json`, always pass `--outputFile=<tmp>/e2e.json` outside the repo so `tests/e2e/.vitest/` is not created.

---

## 3. Live M8 Verification Snapshot (`192/192` E2E + `365/365` Workspace = **`557/557`** PASS)

| Milestone | Features | Live M8 E2E Status | Notes |
| :---: | :--- | :---: | :--- |
| **M1** | `shared-types` & 150-exercise seed (`F-11`, contracts) | **GREEN** | `@forgestride/shared-types` `25/25`; minor `workouts.ts:64` `supersetGroupId` note remains in `TEST_INFRA.md` §7 #17; optional `restoredLoserSessionIds` added to `UndoMergeResponseSchema`. |
| **M2** | Core API, PG16/Prisma, Auth, Exercises, Templates (`F-01`–`F-04`, `F-12`–`F-15`, `F-62`, `F-64`) | **GREEN** | Live PG16 E2E PASS (`mock-apple:` default fixed; `muscle=lats` → `pull_up`; production `10/min` & `20/hr` IP limits preserved; `PATCH /v1/exercises/:id` rejects biomechanics edits with `409 EXERCISE_IN_USE` once logged). |
| **M3** | `science-engine` parsers, fixes & pure helpers (`F-31`–`F-33`, `F-35`, `F-38`–`F-41`, `F-46`–`F-48`, `F-51`, `F-53`) | **GREEN** | `@forgestride/science-engine` `76/76` (incl. Tier 5 NaN/negative guards and FIT/GPX skipped/backward record guards); `t2-science-boundaries` `48/48`. Option 2 ratified: `DEFAULT_ELEVATION_DEADBAND_M=3.0` (`18.9m`) & `elevationDeadbandM: 0` (`20.0m`) both verified. |
| **M4** | Sync, Recompute, Insights, Body, Export, Analytics (`F-16`, `F-19`, `F-25`, `F-26`, `F-29`, `F-35`, `F-41`–`F-45`, `F-50`, `F-52`, `F-54`, `F-59`, `F-61`, `F-63`, `F-66`) | **GREEN** | `@forgestride/api` `80/80` over real PG16 (incl. Tier 5 regressions for `DUPLICATE_EXTERNAL_ID`, `EXERCISE_IN_USE`, EF eligibility, 3-way dedup unmerge, winner-edit unmerge `newPRs`, multi-child `undo-merge`, and canonical base64url JWT validation). `[F-29]` fixed; `[F-63]` aligned strictly to `bodyNutritionLogs`. |
| **M5** | Mobile SQLite/Outbox, Auth, Onboarding, Train/Cardio/History UI (`F-05`, `F-06`, `F-09`, `F-17`–`F-24`, `F-27`, `F-28`, `F-34`) | **GREEN** | `@forgestride/mobile` `184/184` (incl. Tier 5 template rep clamp, orphan superset pruning incl. `startFromTemplate`, conflict `serverRecord.clientId` guard, `hydrateDraft` sanitization, `insights-api` error sanitization, and `poster-renderer` FS delete error propagation); `t2 [F-09]` `>= 44pt` touch targets pass across all 4 tabs. |
| **M6** | Heatmap, Load/ACWR, Radar, Poster Studio, Body Chart, Dual Theme (`F-08`, `F-10`, `F-30`, `F-36`, `F-37`, `F-49`, `F-55`–`F-60`, `F-62`) | **GREEN** | `[F-08]` reconciled: `LIGHT_TOKENS.semanticCardio=#03629A`, `muscles.ts` `colorLight`/`colorDark` aligned, `PRD.md §4.1` synced, `theme-wcag.test.ts` tightened to `>= 4.5:1`. |
| **M7** | Compliance, Entitlements, PrivacyInfo, Deploy & iOS Runbook (`F-65`, `F-66`) | **GREEN** | `expo config --type public` exit `0`; `PrivacyInfo.xcprivacy`, `ios.entitlements`, `NSPhotoLibraryAddUsageDescription`, `apps/api/deploy/*`, and `docs/runbooks/*` verified. |

### Exact Live E2E Totals (`tests/e2e/` — `27/27` suites, exit `0`)
- **`numTotalTests`: `192` | `numPassedTests`: `192` | `numFailedTests`: `0` | `numPendingTests`: `0` | `numTodoTests`: `0`**

---

## 4. Known Non-Blocking Notes & Manual iOS Verification

- **M3 Elevation Deadband**: Option 2 ratified — `DEFAULT_ELEVATION_DEADBAND_M = 3.0` retained (`18.9m` default, `20.0m` with `elevationDeadbandM: 0`).
- **Static AST Heuristics (`mobile-ast-checks.ts`)**: Retained alongside live M5 runtime unit tests (`184/184` in `@forgestride/mobile`).
- **Manual iOS / TestFlight Cases**: 9 physical-device verification cases (HealthKit, Sign in with Apple, Skia GPU poster PNG, Photos save, background rest-timer notifications, etc.) remain in `TEST_INFRA.md` §8 (Linux VM has no Xcode / iOS Simulator).
- **Root `package.json` Scripts**: `"test:e2e"` and `"typecheck:e2e"` wired in M8; `.vitest` added to `.gitignore`.
