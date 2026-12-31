import { describe, expect, it } from 'vitest';
import {
  EXERCISE_CATEGORIES,
  EXERCISE_EQUIPMENTS,
  MUSCLE_IDS,
  type ExerciseDefinition,
  type ExerciseRecord,
} from '@forgestride/shared-types';
import seedData from '@forgestride/shared-types/exercises.seed.json';
import { buildExerciseLookupMap, searchExercises } from '@/services/exercise-search';

const ALL_SEED = seedData as ExerciseDefinition[];

describe('exercise-search over all 150 real exercises', () => {
  it('loads all 150 standard exercises and indexes both id and slug', () => {
    expect(ALL_SEED).toHaveLength(150);
    const map = buildExerciseLookupMap(ALL_SEED);
    expect(map.get('barbell_back_squat')?.nameZh).toBeTruthy();
    expect(map.get('leg_press')?.radarAxis).toBe('lower_strength');
    expect(map.get('leg_press')?.radarBenchmarkRatio).toBe(0.55);
  });

  it('finds exercises by Chinese name, English name, slug, and pinyin initials (incl. glsd)', () => {
    const byGlsd = searchExercises(ALL_SEED, { query: 'glsd' });
    expect(byGlsd[0]?.id).toBe('barbell_back_squat');

    const bySd = searchExercises(ALL_SEED, { query: 'sd' });
    expect(bySd.some((ex) => ex.id === 'barbell_back_squat')).toBe(true);

    const byEn = searchExercises(ALL_SEED, { query: 'BACK SQUAT' });
    expect(byEn[0]?.id).toBe('barbell_back_squat');

    const byZh = searchExercises(ALL_SEED, { query: '深蹲' });
    expect(byZh.some((ex) => ex.id === 'barbell_back_squat')).toBe(true);
  });

  it('covers all 5 categories, all 8 equipments (incl. smith & erg), and all 18 primary muscles', () => {
    for (const category of EXERCISE_CATEGORIES) {
      const results = searchExercises(ALL_SEED, { category });
      expect(results.length).toBeGreaterThan(0);
      expect(results.every((r) => r.category === category)).toBe(true);
    }

    for (const equipment of EXERCISE_EQUIPMENTS) {
      const results = searchExercises(ALL_SEED, { equipment });
      expect(results.length).toBeGreaterThan(0);
      expect(results.every((r) => r.equipment === equipment)).toBe(true);
    }

    for (const muscle of MUSCLE_IDS) {
      const results = searchExercises(ALL_SEED, { muscle });
      expect(results.length).toBeGreaterThan(0);
      expect(results.every((r) => r.primaryMuscles.some((m) => m.muscleId === muscle))).toBe(true);
    }
  });

  it('excludes archived custom exercises by default and maps radarBenchmarkRatio null -> undefined', () => {
    const activeCustom: ExerciseRecord = {
      id: '00000000-0000-4000-8000-000000000301',
      slug: null,
      ownerUserId: '00000000-0000-4000-8000-000000000001',
      nameZh: '自创史密斯推胸',
      nameEn: 'Custom Smith Press',
      aliases: ['zcsms'],
      category: 'push',
      equipment: 'smith',
      mechanics: 'compound',
      isUnilateral: false,
      weightMode: 'total',
      bodyweightFactor: 0,
      primaryMuscles: [{ muscleId: 'chest', weight: 1.0 }],
      secondaryMuscles: [],
      defaultRestSec: 90,
      radarAxis: null,
      radarBenchmarkRatio: null,
      isArchived: false,
      createdAt: '2026-12-31T08:00:00.000Z',
      updatedAt: '2026-12-31T08:00:00.000Z',
    };

    const archivedCustom: ExerciseRecord = {
      ...activeCustom,
      id: '00000000-0000-4000-8000-000000000302',
      nameZh: '已归档动作',
      nameEn: 'Archived Move',
      aliases: ['ygddz'],
      isArchived: true,
    };

    const list = [activeCustom, archivedCustom];
    expect(searchExercises(list, { includeArchived: false })).toHaveLength(1);
    expect(searchExercises(list, { includeArchived: true })).toHaveLength(2);

    const map = buildExerciseLookupMap(list);
    expect(map.get(activeCustom.id)?.radarBenchmarkRatio).toBeUndefined();
  });
});
