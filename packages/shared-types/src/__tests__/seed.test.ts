import { describe, expect, it } from 'vitest';
import seedData from '../../data/exercises.seed.json' with { type: 'json' };
import {
  EXERCISE_CATEGORIES,
  EXERCISE_EQUIPMENTS,
  ExerciseDefinitionSchema,
  ExerciseSeedListSchema,
  FEATURE_KEYS,
  FREE_TIER_LIMITS,
  MUSCLE_IDS,
  RADAR_AXES,
  WEIGHT_MODES,
  canAccessFeature,
} from '../index';

const CANONICAL_BASELINE_IDS = [
  'barbell_bench_press',
  'incline_db_press',
  'overhead_press',
  'weighted_dip',
  'push_up',
  'cable_lateral_raise',
  'triceps_pushdown',
  'pull_up',
  'assisted_pull_up',
  'barbell_row',
  'lat_pulldown',
  'face_pull',
  'db_curl',
  'barbell_back_squat',
  'barbell_deadlift',
  'barbell_rdl',
  'leg_press',
  'bulgarian_split_squat',
  'standing_calf_raise',
  'tibialis_raise',
  'hanging_leg_raise',
  'farmers_carry',
  'sled_push',
  'sled_pull',
  'wall_ball',
] as const;

const HYROX_STATION_IDS = [
  'ski_erg',
  'sled_push',
  'sled_pull',
  'burpee_broad_jump',
  'row_erg',
  'farmers_carry',
  'sandbag_walking_lunge',
  'wall_ball',
] as const;

describe('exercises.seed.json', () => {
  it('validates all 150 exercises against ExerciseSeedListSchema', () => {
    const parsed = ExerciseSeedListSchema.safeParse(seedData);
    expect(
      parsed.success,
      parsed.success ? '' : JSON.stringify(parsed.error.issues)
    ).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toHaveLength(150);
    }
  });

  it('preserves all 25 canonical baseline IDs, keeps barbell_bench_press at index 0, and applies the two baseline fixes', () => {
    expect(MUSCLE_IDS).toHaveLength(18);
    expect(RADAR_AXES).toHaveLength(6);
    expect(seedData[0]?.id).toBe('barbell_bench_press');

    const byId = new Map(seedData.map((ex) => [ex.id, ex]));
    for (const id of CANONICAL_BASELINE_IDS) {
      expect(byId.has(id), `Missing baseline exercise "${id}"`).toBe(true);
    }

    const squat = byId.get('barbell_back_squat');
    expect(squat?.aliases).toContain('glsd');
    expect(squat?.aliases).not.toContain('gldd');

    const legPress = byId.get('leg_press');
    expect(legPress?.radarAxis).toBe('lower_strength');
    expect(legPress?.radarBenchmarkRatio).toBe(0.55);

    const nordic = byId.get('nordic_hamstring_curl');
    expect(nordic?.aliases).toContain('bot');
    expect(nordic?.aliases).not.toContain('bet');
    expect(nordic?.mechanics).toBe('isolation');

    const kbOverhead = byId.get('kb_overhead_carry');
    expect(kbOverhead?.nameZh).toBe('双壶铃过头行走');
    expect(kbOverhead?.aliases).toContain('shlgtxz');
    expect(kbOverhead?.aliases).not.toContain('waiter walk');

    for (const id of [
      'cable_woodchopper',
      'pallof_press',
      'cable_hip_adduction',
      'kb_toe_raise',
      'db_side_bend',
      'suitcase_carry',
      'turkish_get_up',
    ] as const) {
      expect(
        byId.get(id)?.weightMode,
        `${id} should use weightMode "total"`
      ).toBe('total');
    }
  });

  it('has zero duplicate ids, nameZh, or case-insensitive nameEn', () => {
    const ids = new Set<string>();
    const namesZh = new Set<string>();
    const namesEn = new Set<string>();

    for (const ex of seedData) {
      expect(ids.has(ex.id), `Duplicate id: ${ex.id}`).toBe(false);
      expect(namesZh.has(ex.nameZh), `Duplicate nameZh: ${ex.nameZh}`).toBe(
        false
      );
      const lowerEn = ex.nameEn.toLowerCase();
      expect(namesEn.has(lowerEn), `Duplicate nameEn: ${ex.nameEn}`).toBe(
        false
      );
      ids.add(ex.id);
      namesZh.add(ex.nameZh);
      namesEn.add(lowerEn);
    }
  });

  it('covers all 5 categories, 8 equipments, 5 weight modes, 18 primary muscles (>= 4 each), unilateral/bilateral, and 8 HYROX stations', () => {
    const categoryCounts = new Map<string, number>();
    const equipmentCounts = new Map<string, number>();
    const weightModeCounts = new Map<string, number>();
    const primaryMuscleCounts = new Map<string, number>();
    let unilateralCount = 0;
    let bilateralCount = 0;

    for (const ex of seedData) {
      categoryCounts.set(
        ex.category,
        (categoryCounts.get(ex.category) ?? 0) + 1
      );
      equipmentCounts.set(
        ex.equipment,
        (equipmentCounts.get(ex.equipment) ?? 0) + 1
      );
      weightModeCounts.set(
        ex.weightMode,
        (weightModeCounts.get(ex.weightMode) ?? 0) + 1
      );
      if (ex.isUnilateral) unilateralCount++;
      else bilateralCount++;

      for (const pm of ex.primaryMuscles) {
        primaryMuscleCounts.set(
          pm.muscleId,
          (primaryMuscleCounts.get(pm.muscleId) ?? 0) + 1
        );
      }
    }

    for (const cat of EXERCISE_CATEGORIES) {
      expect(
        categoryCounts.get(cat) ?? 0,
        `Category ${cat} missing`
      ).toBeGreaterThanOrEqual(1);
    }

    for (const equip of EXERCISE_EQUIPMENTS) {
      expect(
        equipmentCounts.get(equip) ?? 0,
        `Equipment ${equip} missing`
      ).toBeGreaterThanOrEqual(1);
    }
    expect(equipmentCounts.get('smith') ?? 0).toBeGreaterThanOrEqual(6);
    expect(equipmentCounts.get('erg') ?? 0).toBeGreaterThanOrEqual(4);

    for (const mode of WEIGHT_MODES) {
      expect(
        weightModeCounts.get(mode) ?? 0,
        `Weight mode ${mode} missing`
      ).toBeGreaterThanOrEqual(1);
    }

    for (const muscle of MUSCLE_IDS) {
      expect(
        primaryMuscleCounts.get(muscle) ?? 0,
        `Primary muscle ${muscle} has insufficient coverage`
      ).toBeGreaterThanOrEqual(4);
    }

    expect(unilateralCount).toBeGreaterThan(0);
    expect(bilateralCount).toBeGreaterThan(0);

    const idSet = new Set(seedData.map((ex) => ex.id));
    for (const stationId of HYROX_STATION_IDS) {
      expect(idSet.has(stationId), `Missing HYROX station ${stationId}`).toBe(
        true
      );
    }
  });

  it('enforces strict per_hand discipline, bodyweightFactor consistency, radar invariants, and bilingual pinyin aliases', () => {
    const asciiPinyinOrEn = /^[a-z0-9][a-z0-9 _-]*$/;
    const hasCjk = /[\u4e00-\u9fff]/;

    for (const ex of seedData) {
      expect(hasCjk.test(ex.nameZh), `nameZh lacks Chinese: ${ex.id}`).toBe(
        true
      );
      expect(
        ex.aliases.some((alias) => asciiPinyinOrEn.test(alias)),
        `Exercise ${ex.id} lacks lowercase ASCII pinyin/en alias`
      ).toBe(true);

      if (ex.weightMode === 'per_hand') {
        const allowed =
          ex.equipment === 'dumbbell' ||
          ex.equipment === 'kettlebell' ||
          (ex.equipment === 'cable' && ex.isUnilateral);
        expect(
          allowed,
          `Invalid per_hand exercise ${ex.id} (equipment=${ex.equipment}, isUnilateral=${ex.isUnilateral})`
        ).toBe(true);
      }

      if (ex.weightMode === 'total' || ex.weightMode === 'per_hand') {
        expect(
          ex.bodyweightFactor,
          `${ex.id} should have bodyweightFactor 0 for ${ex.weightMode}`
        ).toBe(0);
      } else {
        expect(
          ex.bodyweightFactor,
          `${ex.id} should have bodyweightFactor > 0 for ${ex.weightMode}`
        ).toBeGreaterThan(0);
      }

      if (ex.radarAxis === null) {
        expect(
          'radarBenchmarkRatio' in ex && ex.radarBenchmarkRatio !== undefined,
          `${ex.id} has radarAxis null but sets radarBenchmarkRatio`
        ).toBe(false);
      }
    }
  });

  it('rejects duplicate primary/secondary muscle overlap, invalid weights, missing bodyweightFactor, and duplicate ids', () => {
    const invalidOverlap = {
      ...seedData[0],
      id: 'bad_exercise',
      secondaryMuscles: [{ muscleId: 'chest', weight: 0.4 }],
    };
    expect(ExerciseDefinitionSchema.safeParse(invalidOverlap).success).toBe(
      false
    );

    const badWeight = {
      ...seedData[0],
      id: 'bad_weight_exercise',
      secondaryMuscles: [{ muscleId: 'triceps', weight: 0.8 }],
    };
    expect(ExerciseDefinitionSchema.safeParse(badWeight).success).toBe(false);

    const missingBwFactor = {
      ...seedData[0],
      id: 'bad_bw_exercise',
      weightMode: 'assisted',
      bodyweightFactor: 0,
    };
    expect(ExerciseDefinitionSchema.safeParse(missingBwFactor).success).toBe(
      false
    );

    const dupIds = [seedData[0], { ...seedData[0] }];
    expect(ExerciseSeedListSchema.safeParse(dupIds).success).toBe(false);

    const ratioWithoutAxis = {
      ...seedData[0],
      id: 'bad_ratio_no_axis',
      radarAxis: null,
      radarBenchmarkRatio: 1.2,
    };
    expect(ExerciseDefinitionSchema.safeParse(ratioWithoutAxis).success).toBe(
      false
    );

    const totalWithBwFactor = {
      ...seedData[0],
      id: 'bad_total_bw',
      weightMode: 'total',
      bodyweightFactor: 0.5,
    };
    expect(ExerciseDefinitionSchema.safeParse(totalWithBwFactor).success).toBe(
      false
    );

    const perHandWithBwFactor = {
      ...seedData[0],
      id: 'bad_per_hand_bw',
      equipment: 'dumbbell',
      weightMode: 'per_hand',
      bodyweightFactor: 0.25,
    };
    expect(
      ExerciseDefinitionSchema.safeParse(perHandWithBwFactor).success
    ).toBe(false);

    const barbellPerHand = {
      ...seedData[0],
      id: 'bad_barbell_per_hand',
      equipment: 'barbell',
      weightMode: 'per_hand',
      bodyweightFactor: 0,
    };
    expect(ExerciseDefinitionSchema.safeParse(barbellPerHand).success).toBe(
      false
    );

    const bilateralCablePerHand = {
      ...seedData[0],
      id: 'bad_bilateral_cable_per_hand',
      equipment: 'cable',
      isUnilateral: false,
      weightMode: 'per_hand',
      bodyweightFactor: 0,
    };
    expect(
      ExerciseDefinitionSchema.safeParse(bilateralCablePerHand).success
    ).toBe(false);
  });
});

describe('canAccessFeature & FREE_TIER_LIMITS', () => {
  it('grants every feature to founding_free and pro tiers', () => {
    for (const key of FEATURE_KEYS) {
      expect(canAccessFeature('founding_free', key)).toBe(true);
      expect(canAccessFeature('pro', key)).toBe(true);
    }
  });

  it('gates Pro-only features for free tier', () => {
    for (const key of FEATURE_KEYS) {
      expect(canAccessFeature('free', key)).toBe(false);
    }
  });

  it('exports exact locked FREE_TIER_LIMITS', () => {
    expect(FREE_TIER_LIMITS).toEqual({
      maxTemplates: 3,
      loadHistoryDays: 7,
      bodyLogHistoryDays: 30,
      watermarkLocked: true,
      posterSkins: ['cyber_dark'],
    });
  });
});
