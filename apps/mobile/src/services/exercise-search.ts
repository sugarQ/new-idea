import type {
  ExerciseCategory,
  ExerciseDefinition,
  ExerciseEquipment,
  ExerciseRecord,
  MuscleId,
} from '@forgestride/shared-types';

export type SearchableExercise = ExerciseDefinition | ExerciseRecord;

export interface ExerciseSearchFilters {
  query?: string;
  muscle?: MuscleId | null;
  equipment?: ExerciseEquipment | null;
  category?: ExerciseCategory | null;
  includeArchived?: boolean;
}

export function getExerciseSlug(ex: SearchableExercise): string | null {
  if ('slug' in ex) {
    return ex.slug;
  }
  return ex.id;
}

export function isExerciseArchived(ex: SearchableExercise): boolean {
  if ('isArchived' in ex) {
    return ex.isArchived;
  }
  return false;
}

export function isCustomExercise(ex: SearchableExercise): boolean {
  if ('ownerUserId' in ex) {
    return ex.ownerUserId !== null;
  }
  return false;
}

/**
 * Normalizes a `SearchableExercise` into `@forgestride/science-engine`'s
 * `ExerciseDefinition` shape (`radarBenchmarkRatio: null -> undefined`).
 */
export function toScienceExerciseDefinition(ex: SearchableExercise): ExerciseDefinition {
  const key = 'slug' in ex && ex.slug ? ex.slug : ex.id;
  return {
    id: key,
    nameZh: ex.nameZh,
    nameEn: ex.nameEn,
    aliases: ex.aliases,
    category: ex.category,
    equipment: ex.equipment,
    mechanics: ex.mechanics,
    isUnilateral: ex.isUnilateral,
    weightMode: ex.weightMode,
    bodyweightFactor: ex.bodyweightFactor,
    primaryMuscles: ex.primaryMuscles,
    secondaryMuscles: ex.secondaryMuscles,
    defaultRestSec: ex.defaultRestSec,
    radarAxis: ex.radarAxis,
    radarBenchmarkRatio: ex.radarBenchmarkRatio ?? undefined,
  };
}

/**
 * Builds an exercise lookup map keyed by BOTH UUID `id` AND built-in `slug`
 * so `science-engine` resolves strength sets regardless of which key is present.
 */
export function buildExerciseLookupMap(
  exercises: ReadonlyArray<SearchableExercise>
): Map<string, ExerciseDefinition> {
  const map = new Map<string, ExerciseDefinition>();
  for (const ex of exercises) {
    const def = toScienceExerciseDefinition(ex);
    map.set(ex.id, def);
    const slug = getExerciseSlug(ex);
    if (slug) {
      map.set(slug, def);
    }
  }
  return map;
}

function scoreExerciseMatch(ex: SearchableExercise, normalizedQuery: string, tokens: string[]): number {
  const nameZh = ex.nameZh.toLowerCase();
  const nameEn = ex.nameEn.toLowerCase();
  const slug = (getExerciseSlug(ex) ?? '').toLowerCase();
  const aliases = ex.aliases.map((a) => a.toLowerCase());

  // Rank 0: exact match on slug, ZH name, EN name, or alias (including pinyin initials)
  if (
    slug === normalizedQuery ||
    nameZh === normalizedQuery ||
    nameEn === normalizedQuery ||
    aliases.includes(normalizedQuery)
  ) {
    return 0;
  }

  // Rank 1: prefix match
  if (
    slug.startsWith(normalizedQuery) ||
    nameZh.startsWith(normalizedQuery) ||
    nameEn.startsWith(normalizedQuery) ||
    aliases.some((alias) => alias.startsWith(normalizedQuery))
  ) {
    return 1;
  }

  // Rank 2: full literal substring match
  const haystack = [nameZh, nameEn, slug, ...aliases].join(' ');
  if (haystack.includes(normalizedQuery)) {
    return 2;
  }

  // Rank 3: all whitespace-separated tokens match somewhere across fields
  if (tokens.length > 1 && tokens.every((token) => haystack.includes(token))) {
    return 3;
  }

  return -1;
}

/**
 * Bilingual client-side search & filter over `ExerciseDefinition[]` or `ExerciseRecord[]`.
 * Supports ZH, EN, slug, aliases, and pinyin initials (`glsd`, `sd`, `wt`, etc.).
 */
export function searchExercises<T extends SearchableExercise>(
  exercises: ReadonlyArray<T>,
  filters: ExerciseSearchFilters = {}
): T[] {
  const includeArchived = filters.includeArchived === true;
  const rawQuery = (filters.query ?? '').trim().toLowerCase();
  const tokens = rawQuery.split(/\s+/).filter(Boolean);

  const scored: Array<{ item: T; rank: number; customPenalty: number }> = [];

  for (const ex of exercises) {
    if (!includeArchived && isExerciseArchived(ex)) continue;
    if (filters.category && ex.category !== filters.category) continue;
    if (filters.equipment && ex.equipment !== filters.equipment) continue;
    if (filters.muscle && !ex.primaryMuscles.some((m) => m.muscleId === filters.muscle)) {
      continue;
    }

    if (!rawQuery) {
      scored.push({ item: ex, rank: 0, customPenalty: isCustomExercise(ex) ? 1 : 0 });
      continue;
    }

    const rank = scoreExerciseMatch(ex, rawQuery, tokens);
    if (rank >= 0) {
      scored.push({ item: ex, rank, customPenalty: isCustomExercise(ex) ? 1 : 0 });
    }
  }

  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.customPenalty !== b.customPenalty) return a.customPenalty - b.customPenalty;
    return a.item.nameZh.localeCompare(b.item.nameZh, 'zh-CN');
  });

  return scored.map((entry) => entry.item);
}
