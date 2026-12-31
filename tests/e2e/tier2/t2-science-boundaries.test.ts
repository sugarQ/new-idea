import { describe, expect, it } from 'vitest';
import seedData from '@forgestride/shared-types/exercises.seed.json' with { type: 'json' };
import type { ExerciseDefinition } from '@forgestride/shared-types';
import {
  ACWR_COLD_START_DAYS,
  ACWR_CTL_FLOOR,
  classifyAcwrStatus,
  computeCardioIntensityFactor,
  computeCardioMuscleFatigue,
  computeCardioSessionLoad,
  computeEffectiveWeight,
  computeEpleyE1RM,
  computeHRR,
  computeHexagonRadar,
  computeRpeAdjustedE1RM,
  computeRpeMultiplier,
  computeStrengthMuscleFatigue,
  computeStrengthSessionLoad,
  computeVDOT,
  detectStrengthPRs,
  evaluateInterferenceRules,
  isEligibleForEfPR,
  resolveTier,
  stepEwmaLoad,
} from '@forgestride/science-engine';
import { loadScienceEngine, requirePublicFn } from '../helpers/public-exports';
import { GOLDEN_A_PROFILE, buildExerciseMap } from '../helpers/test-data';

const exerciseMap = buildExerciseMap(seedData as ExerciseDefinition[]);

describe('Tier 2 — Science Engine Boundaries & Corner Cases', () => {
  it.each([
    { score: -10, expected: 'iron' },
    { score: 0, expected: 'iron' },
    { score: 24.99995, expected: 'iron' },
    { score: 25.0, expected: 'bronze' },
    { score: 39.99995, expected: 'bronze' },
    { score: 40.0, expected: 'silver' },
    { score: 54.99995, expected: 'silver' },
    { score: 55.0, expected: 'gold' },
    { score: 69.99995, expected: 'gold' },
    { score: 70.0, expected: 'platinum' },
    { score: 81.99995, expected: 'platinum' },
    { score: 82.0, expected: 'diamond' },
    { score: 91.99995, expected: 'diamond' },
    { score: 92.0, expected: 'apex' },
    { score: 100.0, expected: 'apex' },
    { score: 120.0, expected: 'apex' },
  ])('[F-48] resolveTier($score) === $expected (no .99995 gap falling through to apex)', ({ score, expected }) => {
    expect(resolveTier(score).id).toBe(expected);
  });

  it.each([
    { w: 100, reps: 1, setType: 'working' as const, expected: 100 },
    { w: 100, reps: 15, setType: 'working' as const, expected: 150 },
    { w: 100, reps: 16, setType: 'working' as const, expected: null },
    { w: 100, reps: 5, setType: 'warmup' as const, expected: null },
    { w: 100, reps: 5, setType: 'dropset' as const, expected: null },
    { w: 100, reps: 5, setType: 'failure' as const, expected: null },
  ])('[F-19] computeEpleyE1RM($w, $reps, $setType) === $expected', ({ w, reps, setType, expected }) => {
    const res = computeEpleyE1RM(w, reps, setType);
    if (expected === null) {
      expect(res.value).toBeNull();
    } else {
      expect(res.value).toBeCloseTo(expected, 6);
    }
  });

  it.each([
    { setType: 'warmup' as const, rpe: 10, expected: 0 },
    { setType: 'working' as const, rpe: undefined, expected: 1.0 },
    { setType: 'dropset' as const, rpe: undefined, expected: 1.16 },
    { setType: 'failure' as const, rpe: undefined, expected: 1.2 },
    { setType: 'working' as const, rpe: 1.0, expected: 0.45 },
    { setType: 'working' as const, rpe: 3.0, expected: 0.45 },
    { setType: 'working' as const, rpe: 5.0, expected: 0.45 },
    { setType: 'working' as const, rpe: 5.5, expected: 0.55 },
  ])('[F-22] computeRpeMultiplier($setType, $rpe) === $expected', ({ setType, rpe, expected }) => {
    expect(computeRpeMultiplier(setType, rpe)).toBeCloseTo(expected, 6);
  });

  it('[F-21] Assisted effective weight clamps at 0 and zero W_eff never emits strength PRs', () => {
    expect(computeEffectiveWeight(40, 'assisted', 30, 1.0)).toBe(0);
    expect(computeRpeAdjustedE1RM(100, 6, 5.5, 'working')).toBeNull();

    const prs = detectStrengthPRs(
      [
        {
          exerciseId: 'assisted_pull_up',
          setIndex: 1,
          setType: 'working',
          weightInputKg: 100, // exceeds 55kg BW -> W_eff = 0
          reps: 8,
          isCompleted: true,
        },
      ],
      exerciseMap,
      55,
      {}
    );
    expect(prs).toEqual([]);
  });

  it('[F-21] Strength fatigue saturates asymptotically <= 100 under extreme 50-set volume', () => {
    const sets = Array.from({ length: 50 }, (_, i) => ({
      exerciseId: 'barbell_back_squat',
      setIndex: i + 1,
      setType: 'working' as const,
      weightInputKg: 100,
      reps: 5,
      rpe: 10,
      isCompleted: true,
    }));
    const res = computeStrengthMuscleFatigue(sets, exerciseMap, 75);
    expect(res.fatigueByMuscle.quads!).toBeLessThanOrEqual(100);
    expect(res.fatigueByMuscle.quads!).toBeGreaterThan(99);
  });

  it.each([
    { hrr: 0.0, expectedGamma: 0.85 },
    { hrr: 0.6999, expectedGamma: 0.85 },
    { hrr: 0.7, expectedGamma: 1.05 },
    { hrr: 0.7699, expectedGamma: 1.05 },
    { hrr: 0.77, expectedGamma: 1.25 },
    { hrr: 0.8899, expectedGamma: 1.25 },
    { hrr: 0.89, expectedGamma: 1.45 },
    { hrr: 1.0, expectedGamma: 1.45 },
  ])('[F-38] HRR=$hrr maps to cardio intensity factor γ=$expectedGamma', ({ hrr, expectedGamma }) => {
    expect(computeCardioIntensityFactor(hrr)).toBe(expectedGamma);
  });

  it('[F-38] HR-less cardio intensity defaults to rpe=6.5 (1.12) and clamps [0.75, 1.45] (rpe=10 reaches 1.40); invalid HRR range yields 0', () => {
    expect(computeCardioIntensityFactor(undefined, undefined)).toBeCloseTo(1.12, 6);
    expect(computeCardioIntensityFactor(undefined, 1)).toBeCloseTo(0.75, 6);
    expect(computeCardioIntensityFactor(undefined, 10)).toBeCloseTo(1.4, 6);
    expect(computeHRR(150, 180, 180)).toBe(0);
    expect(computeHRR(150, 190, 180)).toBe(0);
  });

  it('[F-38] Missing distance defaults: run=durationMin/6 km, hike=durationMin/12 km, hyrox/other=90*γ', () => {
    const profile = GOLDEN_A_PROFILE; // HRR=0.75 at avgHr=158.5
    expect(computeCardioMuscleFatigue({ sportSubtype: 'run', durationMin: 60, avgHr: 158.5 }, profile).baseImpact).toBeCloseTo(147, 2);
    expect(computeCardioMuscleFatigue({ sportSubtype: 'hike', durationMin: 60, avgHr: 158.5 }, profile).baseImpact).toBeCloseTo(39.375, 3);
    expect(computeCardioMuscleFatigue({ sportSubtype: 'hyrox', durationMin: 60, avgHr: 158.5 }, profile).baseImpact).toBeCloseTo(94.5, 2);
    expect(computeCardioMuscleFatigue({ sportSubtype: 'other', durationMin: 60, avgHr: 158.5 }, profile).baseImpact).toBeCloseTo(94.5, 2);
  });

  it('[F-38] Karvonen 5-zone HR sample binning uses exact [0.60, 0.70, 0.80, 0.90) cutoffs', async () => {
    const engine = await loadScienceEngine();
    const binFn = requirePublicFn<
      (samples: ReadonlyArray<{ hr: number; durationSec: number }>, hrRest: number, hrMax: number) => {
        z1: number; z2: number; z3: number; z4: number; z5: number;
      }
    >(engine, '@forgestride/science-engine', 'binHrSamplesIntoZones');

    // hrRest=100, hrMax=200 => HRR = (hr - 100) / 100
    const zones = binFn(
      [
        { hr: 159.99, durationSec: 10 }, // z1
        { hr: 160, durationSec: 20 }, // z2
        { hr: 169.99, durationSec: 30 }, // z2
        { hr: 170, durationSec: 40 }, // z3
        { hr: 179.99, durationSec: 50 }, // z3
        { hr: 180, durationSec: 60 }, // z4
        { hr: 189.99, durationSec: 70 }, // z4
        { hr: 190, durationSec: 80 }, // z5
      ],
      100,
      200
    );
    expect(zones).toEqual({ z1: 10, z2: 50, z3: 90, z4: 130, z5: 80 });
  });

  it('[F-41] Banister 60m HRR=0.82 anchors, Edwards /60*0.42 cap 250, rTSS-lite IF clamp [0.5, 1.3], sRPE cap 250, L_str cap 200', () => {
    // male: hrRest=100, hrMax=200, avgHr=182 -> HRR=0.82
    expect(computeCardioSessionLoad({ durationMin: 60, avgHr: 182 }, { sex: 'male', hrRest: 100, hrMax: 200 }).value).toBeCloseTo(98.8124, 3);
    expect(computeCardioSessionLoad({ durationMin: 60, avgHr: 182 }, { sex: 'female', hrRest: 100, hrMax: 200 }).value).toBeCloseTo(96.5968, 3);
    expect(computeCardioSessionLoad({ durationMin: 60, avgHr: 182 }, { sex: 'unspecified', hrRest: 100, hrMax: 200 }).value).toBeCloseTo(97.8187, 3);

    // Edwards cap at 250
    expect(computeCardioSessionLoad({ durationMin: 200, hrZonesSec: { z1: 0, z2: 0, z3: 0, z4: 0, z5: 12000 } }, GOLDEN_A_PROFILE).value).toBe(250);

    // rTSS-lite clamps [0.5, 1.3] and cap 250
    expect(computeCardioSessionLoad({ durationMin: 60, distanceM: 4000 }, GOLDEN_A_PROFILE).value).toBeCloseTo(25, 4);
    expect(computeCardioSessionLoad({ durationMin: 60, distanceM: 20000 }, GOLDEN_A_PROFILE).value).toBeCloseTo(169, 4);
    expect(computeCardioSessionLoad({ durationMin: 180, distanceM: 60000 }, GOLDEN_A_PROFILE).value).toBe(250);

    // sRPE cap 250
    expect(computeCardioSessionLoad({ durationMin: 200, rpe: 10 }, GOLDEN_A_PROFILE).value).toBe(250);

    // L_str cap 200
    const heavySets = Array.from({ length: 10 }, (_, i) => ({
      exerciseId: 'barbell_back_squat',
      setIndex: i + 1,
      setType: 'failure' as const,
      weightInputKg: 100,
      reps: 5,
      isCompleted: true,
    }));
    expect(computeStrengthSessionLoad(180, heavySets, 10).value).toBe(200);
  });

  it('[F-43] EWMA cold-start boundary day 13 vs 14, CTL floor 25, and exact ACWR cutoffs', () => {
    expect(ACWR_COLD_START_DAYS).toBe(14);
    expect(ACWR_CTL_FLOOR).toBe(25);

    const day13 = stepEwmaLoad({ prevAtl: 0, prevCtl: 0, dailyTotalLoadAu: 40, daysSinceFirstWorkout: 13 });
    expect(day13.status).toBe('calibrating');
    expect(day13.acwrDisplay).toBeNull();

    const day14 = stepEwmaLoad({ prevAtl: 0, prevCtl: 0, dailyTotalLoadAu: 40, daysSinceFirstWorkout: 14 });
    expect(day14.atl).toBeCloseTo(10, 4);
    expect(day14.rawAcwr).toBeCloseTo(0.4, 4); // 10 / floor(25)
    expect(day14.status).toBe('undertraining');
    expect(day14.acwrDisplay).not.toBeNull();

    expect(classifyAcwrStatus(0.799, 14)).toBe('undertraining');
    expect(classifyAcwrStatus(0.8, 14)).toBe('optimal');
    expect(classifyAcwrStatus(1.3, 14)).toBe('optimal');
    expect(classifyAcwrStatus(1.301, 14)).toBe('caution');
    expect(classifyAcwrStatus(1.5, 14)).toBe('caution');
    expect(classifyAcwrStatus(1.501, 14)).toBe('danger');
  });

  it('[F-44] INT_01..INT_04 exact inclusive/exclusive edge thresholds', () => {
    const int01Hit = evaluateInterferenceRules({
      acwrStatus: 'optimal',
      rawAcwr: 1.0,
      last3DaysTotalLoadAu: 150,
      recentHeavyLowerSession: { hoursAgo: 24, maxQuadOrHamInitialFatigue: 60 },
      highIntensityRun: { hrr: 0.77, distanceKm: 5, intensityFactor: 1.25 },
    });
    expect(int01Hit.some((w) => w.ruleId === 'INT_01_LEG_HI_RUN')).toBe(true);

    const int01Miss = evaluateInterferenceRules({
      acwrStatus: 'optimal',
      rawAcwr: 1.0,
      last3DaysTotalLoadAu: 150,
      recentHeavyLowerSession: { hoursAgo: 24.1, maxQuadOrHamInitialFatigue: 60 },
      highIntensityRun: { hrr: 0.77, distanceKm: 5, intensityFactor: 1.25 },
    });
    expect(int01Miss.some((w) => w.ruleId === 'INT_01_LEG_HI_RUN')).toBe(false);

    const int02Exact = evaluateInterferenceRules({
      acwrStatus: 'caution',
      rawAcwr: 1.5,
      last3DaysTotalLoadAu: 220,
    });
    expect(int02Exact.some((w) => w.ruleId === 'INT_02_OVERREACH')).toBe(false);

    const int02Hit = evaluateInterferenceRules({
      acwrStatus: 'danger',
      rawAcwr: 1.501,
      last3DaysTotalLoadAu: 220,
    });
    expect(int02Hit.some((w) => w.ruleId === 'INT_02_OVERREACH')).toBe(true);

    const int02SuppressedCold = evaluateInterferenceRules({
      acwrStatus: 'calibrating',
      rawAcwr: 1.9,
      last3DaysTotalLoadAu: 300,
    });
    expect(int02SuppressedCold.some((w) => w.ruleId === 'INT_02_OVERREACH')).toBe(false);

    const int03Hit = evaluateInterferenceRules({
      acwrStatus: 'optimal',
      rawAcwr: 1.0,
      last3DaysTotalLoadAu: 150,
      recentHeavyRunBeforeLegs: { hoursAgo: 18, baseRunImpact: 140, upcomingPrimaryLegSession: true },
    });
    expect(int03Hit.some((w) => w.ruleId === 'INT_03_HI_RUN_BEFORE_LEG')).toBe(true);

    const int03MissHours = evaluateInterferenceRules({
      acwrStatus: 'optimal',
      rawAcwr: 1.0,
      last3DaysTotalLoadAu: 150,
      recentHeavyRunBeforeLegs: { hoursAgo: 18.1, baseRunImpact: 140, upcomingPrimaryLegSession: true },
    });
    expect(int03MissHours.some((w) => w.ruleId === 'INT_03_HI_RUN_BEFORE_LEG')).toBe(false);

    const int03MissImpact = evaluateInterferenceRules({
      acwrStatus: 'optimal',
      rawAcwr: 1.0,
      last3DaysTotalLoadAu: 150,
      recentHeavyRunBeforeLegs: { hoursAgo: 18, baseRunImpact: 139.9, upcomingPrimaryLegSession: true },
    });
    expect(int03MissImpact.some((w) => w.ruleId === 'INT_03_HI_RUN_BEFORE_LEG')).toBe(false);

    const int04MissRatio = evaluateInterferenceRules({
      acwrStatus: 'optimal',
      rawAcwr: 1.0,
      last3DaysTotalLoadAu: 150,
      last14DaysCardioRatio: 0.75,
      maxMainLiftE1rmDropPct4w: 3.0,
    });
    expect(int04MissRatio.some((w) => w.ruleId === 'INT_04_CARDIO_CROWDING')).toBe(false);

    const int04MissDrop = evaluateInterferenceRules({
      acwrStatus: 'optimal',
      rawAcwr: 1.0,
      last3DaysTotalLoadAu: 150,
      last14DaysCardioRatio: 0.751,
      maxMainLiftE1rmDropPct4w: 2.9,
    });
    expect(int04MissDrop.some((w) => w.ruleId === 'INT_04_CARDIO_CROWDING')).toBe(false);

    const int04Hit = evaluateInterferenceRules({
      acwrStatus: 'optimal',
      rawAcwr: 1.0,
      last3DaysTotalLoadAu: 150,
      last14DaysCardioRatio: 0.751,
      maxMainLiftE1rmDropPct4w: 3.0,
    });
    expect(int04Hit.some((w) => w.ruleId === 'INT_04_CARDIO_CROWDING')).toBe(true);
  });

  it('[F-46][F-51] VDOT 3km floor, EF eligibility edges, and ±0.5% cardio milestones avoiding IEEE-754 traps', async () => {
    expect(computeVDOT(2999, 15)).toBeNull();
    expect(computeVDOT(3000, 15)).not.toBeNull();
    expect(computeVDOT(5000, 0)).toBeNull();

    expect(isEligibleForEfPR(19.99, 0.65)).toBe(false);
    expect(isEligibleForEfPR(20, 0.549)).toBe(false);
    expect(isEligibleForEfPR(20, 0.55)).toBe(true);
    expect(isEligibleForEfPR(20, 0.78)).toBe(true);
    expect(isEligibleForEfPR(20, 0.781)).toBe(false);

    const engine = await loadScienceEngine();
    const detectCardioPRs = requirePublicFn<
      (
        candidate: Record<string, unknown>,
        priorBests?: Record<string, unknown>
      ) => Array<{
        recordType: string;
        value: number;
        previousValue?: number | null;
        source?: string;
      }>
    >(engine, '@forgestride/science-engine', 'detectCardioPRs');

    // Note IEEE-754: 5000 * 1.005 === 5024.999999999999, so test clearly inside/outside bounds
    const inside5k = detectCardioPRs({ sportSubtype: 'run', distanceM: 4975, durationMin: 25 }, {});
    const inside5kHi = detectCardioPRs({ sportSubtype: 'run', distanceM: 5024, durationMin: 25 }, {});
    const outside5kLo = detectCardioPRs({ sportSubtype: 'run', distanceM: 4974, durationMin: 25 }, {});
    const outside5kHi = detectCardioPRs({ sportSubtype: 'run', distanceM: 5026, durationMin: 25 }, {});
    expect(inside5k.some((p) => p.recordType === 'cardio_5k')).toBe(true);
    expect(inside5kHi.some((p) => p.recordType === 'cardio_5k')).toBe(true);
    expect(outside5kLo.some((p) => p.recordType === 'cardio_5k')).toBe(false);
    expect(outside5kHi.some((p) => p.recordType === 'cardio_5k')).toBe(false);

    const inside10k = detectCardioPRs({ sportSubtype: 'run', distanceM: 9950, durationMin: 48 }, {});
    const inside10kHi = detectCardioPRs({ sportSubtype: 'run', distanceM: 10049, durationMin: 48 }, {});
    const outside10kLo = detectCardioPRs({ sportSubtype: 'run', distanceM: 9949, durationMin: 48 }, {});
    const outside10kHi = detectCardioPRs({ sportSubtype: 'run', distanceM: 10051, durationMin: 48 }, {});
    expect(inside10k.some((p) => p.recordType === 'cardio_10k')).toBe(true);
    expect(inside10kHi.some((p) => p.recordType === 'cardio_10k')).toBe(true);
    expect(outside10kLo.some((p) => p.recordType === 'cardio_10k')).toBe(false);
    expect(outside10kHi.some((p) => p.recordType === 'cardio_10k')).toBe(false);

    // Half-marathon [20992.0125, 21202.9875]
    const insideHalfLo = detectCardioPRs({ sportSubtype: 'run', distanceM: 20992.5, durationMin: 110 }, {});
    const outsideHalfLo = detectCardioPRs({ sportSubtype: 'run', distanceM: 20991, durationMin: 110 }, {});
    const insideHalfHi = detectCardioPRs({ sportSubtype: 'run', distanceM: 21202, durationMin: 110 }, {});
    const outsideHalfHi = detectCardioPRs({ sportSubtype: 'run', distanceM: 21204, durationMin: 110 }, {});
    expect(insideHalfLo.some((p) => p.recordType === 'cardio_half')).toBe(true);
    expect(outsideHalfLo.some((p) => p.recordType === 'cardio_half')).toBe(false);
    expect(insideHalfHi.some((p) => p.recordType === 'cardio_half')).toBe(true);
    expect(outsideHalfHi.some((p) => p.recordType === 'cardio_half')).toBe(false);

    // Non-running sports (cycle, swim) must NOT emit running milestone PRs
    for (const nonRunSport of ['cycle', 'swim'] as const) {
      for (const distanceM of [5000, 10000, 21097.5]) {
        const res = detectCardioPRs({ sportSubtype: nonRunSport, distanceM, durationMin: 30 }, {});
        expect(res, `${nonRunSport} at ${distanceM}m must emit no milestone PR`).toEqual([]);
      }
    }
    const trail5k = detectCardioPRs({ sportSubtype: 'trail_run', distanceM: 5000, durationMin: 25 }, {});
    expect(trail5k.map((p) => [p.recordType, p.source])).toEqual([['cardio_5k', 'whole_run']]);

    // cardio_ef eligibility gating directly through detectCardioPRs
    expect(
      detectCardioPRs(
        { sportSubtype: 'run', durationMin: 19.99, distanceM: 4000, avgHr: 140, hrr: 0.65 },
        {}
      )
    ).toEqual([]);
    expect(
      detectCardioPRs(
        { sportSubtype: 'run', durationMin: 30, distanceM: 6000, avgHr: 130, hrr: 0.549 },
        {}
      )
    ).toEqual([]);
    expect(
      detectCardioPRs(
        { sportSubtype: 'run', durationMin: 30, distanceM: 6000, avgHr: 150, hrr: 0.781 },
        {}
      )
    ).toEqual([]);
    expect(
      detectCardioPRs(
        { sportSubtype: 'run', durationMin: 30, distanceM: 6000, avgHr: 150, hrr: 0.95 },
        {}
      )
    ).toEqual([]);
    const efEligible = detectCardioPRs(
      { sportSubtype: 'cycle', durationMin: 20, distanceM: 8000, avgHr: 140, hrr: 0.78 },
      {}
    );
    const expectedEf = 8000 / 20 / 140;
    expect(efEligible).toHaveLength(1);
    expect(efEligible[0]?.recordType).toBe('cardio_ef');
    expect(efEligible[0]?.source).toBe('session_ef');
    expect(efEligible[0]?.value).toBeCloseTo(expectedEf, 6);
    expect(efEligible[0]?.previousValue).toBeNull();

    // priorBests strict improvement thresholds: 0.01s for time PRs, 0.001 for cardio_ef
    expect(
      detectCardioPRs(
        { sportSubtype: 'run', distanceM: 5000, durationMin: 20 },
        { cardio5kSec: 1200 }
      )
    ).toEqual([]);
    expect(
      detectCardioPRs(
        { sportSubtype: 'run', distanceM: 5000, durationMin: 20 },
        { cardio5kSec: 1200.005 }
      )
    ).toEqual([]);
    const beat5k = detectCardioPRs(
      { sportSubtype: 'run', distanceM: 5000, durationMin: 20 },
      { cardio5kSec: 1200.02 }
    );
    expect(beat5k).toHaveLength(1);
    expect(beat5k[0]?.recordType).toBe('cardio_5k');
    expect(beat5k[0]?.value).toBeCloseTo(1200, 3);
    expect(beat5k[0]?.previousValue).toBeCloseTo(1200.02, 3);
    expect(beat5k[0]?.source).toBe('whole_run');

    expect(
      detectCardioPRs(
        { sportSubtype: 'cycle', durationMin: 20, distanceM: 8000, avgHr: 140, hrr: 0.65 },
        { cardioEf: expectedEf }
      )
    ).toEqual([]);
    expect(
      detectCardioPRs(
        { sportSubtype: 'cycle', durationMin: 20, distanceM: 8000, avgHr: 140, hrr: 0.65 },
        { cardioEf: expectedEf - 0.0005 }
      )
    ).toEqual([]);
    const beatEf = detectCardioPRs(
      { sportSubtype: 'cycle', durationMin: 20, distanceM: 8000, avgHr: 140, hrr: 0.65 },
      { cardioEf: expectedEf - 0.002 }
    );
    expect(beatEf).toHaveLength(1);
    expect(beatEf[0]?.recordType).toBe('cardio_ef');
    expect(beatEf[0]?.value).toBeCloseTo(expectedEf, 6);
    expect(beatEf[0]?.previousValue).toBeCloseTo(expectedEf - 0.002, 6);
    expect(beatEf[0]?.source).toBe('session_ef');
  });

  it('[F-47][F-48][F-49] Balance modifier edges (G=5.0/5.0001/10.0/10.01/42.0/100) and applyRadarBenchmarkRatio', async () => {
    // 0 axes unlocked -> null score, null tier
    const empty = computeHexagonRadar({ sex: 'male', bodyweightKg: 75 });
    expect(empty.totalScore).toBeNull();
    expect(empty.tier).toBeNull();
    expect(empty.missingAxes).toHaveLength(6);

    // Anchor cardioAvg = 25.0 exactly (bw=100, male)
    const cardio25 = {
      sex: 'male' as const,
      bodyweightKg: 100,
      bestVdot: 30,
      longestRunKm: 5,
      weeklyAvgCardioAu: 60,
      bestEfficiencyFactor: 1.1,
    };

    const g5 = computeHexagonRadar({
      ...cardio25,
      upperPushE1rmKg: 71,
      upperPullE1rmKg: 95,
      lowerStrengthE1rmKg: 107,
      coreFunctionalTotalKg: 55,
    });
    expect(g5.gap).toBeCloseTo(5.0, 6);
    expect(g5.balanceModifier).toBe(2.0);

    const g5Plus = computeHexagonRadar({
      ...cardio25,
      upperPushE1rmKg: 71.00012,
      upperPullE1rmKg: 95.0001,
      lowerStrengthE1rmKg: 107.00014,
      coreFunctionalTotalKg: 55.0001,
    });
    expect(g5Plus.gap).toBeGreaterThan(5.0);
    expect(g5Plus.gap).toBeCloseTo(5.0001, 6);
    expect(g5Plus.balanceModifier).toBe(0);

    const g10 = computeHexagonRadar({
      ...cardio25,
      upperPushE1rmKg: 77,
      upperPullE1rmKg: 100,
      lowerStrengthE1rmKg: 114,
      coreFunctionalTotalKg: 60,
    });
    expect(g10.gap).toBeCloseTo(10.0, 6);
    expect(g10.balanceModifier).toBe(0);

    const g10Plus = computeHexagonRadar({
      ...cardio25,
      upperPushE1rmKg: 77.012,
      upperPullE1rmKg: 100.01,
      lowerStrengthE1rmKg: 114.014,
      coreFunctionalTotalKg: 60.01,
    });
    expect(g10Plus.gap).toBeGreaterThan(10.0);
    expect(g10Plus.balanceModifier).toBeLessThan(0);
    expect(g10Plus.balanceModifier).toBeCloseTo(-0.0025, 5);

    const g42 = computeHexagonRadar({
      ...cardio25,
      upperPushE1rmKg: 116.25,
      upperPullE1rmKg: 132,
      lowerStrengthE1rmKg: 164.75,
      coreFunctionalTotalKg: 96.25,
    });
    expect(g42.gap).toBeCloseTo(42.0, 6);
    expect(g42.balanceModifier).toBe(-8.0);

    // Extreme skew hits -8.0 cap
    const skewed = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: 75,
      upperPushE1rmKg: 200,
      upperPullE1rmKg: 250,
      lowerStrengthE1rmKg: 300,
      coreFunctionalTotalKg: 200,
      bestVdot: 20,
      longestRunKm: 1,
      weeklyAvgCardioAu: 0,
      bestEfficiencyFactor: 0.5,
    });
    expect(skewed.balanceModifier).toBe(-8.0);

    const engine = await loadScienceEngine();
    const applyRatio = requirePublicFn<(value: number, ratio?: number | null) => number>(
      engine,
      '@forgestride/science-engine',
      'applyRadarBenchmarkRatio'
    );
    expect(applyRatio(240, 0.55)).toBeCloseTo(132.0, 4);
    expect(applyRatio(180, 0.85)).toBeCloseTo(153.0, 4);
    expect(applyRatio(100, 1.15)).toBeCloseTo(115.0, 4);
    expect(applyRatio(100, null)).toBe(100);
  });
});
