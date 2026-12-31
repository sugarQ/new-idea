import { describe, expect, it } from 'vitest';
import seedData from '../../data/exercises.seed.json' with { type: 'json' };
import {
  ExerciseDefinitionSchema,
  ExerciseSeedListSchema,
  FEATURE_KEYS,
  MUSCLE_IDS,
  RADAR_AXES,
  canAccessFeature,
} from '../index';

describe('exercises.seed.json', () => {
  it('validates all 25 canonical exercises against ExerciseSeedListSchema', () => {
    const parsed = ExerciseSeedListSchema.safeParse(seedData);
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues)).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toHaveLength(25);
    }
  });

  it('contains canonical ids, 18 muscle ids, and 6 radar axes', () => {
    expect(MUSCLE_IDS).toHaveLength(18);
    expect(RADAR_AXES).toHaveLength(6);

    const ids = new Set(seedData.map((ex) => ex.id));
    expect(ids.has('barbell_back_squat')).toBe(true);
    expect(ids.has('barbell_rdl')).toBe(true);
    expect(ids.has('farmers_carry')).toBe(true);
    expect(ids.has('sled_push')).toBe(true);
    expect(ids.has('wall_ball')).toBe(true);
  });

  it('rejects duplicate primary/secondary muscle overlap and invalid weights', () => {
    const invalid = {
      ...seedData[0],
      id: 'bad_exercise',
      secondaryMuscles: [{ muscleId: 'chest', weight: 0.4 }],
    };
    expect(ExerciseDefinitionSchema.safeParse(invalid).success).toBe(false);

    const badWeight = {
      ...seedData[0],
      id: 'bad_weight_exercise',
      secondaryMuscles: [{ muscleId: 'triceps', weight: 0.8 }],
    };
    expect(ExerciseDefinitionSchema.safeParse(badWeight).success).toBe(false);
  });
});

describe('canAccessFeature', () => {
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
});
