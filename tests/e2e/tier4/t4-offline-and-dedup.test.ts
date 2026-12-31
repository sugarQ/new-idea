import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  SessionDetailSchema,
  SessionSummarySchema,
  SyncMutationsResponseSchema,
  UndoMergeResponseSchema,
  createCursorPageSchema,
} from '@forgestride/shared-types';
import { buildFitActivity } from '../fixtures/fit-builder';
import { buildShanghai10kmTempoTrack } from '../fixtures/gps-tracks';
import { apiRequest, assertRequestId, assertSchema } from '../helpers/api-client';
import { loginWithSmsMock, makeUniqueCnPhone } from '../helpers/auth';
import { loadScienceEngine, requirePublicFn } from '../helpers/public-exports';
import { uniqueClientId } from '../helpers/test-data';

const SessionPageSchema = createCursorPageSchema(SessionSummarySchema);

describe('Tier 4 — Real-World Athlete Scenarios (4–5: Offline Basement Gym & FIT+HealthKit Dedup)', () => {
  it('Scenario 4: Basement gym offline 6-exercise force-kill & reconnect FIFO batch sync (0% data loss)', async () => {
    const sixExercises = [
      'barbell_back_squat',
      'barbell_bench_press',
      'barbell_rdl',
      'barbell_row',
      'overhead_press',
      'farmers_carry',
    ];
    const sets = sixExercises.flatMap((exerciseId) => [
      {
        clientId: uniqueClientId(`off-${exerciseId}-1`),
        exerciseId,
        setIndex: 1,
        setType: 'working' as const,
        weightInputKg: exerciseId === 'farmers_carry' ? 30 : 70,
        reps: 8,
        rpe: 8,
        isCompleted: true,
      },
      {
        clientId: uniqueClientId(`off-${exerciseId}-2`),
        exerciseId,
        setIndex: 2,
        setType: 'working' as const,
        weightInputKg: exerciseId === 'farmers_carry' ? 30 : 70,
        reps: 8,
        rpe: 8.5,
        isCompleted: true,
      },
    ]);

    const mutationId = uniqueClientId('sc4-mut');
    const sessionClientId = uniqueClientId('sc4-sess');
    const payload = {
      clientId: sessionClientId,
      title: '地下室弱网 6 动作全身力量',
      startedAt: '2026-11-08T10:00:00Z',
      endedAt: '2026-11-08T11:15:00Z',
      durationMin: 75,
      sessionRpe: 8.5,
      sets,
    };

    const { session } = await loginWithSmsMock(makeUniqueCnPhone(94001));
    // Reconnect flushes batch twice to simulate crash mid-ack retry -> zero duplicate sessions
    const sync1Res = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: { mutations: [{ kind: 'upsert_strength_session', mutationId, clientUpdatedAt: '2026-11-08T11:16:00Z', payload }] },
    });
    expect(sync1Res.status).toBe(200);
    const sync1 = assertSchema(SyncMutationsResponseSchema, sync1Res.data, 'Scenario 4 sync1');
    expect(sync1.results[0]?.status).toBe('accepted');

    const sync2Res = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: { mutations: [{ kind: 'upsert_strength_session', mutationId, clientUpdatedAt: '2026-11-08T11:16:00Z', payload }] },
    });
    expect(sync2Res.status).toBe(200);
    const sync2 = assertSchema(SyncMutationsResponseSchema, sync2Res.data, 'Scenario 4 sync2');
    expect(sync2.results[0]?.serverId).toBe(sync1.results[0]?.serverId);

    const detailRes = await apiRequest('GET', `/v1/sessions/${sync1.results[0]!.serverId}`, {
      token: session.accessToken,
    });
    expect(detailRes.status).toBe(200);
    const detail = assertSchema(SessionDetailSchema, detailRes.data, 'Scenario 4 session detail');
    expect(detail.strengthSets).toHaveLength(12);
  });

  it('Scenario 5: Garmin .fit + Apple Health duplicate 10km run -> SHA-256 externalId -> smart merge -> undo merge', async () => {
    const engine = await loadScienceEngine();
    const parseFitFile = requirePublicFn<
      (bytes: Uint8Array, profile?: { hrRest: number; hrMax: number }) => Record<string, unknown>
    >(engine, '@forgestride/science-engine', 'parseFitFile');
    const sha256Hex = requirePublicFn<(bytes: Uint8Array) => string>(
      engine,
      '@forgestride/science-engine',
      'sha256Hex'
    );

    const fitBytes = buildFitActivity({
      sport: 'running',
      startTimeIso: '2026-11-09T05:00:00Z',
      durationSec: 48 * 60,
      distanceM: 10_000,
      ascentM: 80,
      avgHr: 162,
      maxHr: 174,
      records: buildShanghai10kmTempoTrack(), // symmetric 150->174->150 => record mean rounds to 162
      numLaps: 10,
    });
    const parsedFit = parseFitFile(fitBytes, { hrRest: 58, hrMax: 192 });

    // Strict assertions on parsed FIT output — NO silent ?? fallback constants!
    expect(typeof parsedFit.durationMin).toBe('number');
    expect(parsedFit.durationMin as number).toBeCloseTo(48, 1);
    expect(typeof parsedFit.distanceM).toBe('number');
    expect(parsedFit.distanceM as number).toBeCloseTo(10_000, 0);
    expect(parsedFit.avgHr).toBe(162);
    expect(typeof parsedFit.routePolyline).toBe('string');
    expect((parsedFit.routePolyline as string).length).toBeGreaterThan(0);

    const fitExternalId = sha256Hex(fitBytes);
    expect(fitExternalId).toBe(createHash('sha256').update(fitBytes).digest('hex'));

    const { session } = await loginWithSmsMock(makeUniqueCnPhone(95001));
    const syncRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: uniqueClientId('sc5-hk'),
            clientUpdatedAt: '2026-11-09T06:00:00Z',
            payload: {
              clientId: uniqueClientId('sc5-hk-s'),
              title: 'Apple Watch 晨跑',
              sportSubtype: 'run',
              source: 'healthkit',
              externalId: uniqueClientId('hk-uuid'),
              startedAt: '2026-11-09T05:01:00Z',
              endedAt: '2026-11-09T05:49:00Z',
              durationMin: 48,
              distanceM: 10_000,
              avgHr: 162,
            },
          },
          {
            kind: 'upsert_cardio_session',
            mutationId: uniqueClientId('sc5-fit'),
            clientUpdatedAt: '2026-11-09T06:05:00Z',
            payload: {
              clientId: uniqueClientId('sc5-fit-s'),
              title: 'Garmin 10km FIT',
              sportSubtype: 'run',
              source: 'fit_file',
              externalId: fitExternalId,
              startedAt: '2026-11-09T05:00:00Z',
              endedAt: '2026-11-09T05:48:00Z',
              durationMin: parsedFit.durationMin as number,
              distanceM: parsedFit.distanceM as number,
              avgHr: parsedFit.avgHr as number,
              routePolyline: parsedFit.routePolyline as string,
            },
          },
        ],
      },
    });
    expect(syncRes.status).toBe(200);
    assertSchema(SyncMutationsResponseSchema, syncRes.data, 'Scenario 5 sync');

    const listMergedRes = await apiRequest('GET', '/v1/sessions', {
      token: session.accessToken,
      query: { type: 'cardio' },
    });
    expect(listMergedRes.status).toBe(200);
    const listMerged = assertSchema(SessionPageSchema, listMergedRes.data, 'Scenario 5 merged list');
    expect(listMerged.items).toHaveLength(1);
    expect(listMerged.items[0]!.source).toBe('fit_file');
    const winnerId = listMerged.items[0]!.id;

    const undoRes = await apiRequest('POST', `/v1/sessions/${winnerId}/undo-merge`, {
      token: session.accessToken,
    });
    expect(undoRes.status).toBe(200);
    assertRequestId(undoRes, 'Scenario 5 undo-merge');
    assertSchema(UndoMergeResponseSchema, undoRes.data, 'Scenario 5 undo-merge');

    const listAfterUndoRes = await apiRequest('GET', '/v1/sessions', {
      token: session.accessToken,
      query: { type: 'cardio' },
    });
    expect(listAfterUndoRes.status).toBe(200);
    const listAfterUndo = assertSchema(
      SessionPageSchema,
      listAfterUndoRes.data,
      'Scenario 5 list after undo'
    );
    expect(listAfterUndo.items).toHaveLength(2);
    expect(listAfterUndo.items.every((s) => s.mergedIntoSessionId === null)).toBe(true);
  });
});
