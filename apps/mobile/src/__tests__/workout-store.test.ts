import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  computeEffectiveWeight,
  computeEpleyE1RM,
} from '@forgestride/science-engine';
import type { ExerciseDefinition, ExerciseRecord } from '@forgestride/shared-types';
import seedData from '@forgestride/shared-types/exercises.seed.json';
import { listOutboxRows } from '@/db/outbox';
import { getDraft, saveDraft } from '@/db/repositories';
import { initializeDatabase } from '@/db/sqlite-adapter';
import {
  normalizeTemplateRepRange,
  pruneOrphanSupersetGroups,
  toggleSupersetWithPrevious,
} from '@/features/workout/template-draft';
import {
  formatWeightModeDisplay,
  rirToRpe,
  rpeToRir,
  useActiveWorkoutStore,
} from '@/store/activeWorkoutStore';
import { createNodeSqliteTestDb } from './helpers/node-sqlite-db';

const ALL_SEED = seedData as ExerciseDefinition[];

const findSeed = (id: string) => {
  const ex = ALL_SEED.find((item) => item.id === id);
  if (!ex) throw new Error(`Missing seed exercise ${id}`);
  return ex;
};

describe('activeWorkoutStore (real node:sqlite draft + Outbox)', () => {
  let ctx: ReturnType<typeof createNodeSqliteTestDb>;
  let clockMs: number;

  beforeEach(() => {
    ctx = createNodeSqliteTestDb();
    initializeDatabase(ctx.db, 1_000_000);
    clockMs = Date.parse('2026-12-31T10:00:00.000Z');
    useActiveWorkoutStore.getState().setDeps({
      db: ctx.db,
      nowFn: () => clockMs,
      haptics: {
        impactLight: vi.fn(async () => {}),
        timerComplete: vi.fn(async () => {}),
        prSuccess: vi.fn(async () => {}),
        selection: vi.fn(async () => {}),
      },
      notifications: {
        requestPermissions: vi.fn(async () => true),
        scheduleRestTimer: vi.fn(async () => 'notif-1'),
        cancelRestTimer: vi.fn(async () => {}),
      },
      onWorkoutEnqueued: vi.fn(),
    });
  });

  afterEach(() => {
    useActiveWorkoutStore.getState().discardWorkout();
    ctx.close();
  });

  it('formats F-21 weight mode badge & unilateral per_hand rep labels clearly', () => {
    const uni = formatWeightModeDisplay('per_hand', true);
    expect(uni.badgeZh).toBe('单手重量 ×2');
    expect(uni.repNoteZh).toContain('单臂/单腿');
    expect(uni.repNoteZh).toContain('每侧');

    const bi = formatWeightModeDisplay('per_hand', false);
    expect(bi.badgeZh).toBe('单手重量 ×2');
    expect(bi.repNoteZh).toContain('×2');

    expect(formatWeightModeDisplay('assisted', false).badgeZh).toBe('自重 − 助力');
    expect(formatWeightModeDisplay('bodyweight_added', false).badgeZh).toBe('自重 + 负重');
  });

  it('converts RPE 6.0-10.0 and RIR 0-4 accurately', () => {
    expect(rpeToRir(8.5)).toBe(1.5);
    expect(rpeToRir(10)).toBe(0);
    expect(rirToRpe(2)).toBe(8);
    expect(rirToRpe(4)).toBe(6);
  });

  it('persists drafts, handles supersets with UUID v4, rest timer +15/-15/skip, and finishes atomically with server rounding parity', () => {
    const squat = findSeed('barbell_back_squat');
    const dbRow = findSeed('single_arm_db_row');

    const sessionId = useActiveWorkoutStore.getState().startQuickWorkout({
      title: '测试混合力量课',
      bodyweightKg: 75,
      initialExercises: [squat, dbRow],
      priorByExercise: {
        barbell_back_squat: { weightInputKg: 100, reps: 6 },
        single_arm_db_row: { weightInputKg: 25, reps: 10 },
      },
    });

    expect(getDraft(ctx.db, sessionId)).not.toBeNull();

    const state1 = useActiveWorkoutStore.getState();
    const exA = state1.exercises[0]!;
    const exB = state1.exercises[1]!;
    expect(exA.sets[0]?.priorPrefill).toEqual({ weightInputKg: 100, reps: 6 });

    const groupId = state1.linkSuperset(exA.instanceId, exB.instanceId);
    expect(groupId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );

    const setA0 = exA.sets[0]!;
    state1.cycleSetType(exA.instanceId, setA0.clientId);
    expect(useActiveWorkoutStore.getState().exercises[0]?.sets[0]?.setType).toBe('dropset');
    state1.updateSet(exA.instanceId, setA0.clientId, {
      setType: 'working',
      weightInputKg: 102.556,
      reps: 5,
      rpe: 8.5,
    });

    useActiveWorkoutStore.getState().toggleSetComplete(exA.instanceId, setA0.clientId);
    expect(useActiveWorkoutStore.getState().lastSupersetSuggestion?.nameZh).toBe(dbRow.nameZh);
    expect(useActiveWorkoutStore.getState().restTimer.isRunning).toBe(true);

    const beforeAdjust = useActiveWorkoutStore.getState().restTimer.remainingSec;
    useActiveWorkoutStore.getState().adjustRestTimer(15);
    expect(useActiveWorkoutStore.getState().restTimer.remainingSec).toBe(beforeAdjust + 15);
    useActiveWorkoutStore.getState().adjustRestTimer(-15);
    expect(useActiveWorkoutStore.getState().restTimer.remainingSec).toBe(beforeAdjust);
    useActiveWorkoutStore.getState().skipRestTimer();
    expect(useActiveWorkoutStore.getState().restTimer.isRunning).toBe(false);

    const setB0 = exB.sets[0]!;
    useActiveWorkoutStore.getState().toggleSetComplete(exB.instanceId, setB0.clientId);

    clockMs += 45 * 60_000;
    const summary = useActiveWorkoutStore.getState().finishWorkout({
      catalog: ALL_SEED,
      priorBests: {
        barbell_back_squat: { e1rmKg: 110, maxWeightKg: 100, sessionVolumeKg: 400 },
      },
      sessionRpe: 8.5,
    });

    expect(summary).not.toBeNull();
    expect(summary!.totalCompletedSets).toBe(2);
    expect(summary!.prs.some((p) => p.exerciseId === 'barbell_back_squat' && p.recordType === 'e1rm')).toBe(true);

    const squatRow = summary!.setBreakdowns.find((r) => r.exerciseId === 'barbell_back_squat')!;
    const expectedWEff = Math.round(computeEffectiveWeight(102.56, 'total', 75, 0) * 100) / 100;
    expect(squatRow.weightEffectiveKg).toBe(expectedWEff);
    expect(squatRow.e1rmKg).toBe(
      Math.round((computeEpleyE1RM(expectedWEff, 5, 'working').value ?? 0) * 100) / 100
    );

    const rowRow = summary!.setBreakdowns.find((r) => r.exerciseId === 'single_arm_db_row')!;
    expect(rowRow.weightEffectiveKg).toBe(50);

    expect(getDraft(ctx.db, sessionId)).toBeNull();
    const outbox = listOutboxRows(ctx.db);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.kind).toBe('upsert_strength_session');
    expect(outbox[0]?.status).toBe('pending');
  });

  it('rounds fractional bodyweight/bodyweight_added wEff to 2dp BEFORE Epley e1RM (auditor revert-proof test)', () => {
    const bwAdded: ExerciseDefinition = {
      id: 'weighted_dips_fractional',
      nameZh: '负重双杠臂屈伸',
      nameEn: 'Weighted Dip',
      aliases: [],
      category: 'push',
      equipment: 'bodyweight',
      mechanics: 'compound',
      isUnilateral: false,
      weightMode: 'bodyweight_added',
      bodyweightFactor: 0.72,
      primaryMuscles: [{ muscleId: 'chest', weight: 1.0 }],
      secondaryMuscles: [],
      defaultRestSec: 90,
      radarAxis: null,
    };

    // 73.33 * 0.72 = 52.7976 -> rounded 2dp = 52.80 BEFORE Epley!
    // At 7 reps: Epley(52.80, 7) = 52.80 * (1 + 7/30) = 65.12 exact.
    // Without round2(wEff): 52.7976 * (1 + 7/30) = 65.11704 -> rounded 65.12.
    // At 12 reps with weightInputKg=0.00: 73.33*0.72=52.7976, Epley factor=1.4 -> 73.91664 (73.92) vs 52.80*1.4=73.92.
    // Choose bw=73.34, factor=0.71, added=0.00, reps=10:
    //   unrounded wEff = 52.0714 -> Epley(52.0714, 10) = 52.0714 * 4/3 = 69.4285 -> round2 = 69.43
    //   rounded wEff = 52.07 -> Epley(52.07, 10) = 52.07 * 4/3 = 69.4266 -> round2 = 69.43
    // Choose bw=73.33, factor=0.72, added=0.01, reps=3:
    //   Wait: find exact input where round2(round2(wEff)*(1+r/30)) !== round2(wEff*(1+r/30))!
    //   bw=75.11, factor=0.73 => 54.8303 (round2=54.83), +10 reps (4/3): 73.107 vs 73.1066
    //   bw=73.33, factor=0.91 => 66.7303 vs 66.73; at reps=15 (1.5):
    //     unrounded: 66.7303 * 1.5 = 100.09545 -> 100.10
    //     rounded:   66.73 * 1.5 = 100.095   -> 100.10
    //   bw=71.23, factor=0.72 => 51.2856? Let's use 52.7949 * 1.3 (reps=9):
    //     bw=73.326 -> rounded 2dp = 73.33 -> 73.33 * 0.72 = 52.7976 (52.80)
    //     Use bw=70.05, factor=0.71 => 49.7355? Wait: 49.7355 * (1 + 1/30)... Let's assert BOTH wEff & e1RM!
    //     With bw=74.99, factor=0.73 => wEff = 54.7427 (round2=54.74); reps=14 -> 1+14/30 = 44/30:
    //       unrounded: 54.7427 * 44 / 30 = 80.28929 -> 80.29
    //       rounded:   54.74   * 44 / 30 = 80.28533 -> 80.29
    //     With bw=74.99, factor=0.73, added=0, reps=15:
    //       unrounded: 54.7427 * 1.5 = 82.11405 -> 82.11
    //       rounded:   54.74   * 1.5 = 82.11    -> 82.11
    //     With bw=74.99, factor=0.73, reps=21 (1.7):
    //       unrounded: 54.7427 * 1.7 = 93.06259 -> 93.06
    //     With bw=74.73, factor=0.69 => 51.5637 (round2=51.56); reps=10 (4/3):
    //       unrounded: 51.5637 * 4/3 = 68.7516 -> 68.75
    //     With bw=74.73, factor=0.69, reps=3 (1.1):
    //       unrounded: 51.5637 * 1.1 = 56.72007
    //     With bw=74.73, factor=0.69, reps=12 (1.4):
    //       unrounded: 51.5637 * 1.4 = 72.18918 -> 72.19
    //     With bw=74.73, factor=0.69, reps=11 (41/30):
    //       unrounded: 51.5637 * 41 / 30 = 70.47039 -> 70.47
    //     With bw=74.73, factor=0.69, reps=15 (1.5):
    //       unrounded: 51.5637 * 1.5 = 77.34555 -> 77.35!
    //       rounded:   51.56   * 1.5 = 77.34    -> 77.34!
    useActiveWorkoutStore.getState().startQuickWorkout({
      title: '自重折算精度测试',
      bodyweightKg: 74.73,
      initialExercises: [{ ...bwAdded, bodyweightFactor: 0.69 }],
    });
    const ex = useActiveWorkoutStore.getState().exercises[0]!;
    const s0 = ex.sets[0]!;
    useActiveWorkoutStore.getState().updateSet(ex.instanceId, s0.clientId, {
      weightInputKg: 0,
      reps: 15,
    });
    useActiveWorkoutStore.getState().toggleSetComplete(ex.instanceId, s0.clientId);

    const summary = useActiveWorkoutStore.getState().finishWorkout({
      catalog: [{ ...bwAdded, bodyweightFactor: 0.69 }],
    });
    const row = summary!.setBreakdowns[0]!;
    expect(row.weightEffectiveKg).toBe(51.56);
    expect(row.e1rmKg).toBe(77.34);
    expect(Math.round((51.5637 * 1.5) * 100) / 100).toBe(77.35);
  });

  it('clamps title <=120, guards NaN sets/drafts/rest timer, fixes UUID priorBests lookup, prunes orphan supersets, and clears lastCompletedSummary on discard', () => {
    const squatRecord: ExerciseRecord = {
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      slug: 'barbell_back_squat',
      ownerUserId: null,
      nameZh: '杠铃深蹲',
      nameEn: 'Barbell Back Squat',
      aliases: ['glsd'],
      category: 'lower',
      equipment: 'barbell',
      mechanics: 'compound',
      isUnilateral: false,
      weightMode: 'total',
      bodyweightFactor: 0,
      primaryMuscles: [{ muscleId: 'quads', weight: 1 }],
      secondaryMuscles: [],
      defaultRestSec: 120,
      radarAxis: 'lower_strength',
      radarBenchmarkRatio: 1.5,
      isArchived: false,
      createdAt: '2026-12-31T08:00:00.000Z',
      updatedAt: '2026-12-31T08:00:00.000Z',
    };
    const dbRow = findSeed('single_arm_db_row');

    const sid = useActiveWorkoutStore.getState().startQuickWorkout({
      title: '力'.repeat(140),
      bodyweightKg: 75,
      initialExercises: [squatRecord, dbRow],
    });
    expect(useActiveWorkoutStore.getState().title.length).toBe(120);
    useActiveWorkoutStore.getState().setTitle('重'.repeat(135));
    expect(useActiveWorkoutStore.getState().title.length).toBe(120);

    // Reject NaN/Infinity set updates.
    const ex0 = useActiveWorkoutStore.getState().exercises[0]!;
    const s0 = ex0.sets[0]!;
    useActiveWorkoutStore.getState().updateSet(ex0.instanceId, s0.clientId, {
      weightInputKg: 100,
      reps: 5,
      rpe: 8,
    });
    useActiveWorkoutStore.getState().updateSet(ex0.instanceId, s0.clientId, {
      weightInputKg: Number.NaN,
      reps: Number.POSITIVE_INFINITY,
      rpe: Number.NaN,
    });
    expect(useActiveWorkoutStore.getState().exercises[0]?.sets[0]).toMatchObject({
      weightInputKg: 100,
      reps: 5,
      rpe: 8,
    });

    // Guard NaN/<=0 rest timer and idle adjustRestTimer.
    useActiveWorkoutStore.getState().startRestTimer(Number.NaN);
    expect(useActiveWorkoutStore.getState().restTimer.isRunning).toBe(false);
    useActiveWorkoutStore.getState().startRestTimer(0);
    expect(useActiveWorkoutStore.getState().restTimer.isRunning).toBe(false);
    useActiveWorkoutStore.getState().startRestTimer(-15);
    expect(useActiveWorkoutStore.getState().restTimer.isRunning).toBe(false);
    useActiveWorkoutStore.getState().adjustRestTimer(-15);
    expect(useActiveWorkoutStore.getState().restTimer.isRunning).toBe(false);

    // Orphan supersetGroupId pruned on removeExercise.
    const ex1 = useActiveWorkoutStore.getState().exercises[1]!;
    useActiveWorkoutStore.getState().linkSuperset(ex0.instanceId, ex1.instanceId);
    useActiveWorkoutStore.getState().removeExercise(ex1.instanceId);
    expect(useActiveWorkoutStore.getState().exercises[0]?.supersetGroupId).toBeNull();

    // priorBests keyed by UUID MUST suppress false PRs.
    useActiveWorkoutStore.getState().toggleSetComplete(ex0.instanceId, s0.clientId);
    const summary = useActiveWorkoutStore.getState().finishWorkout({
      catalog: [squatRecord],
      priorBests: {
        [squatRecord.id]: { e1rmKg: 200, maxWeightKg: 180, sessionVolumeKg: 5000 },
      },
    });
    expect(summary).not.toBeNull();
    expect(summary!.title.length).toBe(120);
    expect(summary!.prs).toHaveLength(0);

    // discardWorkout clears lastCompletedSummary.
    expect(useActiveWorkoutStore.getState().lastCompletedSummary).not.toBeNull();
    useActiveWorkoutStore.getState().discardWorkout();
    expect(useActiveWorkoutStore.getState().lastCompletedSummary).toBeNull();

    // Corrupted draft with null numeric fields sanitizes cleanly on hydrateDraft.
    saveDraft(ctx.db, {
      clientId: sid,
      sessionType: 'strength',
      title: 'x'.repeat(200),
      payload: {
        sessionClientId: sid,
        templateId: null,
        title: 'x'.repeat(200),
        startedAt: '2026-12-31T08:00:00.000Z',
        bodyweightKg: null,
        notes: '',
        exercises: [
          {
            instanceId: 'inst-1',
            exerciseId: squatRecord.id,
            slug: 'barbell_back_squat',
            nameZh: '杠铃深蹲',
            nameEn: 'Squat',
            weightMode: 'total',
            isUnilateral: false,
            bodyweightFactor: 0,
            defaultRestSec: 90,
            supersetGroupId: 'orphan-group',
            sets: [
              {
                clientId: 'set-corrupt',
                setType: 'working',
                weightInputKg: null,
                reps: null,
                rpe: null,
                isCompleted: true,
              },
            ],
          },
        ],
      },
      updatedAt: '2026-12-31T09:00:00.000Z',
    });
    expect(useActiveWorkoutStore.getState().hydrateDraft()).toBe(true);
    const hydrated = useActiveWorkoutStore.getState();
    expect(hydrated.title.length).toBe(120);
    expect(hydrated.bodyweightKg).toBe(75);
    expect(hydrated.exercises[0]?.supersetGroupId).toBeNull();
    expect(hydrated.exercises[0]?.sets[0]).toMatchObject({
      weightInputKg: 0,
      reps: 1,
      rpe: null,
    });
  });

  it('merges mixed slug+UUID priorBests element-wise max, rejects invalid draft startedAt, and ignores non-finite tickRestTimer', () => {
    const squatRecord: ExerciseRecord = {
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      slug: 'barbell_back_squat',
      ownerUserId: null,
      nameZh: '杠铃深蹲',
      nameEn: 'Barbell Back Squat',
      aliases: ['glsd'],
      category: 'lower',
      equipment: 'barbell',
      mechanics: 'compound',
      isUnilateral: false,
      weightMode: 'total',
      bodyweightFactor: 0,
      primaryMuscles: [{ muscleId: 'quads', weight: 1 }],
      secondaryMuscles: [],
      defaultRestSec: 120,
      radarAxis: 'lower_strength',
      radarBenchmarkRatio: 1.5,
      isArchived: false,
      createdAt: '2026-12-31T08:00:00.000Z',
      updatedAt: '2026-12-31T08:00:00.000Z',
    };

    // Mixed slug + UUID where UUID holds higher bests -> 0 false PRs.
    useActiveWorkoutStore.getState().startQuickWorkout({
      title: '混合 priorBests 最高值',
      bodyweightKg: 75,
      initialExercises: [squatRecord],
    });
    let ex = useActiveWorkoutStore.getState().exercises[0]!;
    let s0 = ex.sets[0]!;
    useActiveWorkoutStore.getState().updateSet(ex.instanceId, s0.clientId, {
      weightInputKg: 100,
      reps: 5,
    });
    useActiveWorkoutStore.getState().toggleSetComplete(ex.instanceId, s0.clientId);
    const mixedHigh = useActiveWorkoutStore.getState().finishWorkout({
      catalog: [squatRecord],
      priorBests: {
        barbell_back_squat: { e1rmKg: 100, maxWeightKg: 90, sessionVolumeKg: 400 },
        [squatRecord.id]: { e1rmKg: 200, maxWeightKg: 180, sessionVolumeKg: 5000 },
      },
    });
    expect(mixedHigh?.prs).toHaveLength(0);

    // Mixed partial fields across slug & UUID -> 0 false PRs.
    useActiveWorkoutStore.getState().startQuickWorkout({
      title: '混合 priorBests 分字段',
      bodyweightKg: 75,
      initialExercises: [squatRecord],
    });
    ex = useActiveWorkoutStore.getState().exercises[0]!;
    s0 = ex.sets[0]!;
    useActiveWorkoutStore.getState().updateSet(ex.instanceId, s0.clientId, {
      weightInputKg: 100,
      reps: 5,
    });
    useActiveWorkoutStore.getState().toggleSetComplete(ex.instanceId, s0.clientId);
    const mixedPartial = useActiveWorkoutStore.getState().finishWorkout({
      catalog: [squatRecord],
      priorBests: {
        barbell_back_squat: { e1rmKg: 200 },
        [squatRecord.id]: { maxWeightKg: 180, sessionVolumeKg: 5000 },
      },
    });
    expect(mixedPartial?.prs).toHaveLength(0);

    // tickRestTimer(NaN) must not poison remainingSec.
    useActiveWorkoutStore.getState().startRestTimer(60);
    const beforeTick = useActiveWorkoutStore.getState().restTimer.remainingSec;
    useActiveWorkoutStore.getState().tickRestTimer(Number.NaN);
    expect(useActiveWorkoutStore.getState().restTimer.isRunning).toBe(true);
    expect(useActiveWorkoutStore.getState().restTimer.remainingSec).toBe(beforeTick);
    expect(Number.isFinite(useActiveWorkoutStore.getState().restTimer.remainingSec)).toBe(true);

    // hydrateDraft rejects corrupt startedAt so finishWorkout never throws RangeError.
    useActiveWorkoutStore.getState().discardWorkout();
    saveDraft(ctx.db, {
      clientId: 'bad-start-draft',
      sessionType: 'strength',
      title: 'Corrupt Start',
      payload: {
        sessionClientId: 'bad-start-draft',
        templateId: null,
        title: 'Corrupt Start',
        startedAt: 'not-a-date',
        bodyweightKg: 75,
        notes: '',
        exercises: [],
      },
      updatedAt: '2026-12-31T09:00:00.000Z',
    });
    expect(useActiveWorkoutStore.getState().hydrateDraft()).toBe(false);
    expect(useActiveWorkoutStore.getState().sessionClientId).toBeNull();
  });

  it('filters invalid weightMode in hydrateDraft, clamps extreme timer inputs, handles nowFn NaN, and caps per_hand at 999999.99', () => {
    // 1. Invalid weightMode rejected cleanly on hydrateDraft (never reaches finishWorkout as NaN).
    useActiveWorkoutStore.getState().discardWorkout();
    saveDraft(ctx.db, {
      clientId: 'bad-mode-draft',
      sessionType: 'strength',
      title: 'Bad Mode',
      payload: {
        sessionClientId: 'bad-mode-draft',
        templateId: null,
        title: 'Bad Mode',
        startedAt: '2026-12-31T08:00:00.000Z',
        bodyweightKg: 75,
        notes: '',
        exercises: [
          {
            instanceId: 'inst-bad',
            exerciseId: 'ex-bad',
            slug: null,
            nameZh: '异常动作',
            nameEn: 'Bad',
            weightMode: 'bogus_mode',
            isUnilateral: false,
            bodyweightFactor: 0,
            defaultRestSec: 90,
            supersetGroupId: null,
            sets: [
              {
                clientId: 's-bad',
                setType: 'working',
                weightInputKg: 100,
                reps: 5,
                rpe: 8,
                isCompleted: true,
              },
            ],
          },
        ],
      },
      updatedAt: '2026-12-31T09:00:00.000Z',
    });
    expect(useActiveWorkoutStore.getState().hydrateDraft()).toBe(true);
    expect(useActiveWorkoutStore.getState().exercises).toHaveLength(0);
    expect(useActiveWorkoutStore.getState().finishWorkout()).toBeNull();

    // 2. tickRestTimer(-1) ignored; adjustRestTimer(1e15) clamped to 600s.
    useActiveWorkoutStore.getState().startRestTimer(60);
    useActiveWorkoutStore.getState().tickRestTimer(-1);
    expect(useActiveWorkoutStore.getState().restTimer.remainingSec).toBe(60);
    useActiveWorkoutStore.getState().adjustRestTimer(1e15);
    expect(useActiveWorkoutStore.getState().restTimer.remainingSec).toBe(600);
    expect(useActiveWorkoutStore.getState().restTimer.durationSec).toBe(600);

    // 3. per_hand 600000 x 5 clamped to PG_DECIMAL_8_2_MAX (999999.99) for API parity.
    const perHandEx: ExerciseRecord = {
      id: '88888888-8888-4888-8888-888888888888',
      slug: null,
      ownerUserId: null,
      nameZh: '巨重哑铃卧推',
      nameEn: 'Huge Dumbbell Press',
      aliases: [],
      category: 'push',
      equipment: 'dumbbell',
      mechanics: 'compound',
      isUnilateral: false,
      weightMode: 'per_hand',
      bodyweightFactor: 0,
      primaryMuscles: [{ muscleId: 'chest', weight: 1 }],
      secondaryMuscles: [],
      defaultRestSec: 90,
      radarAxis: null,
      radarBenchmarkRatio: null,
      isArchived: false,
      createdAt: '2026-12-31T08:00:00.000Z',
      updatedAt: '2026-12-31T08:00:00.000Z',
    };
    useActiveWorkoutStore.getState().startQuickWorkout({
      title: 'Clamp Parity',
      bodyweightKg: 75,
      initialExercises: [perHandEx],
    });
    const ex = useActiveWorkoutStore.getState().exercises[0]!;
    const s0 = ex.sets[0]!;
    useActiveWorkoutStore.getState().updateSet(ex.instanceId, s0.clientId, {
      weightInputKg: 600000,
      reps: 5,
    });
    useActiveWorkoutStore.getState().toggleSetComplete(ex.instanceId, s0.clientId);

    // 4. nowFn returning NaN must not crash finishWorkout with RangeError.
    useActiveWorkoutStore.getState().setDeps({ nowFn: () => Number.NaN });
    const summary = useActiveWorkoutStore.getState().finishWorkout({ catalog: [perHandEx] });
    expect(summary).not.toBeNull();
    expect(Number.isFinite(Date.parse(summary!.endedAt))).toBe(true);
    expect(summary!.setBreakdowns[0]?.weightEffectiveKg).toBe(999999.99);
    expect(summary!.setBreakdowns[0]?.e1rmKg).toBe(999999.99);
    useActiveWorkoutStore.getState().setDeps({ nowFn: () => clockMs });
  });

  it('T5-6/7/14: clamps template rep range, prunes orphan supersets on link/toggle/remove, and sanitizes hydrateDraft fields', () => {
    // T5-6: targetRepMin > 200 must clamp BOTH targetRepMin and targetRepMax to 200
    expect(normalizeTemplateRepRange('250', '12')).toEqual({
      targetRepMin: 200,
      targetRepMax: 200,
    });
    expect(normalizeTemplateRepRange('0', '0')).toEqual({
      targetRepMin: 8,
      targetRepMax: 12,
    });

    // T5-7 (template helpers): re-linking item C from group g2 into g1 clears orphan D
    const tplItems = [
      { key: 'a', supersetGroupId: 'g1' },
      { key: 'b', supersetGroupId: 'g1' },
      { key: 'c', supersetGroupId: 'g2' },
      { key: 'd', supersetGroupId: 'g2' },
    ];
    const relinked = toggleSupersetWithPrevious(tplItems, 2, () => 'g-new');
    expect(relinked.map((x) => x.supersetGroupId)).toEqual(['g1', 'g1', 'g1', null]);
    const unlinked = toggleSupersetWithPrevious(
      [
        { key: 'a', supersetGroupId: 'g1' },
        { key: 'b', supersetGroupId: 'g1' },
      ],
      1,
      () => 'g-new'
    );
    expect(unlinked.map((x) => x.supersetGroupId)).toEqual([null, null]);
    const removed = pruneOrphanSupersetGroups([{ key: 'a', supersetGroupId: 'g1' }]);
    expect(removed[0]?.supersetGroupId).toBeNull();

    // T5-7 (activeWorkoutStore.linkSuperset): merging A (g1) with C (g2) orphans D -> null
    const store = useActiveWorkoutStore.getState();
    const bench = findSeed('barbell_bench_press');
    store.startQuickWorkout({
      bodyweightKg: 75,
      initialExercises: [bench, bench, bench, bench],
    });
    const exs0 = useActiveWorkoutStore.getState().exercises;
    store.linkSuperset(exs0[0]!.instanceId, exs0[1]!.instanceId);
    store.linkSuperset(exs0[2]!.instanceId, exs0[3]!.instanceId);
    const g1 = useActiveWorkoutStore.getState().exercises[0]!.supersetGroupId;
    store.linkSuperset(exs0[0]!.instanceId, exs0[2]!.instanceId);
    const exsAfter = useActiveWorkoutStore.getState().exercises;
    expect(exsAfter[0]?.supersetGroupId).toBe(g1);
    expect(exsAfter[1]?.supersetGroupId).toBe(g1);
    expect(exsAfter[2]?.supersetGroupId).toBe(g1);
    expect(exsAfter[3]?.supersetGroupId).toBeNull();

    // T5-14: hydrateDraft sanitizes negative/NaN bodyweightFactor and defaultRestSec
    const badDraft = {
      sessionClientId: 'draft-t5-14',
      templateId: null,
      title: 'Draft Sanitize',
      startedAt: '2026-12-31T09:00:00.000Z',
      bodyweightKg: 75,
      notes: '',
      exercises: [
        {
          instanceId: 'inst-1',
          exerciseId: bench.id,
          slug: bench.id,
          nameZh: bench.nameZh,
          nameEn: bench.nameEn,
          weightMode: 'bodyweight',
          isUnilateral: false,
          bodyweightFactor: -0.5,
          defaultRestSec: -30.7,
          supersetGroupId: null,
          sets: [],
        },
        {
          instanceId: 'inst-2',
          exerciseId: bench.id,
          slug: bench.id,
          nameZh: bench.nameZh,
          nameEn: bench.nameEn,
          weightMode: 'total',
          isUnilateral: false,
          bodyweightFactor: Number.NaN,
          defaultRestSec: null,
          supersetGroupId: null,
          sets: [],
        },
      ],
    };
    saveDraft(ctx.db, {
      clientId: 'draft-t5-14',
      sessionType: 'strength',
      title: 'Draft Sanitize',
      payload: badDraft,
      updatedAt: '2026-12-31T10:01:00.000Z',
    });
    expect(store.hydrateDraft()).toBe(true);
    expect(useActiveWorkoutStore.getState().sessionClientId).toBe('draft-t5-14');
    const hydrated = useActiveWorkoutStore.getState().exercises;
    expect(hydrated[0]?.bodyweightFactor).toBe(0);
    expect(hydrated[0]?.defaultRestSec).toBe(0);
    expect(hydrated[1]?.bodyweightFactor).toBe(0);
    expect(hydrated[1]?.defaultRestSec).toBe(90);

    // startFromTemplate prunes orphan supersetGroupId when its paired exercise is missing from catalog
    const squat = findSeed('barbell_back_squat');
    const sharedGroup = '11111111-2222-4333-8444-555555555555';
    store.startFromTemplate({
      template: {
        id: '99999999-0000-4000-8000-000000000001',
        userId: '99999999-0000-4000-8000-000000000002',
        name: 'Orphan Superset Template',
        description: null,
        targetType: 'strength',
        sortOrder: 0,
        exercises: [
          {
            id: '99999999-0000-4000-8000-000000000011',
            exerciseId: '99999999-0000-4000-8000-000000000111',
            exerciseSlug: squat.id,
            orderIndex: 0,
            supersetGroupId: sharedGroup,
            targetSets: 3,
            targetRepMin: 8,
            targetRepMax: 10,
            restSec: 90,
            notes: null,
          },
          {
            id: '99999999-0000-4000-8000-000000000012',
            exerciseId: '99999999-0000-4000-8000-000000000222',
            exerciseSlug: 'removed_custom_exercise',
            orderIndex: 1,
            supersetGroupId: sharedGroup,
            targetSets: 3,
            targetRepMin: 8,
            targetRepMax: 10,
            restSec: 90,
            notes: null,
          },
        ],
        createdAt: '2026-12-31T08:00:00.000Z',
        updatedAt: '2026-12-31T08:00:00.000Z',
      },
      catalog: [squat],
      bodyweightKg: 75,
    });
    expect(useActiveWorkoutStore.getState().exercises).toHaveLength(1);
    expect(useActiveWorkoutStore.getState().exercises[0]?.supersetGroupId).toBeNull();
  });
});

