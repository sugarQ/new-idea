import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExerciseDefinition, SessionDetail } from '@forgestride/shared-types';
import seedData from '@forgestride/shared-types/exercises.seed.json';
import { listServerSessionSnapshots, saveServerSessionSnapshot, setSyncKv } from '@/db/repositories';
import { initializeDatabase } from '@/db/sqlite-adapter';
import { exportStrengthWorkoutToHealthKit } from '@/features/workout/healthkit-export';
import {
  getActiveFieldErrorMessages,
  makeLiveFieldKey,
  removeSetFieldErrors,
  setFieldError,
  validateLiveRepsDraft,
  validateLiveWeightDraft,
} from '@/features/workout/live-input-validation';
import { derivePriorStrengthData } from '@/features/workout/prior-history';
import type { ApiClient } from '@/services/api-client';
import { getLocalHealthKitExportedAt, type HealthKitAdapter } from '@/services/healthkit-adapter';
import { useActiveWorkoutStore } from '@/store/activeWorkoutStore';
import { createNodeSqliteTestDb } from './helpers/node-sqlite-db';

function makeStrengthSession(overrides: Partial<SessionDetail> & { clientId: string; id: string }): SessionDetail {
  return {
    sessionType: 'strength',
    sportSubtype: null,
    title: 'Strength',
    source: 'manual',
    externalId: null,
    startedAt: '2026-12-30T08:00:00.000Z',
    endedAt: '2026-12-30T09:00:00.000Z',
    durationSec: 3600,
    sessionRpe: 8,
    loadAu: 80,
    loadConfidence: 'high',
    templateId: null,
    isOfflineCreated: true,
    healthkitExportedAt: null,
    mergedIntoSessionId: null,
    bodyweightSnapshotKg: 75,
    muscleFatigue: {},
    notes: null,
    clientUpdatedAt: '2026-12-30T09:00:00.000Z',
    strengthSets: [],
    cardioMetrics: null,
    createdAt: '2026-12-30T09:00:00.000Z',
    updatedAt: '2026-12-30T09:00:00.000Z',
    ...overrides,
  };
}

describe('M5 Iteration 3 surgical regressions', () => {
  let ctx: ReturnType<typeof createNodeSqliteTestDb>;

  beforeEach(() => {
    ctx = createNodeSqliteTestDb();
    initializeDatabase(ctx.db, 1_000_000);
  });

  afterEach(() => {
    ctx.close();
  });

  it('HK-EXPORT-404: resolves server session UUID before marking HealthKit exported and skips API when unsynced without double-export', async () => {
    const clientUuid = '11111111-1111-4111-8111-111111111111';
    const serverUuid = '22222222-2222-4222-8222-222222222222';
    const hkExport = vi.fn(async () => ({
      exported: true,
      exportedAt: '2026-12-31T10:00:00.000Z',
    }));
    const markApi = vi.fn(async () => ({
      id: serverUuid,
      healthkitExportedAt: '2026-12-31T10:00:00.000Z',
    }));

    const healthKitAdapter = {
      exportStrengthWorkout: hkExport,
    } as unknown as HealthKitAdapter;
    const apiClient = {
      markSessionHealthKitExported: markApi,
    } as unknown as ApiClient;

    const workout = {
      sessionClientId: clientUuid,
      title: 'Leg Day',
      startedAt: '2026-12-31T08:00:00.000Z',
      endedAt: '2026-12-31T09:00:00.000Z',
      durationSec: 3600,
      totalVolumeKg: 5000,
    };

    // Unsynced session: writes HealthKit once, persists local marker, does NOT call API with clientUuid.
    const r1 = await exportStrengthWorkoutToHealthKit({
      db: ctx.db,
      apiClient,
      healthKitAdapter,
      workout,
    });
    expect(r1.status).toBe('awaiting_sync');
    expect(hkExport).toHaveBeenCalledTimes(1);
    expect(markApi).not.toHaveBeenCalled();
    expect(getLocalHealthKitExportedAt(ctx.db, clientUuid)).toBe('2026-12-31T10:00:00.000Z');

    // Sync completes and stores server_session snapshot -> retry uses serverUuid and NEVER double-exports.
    saveServerSessionSnapshot(
      ctx.db,
      makeStrengthSession({ id: serverUuid, clientId: clientUuid })
    );
    const r2 = await exportStrengthWorkoutToHealthKit({
      db: ctx.db,
      apiClient,
      healthKitAdapter,
      workout,
    });
    expect(r2.status).toBe('synced');
    expect(r2.status === 'synced' && r2.serverSessionId).toBe(serverUuid);
    expect(hkExport).toHaveBeenCalledTimes(1);
    expect(markApi).toHaveBeenCalledTimes(1);
    expect(markApi).toHaveBeenCalledWith(serverUuid, '2026-12-31T10:00:00.000Z');
  });

  it('LIVE-ERR-CLOBBER & LIVE-MAX-CLAMP: isolates per-field errors, clears removed set errors, and rejects >999999.99 kg', () => {
    const s1W = makeLiveFieldKey('weight', 's1');
    const s1R = makeLiveFieldKey('reps', 's1');
    const s2W = makeLiveFieldKey('weight', 's2');

    let errors: Record<string, string> = {};
    const badW = validateLiveWeightDraft('abc');
    expect(badW.valid).toBe(false);
    errors = setFieldError(errors, s1W, badW.valid ? null : badW.error);

    // Valid edit on Set 1 reps MUST NOT clear Set 1 weight error.
    const goodR = validateLiveRepsDraft('10');
    expect(goodR.valid).toBe(true);
    errors = setFieldError(errors, s1R, goodR.valid ? null : goodR.error);
    expect(errors[s1W]).toBeTruthy();
    expect(getActiveFieldErrorMessages(errors)).toHaveLength(1);

    // > 999999.99 kg returns explicit error instead of silently clamping.
    const tooHeavy = validateLiveWeightDraft('9999999');
    expect(tooHeavy.valid).toBe(false);
    errors = setFieldError(errors, s2W, tooHeavy.valid ? null : tooHeavy.error);
    expect(Object.keys(errors)).toEqual([s1W, s2W]);

    // Boundary checks: exact 999999.99 kg valid vs 1000000 invalid; reps 0/32768 invalid vs 1/32767 valid.
    expect(validateLiveWeightDraft('999999.99').valid).toBe(true);
    expect(validateLiveWeightDraft('1000000').valid).toBe(false);
    expect(validateLiveRepsDraft('0').valid).toBe(false);
    expect(validateLiveRepsDraft('1').valid).toBe(true);
    expect(validateLiveRepsDraft('32767').valid).toBe(true);
    expect(validateLiveRepsDraft('32768').valid).toBe(false);

    // Removing s2 clears only s2's error; removing s1 unblocks finish.
    errors = removeSetFieldErrors(errors, ['s2']);
    expect(Object.keys(errors)).toEqual([s1W]);
    errors = removeSetFieldErrors(errors, ['s1']);
    expect(Object.keys(errors)).toHaveLength(0);
  });

  it('PRIOR-EDGES: sorts strengthSets by setIndex, skips invalid startedAt, and updates known slug when newer session has null slug', () => {
    const exUuid = '33333333-3333-4333-8333-333333333333';
    const baseSet = {
      exerciseId: exUuid,
      exerciseNameZh: '杠铃深蹲',
      orderIndex: 0,
      setType: 'working' as const,
      rpe: 8,
      isCompleted: true,
      completedAt: '2026-12-20T08:15:00.000Z',
      supersetGroupId: null,
    };

    const older = makeStrengthSession({
      id: 's-old',
      clientId: 'c-old',
      startedAt: '2026-12-01T08:00:00.000Z',
      strengthSets: [
        {
          ...baseSet,
          id: 'st-old-2',
          clientId: 'cst-old-2',
          exerciseSlug: 'barbell_back_squat',
          setIndex: 2,
          weightInputKg: 100,
          weightEffectiveKg: 100,
          reps: 5,
          e1rmKg: 116.67,
        },
        {
          ...baseSet,
          id: 'st-old-1',
          clientId: 'cst-old-1',
          exerciseSlug: 'barbell_back_squat',
          setIndex: 1,
          weightInputKg: 90,
          weightEffectiveKg: 90,
          reps: 8,
          e1rmKg: 114,
        },
      ],
    });

    const corrupt = makeStrengthSession({
      id: 's-bad',
      clientId: 'c-bad',
      startedAt: 'not-a-date',
      strengthSets: [
        {
          ...baseSet,
          id: 'st-bad',
          clientId: 'cst-bad',
          exerciseSlug: 'barbell_back_squat',
          setIndex: 1,
          weightInputKg: 50,
          weightEffectiveKg: 50,
          reps: 5,
          e1rmKg: 58.33,
        },
      ],
    });

    const newerNullSlug = makeStrengthSession({
      id: 's-new',
      clientId: 'c-new',
      startedAt: '2026-12-20T08:00:00.000Z',
      strengthSets: [
        // Deliberately unsorted: setIndex 2 precedes setIndex 1 in array.
        {
          ...baseSet,
          id: 'st-new-2',
          clientId: 'cst-new-2',
          exerciseSlug: null,
          setIndex: 2,
          weightInputKg: 130,
          weightEffectiveKg: 130,
          reps: 5,
          e1rmKg: 151.67,
        },
        {
          ...baseSet,
          id: 'st-new-1',
          clientId: 'cst-new-1',
          exerciseSlug: null,
          setIndex: 1,
          weightInputKg: 110,
          weightEffectiveKg: 110,
          reps: 8,
          e1rmKg: 139.33,
        },
      ],
    });

    const derived = derivePriorStrengthData(ctx.db, [newerNullSlug, corrupt, older]);
    expect(derived.priorByExercise[exUuid]).toEqual({ weightInputKg: 130, reps: 5 });
    expect(derived.priorByExercise.barbell_back_squat).toEqual({ weightInputKg: 130, reps: 5 });
    expect(derived.priorBests.barbell_back_squat?.maxWeightKg).toBe(130);
    expect(derived.priorBests[exUuid]?.maxWeightKg).toBe(130);
  });

  it('HK-EXPORT-DOUBLE-TAP & HK-EXPORT-BAD-SNAPSHOT-ID: deduplicates concurrent exports and rejects blank/non-UUID IDs', async () => {
    const clientUuid = '44444444-4444-4444-8444-444444444444';
    const validServerUuid = '55555555-5555-4555-8555-555555555555';
    let releaseHk!: () => void;
    const hkGate = new Promise<void>((r) => {
      releaseHk = r;
    });
    const hkExport = vi.fn(async () => {
      await hkGate;
      return { exported: true, exportedAt: '2026-12-31T10:00:00.000Z' };
    });
    const markApi = vi.fn(async () => ({
      id: validServerUuid,
      healthkitExportedAt: '2026-12-31T10:00:00.000Z',
    }));

    const healthKitAdapter = { exportStrengthWorkout: hkExport } as unknown as HealthKitAdapter;
    const apiClient = { markSessionHealthKitExported: markApi } as unknown as ApiClient;
    const workout = {
      sessionClientId: clientUuid,
      title: 'Push Day',
      startedAt: '2026-12-31T08:00:00.000Z',
      endedAt: '2026-12-31T09:00:00.000Z',
      durationSec: 3600,
      totalVolumeKg: 4000,
    };

    const p1 = exportStrengthWorkoutToHealthKit({ db: ctx.db, apiClient, healthKitAdapter, workout });
    const p2 = exportStrengthWorkoutToHealthKit({ db: ctx.db, apiClient, healthKitAdapter, workout });
    await new Promise((r) => setTimeout(r, 10));
    releaseHk();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe('awaiting_sync');
    expect(r2.status).toBe('awaiting_sync');
    expect(hkExport).toHaveBeenCalledTimes(1);

    // Empty / whitespace sessionClientId skipped with zero HealthKit write or global key pollution.
    for (const blankId of ['', '   ']) {
      const skipped = await exportStrengthWorkoutToHealthKit({
        db: ctx.db,
        apiClient,
        healthKitAdapter,
        workout: { ...workout, sessionClientId: blankId },
      });
      expect(skipped.status).toBe('skipped');
    }
    expect(hkExport).toHaveBeenCalledTimes(1);
    expect(getLocalHealthKitExportedAt(ctx.db, '')).toBeNull();

    // Corrupt non-UUID / whitespace / numeric snapshot IDs must be treated as awaiting_sync.
    for (const badId of ['   ', 123, 'not-a-uuid']) {
      const cid = `bad-${String(badId).trim() || 'ws'}`;
      setSyncKv(
        ctx.db,
        `server_session:${cid}`,
        JSON.stringify({ id: badId, clientId: cid, sessionType: 'strength', startedAt: '2026-12-31T08:00:00.000Z', strengthSets: [] })
      );
      setSyncKv(ctx.db, `healthkit_exported:${cid}`, '2026-12-31T10:00:00.000Z');
      const res = await exportStrengthWorkoutToHealthKit({
        db: ctx.db,
        apiClient,
        healthKitAdapter,
        workout: { ...workout, sessionClientId: cid },
      });
      expect(res.status).toBe('awaiting_sync');
    }
    expect(markApi).not.toHaveBeenCalled();
  });

  it('PRIOR-CORRUPT-SNAPSHOT-CRASH & tie-breaker: skips null/string strengthSets, ignores NaN/Infinity, and breaks startedAt ties deterministically', () => {
    const exUuid = '66666666-6666-4666-8666-666666666666';
    setSyncKv(
      ctx.db,
      'server_session:c-null-sets',
      JSON.stringify({
        id: 's-null',
        clientId: 'c-null-sets',
        sessionType: 'strength',
        startedAt: '2026-12-20T08:00:00.000Z',
        strengthSets: null,
      })
    );
    setSyncKv(
      ctx.db,
      'server_session:c-str-sets',
      JSON.stringify({
        id: 's-str',
        clientId: 'c-str-sets',
        sessionType: 'strength',
        startedAt: '2026-12-20T08:00:00.000Z',
        strengthSets: 'oops',
      })
    );
    expect(listServerSessionSnapshots(ctx.db)).toHaveLength(0);

    const baseSet = {
      exerciseId: exUuid,
      exerciseSlug: 'barbell_bench_press',
      exerciseNameZh: '杠铃卧推',
      orderIndex: 0,
      setType: 'working' as const,
      rpe: 8,
      isCompleted: true,
      completedAt: '2026-12-20T08:15:00.000Z',
      supersetGroupId: null,
    };

    const poison = makeStrengthSession({
      id: 's-poison',
      clientId: 'c-poison',
      startedAt: '2026-12-19T08:00:00.000Z',
      strengthSets: [
        {
          ...baseSet,
          id: 'st-p1',
          clientId: 'cst-p1',
          setIndex: 1,
          weightInputKg: Number.NaN,
          weightEffectiveKg: Number.NaN,
          reps: 5,
          e1rmKg: Number.POSITIVE_INFINITY,
        },
      ],
    });

    const tieNewer = makeStrengthSession({
      id: 's-tie-1',
      clientId: 'c-tie-1',
      startedAt: '2026-12-20T08:00:00.000Z',
      updatedAt: '2026-12-20T09:00:00.000Z',
      strengthSets: [
        {
          ...baseSet,
          id: 'st-t1',
          clientId: 'cst-t1',
          setIndex: 1,
          weightInputKg: 125,
          weightEffectiveKg: 125,
          reps: 4,
          e1rmKg: 141.67,
        },
      ],
    });

    const tieOlder = makeStrengthSession({
      id: 's-tie-2',
      clientId: 'c-tie-2',
      startedAt: '2026-12-20T08:00:00.000Z',
      updatedAt: '2026-12-20T08:30:00.000Z',
      strengthSets: [
        {
          ...baseSet,
          id: 'st-t2',
          clientId: 'cst-t2',
          setIndex: 1,
          weightInputKg: 95,
          weightEffectiveKg: 95,
          reps: 6,
          e1rmKg: 114,
        },
      ],
    });

    const derived = derivePriorStrengthData(ctx.db, [poison, tieNewer, tieOlder]);
    expect(derived.priorByExercise[exUuid]).toEqual({ weightInputKg: 125, reps: 4 });
    expect(derived.priorBests[exUuid]?.maxWeightKg).toBe(125);
    expect(derived.priorBests[exUuid]?.e1rmKg).toBe(141.67);
    expect(derived.priorBests[exUuid]?.sessionVolumeKg).toBe(570);
    expect(Number.isFinite(derived.priorBests[exUuid]?.maxWeightKg)).toBe(true);
    expect(Number.isFinite(derived.priorBests[exUuid]?.e1rmKg)).toBe(true);
  });

  it('catalogRefreshSeq: prevents slower same-user W/"v1" catalog response from overwriting faster W/"v2"', async () => {
    vi.resetModules();
    const makeExercise = (id: string, nameZh: string) => ({
      id,
      slug: null,
      ownerUserId: '00000000-0000-4000-8000-000000000001',
      nameZh,
      nameEn: nameZh,
      aliases: [],
      category: 'push' as const,
      equipment: 'barbell' as const,
      mechanics: 'compound' as const,
      isUnilateral: false,
      weightMode: 'total' as const,
      bodyweightFactor: 0,
      primaryMuscles: [{ muscleId: 'chest' as const, weight: 1 }],
      secondaryMuscles: [],
      radarAxis: null,
      radarBenchmarkRatio: null,
      defaultRestSec: 90,
      isArchived: false,
      createdAt: '2026-12-31T08:00:00.000Z',
      updatedAt: '2026-12-31T08:00:00.000Z',
    });

    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((r) => {
      releaseSlow = r;
    });
    let callIdx = 0;

    vi.doMock('@/db/sqlite-adapter', async () => {
      const actual = await vi.importActual<typeof import('@/db/sqlite-adapter')>('@/db/sqlite-adapter');
      return {
        ...actual,
        createExpoSqliteAdapter: () => ctx.db,
      };
    });
    vi.doMock('@/services/secure-storage', async () => {
      const actual = await vi.importActual<typeof import('@/services/secure-storage')>(
        '@/services/secure-storage'
      );
      return {
        ...actual,
        createSecureStoreAdapter: () =>
          actual.createInMemoryTokenStorage({
            accessToken: 'tok',
            refreshToken: 'ref',
          }),
      };
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        callIdx += 1;
        if (callIdx === 1) {
          await slowGate;
          return new Response(
            JSON.stringify({
              items: [makeExercise('77777777-7777-4777-8777-777777777771', 'Stale-v1')],
            }),
            { status: 200, headers: { 'content-type': 'application/json', etag: 'W/"v1"' } }
          );
        }
        return new Response(
          JSON.stringify({
            items: [makeExercise('77777777-7777-4777-8777-777777777772', 'Fresh-v2')],
          }),
          { status: 200, headers: { 'content-type': 'application/json', etag: 'W/"v2"' } }
        );
      })
    );

    try {
      const { initializeAppRuntime } = await import('@/features/runtime/app-runtime');
      const runtime = initializeAppRuntime();
      try {
        const pSlow = runtime.refreshExerciseCatalogFromApi();
        const pFast = runtime.refreshExerciseCatalogFromApi();
        await pFast;
        releaseSlow();
        await pSlow;

        expect(runtime.getExerciseCatalog().map((e) => e.nameZh)).toEqual(['Fresh-v2']);
      } finally {
        runtime.dispose();
      }
    } finally {
      vi.unstubAllGlobals();
      vi.doUnmock('@/db/sqlite-adapter');
      vi.doUnmock('@/services/secure-storage');
      vi.resetModules();
    }
  });

  it('healthkit-export falls back to nowIso() on blank exportedAt, and prior-history handles null/shadow extraSessions and Infinity e1rmKg with finite weight', async () => {
    // 1. Blank exportedAt: '' falls back to nowIso() so local marker & API mark stay valid.
    const clientUuid = '88888888-8888-4888-8888-888888888888';
    const serverUuid = '99999999-9999-4999-8999-999999999999';
    const fallbackIso = '2026-12-31T12:34:56.000Z';
    setSyncKv(
      ctx.db,
      `server_session:${clientUuid}`,
      JSON.stringify({
        id: serverUuid,
        clientId: clientUuid,
        sessionType: 'strength',
        startedAt: '2026-12-31T08:00:00.000Z',
        strengthSets: [],
      })
    );
    const markApi = vi.fn(async () => ({ id: serverUuid, healthkitExportedAt: fallbackIso }));
    const res = await exportStrengthWorkoutToHealthKit({
      db: ctx.db,
      apiClient: { markSessionHealthKitExported: markApi } as unknown as ApiClient,
      healthKitAdapter: {
        exportStrengthWorkout: vi.fn(async () => ({ exported: true, exportedAt: '   ' })),
      } as unknown as HealthKitAdapter,
      workout: {
        sessionClientId: clientUuid,
        title: 'Blank ExportedAt',
        startedAt: '2026-12-31T08:00:00.000Z',
        endedAt: '2026-12-31T09:00:00.000Z',
        durationSec: 3600,
        totalVolumeKg: 2000,
      },
      nowIso: () => fallbackIso,
    });
    expect(res.status).toBe('synced');
    if (res.status === 'synced') {
      expect(res.exportedAt).toBe(fallbackIso);
    }
    expect(getLocalHealthKitExportedAt(ctx.db, clientUuid)).toBe(fallbackIso);
    expect(markApi).toHaveBeenCalledWith(serverUuid, fallbackIso);

    // 2. prior-history: extraSessions containing null, corrupt shadow with same clientId,
    //    and a set with finite weightEffectiveKg + Infinity e1rmKg (closes P2/P5).
    const exUuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const validSqlite = makeStrengthSession({
      id: 's-shadow-ok',
      clientId: 'c-shadow',
      startedAt: '2026-12-21T08:00:00.000Z',
      strengthSets: [
        {
          id: 'st-ok-1',
          clientId: 'cst-ok-1',
          exerciseId: exUuid,
          exerciseSlug: 'barbell_deadlift',
          exerciseNameZh: '杠铃硬拉',
          orderIndex: 0,
          setIndex: 1,
          setType: 'working',
          weightInputKg: 140,
          weightEffectiveKg: 140,
          reps: 5,
          rpe: 8,
          e1rmKg: 163.33,
          isCompleted: true,
          completedAt: '2026-12-21T08:15:00.000Z',
          supersetGroupId: null,
        },
      ],
    });
    setSyncKv(ctx.db, 'server_session:c-shadow', JSON.stringify(validSqlite));

    const corruptShadow = {
      ...validSqlite,
      strengthSets: null,
    } as unknown as SessionDetail;
    const finiteWeightInfE1rm = makeStrengthSession({
      id: 's-inf-e1rm',
      clientId: 'c-inf-e1rm',
      startedAt: '2026-12-22T08:00:00.000Z',
      strengthSets: [
        {
          id: 'st-inf-1',
          clientId: 'cst-inf-1',
          exerciseId: exUuid,
          exerciseSlug: 'barbell_deadlift',
          exerciseNameZh: '杠铃硬拉',
          orderIndex: 0,
          setIndex: 1,
          setType: 'working',
          weightInputKg: 150,
          weightEffectiveKg: 150,
          reps: 3,
          rpe: 9,
          e1rmKg: Number.POSITIVE_INFINITY,
          isCompleted: true,
          completedAt: '2026-12-22T08:15:00.000Z',
          supersetGroupId: null,
        },
      ],
    });

    const derived = derivePriorStrengthData(ctx.db, [
      null as unknown as SessionDetail,
      corruptShadow,
      finiteWeightInfE1rm,
    ]);
    expect(derived.priorByExercise[exUuid]).toEqual({ weightInputKg: 150, reps: 3 });
    expect(derived.priorBests[exUuid]?.maxWeightKg).toBe(150);
    expect(derived.priorBests[exUuid]?.e1rmKg).toBe(163.33);
    expect(derived.priorBests[exUuid]?.sessionVolumeKg).toBe(700);
    expect(Number.isFinite(derived.priorBests[exUuid]?.e1rmKg)).toBe(true);
  });

  it('HK-SUMMARY-CROSS-WORKOUT-OVERWRITE & invalid/padded exportedAt hardening', async () => {
    // 1. Cross-workout HealthKit export completion MUST NOT overwrite a newer completed summary.
    const squat = (seedData as ExerciseDefinition[]).find((e) => e.id === 'barbell_back_squat');
    expect(squat).toBeDefined();
    useActiveWorkoutStore.getState().setDeps({
      db: ctx.db,
      nowFn: () => Date.parse('2026-12-31T10:00:00.000Z'),
    });
    const finishOne = (title: string): string => {
      const store = useActiveWorkoutStore.getState();
      const cid = store.startQuickWorkout({
        title,
        bodyweightKg: 75,
        initialExercises: squat ? [squat] : [],
      });
      const ex = useActiveWorkoutStore.getState().exercises[0]!;
      const firstSet = ex.sets[0]!;
      useActiveWorkoutStore.getState().updateSet(ex.instanceId, firstSet.clientId, {
        weightInputKg: 100,
        reps: 5,
      });
      useActiveWorkoutStore.getState().toggleSetComplete(ex.instanceId, firstSet.clientId);
      const summary = useActiveWorkoutStore.getState().finishWorkout({
        catalog: seedData as ExerciseDefinition[],
      });
      expect(summary?.sessionClientId).toBe(cid);
      return cid;
    };

    try {
      const cidA = finishOne('Workout A');
      const cidB = finishOne('Workout B');
      expect(cidA).not.toBe(cidB);
      expect(useActiveWorkoutStore.getState().lastCompletedSummary?.healthkitExportedAt).toBeNull();

      // Late resolution for Workout A and blank IDs MUST leave Workout B untouched.
      useActiveWorkoutStore
        .getState()
        .markSummaryHealthKitExported(cidA, '2026-12-31T10:05:00.000Z');
      useActiveWorkoutStore
        .getState()
        .markSummaryHealthKitExported('   ', '2026-12-31T10:06:00.000Z');
      expect(useActiveWorkoutStore.getState().lastCompletedSummary?.sessionClientId).toBe(cidB);
      expect(useActiveWorkoutStore.getState().lastCompletedSummary?.healthkitExportedAt).toBeNull();

      // Matching (including whitespace-padded) Workout B clientId updates Workout B cleanly.
      useActiveWorkoutStore
        .getState()
        .markSummaryHealthKitExported(`  ${cidB}  `, '2026-12-31T10:10:00.000Z');
      expect(useActiveWorkoutStore.getState().lastCompletedSummary?.healthkitExportedAt).toBe(
        '2026-12-31T10:10:00.000Z'
      );
    } finally {
      useActiveWorkoutStore.getState().discardWorkout();
    }

    // 2. Non-blank unparseable adapter exportedAt ('not-a-date') falls back to nowIso().
    const invalidClientId = '77777777-7777-4777-8777-777777777777';
    const invalidServerId = '66666666-6666-4666-8666-666666666666';
    const fallbackIso = '2026-12-31T13:00:00.000Z';
    setSyncKv(
      ctx.db,
      `server_session:${invalidClientId}`,
      JSON.stringify(makeStrengthSession({ id: invalidServerId, clientId: invalidClientId }))
    );
    const markApiInvalid = vi.fn(async () => ({
      id: invalidServerId,
      healthkitExportedAt: fallbackIso,
    }));
    const invalidRes = await exportStrengthWorkoutToHealthKit({
      db: ctx.db,
      apiClient: { markSessionHealthKitExported: markApiInvalid } as unknown as ApiClient,
      healthKitAdapter: {
        exportStrengthWorkout: vi.fn(async () => ({ exported: true, exportedAt: 'not-a-date' })),
      } as unknown as HealthKitAdapter,
      workout: {
        sessionClientId: invalidClientId,
        title: 'Invalid Date Export',
        startedAt: '2026-12-31T08:00:00.000Z',
        endedAt: '2026-12-31T09:00:00.000Z',
        durationSec: 3600,
        totalVolumeKg: 1000,
      },
      nowIso: () => fallbackIso,
    });
    expect(invalidRes.status).toBe('synced');
    if (invalidRes.status === 'synced') {
      expect(invalidRes.exportedAt).toBe(fallbackIso);
    }
    expect(getLocalHealthKitExportedAt(ctx.db, invalidClientId)).toBe(fallbackIso);
    expect(markApiInvalid).toHaveBeenCalledWith(invalidServerId, fallbackIso);

    // 3. Padded pre-existing sync_kv marker is trimmed before calling markSessionHealthKitExported
    //    without re-invoking healthKitAdapter.exportStrengthWorkout.
    const paddedClientId = '55555555-5555-4555-8555-555555555555';
    const paddedServerId = '44444444-4444-4444-8444-444444444444';
    const trimmedIso = '2026-12-31T11:00:00.000Z';
    setSyncKv(ctx.db, `healthkit_exported:${paddedClientId}`, `  ${trimmedIso}  `);
    setSyncKv(
      ctx.db,
      `server_session:${paddedClientId}`,
      JSON.stringify(makeStrengthSession({ id: paddedServerId, clientId: paddedClientId }))
    );
    const hkExportSpy = vi.fn(async () => ({ exported: true, exportedAt: '2099-01-01T00:00:00.000Z' }));
    const markApiPadded = vi.fn(async () => ({
      id: paddedServerId,
      healthkitExportedAt: trimmedIso,
    }));
    const paddedRes = await exportStrengthWorkoutToHealthKit({
      db: ctx.db,
      apiClient: { markSessionHealthKitExported: markApiPadded } as unknown as ApiClient,
      healthKitAdapter: { exportStrengthWorkout: hkExportSpy } as unknown as HealthKitAdapter,
      workout: {
        sessionClientId: paddedClientId,
        title: 'Padded Marker',
        startedAt: '2026-12-31T08:00:00.000Z',
        endedAt: '2026-12-31T09:00:00.000Z',
        durationSec: 3600,
        totalVolumeKg: 1000,
      },
      nowIso: () => fallbackIso,
    });
    expect(hkExportSpy).not.toHaveBeenCalled();
    expect(paddedRes.status).toBe('synced');
    if (paddedRes.status === 'synced') {
      expect(paddedRes.exportedAt).toBe(trimmedIso);
    }
    expect(markApiPadded).toHaveBeenCalledWith(paddedServerId, trimmedIso);
  });

  it('HK-EXPORT-DATE-PARSE-VS-ISO-SCHEMA: rejects loose/out-of-range timestamps for both adapter output and pre-existing sync_kv markers', async () => {
    const fallbackIso = '2026-12-31T13:00:00.000Z';
    const invalidInputs = [
      '2026-12-31T10:00:00',
      '2026-12-31 10:00:00',
      '2026-12-31',
      '2026',
      '2026-02-31T10:00:00Z',
      '1969-12-31T23:59:59Z',
      '2100-01-01T00:00:00Z',
    ];

    for (const [idx, badInput] of invalidInputs.entries()) {
      const hex = String(idx + 1).padStart(12, '0');
      const clientId = `88888888-8888-4888-8888-${hex}`;
      const serverId = `99999999-9999-4999-9999-${hex}`;
      setSyncKv(
        ctx.db,
        `server_session:${clientId}`,
        JSON.stringify(makeStrengthSession({ id: serverId, clientId }))
      );
      const markApi = vi.fn(async () => ({
        id: serverId,
        healthkitExportedAt: fallbackIso,
      }));
      const res = await exportStrengthWorkoutToHealthKit({
        db: ctx.db,
        apiClient: { markSessionHealthKitExported: markApi } as unknown as ApiClient,
        healthKitAdapter: {
          exportStrengthWorkout: vi.fn(async () => ({ exported: true, exportedAt: badInput })),
        } as unknown as HealthKitAdapter,
        workout: {
          sessionClientId: clientId,
          title: `Bad ISO ${idx}`,
          startedAt: '2026-12-31T08:00:00.000Z',
          endedAt: '2026-12-31T09:00:00.000Z',
          durationSec: 3600,
          totalVolumeKg: 1000,
        },
        nowIso: () => fallbackIso,
      });
      expect(res.status).toBe('synced');
      if (res.status === 'synced') {
        expect(res.exportedAt).toBe(fallbackIso);
      }
      expect(getLocalHealthKitExportedAt(ctx.db, clientId)).toBe(fallbackIso);
      expect(markApi).toHaveBeenCalledWith(serverId, fallbackIso);
    }

    // Valid ISO timestamp with explicit timezone offset is preserved verbatim.
    {
      const validOffset = '2026-12-31T18:00:00+08:00';
      const clientId = '11111111-1111-4111-8111-0000000000aa';
      const serverId = '22222222-2222-4222-8222-0000000000bb';
      setSyncKv(
        ctx.db,
        `server_session:${clientId}`,
        JSON.stringify(makeStrengthSession({ id: serverId, clientId }))
      );
      const markApi = vi.fn(async () => ({
        id: serverId,
        healthkitExportedAt: validOffset,
      }));
      const res = await exportStrengthWorkoutToHealthKit({
        db: ctx.db,
        apiClient: { markSessionHealthKitExported: markApi } as unknown as ApiClient,
        healthKitAdapter: {
          exportStrengthWorkout: vi.fn(async () => ({ exported: true, exportedAt: validOffset })),
        } as unknown as HealthKitAdapter,
        workout: {
          sessionClientId: clientId,
          title: 'Valid Offset Export',
          startedAt: '2026-12-31T08:00:00.000Z',
          endedAt: '2026-12-31T09:00:00.000Z',
          durationSec: 3600,
          totalVolumeKg: 1000,
        },
        nowIso: () => fallbackIso,
      });
      expect(res.status).toBe('synced');
      if (res.status === 'synced') {
        expect(res.exportedAt).toBe(validOffset);
      }
      expect(getLocalHealthKitExportedAt(ctx.db, clientId)).toBe(validOffset);
      expect(markApi).toHaveBeenCalledWith(serverId, validOffset);
    }

    // Invalid pre-existing sync_kv marker falls back to nowIso() on markSessionHealthKitExported
    // without re-invoking HealthKit.
    {
      const clientId = '33333333-3333-4333-8333-0000000000cc';
      const serverId = '44444444-4444-4444-8444-0000000000dd';
      setSyncKv(ctx.db, `healthkit_exported:${clientId}`, '2026-12-31T10:00:00');
      setSyncKv(
        ctx.db,
        `server_session:${clientId}`,
        JSON.stringify(makeStrengthSession({ id: serverId, clientId }))
      );
      const hkSpy = vi.fn(async () => ({ exported: true, exportedAt: '2099-01-01T00:00:00.000Z' }));
      const markApi = vi.fn(async () => ({
        id: serverId,
        healthkitExportedAt: fallbackIso,
      }));
      const res = await exportStrengthWorkoutToHealthKit({
        db: ctx.db,
        apiClient: { markSessionHealthKitExported: markApi } as unknown as ApiClient,
        healthKitAdapter: { exportStrengthWorkout: hkSpy } as unknown as HealthKitAdapter,
        workout: {
          sessionClientId: clientId,
          title: 'Invalid Stored Marker',
          startedAt: '2026-12-31T08:00:00.000Z',
          endedAt: '2026-12-31T09:00:00.000Z',
          durationSec: 3600,
          totalVolumeKg: 1000,
        },
        nowIso: () => fallbackIso,
      });
      expect(hkSpy).not.toHaveBeenCalled();
      expect(res.status).toBe('synced');
      if (res.status === 'synced') {
        expect(res.exportedAt).toBe(fallbackIso);
      }
      expect(markApi).toHaveBeenCalledWith(serverId, fallbackIso);
    }
  });
});
