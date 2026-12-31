import { describe, expect, it } from 'vitest';
import {
  type ExerciseDefinition,
  HexagonInsightsResponseSchema,
  PromotionTargetSchema,
  RadarResultSchema,
} from '@forgestride/shared-types';
import seedData from '../../../shared-types/data/exercises.seed.json' with { type: 'json' };
import {
  applyRadarBenchmarkRatio,
  computeHexagonInsightsSummary,
  computeHexagonRadar,
  computePromotionTargets,
  computeVDOT,
  detectStrengthPRs,
  diagnoseRadarImbalance,
  resolveTier,
} from '../index';

const exerciseMap = new Map<string, ExerciseDefinition>(
  (seedData as ExerciseDefinition[]).map((ex) => [ex.id, ex])
);

describe('radar resolveTier contiguous boundaries and clamping', () => {
  it('maps every tier boundary and out-of-range value accurately without falling through to apex', () => {
    const cases: Array<[number, string]> = [
      [Number.NaN, 'iron'],
      [Number.NEGATIVE_INFINITY, 'iron'],
      [-10, 'iron'],
      [-0, 'iron'],
      [0, 'iron'],
      [24.99995, 'iron'],
      [24.999999999, 'iron'],
      [25, 'bronze'],
      [39.99999, 'bronze'],
      [40, 'silver'],
      [54.99999, 'silver'],
      [55, 'gold'],
      [69.99999, 'gold'],
      [70, 'platinum'],
      [81.99999, 'platinum'],
      [82, 'diamond'],
      [91.99999, 'diamond'],
      [92, 'apex'],
      [100, 'apex'],
      [150, 'apex'],
      [Number.POSITIVE_INFINITY, 'apex'],
    ];

    for (const [score, expectedId] of cases) {
      expect(resolveTier(score).id, `score=${score}`).toBe(expectedId);
    }
  });
});

describe('applyRadarBenchmarkRatio', () => {
  it('converts lifts accurately and handles unset/invalid ratios and non-positive weights', () => {
    expect(applyRadarBenchmarkRatio(180, 0.55)).toBeCloseTo(99, 6);
    expect(applyRadarBenchmarkRatio(100, 1.18)).toBeCloseTo(118, 6);
    expect(applyRadarBenchmarkRatio(100, undefined)).toBe(100);
    expect(applyRadarBenchmarkRatio(100, null)).toBe(100);
    expect(applyRadarBenchmarkRatio(100, 0)).toBe(100);
    expect(applyRadarBenchmarkRatio(100, -0.5)).toBe(100);
    expect(applyRadarBenchmarkRatio(100, Number.NaN)).toBe(100);
    expect(applyRadarBenchmarkRatio(100, Number.POSITIVE_INFINITY)).toBe(100);
    expect(applyRadarBenchmarkRatio(100, Number.NEGATIVE_INFINITY)).toBe(100);

    expect(Object.is(applyRadarBenchmarkRatio(0, 0.55), 0)).toBe(true);
    expect(Object.is(applyRadarBenchmarkRatio(-0, 0.55), 0)).toBe(true);
    expect(Object.is(applyRadarBenchmarkRatio(-10, 0.55), 0)).toBe(true);
    expect(Object.is(applyRadarBenchmarkRatio(Number.NaN, 0.55), 0)).toBe(true);
    expect(Object.is(applyRadarBenchmarkRatio(Number.POSITIVE_INFINITY, 0.55), 0)).toBe(true);
  });
});

describe('computeHexagonRadar finite guards, diagnosis, and promotion targets', () => {
  it('ignores non-finite bodyweight and endurance inputs without leaking NaN or bogus 100s', () => {
    const res = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: Number.POSITIVE_INFINITY,
      upperPushE1rmKg: 90,
      bestVdot: Number.NaN,
      longestRunKm: Number.NaN,
      weeklyAvgCardioAu: 100,
      bestEfficiencyFactor: 1.3,
    });
    expect(res.unlockedAxes).toEqual([]);
    expect(res.totalScore).toBeNull();
    expect(RadarResultSchema.safeParse(res).success).toBe(true);
  });

  it('produces accurate diagnosis and schema-valid targets for Golden A, empty, single-domain, provisional, and apex', () => {
    // Empty
    const emptyInput = { sex: 'male' as const, bodyweightKg: 75 };
    const emptySummary = computeHexagonInsightsSummary(emptyInput);
    expect(emptySummary.imbalanceDiagnosisZh).toContain('尚未解锁');
    expect(emptySummary.promotionTargets).toHaveLength(3);
    emptySummary.promotionTargets.forEach((t) =>
      expect(PromotionTargetSchema.safeParse(t).success).toBe(true)
    );

    // Strength-only
    const strInput = { sex: 'male' as const, bodyweightKg: 75, upperPushE1rmKg: 90 };
    const strRadar = computeHexagonRadar(strInput);
    expect(diagnoseRadarImbalance(strRadar)).toContain('仅解锁力量');
    const strTargets = computePromotionTargets(strRadar, strInput);
    expect(strTargets.length).toBeGreaterThanOrEqual(2);
    expect(strTargets.length).toBeLessThanOrEqual(3);
    strTargets.forEach((t) => expect(PromotionTargetSchema.safeParse(t).success).toBe(true));

    // Cardio-only
    const cardioInput = { sex: 'male' as const, bodyweightKg: 75, bestVdot: 42 };
    const cardioRadar = computeHexagonRadar(cardioInput);
    expect(diagnoseRadarImbalance(cardioRadar)).toContain('仅解锁有氧');
    computePromotionTargets(cardioRadar, cardioInput).forEach((t) =>
      expect(PromotionTargetSchema.safeParse(t).success).toBe(true)
    );

    // Provisional balanced (MUST NOT claim +2.0 bonus)
    const provBalInput = {
      sex: 'male' as const,
      bodyweightKg: 75,
      upperPushE1rmKg: 90, // 70
      bestVdot: 45, // 70
    };
    const provBal = computeHexagonRadar(provBalInput);
    expect(provBal.isProvisional).toBe(true);
    expect(provBal.balanceModifier).toBe(0);
    const provBalDiag = diagnoseRadarImbalance(provBal);
    expect(provBalDiag).toContain('基于已解锁维度估算');
    expect(provBalDiag).not.toContain('已获 +2.0');

    // Provisional skewed (MUST NOT claim penalty pts)
    const provSkew = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: 75,
      upperPushE1rmKg: 138.75, // 100
      bestVdot: 30, // 25
    });
    const provSkewDiag = diagnoseRadarImbalance(provSkew);
    expect(provSkewDiag).toContain('偏科');
    expect(provSkewDiag).not.toContain('扣分');

    // Certified balanced (+2.0 bonus)
    const balanced = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: 75,
      upperPushE1rmKg: 90,
      upperPullE1rmKg: 101.25,
      lowerStrengthE1rmKg: 127.5,
      coreFunctionalTotalKg: 75,
      bestVdot: 45,
      longestRunKm: 21.1,
      weeklyAvgCardioAu: 220,
      bestEfficiencyFactor: 1.5,
    });
    expect(diagnoseRadarImbalance(balanced)).toContain('已获 +2.0 均衡奖励');

    // Certified skewed (penalty pts)
    const skewed = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: 75,
      upperPushE1rmKg: 138.75,
      upperPullE1rmKg: 142.5,
      lowerStrengthE1rmKg: 195,
      coreFunctionalTotalKg: 116.25,
      bestVdot: 22,
      longestRunKm: 2,
      weeklyAvgCardioAu: 0,
      bestEfficiencyFactor: 0.9,
    });
    expect(diagnoseRadarImbalance(skewed)).toContain('扣分 8.00 分');

    // Golden A (Gold -> Platinum)
    const goldenAInput = {
      sex: 'male' as const,
      bodyweightKg: 75,
      upperPushE1rmKg: 90,
      upperPullE1rmKg: 97.5,
      lowerStrengthE1rmKg: 120,
      coreFunctionalTotalKg: 65,
      bestVdot: computeVDOT(10000, 48)!,
      longestRunKm: 14,
      weeklyAvgCardioAu: 185,
      bestEfficiencyFactor: 10000 / 48 / 162,
    };
    const goldenASummary = computeHexagonInsightsSummary(goldenAInput);
    expect(RadarResultSchema.safeParse(goldenASummary.radar).success).toBe(true);
    expect(goldenASummary.promotionTargets).toHaveLength(3);
    goldenASummary.promotionTargets.forEach((t) => {
      expect(t.targetTier).toBe('platinum');
      expect(PromotionTargetSchema.safeParse(t).success).toBe(true);
    });
    const speedTarget = goldenASummary.promotionTargets.find(
      (t) => t.axis === 'aerobic_speed'
    );
    expect(speedTarget?.unit).toBe('sec');
    expect(speedTarget?.deltaValue).toBeGreaterThan(60);
    const coreTarget = goldenASummary.promotionTargets.find(
      (t) => t.axis === 'core_functional'
    );
    expect(coreTarget?.unit).toBe('kg');
    expect(coreTarget?.deltaValue).toBeCloseTo(10, 1);
    const enduranceTarget = goldenASummary.promotionTargets.find(
      (t) => t.axis === 'aerobic_endurance'
    );
    // EF alone cannot reach 70 from 57.64 on Golden A; must pick feasible km or AU
    expect(['km', 'AU']).toContain(enduranceTarget?.unit);

    // Apex maxed
    const apexInput = {
      sex: 'male' as const,
      bodyweightKg: 75,
      upperPushE1rmKg: 150,
      upperPullE1rmKg: 150,
      lowerStrengthE1rmKg: 210,
      coreFunctionalTotalKg: 130,
      bestVdot: 65,
      longestRunKm: 42.2,
      weeklyAvgCardioAu: 460,
      bestEfficiencyFactor: 2.0,
    };
    const apexTargets = computePromotionTargets(computeHexagonRadar(apexInput), apexInput);
    expect(apexTargets.length).toBeGreaterThanOrEqual(2);
    expect(apexTargets.length).toBeLessThanOrEqual(3);
    apexTargets.forEach((t) => {
      expect(t.targetTier).toBe('apex');
      expect(PromotionTargetSchema.safeParse(t).success).toBe(true);
    });
  });
});

describe('detectStrengthPRs zero/negative/NaN guards', () => {
  it('excludes W_eff=0 and reps=0 sets even against negative priors', () => {
    const zeroEffPrs = detectStrengthPRs(
      [
        {
          exerciseId: 'assisted_pull_up',
          setIndex: 1,
          setType: 'working',
          weightInputKg: 100, // assisted -> W_eff = 0
          reps: 8,
          isCompleted: true,
        },
      ],
      exerciseMap,
      75,
      {
        assisted_pull_up: { e1rmKg: -1, maxWeightKg: -1, sessionVolumeKg: -1 },
      }
    );
    expect(zeroEffPrs).toEqual([]);

    const zeroRepPrs = detectStrengthPRs(
      [
        {
          exerciseId: 'barbell_bench_press',
          setIndex: 1,
          setType: 'working',
          weightInputKg: 100,
          reps: 0,
          isCompleted: true,
        },
      ],
      exerciseMap,
      75,
      {}
    );
    expect(zeroRepPrs).toEqual([]);
  });

  it('ignores NaN/negative sets without poisoning valid volume and preserves explicit 0 priors', () => {
    const prs = detectStrengthPRs(
      [
        {
          exerciseId: 'barbell_bench_press',
          setIndex: 1,
          setType: 'working',
          weightInputKg: Number.NaN,
          reps: 5,
          isCompleted: true,
        },
        {
          exerciseId: 'barbell_bench_press',
          setIndex: 2,
          setType: 'working',
          weightInputKg: -20,
          reps: 5,
          isCompleted: true,
        },
        {
          exerciseId: 'barbell_bench_press',
          setIndex: 3,
          setType: 'working',
          weightInputKg: 80,
          reps: 5,
          isCompleted: true,
        },
      ],
      exerciseMap,
      75,
      {
        barbell_bench_press: { e1rmKg: 0, maxWeightKg: Number.NaN, sessionVolumeKg: -5 },
      }
    );

    const byType = new Map(prs.map((p) => [p.recordType, p]));
    expect(byType.get('e1rm')?.previousValue).toBe(0);
    expect(byType.get('max_weight')?.previousValue).toBeNull();
    expect(byType.get('session_volume')?.value).toBe(400);
    expect(byType.get('session_volume')?.previousValue).toBeNull();
  });

  it('normalizes +Infinity and -Infinity strength priors to previousValue null', () => {
    const prs = detectStrengthPRs(
      [
        {
          exerciseId: 'barbell_bench_press',
          setIndex: 1,
          setType: 'working',
          weightInputKg: 40,
          reps: 5,
          isCompleted: true,
        },
      ],
      exerciseMap,
      75,
      {
        barbell_bench_press: {
          e1rmKg: Number.POSITIVE_INFINITY,
          maxWeightKg: Number.NEGATIVE_INFINITY,
          sessionVolumeKg: Number.NaN,
        },
      }
    );
    expect(prs.length).toBe(3);
    prs.forEach((p) => expect(p.previousValue).toBeNull());
  });
});

describe('radar M3 iter-2 regressions', () => {
  it('keeps buildEnduranceTarget display target strictly equal to current + delta', () => {
    const input = {
      sex: 'male' as const,
      bodyweightKg: 75,
      upperPushE1rmKg: 112.5,
      upperPullE1rmKg: 112.5,
      lowerStrengthE1rmKg: 157.5,
      coreFunctionalTotalKg: 93.75,
      bestVdot: 38,
      longestRunKm: 14.39,
      weeklyAvgCardioAu: 450,
      bestEfficiencyFactor: 1.95,
    };
    const targets = computePromotionTargets(computeHexagonRadar(input), input);
    const endurance = targets.find((t) => t.axis === 'aerobic_endurance');
    expect(endurance?.unit).toBe('km');
    expect(endurance?.deltaValue).toBe(0.5);
    expect(endurance?.actionZh).toContain('14.9 km（+0.5 km）');
    expect(PromotionTargetSchema.safeParse(endurance).success).toBe(true);
  });

  it('does not unlock aerobic_endurance on negative endurance inputs while allowing weeklyAvgCardioAu=0', () => {
    const neg = computeHexagonInsightsSummary({
      sex: 'male',
      bodyweightKg: 75,
      upperPushE1rmKg: 90,
      longestRunKm: -5,
      weeklyAvgCardioAu: -10,
      bestEfficiencyFactor: -1,
    });
    expect(neg.radar.unlockedAxes).toEqual(['upper_push']);
    expect(neg.radar.axisScores.aerobic_endurance).toBeUndefined();

    const zeroEf = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: 75,
      longestRunKm: 10,
      weeklyAvgCardioAu: 0,
      bestEfficiencyFactor: 0,
    });
    expect(zeroEf.axisScores.aerobic_endurance).toBeUndefined();

    const zeroAu = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: 75,
      longestRunKm: 10,
      weeklyAvgCardioAu: 0,
      bestEfficiencyFactor: 1.2,
    });
    expect(zeroAu.unlockedAxes).toEqual(['aerobic_endurance']);
  });

  it('keeps promotionTargets finite and Zod-valid when bodyweightKg is 1e308', () => {
    const summary = computeHexagonInsightsSummary({
      sex: 'male',
      bodyweightKg: 1e308,
      upperPushE1rmKg: 100,
      upperPullE1rmKg: 100,
      lowerStrengthE1rmKg: 100,
      coreFunctionalTotalKg: 100,
      bestVdot: 45,
      longestRunKm: 10,
      weeklyAvgCardioAu: 100,
      bestEfficiencyFactor: 1.3,
    });
    expect(summary.promotionTargets.length).toBeGreaterThanOrEqual(2);
    for (const target of summary.promotionTargets) {
      expect(PromotionTargetSchema.safeParse(target).success).toBe(true);
      if (target.deltaValue !== undefined) {
        expect(Number.isFinite(target.deltaValue)).toBe(true);
      }
      expect(target.actionZh).not.toContain('Infinity');
    }
    expect(
      HexagonInsightsResponseSchema.safeParse({
        ...summary,
        updatedAt: '2026-06-01T12:00:00Z',
      }).success
    ).toBe(true);
  });
});
