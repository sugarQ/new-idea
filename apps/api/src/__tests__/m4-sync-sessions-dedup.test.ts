import { Prisma } from '@prisma/client';
import { Hono } from 'hono';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  CardioDuplicateCheckResponseSchema,
  SessionDetailSchema,
  SessionSummarySchema,
  SyncMutationsResponseSchema,
  TemplateRecordSchema,
  UndoMergeResponseSchema,
  createCursorPageSchema,
} from '@forgestride/shared-types';
import { handleError } from '../middlewares/error-handler';
import type { AppEnvContext } from '../types';
import {
  createTestHarness,
  jsonHeaders,
  loginViaSms,
} from './helpers';

const SessionPageSchema = createCursorPageSchema(SessionSummarySchema);

describe('M4 Integration — Sync, LWW, DeadLetter, Dedup, Undo-Merge, Sessions & Template-From-Session', () => {
  const harness = createTestHarness({
    envOverrides: { MOCK_OTP_CODE: '246810' },
  });
  const { app, prisma } = harness;

  afterEach(async () => {
    await harness.resetTrackers();
  });

  afterAll(async () => {
    await harness.dispose();
  });

  it('handles sync idempotency, LWW conflicts, non-blocking DeadLetter isolation, and outer depth guard', async () => {
    const { auth: userA } = await loginViaSms(harness);
    const { auth: userB } = await loginViaSms(harness);
    const hA = jsonHeaders(userA.accessToken);
    const hB = jsonHeaders(userB.accessToken);

    // Create a custom exercise owned by User B to verify cross-tenant exercise ref rejection
    const exBRes = await app.request('/v1/exercises', {
      method: 'POST',
      headers: hB,
      body: JSON.stringify({
        nameZh: 'B专属推举',
        nameEn: 'User B Private Press',
        category: 'push',
        equipment: 'barbell',
        mechanics: 'compound',
        weightMode: 'total',
        bodyweightFactor: 0,
        primaryMuscles: [{ muscleId: 'chest', weight: 1 }],
      }),
    });
    expect(exBRes.status).toBe(201);
    const exB = (await exBRes.json()) as { id: string };

    // Freeze clock for deterministic local dates
    const baseMs = Date.parse('2026-11-10T08:00:00Z');
    harness.clock.offsetMs = baseMs - Date.now();

    // Outer envelope hygiene: depth > 32 rejected with HTTP 400
    let deep: unknown = 'x';
    for (let i = 0; i < 40; i += 1) deep = { a: deep };
    const deepRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: hA,
      body: JSON.stringify({ mutations: [deep] }),
    });
    expect(deepRes.status).toBe(400);

    // Empty batch rejected with HTTP 400
    const emptyRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: hA,
      body: JSON.stringify({ mutations: [] }),
    });
    expect(emptyRes.status).toBe(400);

    // Mixed batch: valid item #1, 8 distinct invalid/DeadLetter items (indices 1..8), valid item #10
    const batchRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: hA,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_ok_str_1',
            clientUpdatedAt: '2026-11-10T08:00:00Z',
            payload: {
              clientId: 'str-session-1',
              title: '胸推训练',
              startedAt: '2026-11-10T06:00:00Z',
              endedAt: '2026-11-10T07:00:00Z',
              durationMin: 60,
              sessionRpe: 8,
              sets: [
                {
                  // clientId omitted intentionally to verify deterministic server derivation
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 80,
                  reps: 8,
                  rpe: 8,
                  isCompleted: true,
                },
                {
                  exerciseId: 'barbell_bench_press',
                  setIndex: 2,
                  setType: 'working',
                  weightInputKg: 80,
                  reps: 8,
                  isCompleted: true,
                },
              ],
            },
          },
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_bad_tpl_uuid',
            clientUpdatedAt: '2026-11-10T08:00:00Z',
            payload: {
              clientId: 'bad-tpl-1',
              title: 'Bad Tpl',
              templateId: 'not-a-uuid',
              startedAt: '2026-11-10T06:00:00Z',
              endedAt: '2026-11-10T07:00:00Z',
              durationMin: 45,
              sets: [
                {
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 60,
                  reps: 8,
                },
              ],
            },
          },
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_bad_superset',
            clientUpdatedAt: '2026-11-10T08:00:00Z',
            payload: {
              clientId: 'bad-sup-1',
              title: 'Bad Superset',
              startedAt: '2026-11-10T06:00:00Z',
              endedAt: '2026-11-10T07:00:00Z',
              durationMin: 45,
              sets: [
                {
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 60,
                  reps: 8,
                  supersetGroupId: 'sup-a',
                },
              ],
            },
          },
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_bad_foreign_ex',
            clientUpdatedAt: '2026-11-10T08:00:00Z',
            payload: {
              clientId: 'bad-ex-1',
              title: 'Foreign Ex',
              startedAt: '2026-11-10T06:00:00Z',
              endedAt: '2026-11-10T07:00:00Z',
              durationMin: 45,
              sets: [
                {
                  exerciseId: exB.id,
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 60,
                  reps: 8,
                },
              ],
            },
          },
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_bad_nul',
            clientUpdatedAt: '2026-11-10T08:00:00Z',
            payload: {
              clientId: 'bad-nul-1',
              title: 'Bad Notes',
              notes: 'hi\u0000there',
              startedAt: '2026-11-10T06:00:00Z',
              endedAt: '2026-11-10T07:00:00Z',
              durationMin: 45,
              sets: [
                {
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 60,
                  reps: 8,
                },
              ],
            },
          },
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_bad_surrogate',
            clientUpdatedAt: '2026-11-10T08:00:00Z',
            payload: {
              clientId: 'bad-sur-1',
              title: 'bad\uD800title',
              startedAt: '2026-11-10T06:00:00Z',
              endedAt: '2026-11-10T07:00:00Z',
              durationMin: 45,
              sets: [
                {
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 60,
                  reps: 8,
                },
              ],
            },
          },
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_bad_overflow',
            clientUpdatedAt: '2026-11-10T08:00:00Z',
            payload: {
              clientId: 'bad-ovf-1',
              title: 'Overflow',
              startedAt: '2026-11-10T06:00:00Z',
              endedAt: '2026-11-10T07:00:00Z',
              durationMin: 45,
              sets: [
                {
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 5_000_000,
                  reps: 8,
                },
              ],
            },
          },
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_bad_long_client',
            clientUpdatedAt: '2026-11-10T08:00:00Z',
            payload: {
              clientId: 'x'.repeat(129),
              title: 'Too Long ClientId',
              startedAt: '2026-11-10T06:00:00Z',
              endedAt: '2026-11-10T07:00:00Z',
              durationMin: 45,
              sets: [
                {
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 60,
                  reps: 8,
                },
              ],
            },
          },
          { kind: 'not_a_real_kind' },
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_ok_cardio_1',
            clientUpdatedAt: '2026-11-10T08:00:00Z',
            payload: {
              clientId: 'cardio-session-1',
              title: '轻松跑',
              sportSubtype: 'run',
              source: 'manual',
              startedAt: '2026-11-10T07:15:00Z',
              endedAt: '2026-11-10T07:45:00Z',
              durationMin: 30,
              distanceM: 5000,
              // All-zero hrZonesSec must fall through to Tier 2 rTSS-lite (not loadAu=0 high!)
              hrZonesSec: { z1: 0, z2: 0, z3: 0, z4: 0, z5: 0 },
            },
          },
        ],
      }),
    });

    expect(batchRes.status).toBe(200);
    expect(batchRes.headers.get('cache-control')).toBe('no-store');
    const batch = SyncMutationsResponseSchema.parse(await batchRes.json());
    expect(batch.results).toHaveLength(10);
    expect(batch.results[0]?.status).toBe('accepted');
    for (let i = 1; i <= 8; i += 1) {
      expect(batch.results[i]?.status, `item ${i}`).toBe('rejected');
    }
    expect(batch.results[9]?.status).toBe('accepted');
    expect(batch.newPRs.some((p) => p.recordType === 'e1rm')).toBe(true);
    expect(batch.newPRs.some((p) => p.recordType === 'cardio_5k')).toBe(true);

    // Verify all-zero hrZonesSec fell through to Tier 2 (medium confidence, loadAu > 0)
    const cardioDetailRes = await app.request('/v1/sessions/cardio-session-1', { headers: hA });
    expect(cardioDetailRes.status).toBe(200);
    const cardioDetail = SessionDetailSchema.parse(await cardioDetailRes.json());
    expect(cardioDetail.loadAu).toBeGreaterThan(0);
    expect(cardioDetail.loadConfidence).toBe('medium');
    expect(cardioDetail.cardioMetrics?.hrZonesSec).toBeNull();

    // Replay exact same mutation -> idempotent accepted
    const replayRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: hA,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_ok_str_1',
            clientUpdatedAt: '2026-11-10T08:00:00Z',
            payload: {
              clientId: 'str-session-1',
              title: '胸推训练',
              startedAt: '2026-11-10T06:00:00Z',
              endedAt: '2026-11-10T07:00:00Z',
              durationMin: 60,
              sessionRpe: 8,
              sets: [
                {
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 80,
                  reps: 8,
                  rpe: 8,
                  isCompleted: true,
                },
              ],
            },
          },
          // Strictly older clientUpdatedAt -> LWW conflict with serverRecord
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_stale_str_1',
            clientUpdatedAt: '2026-11-10T07:59:59Z',
            payload: {
              clientId: 'str-session-1',
              title: 'Stale Title',
              startedAt: '2026-11-10T06:00:00Z',
              endedAt: '2026-11-10T07:00:00Z',
              durationMin: 60,
              sets: [
                {
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 40,
                  reps: 5,
                },
              ],
            },
          },
        ],
      }),
    });
    expect(replayRes.status).toBe(200);
    const replay = SyncMutationsResponseSchema.parse(await replayRes.json());
    expect(replay.results[0]?.status).toBe('accepted');
    expect(replay.results[1]?.status).toBe('conflict');
    expect(replay.results[1]?.serverRecord).toBeDefined();

    // Verify stale update did NOT overwrite title
    const afterStale = SessionDetailSchema.parse(
      await (await app.request('/v1/sessions/str-session-1', { headers: hA })).json(),
    );
    expect(afterStale.title).toBe('胸推训练');

    // Stale delete -> conflict; fresh delete -> accepted
    const delRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: hA,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'delete_session',
            mutationId: 'm_del_stale',
            clientUpdatedAt: '2026-11-10T07:00:00Z',
            payload: { clientId: 'str-session-1' },
          },
          {
            kind: 'delete_session',
            mutationId: 'm_del_fresh',
            clientUpdatedAt: '2026-11-10T09:00:00Z',
            payload: { clientId: 'str-session-1' },
          },
        ],
      }),
    });
    expect(delRes.status).toBe(200);
    const delJson = SyncMutationsResponseSchema.parse(await delRes.json());
    expect(delJson.results[0]?.status).toBe('conflict');
    expect(delJson.results[1]?.status).toBe('accepted');

    const getDeleted = await app.request('/v1/sessions/str-session-1', { headers: hA });
    expect(getDeleted.status).toBe(404);
  });

  it('preserves historical bodyweight_snapshot_kg across weight updates and session edits', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    harness.clock.offsetMs = Date.parse('2026-11-12T10:00:00Z') - Date.now();

    // Initial bodyweight = 75kg
    expect(
      (
        await app.request('/v1/users/me', {
          method: 'PATCH',
          headers: h,
          body: JSON.stringify({ currentWeightKg: 75, sex: 'male' }),
        })
      ).status,
    ).toBe(200);

    // Log bodyweight pull-up (bwFactor = 1.0)
    const sync1 = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_bw_1',
            clientUpdatedAt: '2026-11-12T08:00:00Z',
            payload: {
              clientId: 'bw-pull-1',
              title: '引体日',
              startedAt: '2026-11-12T07:00:00Z',
              endedAt: '2026-11-12T07:40:00Z',
              durationMin: 40,
              sets: [
                {
                  exerciseId: 'pull_up',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 0,
                  reps: 10,
                },
              ],
            },
          },
        ],
      }),
    });
    expect(sync1.status).toBe(200);

    const detail1 = SessionDetailSchema.parse(
      await (await app.request('/v1/sessions/bw-pull-1', { headers: h })).json(),
    );
    expect(detail1.bodyweightSnapshotKg).toBe(75);
    const origWEff = detail1.strengthSets[0]!.weightEffectiveKg;
    const origE1rm = detail1.strengthSets[0]!.e1rmKg;
    expect(origWEff).toBe(75);
    expect(origE1rm).toBeCloseTo(100, 1);

    // Update user bodyweight to 88kg via profile PATCH and edit session title
    expect(
      (
        await app.request('/v1/users/me', {
          method: 'PATCH',
          headers: h,
          body: JSON.stringify({ currentWeightKg: 88 }),
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_strength_session',
                mutationId: 'm_bw_edit',
                clientUpdatedAt: '2026-11-12T09:00:00Z',
                payload: {
                  clientId: 'bw-pull-1',
                  title: '引体日（已编辑）',
                  startedAt: '2026-11-12T07:00:00Z',
                  endedAt: '2026-11-12T07:40:00Z',
                  durationMin: 40,
                  sets: [
                    {
                      exerciseId: 'pull_up',
                      setIndex: 1,
                      setType: 'working',
                      weightInputKg: 0,
                      reps: 10,
                    },
                  ],
                },
              },
            ],
          }),
        })
      ).status,
    ).toBe(200);

    const detail2 = SessionDetailSchema.parse(
      await (await app.request('/v1/sessions/bw-pull-1', { headers: h })).json(),
    );
    expect(detail2.title).toBe('引体日（已编辑）');
    expect(detail2.bodyweightSnapshotKg).toBe(75);
    expect(detail2.strengthSets[0]!.weightEffectiveKg).toBe(origWEff);
    expect(detail2.strengthSets[0]!.e1rmKg).toBe(origE1rm);
  });

  it('performs exact & fuzzy cardio dedup, check-duplicate, undo-merge, orphan-safe delete, and physiology recompute', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    harness.clock.offsetMs = Date.parse('2026-11-15T12:00:00Z') - Date.now();

    // 1. Insert manual 10km run (rank 0)
    const manualRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_c_manual',
            clientUpdatedAt: '2026-11-15T08:00:00Z',
            payload: {
              clientId: 'run-manual-1',
              title: '手动记录 10k',
              sportSubtype: 'run',
              source: 'manual',
              startedAt: '2026-11-15T06:00:00Z',
              endedAt: '2026-11-15T06:50:00Z',
              durationMin: 50,
              distanceM: 10000,
              rpe: 7,
            },
          },
        ],
      }),
    });
    expect(manualRes.status).toBe(200);
    const manualJson = SyncMutationsResponseSchema.parse(await manualRes.json());
    const manualServerId = manualJson.results[0]!.serverId!;

    // 2. Pre-import duplicate check for FIT file within ±300s & ≤5% duration
    const dupCheckRes = await app.request('/v1/cardio/check-duplicate', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        source: 'fit_file',
        externalId: 'garmin-fit-123',
        sportSubtype: 'run',
        startedAt: '2026-11-15T06:02:00Z',
        durationSec: 2980,
        hasHr: true,
        hasPolyline: true,
        hrSampleCount: 1200,
      }),
    });
    expect(dupCheckRes.status).toBe(200);
    const dupCheck = CardioDuplicateCheckResponseSchema.parse(await dupCheckRes.json());
    expect(dupCheck.hasDuplicate).toBe(true);
    expect(dupCheck.recommendation).toBe('merge_prefer_candidate');
    expect(dupCheck.fuzzyMatches[0]?.sessionId).toBe(manualServerId);

    // 3. Import FIT file with hrSamples -> auto-wins & merges manual loser
    const fitRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_c_fit',
            clientUpdatedAt: '2026-11-15T08:10:00Z',
            payload: {
              clientId: 'run-fit-1',
              title: 'Garmin 10k FIT',
              sportSubtype: 'run',
              source: 'fit_file',
              externalId: 'garmin-fit-123',
              startedAt: '2026-11-15T06:02:00Z',
              endedAt: '2026-11-15T06:51:40Z',
              durationMin: 49.67,
              distanceM: 10020,
              hrSamples: [
                { hr: 145, durationSec: 600 },
                { hr: 162, durationSec: 1800 },
                { hr: 175, durationSec: 580 },
              ],
              routePolyline: '_p~iF~ps|U_ulLnnqC',
            },
          },
        ],
      }),
    });
    expect(fitRes.status).toBe(200);
    const fitJson = SyncMutationsResponseSchema.parse(await fitRes.json());
    const fitServerId = fitJson.results[0]!.serverId!;

    // List hides merged loser -> only 1 session visible
    const list1 = SessionPageSchema.parse(
      await (await app.request('/v1/sessions', { headers: h })).json(),
    );
    expect(list1.items).toHaveLength(1);
    expect(list1.items[0]!.id).toBe(fitServerId);

    // Check exact dedup via check-duplicate & sync replay (different clientId, same source+externalId)
    const exactCheck = CardioDuplicateCheckResponseSchema.parse(
      await (
        await app.request('/v1/cardio/check-duplicate', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            source: 'fit_file',
            externalId: 'garmin-fit-123',
            sportSubtype: 'run',
            startedAt: '2026-11-15T06:02:00Z',
            durationSec: 2980,
          }),
        })
      ).json(),
    );
    expect(exactCheck.recommendation).toBe('skip_exact');
    expect(exactCheck.exactMatch?.sessionId).toBe(fitServerId);

    const exactReplay = SyncMutationsResponseSchema.parse(
      await (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_cardio_session',
                mutationId: 'm_c_fit_dup',
                clientUpdatedAt: '2026-11-15T08:20:00Z',
                payload: {
                  clientId: 'run-fit-duplicate-client',
                  title: 'Garmin 10k Dup',
                  sportSubtype: 'run',
                  source: 'fit_file',
                  externalId: 'garmin-fit-123',
                  startedAt: '2026-11-15T06:02:00Z',
                  endedAt: '2026-11-15T06:51:40Z',
                  durationMin: 49.67,
                  distanceM: 10020,
                },
              },
            ],
          }),
        })
      ).json(),
    );
    expect(exactReplay.results[0]?.status).toBe('accepted');
    expect(exactReplay.results[0]?.serverId).toBe(fitServerId);

    // Verify hrSamples were binned into hrZonesSec & weighted avgHr derived
    const fitDetailBefore = SessionDetailSchema.parse(
      await (await app.request(`/v1/sessions/${fitServerId}`, { headers: h })).json(),
    );
    expect(fitDetailBefore.cardioMetrics?.hrZonesSec).not.toBeNull();
    expect(fitDetailBefore.cardioMetrics?.avgHr).toBeGreaterThan(150);
    const origLoadAu = fitDetailBefore.loadAu;

    // 4. PATCH /v1/users/me changing hrRest/hrMax recomputes cardio loadAu!
    expect(
      (
        await app.request('/v1/users/me', {
          method: 'PATCH',
          headers: h,
          body: JSON.stringify({ hrRest: 48, hrMax: 205 }),
        })
      ).status,
    ).toBe(200);
    const fitDetailAfterPhys = SessionDetailSchema.parse(
      await (await app.request(`/v1/sessions/${fitServerId}`, { headers: h })).json(),
    );
    expect(fitDetailAfterPhys.loadAu).not.toBe(origLoadAu);

    // 5. Undo-merge via winner ID restores both sessions and increases daily load
    const undoRes = await app.request(`/v1/sessions/${fitServerId}/undo-merge`, {
      method: 'POST',
      headers: h,
    });
    expect(undoRes.status).toBe(200);
    const undone = UndoMergeResponseSchema.parse(await undoRes.json());
    expect(undone.restoredWinnerSessionId).toBe(fitServerId);
    expect(undone.restoredLoserSessionId).toBe(manualServerId);

    const listAfterUndo = SessionPageSchema.parse(
      await (await app.request('/v1/sessions', { headers: h })).json(),
    );
    expect(listAfterUndo.items).toHaveLength(2);

    // 6. Editing an existing unmerged session after undo-merge must NOT silently re-merge it
    const editAfterUndoRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_c_fit_edit_after_undo',
            clientUpdatedAt: '2026-11-15T09:00:00Z',
            payload: {
              clientId: 'run-fit-1',
              title: 'Garmin 10k FIT v2',
              sportSubtype: 'run',
              source: 'fit_file',
              externalId: 'garmin-fit-123',
              startedAt: '2026-11-15T06:02:00Z',
              endedAt: '2026-11-15T06:51:40Z',
              durationMin: 49.67,
              distanceM: 10020,
              avgHr: 162,
            },
          },
        ],
      }),
    });
    expect(editAfterUndoRes.status).toBe(200);
    expect(
      SessionPageSchema.parse(
        await (await app.request('/v1/sessions', { headers: h })).json(),
      ).items,
    ).toHaveLength(2);

    // 7. Inserting a NEW matching FIT session auto-merges loser, and deleting that winner restores loser(s)
    const newFitRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_c_fit_new_merge',
            clientUpdatedAt: '2026-11-15T09:30:00Z',
            payload: {
              clientId: 'run-fit-2',
              title: 'Garmin 10k FIT Re-import',
              sportSubtype: 'run',
              source: 'fit_file',
              externalId: 'garmin-fit-456',
              startedAt: '2026-11-15T06:01:30Z',
              endedAt: '2026-11-15T06:51:30Z',
              durationMin: 50,
              distanceM: 10000,
              avgHr: 164,
              routePolyline: '_p~iF~ps|U_ulLnnqC',
            },
          },
        ],
      }),
    });
    expect(newFitRes.status).toBe(200);
    const listAfterNewMerge = SessionPageSchema.parse(
      await (await app.request('/v1/sessions', { headers: h })).json(),
    );
    expect(listAfterNewMerge.items).toHaveLength(2);
    const newFitWinnerId = SyncMutationsResponseSchema.parse(await newFitRes.json()).results[0]!.serverId!;
    const mergedLoser = listAfterNewMerge.items.find((i) => i.id !== newFitWinnerId);
    expect(mergedLoser).toBeDefined();
    const loserDetailBeforeDel = SessionDetailSchema.parse(
      await (await app.request(`/v1/sessions/${manualServerId}`, { headers: h })).json(),
    );
    const mergedClientToDelete =
      loserDetailBeforeDel.mergedIntoSessionId === newFitWinnerId
        ? 'run-fit-2'
        : 'run-fit-1';
    const expectedRestoredId =
      mergedClientToDelete === 'run-fit-2'
        ? manualServerId
        : (
            await prisma.workoutSession.findUniqueOrThrow({
              where: { id: fitServerId },
              select: { mergedIntoSessionId: true },
            })
          ).mergedIntoSessionId
          ? fitServerId
          : manualServerId;

    const delWinnerRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'delete_session',
            mutationId: 'm_del_winner',
            clientUpdatedAt: '2026-11-15T10:00:00Z',
            payload: { clientId: 'run-fit-2' },
          },
        ],
      }),
    });
    expect(delWinnerRes.status).toBe(200);

    const listAfterDelWinner = SessionPageSchema.parse(
      await (await app.request('/v1/sessions', { headers: h })).json(),
    );
    expect(listAfterDelWinner.items).toHaveLength(2);
    expect(listAfterDelWinner.items.some((i) => i.id === expectedRestoredId && i.mergedIntoSessionId === null)).toBe(true);
    expect(listAfterDelWinner.items.every((i) => i.mergedIntoSessionId === null)).toBe(true);
  });

  it('supports cursor pagination stability, healthkit-exported, templates/from-session with free-tier cap, and error-handler Prisma mappings', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);

    // Downgrade to 'free' tier to verify 3-template cap on from-session
    await prisma.user.update({
      where: { id: auth.user.id },
      data: { membershipTier: 'free' },
    });

    // Seed 3 strength sessions with identical startedAt to test tie-breaking cursor stability
    const mutations = [1, 2, 3].map((n) => ({
      kind: 'upsert_strength_session' as const,
      mutationId: `m_pg_${n}`,
      clientUpdatedAt: '2026-11-20T08:00:00Z',
      payload: {
        clientId: `pg-sess-${n}`,
        title: `训练课 ${n}`,
        startedAt: '2026-11-20T06:00:00Z',
        endedAt: '2026-11-20T06:45:00Z',
        durationMin: 45,
        sets: [
          {
            exerciseId: 'barbell_back_squat',
            setIndex: 1,
            setType: 'working' as const,
            weightInputKg: 100,
            reps: 5,
          },
          {
            exerciseId: 'barbell_bench_press',
            setIndex: 1,
            setType: 'working' as const,
            weightInputKg: 70,
            reps: 8,
            supersetGroupId: '11111111-1111-4111-8111-111111111111',
          },
        ],
      },
    }));
    expect(
      (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({ mutations }),
        })
      ).status,
    ).toBe(200);

    // Walk cursor pages limit=2 -> 2 + 1 with zero duplicates/skips
    const page1 = SessionPageSchema.parse(
      await (await app.request('/v1/sessions?limit=2&type=strength', { headers: h })).json(),
    );
    expect(page1.items).toHaveLength(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = SessionPageSchema.parse(
      await (
        await app.request(
          `/v1/sessions?limit=2&type=strength&cursor=${encodeURIComponent(page1.nextCursor!)}`,
          { headers: h },
        )
      ).json(),
    );
    expect(page2.items).toHaveLength(1);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();
    const seenIds = new Set([...page1.items, ...page2.items].map((i) => i.id));
    expect(seenIds.size).toBe(3);

    // Invalid cursor -> 400
    const badCursor = await app.request('/v1/sessions?cursor=not-valid-base64', { headers: h });
    expect(badCursor.status).toBe(400);

    // HealthKit export timestamp: ownership/existence (404) checked before opt-in (403)
    const { auth: otherAuth } = await loginViaSms(harness);
    const otherH = jsonHeaders(otherAuth.accessToken);
    expect(
      (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: otherH,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_strength_session',
                mutationId: 'm_other_hk',
                clientUpdatedAt: '2026-11-20T08:00:00Z',
                payload: {
                  clientId: 'other-hk-sess',
                  title: 'Other User Session',
                  startedAt: '2026-11-20T06:00:00Z',
                  endedAt: '2026-11-20T06:30:00Z',
                  durationMin: 30,
                  sets: [
                    {
                      exerciseId: 'barbell_bench_press',
                      setIndex: 1,
                      setType: 'working',
                      weightInputKg: 60,
                      reps: 8,
                    },
                  ],
                },
              },
            ],
          }),
        })
      ).status,
    ).toBe(200);

    // Opted-out user probing missing or foreign session gets 404 (not 403)
    expect(
      (
        await app.request('/v1/sessions/does-not-exist-hk/healthkit-exported', {
          method: 'POST',
          headers: h,
          body: '{}',
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await app.request('/v1/sessions/other-hk-sess/healthkit-exported', {
          method: 'POST',
          headers: h,
          body: '{}',
        })
      ).status,
    ).toBe(404);

    // Rejected (403) on own session until opted in
    const hkOptOut = await app.request('/v1/sessions/pg-sess-1/healthkit-exported', {
      method: 'POST',
      headers: h,
      body: '{}',
    });
    expect(hkOptOut.status).toBe(403);
    expect(((await hkOptOut.json()) as { error: { code: string } }).error.code).toBe(
      'HEALTHKIT_WRITE_DISABLED',
    );

    const hkEnableRes = await app.request('/v1/users/me', {
      method: 'PATCH',
      headers: h,
      body: JSON.stringify({ healthkitWriteEnabled: true }),
    });
    expect(hkEnableRes.status).toBe(200);

    const prevClockOffset = harness.clock.offsetMs;
    try {
      harness.clock.offsetMs = Date.parse('2026-11-20T08:15:00Z') - Date.now();
      const hkRes1 = await app.request('/v1/sessions/pg-sess-1/healthkit-exported', {
        method: 'POST',
        headers: h,
        body: '{}',
      });
      expect(hkRes1.status).toBe(200);
      const hk1 = (await hkRes1.json()) as { id: string; healthkitExportedAt: string };
      expect(hk1.healthkitExportedAt).toBeTruthy();

      const dbAfterFirst = await prisma.workoutSession.findUniqueOrThrow({
        where: { id: hk1.id },
        select: { healthkitExportedAt: true, updatedAt: true },
      });
      expect(dbAfterFirst.healthkitExportedAt?.toISOString()).toBe(hk1.healthkitExportedAt);
      expect(dbAfterFirst.updatedAt.toISOString()).toBe(hk1.healthkitExportedAt);

      harness.clock.offsetMs += 60_000;
      const hkRes1Repeat = await app.request('/v1/sessions/pg-sess-1/healthkit-exported', {
        method: 'POST',
        headers: h,
        body: '{}',
      });
      expect(hkRes1Repeat.status).toBe(200);
      const hk1Repeat = (await hkRes1Repeat.json()) as { healthkitExportedAt: string };
      expect(hk1Repeat.healthkitExportedAt).toBe(hk1.healthkitExportedAt);

      const dbAfterRepeat = await prisma.workoutSession.findUniqueOrThrow({
        where: { id: hk1.id },
        select: { healthkitExportedAt: true, updatedAt: true },
      });
      expect(dbAfterRepeat.healthkitExportedAt?.toISOString()).toBe(hk1.healthkitExportedAt);
      expect(dbAfterRepeat.updatedAt.getTime()).toBe(dbAfterFirst.updatedAt.getTime());

      const hkRes2 = await app.request('/v1/sessions/pg-sess-1/healthkit-exported', {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ exportedAt: '2026-11-20T09:00:00Z' }),
      });
      expect(hkRes2.status).toBe(200);
      const hk2 = (await hkRes2.json()) as { healthkitExportedAt: string };
      expect(hk2.healthkitExportedAt).toBe('2026-11-20T09:00:00.000Z');
    } finally {
      harness.clock.offsetMs = prevClockOffset;
    }

    // Cardio session -> 400 VALIDATION_ERROR; merged loser -> 404 NOT_FOUND
    expect(
      (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_cardio_session',
                mutationId: 'm_hk_cardio',
                clientUpdatedAt: '2026-11-20T08:00:00Z',
                payload: {
                  clientId: 'hk-cardio-1',
                  source: 'manual',
                  sportSubtype: 'run',
                  title: 'Morning Run',
                  startedAt: '2026-11-20T05:00:00Z',
                  endedAt: '2026-11-20T05:30:00Z',
                  durationMin: 30,
                  distanceM: 5000,
                },
              },
            ],
          }),
        })
      ).status,
    ).toBe(200);
    const hkCardioRes = await app.request('/v1/sessions/hk-cardio-1/healthkit-exported', {
      method: 'POST',
      headers: h,
      body: '{}',
    });
    expect(hkCardioRes.status).toBe(400);
    expect(((await hkCardioRes.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );

    const winnerRow = await prisma.workoutSession.findFirstOrThrow({
      where: { userId: auth.user.id, clientId: 'pg-sess-1' },
      select: { id: true },
    });
    await prisma.workoutSession.updateMany({
      where: { userId: auth.user.id, clientId: 'pg-sess-3' },
      data: { mergedIntoSessionId: winnerRow.id },
    });
    const hkMergedRes = await app.request('/v1/sessions/pg-sess-3/healthkit-exported', {
      method: 'POST',
      headers: h,
      body: '{}',
    });
    expect(hkMergedRes.status).toBe(404);
    expect(((await hkMergedRes.json()) as { error: { code: string } }).error.code).toBe(
      'NOT_FOUND',
    );

    // Save 3 templates from session -> 201, 4th -> 403 TEMPLATE_LIMIT_REACHED
    for (let i = 1; i <= 3; i += 1) {
      const tplRes = await app.request('/v1/templates/from-session/pg-sess-1', {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ name: `模板 ${i}` }),
      });
      expect(tplRes.status).toBe(201);
      const tpl = TemplateRecordSchema.parse(await tplRes.json());
      expect(tpl.exercises).toHaveLength(2);
      expect(tpl.exercises[1]?.supersetGroupId).toBe('11111111-1111-4111-8111-111111111111');
    }
    const tpl4 = await app.request('/v1/templates/from-session/pg-sess-1', {
      method: 'POST',
      headers: h,
      body: '{}',
    });
    expect(tpl4.status).toBe(403);

    // Verify new Prisma error-handler mappings (P2023/P2006/P2020/P2033, ValidationError, ConversionError)
    const testErrApp = new Hono<AppEnvContext>();
    testErrApp.onError(handleError);
    testErrApp.get('/p2023', () => {
      throw new Prisma.PrismaClientKnownRequestError('uuid fail', { code: 'P2023', clientVersion: '6.19.3' });
    });
    testErrApp.get('/p2020', () => {
      throw new Prisma.PrismaClientKnownRequestError('out of range', { code: 'P2020', clientVersion: '6.19.3' });
    });
    testErrApp.get('/p2006', () => {
      throw new Prisma.PrismaClientKnownRequestError('invalid val', { code: 'P2006', clientVersion: '6.19.3' });
    });
    testErrApp.get('/p2033', () => {
      throw new Prisma.PrismaClientKnownRequestError('int64 overflow', { code: 'P2033', clientVersion: '6.19.3' });
    });
    testErrApp.get('/val', () => {
      throw new Prisma.PrismaClientValidationError('bad query', { clientVersion: '6.19.3' });
    });
    testErrApp.get('/conv', () => {
      throw new Prisma.PrismaClientUnknownRequestError('ConversionError: error creating uuid', { clientVersion: '6.19.3' });
    });
    testErrApp.get('/benign', () => {
      throw new Prisma.PrismaClientUnknownRequestError('connection refused on port 22003', { clientVersion: '6.19.3' });
    });
    for (const p of ['/p2023', '/p2020', '/p2006', '/p2033', '/val', '/conv']) {
      expect((await testErrApp.request(p)).status, p).toBe(400);
    }
    expect((await testErrApp.request('/benign')).status).toBe(500);
  });
});
