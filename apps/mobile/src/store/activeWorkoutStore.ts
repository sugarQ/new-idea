import { create } from 'zustand';
import {
  computeEffectiveWeight,
  computeEpleyE1RM,
  computeSetVolume,
  computeStrengthMuscleFatigue,
  computeStrengthSessionLoad,
  detectStrengthPRs,
  getDefaultRpeForSetType,
  type DetectedStrengthPR,
  type StrengthPriorBest,
} from '@forgestride/science-engine';
import {
  WEIGHT_MODES,
  type ExerciseDefinition,
  type ExerciseRecord,
  type MuscleId,
  type SetType,
  type StrengthSessionInput,
  type StrengthSetInput,
  type TemplateRecord,
  type WeightMode,
} from '@forgestride/shared-types';
import { enqueueMutation, type OutboxRow } from '@/db/outbox';
import { deleteDraft, listDrafts, sanitizeAndTruncateSqliteText, saveDraft } from '@/db/repositories';
import type { SqliteDatabase } from '@/db/sqlite-adapter';
import { defaultCryptoAdapter, type CryptoAdapter } from '@/services/crypto-adapter';
import {
  buildExerciseLookupMap,
  getExerciseSlug,
  type SearchableExercise,
} from '@/services/exercise-search';
import type { HapticsAdapter } from '@/services/haptics';
import type { NotificationAdapter } from '@/services/notifications';

export const RPE_DIAL_VALUES = [6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10] as const;
export const SET_TYPE_CYCLE: ReadonlyArray<SetType> = ['warmup', 'working', 'dropset', 'failure'];

export interface ActiveSetDraft {
  clientId: string;
  setType: SetType;
  weightInputKg: number;
  reps: number;
  rpe: number | null;
  isCompleted: boolean;
  priorPrefill?: {
    weightInputKg: number;
    reps: number;
  };
}

export interface ActiveExerciseDraft {
  instanceId: string;
  exerciseId: string;
  slug: string | null;
  nameZh: string;
  nameEn: string;
  weightMode: WeightMode;
  isUnilateral: boolean;
  bodyweightFactor: number;
  defaultRestSec: number;
  supersetGroupId: string | null;
  sets: ActiveSetDraft[];
}

export interface RestTimerState {
  isRunning: boolean;
  durationSec: number;
  remainingSec: number;
  targetEndAtMs: number | null;
  notificationId: string | null;
}

export interface WorkoutSummarySnapshot {
  sessionClientId: string;
  title: string;
  startedAt: string;
  endedAt: string;
  durationMin: number;
  bodyweightKg: number;
  loadAu: number;
  loadFormulaId: string;
  loadConfidence: 'high' | 'medium' | 'low';
  totalVolumeKg: number;
  totalCompletedSets: number;
  totalEffectiveSets: number;
  fatigueByMuscle: Partial<Record<MuscleId, number>>;
  prs: DetectedStrengthPR[];
  setBreakdowns: Array<{
    exerciseId: string;
    nameZh: string;
    weightMode: WeightMode;
    isUnilateral: boolean;
    setType: SetType;
    weightInputKg: number;
    weightEffectiveKg: number;
    reps: number;
    rpe: number | null;
    e1rmKg: number | null;
    volumeKg: number;
  }>;
  posterPrHighlightEnabled: boolean;
  healthkitExportedAt: string | null;
  outboxMutationId: string;
}

export interface WorkoutRuntimeDeps {
  db?: SqliteDatabase | null;
  crypto?: CryptoAdapter;
  haptics?: HapticsAdapter | null;
  notifications?: NotificationAdapter | null;
  onWorkoutEnqueued?: (mutation: OutboxRow) => void;
  nowFn?: () => number;
}

interface SerializedDraftPayload {
  sessionClientId: string;
  templateId: string | null;
  title: string;
  startedAt: string;
  bodyweightKg: number;
  notes: string;
  exercises: ActiveExerciseDraft[];
}

export interface WeightModeDisplay {
  badgeZh: string;
  shortLabelZh: string;
  repNoteZh: string;
  multiplierHint: string;
}

const MAX_WORKOUT_TITLE_LEN = 120;
const PG_DECIMAL_8_2_MAX = 999999.99;

function isWeightMode(value: unknown): value is WeightMode {
  return typeof value === 'string' && (WEIGHT_MODES as ReadonlyArray<string>).includes(value);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function clampWorkoutTitle(raw: string, fallback = '力量训练'): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return fallback;
  return sanitizeAndTruncateSqliteText(trimmed, MAX_WORKOUT_TITLE_LEN) || fallback;
}

function sanitizePositiveBodyweight(raw: unknown): number {
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 && num <= 500 ? round2(num) : 75;
}

function sanitizeSetDraft(raw: ActiveSetDraft): ActiveSetDraft {
  const safeWeight =
    Number.isFinite(raw.weightInputKg) && raw.weightInputKg >= 0
      ? Math.min(999999.99, round2(raw.weightInputKg))
      : 0;
  const safeReps =
    Number.isFinite(raw.reps) && raw.reps >= 1
      ? Math.min(32767, Math.round(raw.reps))
      : 1;
  const safeRpe =
    raw.rpe !== null && raw.rpe !== undefined && Number.isFinite(raw.rpe)
      ? round1(Math.max(6, Math.min(10, raw.rpe)))
      : null;
  const safeType: SetType = SET_TYPE_CYCLE.includes(raw.setType) ? raw.setType : 'working';

  return {
    ...raw,
    setType: safeType,
    weightInputKg: safeWeight,
    reps: safeReps,
    rpe: safeRpe,
    isCompleted: Boolean(raw.isCompleted),
  };
}

function pruneOrphanSupersets(
  exercises: ReadonlyArray<ActiveExerciseDraft>
): ActiveExerciseDraft[] {
  const counts = new Map<string, number>();
  for (const ex of exercises) {
    if (ex.supersetGroupId) {
      counts.set(ex.supersetGroupId, (counts.get(ex.supersetGroupId) ?? 0) + 1);
    }
  }
  return exercises.map((ex) => {
    if (ex.supersetGroupId && (counts.get(ex.supersetGroupId) ?? 0) < 2) {
      return { ...ex, supersetGroupId: null };
    }
    return ex;
  });
}

/**
 * Explicit F-21 formatting helper clarifying weight input mode (`per_hand` ×2,
 * bodyweight factor, assisted subtraction) and unilateral rep/PR semantics.
 */
export function formatWeightModeDisplay(
  weightMode: WeightMode,
  isUnilateral: boolean
): WeightModeDisplay {
  if (weightMode === 'per_hand') {
    return {
      badgeZh: '单手重量 ×2',
      shortLabelZh: '每手负重',
      repNoteZh: isUnilateral
        ? '单臂/单腿动作 · 填单侧重量，计次按每侧标注（PR 按双倍有效负重折算）'
        : '双手各持 · 填单手重量，有效负重自动 ×2（总计入容量）',
      multiplierHint: '×2',
    };
  }
  if (weightMode === 'bodyweight') {
    return {
      badgeZh: '自重动作',
      shortLabelZh: '自重',
      repNoteZh: isUnilateral
        ? '单侧自重动作 · 按体重系数折算有效负重'
        : '按当前体重 × 动作系数自动计算有效负重',
      multiplierHint: 'BW',
    };
  }
  if (weightMode === 'bodyweight_added') {
    return {
      badgeZh: '自重 + 负重',
      shortLabelZh: '额外负重',
      repNoteZh: '输入额外挂片/负重，系统自动叠加自重折算',
      multiplierHint: 'BW+',
    };
  }
  if (weightMode === 'assisted') {
    return {
      badgeZh: '自重 − 助力',
      shortLabelZh: '助力重量',
      repNoteZh: '输入器械配重助力值，有效负重 = 自重折算 − 助力',
      multiplierHint: 'BW−',
    };
  }
  return {
    badgeZh: '总重量',
    shortLabelZh: '总负重',
    repNoteZh: isUnilateral
      ? '单侧总负重 · 计次与 PR 按每侧记录'
      : '输入器械/杠铃整体总重量',
    multiplierHint: '1×',
  };
}

export function rpeToRir(rpe: number): number {
  return round1(Math.max(0, Math.min(4, 10 - rpe)));
}

export function rirToRpe(rir: number): number {
  return round1(Math.max(6, Math.min(10, 10 - rir)));
}

export function getDefaultRpeDisplay(setType: SetType): number | null {
  if (setType === 'warmup') return null;
  return getDefaultRpeForSetType(setType);
}

/**
 * Returns the next suggested exercise/set target inside the same superset group
 * for one-handed alternating logging flow.
 */
export function getNextSupersetTarget(
  exercises: ReadonlyArray<ActiveExerciseDraft>,
  currentExerciseInstanceId: string
): { exerciseInstanceId: string; setClientId: string; nameZh: string } | null {
  const current = exercises.find((ex) => ex.instanceId === currentExerciseInstanceId);
  if (!current || !current.supersetGroupId) return null;

  const groupMembers = exercises.filter(
    (ex) => ex.supersetGroupId === current.supersetGroupId
  );
  if (groupMembers.length < 2) return null;

  const currentIdx = groupMembers.findIndex((ex) => ex.instanceId === currentExerciseInstanceId);
  for (let offset = 1; offset < groupMembers.length; offset += 1) {
    const candidate = groupMembers[(currentIdx + offset) % groupMembers.length];
    if (!candidate) continue;
    const nextUnfinished = candidate.sets.find((s) => !s.isCompleted);
    if (nextUnfinished) {
      return {
        exerciseInstanceId: candidate.instanceId,
        setClientId: nextUnfinished.clientId,
        nameZh: candidate.nameZh,
      };
    }
  }
  return null;
}

export interface ActiveWorkoutState {
  sessionClientId: string | null;
  templateId: string | null;
  title: string;
  startedAt: string | null;
  bodyweightKg: number;
  notes: string;
  exercises: ActiveExerciseDraft[];
  restTimer: RestTimerState;
  lastSupersetSuggestion: { exerciseInstanceId: string; setClientId: string; nameZh: string } | null;
  lastCompletedSummary: WorkoutSummarySnapshot | null;
  setDeps: (deps: WorkoutRuntimeDeps) => void;
  startQuickWorkout: (params?: {
    title?: string;
    bodyweightKg?: number;
    initialExercises?: ReadonlyArray<SearchableExercise>;
    priorByExercise?: Readonly<Record<string, { weightInputKg: number; reps: number }>>;
  }) => string;
  startFromTemplate: (params: {
    template: TemplateRecord;
    catalog: ReadonlyArray<SearchableExercise>;
    bodyweightKg?: number;
    priorByExercise?: Readonly<Record<string, { weightInputKg: number; reps: number }>>;
  }) => string;
  hydrateDraft: () => boolean;
  setTitle: (title: string) => void;
  setNotes: (notes: string) => void;
  addExercise: (
    exercise: SearchableExercise,
    prior?: { weightInputKg: number; reps: number }
  ) => void;
  removeExercise: (instanceId: string) => void;
  addSet: (instanceId: string) => void;
  updateSet: (
    instanceId: string,
    setClientId: string,
    patch: Partial<Pick<ActiveSetDraft, 'weightInputKg' | 'reps' | 'rpe' | 'setType'>>
  ) => void;
  cycleSetType: (instanceId: string, setClientId: string) => void;
  removeSet: (instanceId: string, setClientId: string) => void;
  toggleSetComplete: (instanceId: string, setClientId: string) => void;
  linkSuperset: (instanceIdA: string, instanceIdB: string) => string | null;
  unlinkSuperset: (instanceId: string) => void;
  startRestTimer: (durationSec: number) => void;
  adjustRestTimer: (deltaSec: number) => void;
  skipRestTimer: () => void;
  tickRestTimer: (nowMs?: number) => void;
  finishWorkout: (params?: {
    catalog?: ReadonlyArray<SearchableExercise>;
    priorBests?: Readonly<Record<string, StrengthPriorBest>>;
    sessionRpe?: number;
  }) => WorkoutSummarySnapshot | null;
  discardWorkout: () => void;
  togglePosterPrHighlight: () => void;
  markSummaryHealthKitExported: (sessionClientId: string, exportedAtIso: string) => void;
}

const DEFAULT_REST_TIMER: RestTimerState = {
  isRunning: false,
  durationSec: 90,
  remainingSec: 0,
  targetEndAtMs: null,
  notificationId: null,
};

let runtimeDeps: WorkoutRuntimeDeps = {};
let restTimerSeq = 0;

function getCrypto(): CryptoAdapter {
  return runtimeDeps.crypto ?? defaultCryptoAdapter;
}

function getNowMs(): number {
  const raw = runtimeDeps.nowFn ? runtimeDeps.nowFn() : Date.now();
  return Number.isFinite(raw) ? Math.floor(raw) : Date.now();
}

function persistCurrentDraft(state: {
  sessionClientId: string | null;
  templateId: string | null;
  title: string;
  startedAt: string | null;
  bodyweightKg: number;
  notes: string;
  exercises: ActiveExerciseDraft[];
}): void {
  const db = runtimeDeps.db;
  if (!db || !state.sessionClientId || !state.startedAt) return;
  const payload: SerializedDraftPayload = {
    sessionClientId: state.sessionClientId,
    templateId: state.templateId,
    title: state.title,
    startedAt: state.startedAt,
    bodyweightKg: state.bodyweightKg,
    notes: state.notes,
    exercises: state.exercises,
  };
  saveDraft(db, {
    clientId: state.sessionClientId,
    sessionType: 'strength',
    title: state.title,
    payload,
    updatedAt: new Date(getNowMs()).toISOString(),
  });
}

function toExerciseDraft(
  exercise: SearchableExercise,
  crypto: CryptoAdapter,
  options?: {
    targetSets?: number;
    targetReps?: number;
    restSec?: number;
    supersetGroupId?: string | null;
    prior?: { weightInputKg: number; reps: number };
  }
): ActiveExerciseDraft {
  const setCount = Math.max(1, Math.min(30, options?.targetSets ?? 3));
  const defaultReps = options?.prior?.reps ?? options?.targetReps ?? 8;
  const defaultWeight = options?.prior?.weightInputKg ?? 0;

  return {
    instanceId: crypto.randomUuid(),
    exerciseId: exercise.id,
    slug: getExerciseSlug(exercise),
    nameZh: exercise.nameZh,
    nameEn: exercise.nameEn,
    weightMode: exercise.weightMode,
    isUnilateral: exercise.isUnilateral,
    bodyweightFactor: exercise.bodyweightFactor,
    defaultRestSec: options?.restSec ?? exercise.defaultRestSec,
    supersetGroupId: options?.supersetGroupId ?? null,
    sets: Array.from({ length: setCount }, () => ({
      clientId: crypto.randomUuid(),
      setType: 'working' as const,
      weightInputKg: defaultWeight,
      reps: defaultReps,
      rpe: null,
      isCompleted: false,
      ...(options?.prior ? { priorPrefill: { ...options.prior } } : {}),
    })),
  };
}

function buildFallbackExerciseDef(ex: ActiveExerciseDraft): ExerciseDefinition {
  return {
    id: ex.slug ?? ex.exerciseId,
    nameZh: ex.nameZh,
    nameEn: ex.nameEn,
    aliases: [],
    category: 'push',
    equipment: 'barbell',
    mechanics: 'compound',
    isUnilateral: ex.isUnilateral,
    weightMode: ex.weightMode,
    bodyweightFactor: ex.bodyweightFactor,
    primaryMuscles: [{ muscleId: 'chest', weight: 1.0 }],
    secondaryMuscles: [],
    defaultRestSec: ex.defaultRestSec,
    radarAxis: null,
  };
}

export const useActiveWorkoutStore = create<ActiveWorkoutState>((set, get) => ({
  sessionClientId: null,
  templateId: null,
  title: '力量训练',
  startedAt: null,
  bodyweightKg: 75,
  notes: '',
  exercises: [],
  restTimer: { ...DEFAULT_REST_TIMER },
  lastSupersetSuggestion: null,
  lastCompletedSummary: null,

  setDeps: (deps) => {
    runtimeDeps = { ...runtimeDeps, ...deps };
  },

  startQuickWorkout: (params = {}) => {
    const crypto = getCrypto();
    const sessionClientId = crypto.randomUuid();
    const startedAt = new Date(getNowMs()).toISOString();
    const title = clampWorkoutTitle(params.title ?? '', '自由力量训练');
    const bodyweightKg = sanitizePositiveBodyweight(params.bodyweightKg ?? 75);
    const exercises = (params.initialExercises ?? []).map((ex) => {
      const slug = getExerciseSlug(ex);
      const prior =
        params.priorByExercise?.[ex.id] ??
        (slug ? params.priorByExercise?.[slug] : undefined);
      return toExerciseDraft(ex, crypto, { prior });
    });

    set({
      sessionClientId,
      templateId: null,
      title,
      startedAt,
      bodyweightKg,
      notes: '',
      exercises,
      restTimer: { ...DEFAULT_REST_TIMER },
      lastSupersetSuggestion: null,
    });
    persistCurrentDraft(get());
    return sessionClientId;
  },

  startFromTemplate: ({ template, catalog, bodyweightKg = 75, priorByExercise }) => {
    const crypto = getCrypto();
    const sessionClientId = crypto.randomUuid();
    const startedAt = new Date(getNowMs()).toISOString();
    const catalogByKey = new Map<string, SearchableExercise>();
    for (const ex of catalog) {
      catalogByKey.set(ex.id, ex);
      const slug = getExerciseSlug(ex);
      if (slug) catalogByKey.set(slug, ex);
    }

    const sortedItems = [...template.exercises].sort((a, b) => a.orderIndex - b.orderIndex);
    const exercises: ActiveExerciseDraft[] = [];

    for (const item of sortedItems) {
      const matched =
        catalogByKey.get(item.exerciseId) ??
        (item.exerciseSlug ? catalogByKey.get(item.exerciseSlug) : undefined);
      if (!matched) continue;
      const slug = getExerciseSlug(matched);
      const prior =
        priorByExercise?.[matched.id] ??
        (slug ? priorByExercise?.[slug] : undefined);
      exercises.push(
        toExerciseDraft(matched, crypto, {
          targetSets: item.targetSets ?? 3,
          targetReps: item.targetRepMin ?? item.targetRepMax ?? 8,
          restSec: item.restSec ?? matched.defaultRestSec,
          supersetGroupId: item.supersetGroupId,
          prior,
        })
      );
    }

    set({
      sessionClientId,
      templateId: template.id,
      title: clampWorkoutTitle(template.name, '训练模板'),
      startedAt,
      bodyweightKg: sanitizePositiveBodyweight(bodyweightKg),
      notes: template.description ?? '',
      exercises: pruneOrphanSupersets(exercises),
      restTimer: { ...DEFAULT_REST_TIMER },
      lastSupersetSuggestion: null,
    });
    persistCurrentDraft(get());
    return sessionClientId;
  },

  hydrateDraft: () => {
    const db = runtimeDeps.db;
    if (!db) return false;
    const drafts = listDrafts(db, 'strength');
    const latest = drafts[0];
    if (!latest) return false;
    try {
      const parsed = JSON.parse(latest.payloadJson) as SerializedDraftPayload;
      if (
        !parsed ||
        typeof parsed.sessionClientId !== 'string' ||
        !parsed.sessionClientId ||
        !Array.isArray(parsed.exercises) ||
        typeof parsed.startedAt !== 'string' ||
        !Number.isFinite(Date.parse(parsed.startedAt))
      ) {
        return false;
      }
      const sanitizedExercises: ActiveExerciseDraft[] = parsed.exercises
        .filter(
          (ex): ex is ActiveExerciseDraft =>
            Boolean(
              ex &&
                typeof ex.instanceId === 'string' &&
                typeof ex.exerciseId === 'string' &&
                isWeightMode(ex.weightMode) &&
                Array.isArray(ex.sets)
            )
        )
        .map((ex) => ({
          ...ex,
          bodyweightFactor:
            typeof ex.bodyweightFactor === 'number' &&
            Number.isFinite(ex.bodyweightFactor) &&
            ex.bodyweightFactor >= 0
              ? Math.min(1, ex.bodyweightFactor)
              : 0,
          defaultRestSec:
            typeof ex.defaultRestSec === 'number' && Number.isFinite(ex.defaultRestSec)
              ? Math.max(0, Math.min(3600, Math.round(ex.defaultRestSec)))
              : 90,
          sets: ex.sets
            .filter((s): s is ActiveSetDraft => Boolean(s && typeof s.clientId === 'string'))
            .map(sanitizeSetDraft),
        }));
      set({
        sessionClientId: parsed.sessionClientId,
        templateId: parsed.templateId ?? null,
        title: clampWorkoutTitle(parsed.title ?? '', '力量训练'),
        startedAt: parsed.startedAt,
        bodyweightKg: sanitizePositiveBodyweight(parsed.bodyweightKg),
        notes: typeof parsed.notes === 'string' ? parsed.notes : '',
        exercises: pruneOrphanSupersets(sanitizedExercises),
        lastSupersetSuggestion: null,
      });
      return true;
    } catch {
      return false;
    }
  },

  setTitle: (title) => {
    set({ title: sanitizeAndTruncateSqliteText(title, MAX_WORKOUT_TITLE_LEN) });
    persistCurrentDraft(get());
  },

  setNotes: (notes) => {
    set({ notes });
    persistCurrentDraft(get());
  },

  addExercise: (exercise, prior) => {
    const crypto = getCrypto();
    const state = get();
    if (!state.sessionClientId) {
      state.startQuickWorkout();
    }
    const nextExercises = [...get().exercises, toExerciseDraft(exercise, crypto, { prior })];
    set({ exercises: nextExercises });
    persistCurrentDraft(get());
  },

  removeExercise: (instanceId) => {
    const nextExercises = pruneOrphanSupersets(
      get().exercises.filter((ex) => ex.instanceId !== instanceId)
    );
    set({ exercises: nextExercises, lastSupersetSuggestion: null });
    persistCurrentDraft(get());
  },

  addSet: (instanceId) => {
    const crypto = getCrypto();
    const nextExercises = get().exercises.map((ex) => {
      if (ex.instanceId !== instanceId) return ex;
      const last = ex.sets[ex.sets.length - 1];
      const newSet: ActiveSetDraft = {
        clientId: crypto.randomUuid(),
        setType: last?.setType === 'warmup' ? 'working' : (last?.setType ?? 'working'),
        weightInputKg: last?.weightInputKg ?? 0,
        reps: last?.reps ?? 8,
        rpe: null,
        isCompleted: false,
        ...(last?.priorPrefill ? { priorPrefill: { ...last.priorPrefill } } : {}),
      };
      return { ...ex, sets: [...ex.sets, newSet] };
    });
    set({ exercises: nextExercises });
    persistCurrentDraft(get());
  },

  updateSet: (instanceId, setClientId, patch) => {
    const nextExercises = get().exercises.map((ex) => {
      if (ex.instanceId !== instanceId) return ex;
      return {
        ...ex,
        sets: ex.sets.map((s) => {
          if (s.clientId !== setClientId) return s;
          const nextWeight =
            patch.weightInputKg !== undefined && Number.isFinite(patch.weightInputKg)
              ? Math.max(0, Math.min(999999.99, round2(patch.weightInputKg)))
              : s.weightInputKg;
          const nextReps =
            patch.reps !== undefined && Number.isFinite(patch.reps)
              ? Math.max(1, Math.min(32767, Math.round(patch.reps)))
              : s.reps;
          const nextRpe =
            patch.rpe === undefined
              ? s.rpe
              : patch.rpe === null
                ? null
                : Number.isFinite(patch.rpe)
                  ? round1(Math.max(6, Math.min(10, patch.rpe)))
                  : s.rpe;
          return {
            ...s,
            setType: patch.setType ?? s.setType,
            weightInputKg: nextWeight,
            reps: nextReps,
            rpe: nextRpe,
          };
        }),
      };
    });
    set({ exercises: nextExercises });
    persistCurrentDraft(get());
  },

  cycleSetType: (instanceId, setClientId) => {
    const nextExercises = get().exercises.map((ex) => {
      if (ex.instanceId !== instanceId) return ex;
      return {
        ...ex,
        sets: ex.sets.map((s) => {
          if (s.clientId !== setClientId) return s;
          const idx = SET_TYPE_CYCLE.indexOf(s.setType);
          const nextType = SET_TYPE_CYCLE[(idx + 1) % SET_TYPE_CYCLE.length] ?? 'working';
          return { ...s, setType: nextType };
        }),
      };
    });
    set({ exercises: nextExercises });
    persistCurrentDraft(get());
    void runtimeDeps.haptics?.selection();
  },

  removeSet: (instanceId, setClientId) => {
    const nextExercises = get().exercises.map((ex) => {
      if (ex.instanceId !== instanceId) return ex;
      return {
        ...ex,
        sets: ex.sets.filter((s) => s.clientId !== setClientId),
      };
    });
    set({ exercises: nextExercises });
    persistCurrentDraft(get());
  },

  toggleSetComplete: (instanceId, setClientId) => {
    let completedNow = false;
    let restSec = 90;
    const nextExercises = get().exercises.map((ex) => {
      if (ex.instanceId !== instanceId) return ex;
      restSec = ex.defaultRestSec;
      return {
        ...ex,
        sets: ex.sets.map((s) => {
          if (s.clientId !== setClientId) return s;
          const nextDone = !s.isCompleted;
          completedNow = nextDone;
          return { ...s, isCompleted: nextDone };
        }),
      };
    });

    const suggestion = completedNow ? getNextSupersetTarget(nextExercises, instanceId) : null;
    set({ exercises: nextExercises, lastSupersetSuggestion: suggestion });
    persistCurrentDraft(get());

    if (completedNow) {
      void runtimeDeps.haptics?.impactLight();
      get().startRestTimer(restSec);
    }
  },

  linkSuperset: (instanceIdA, instanceIdB) => {
    if (instanceIdA === instanceIdB) return null;
    const exercises = get().exercises;
    const a = exercises.find((ex) => ex.instanceId === instanceIdA);
    const b = exercises.find((ex) => ex.instanceId === instanceIdB);
    if (!a || !b) return null;

    const groupId = a.supersetGroupId ?? b.supersetGroupId ?? getCrypto().randomUuid();
    const nextExercises = pruneOrphanSupersets(
      exercises.map((ex) =>
        ex.instanceId === instanceIdA || ex.instanceId === instanceIdB
          ? { ...ex, supersetGroupId: groupId }
          : ex
      )
    );
    set({ exercises: nextExercises });
    persistCurrentDraft(get());
    void runtimeDeps.haptics?.selection();
    return groupId;
  },

  unlinkSuperset: (instanceId) => {
    const nextExercises = pruneOrphanSupersets(
      get().exercises.map((ex) =>
        ex.instanceId === instanceId ? { ...ex, supersetGroupId: null } : ex
      )
    );
    set({ exercises: nextExercises, lastSupersetSuggestion: null });
    persistCurrentDraft(get());
  },

  startRestTimer: (durationSec) => {
    const token = ++restTimerSeq;
    if (!Number.isFinite(durationSec) || durationSec <= 0) {
      const keepDuration = get().restTimer.durationSec;
      set({
        restTimer: {
          ...DEFAULT_REST_TIMER,
          durationSec: Number.isFinite(keepDuration) && keepDuration >= 15 ? keepDuration : 90,
        },
      });
      if (runtimeDeps.notifications) {
        void runtimeDeps.notifications.cancelRestTimer();
      }
      return;
    }

    const safeSec = Math.max(15, Math.min(600, Math.round(durationSec)));
    const targetEndAtMs = getNowMs() + safeSec * 1000;

    set({
      restTimer: {
        isRunning: true,
        durationSec: safeSec,
        remainingSec: safeSec,
        targetEndAtMs,
        notificationId: null,
      },
    });

    if (runtimeDeps.notifications) {
      const notifications = runtimeDeps.notifications;
      void notifications
        .scheduleRestTimer(
          safeSec,
          '组间休息结束',
          '点击返回铁步继续下一组训练'
        )
        .then((notifId) => {
          if (!notifId) return;
          if (token === restTimerSeq && get().restTimer.targetEndAtMs === targetEndAtMs) {
            set((state) => ({
              restTimer: { ...state.restTimer, notificationId: notifId },
            }));
          } else {
            void notifications.cancelRestTimer(notifId);
          }
        });
    }
  },

  adjustRestTimer: (deltaSec) => {
    if (!Number.isFinite(deltaSec)) return;
    const current = get().restTimer;
    if (
      !current.isRunning ||
      current.targetEndAtMs === null ||
      !Number.isFinite(current.targetEndAtMs)
    ) {
      return;
    }

    const nowMs = getNowMs();
    const rawRemSec = (current.targetEndAtMs - nowMs) / 1000;
    if (!Number.isFinite(rawRemSec)) {
      get().skipRestTimer();
      return;
    }
    const nextRemaining = Math.min(600, Math.max(0, Math.ceil(rawRemSec) + Math.round(deltaSec)));
    if (nextRemaining <= 0) {
      get().skipRestTimer();
      return;
    }

    const token = ++restTimerSeq;
    const nextTargetEndAtMs = nowMs + nextRemaining * 1000;
    const baseDuration = Number.isFinite(current.durationSec) ? current.durationSec : nextRemaining;

    set({
      restTimer: {
        isRunning: true,
        durationSec: Math.max(15, Math.min(600, baseDuration + Math.round(deltaSec))),
        remainingSec: nextRemaining,
        targetEndAtMs: nextTargetEndAtMs,
        notificationId: null,
      },
    });

    if (runtimeDeps.notifications) {
      const notifications = runtimeDeps.notifications;
      void notifications
        .scheduleRestTimer(
          nextRemaining,
          '组间休息结束',
          '点击返回铁步继续下一组训练'
        )
        .then((notifId) => {
          if (!notifId) return;
          if (token === restTimerSeq && get().restTimer.targetEndAtMs === nextTargetEndAtMs) {
            set((state) => ({
              restTimer: { ...state.restTimer, notificationId: notifId },
            }));
          } else {
            void notifications.cancelRestTimer(notifId);
          }
        });
    }
  },

  skipRestTimer: () => {
    restTimerSeq += 1;
    const keepDuration = get().restTimer.durationSec;
    set({
      restTimer: {
        ...DEFAULT_REST_TIMER,
        durationSec: Number.isFinite(keepDuration) && keepDuration >= 15 ? keepDuration : 90,
      },
    });
    if (runtimeDeps.notifications) {
      void runtimeDeps.notifications.cancelRestTimer();
    }
  },

  tickRestTimer: (nowMs = getNowMs()) => {
    const current = get().restTimer;
    if (
      !current.isRunning ||
      current.targetEndAtMs === null ||
      !Number.isFinite(nowMs) ||
      nowMs < 0 ||
      !Number.isFinite(current.targetEndAtMs)
    ) {
      return;
    }
    const maxRemaining = Number.isFinite(current.durationSec)
      ? Math.max(600, Math.ceil(current.durationSec))
      : 600;
    const rawRemaining = Math.ceil((current.targetEndAtMs - nowMs) / 1000);
    const remainingSec = Math.min(maxRemaining, Math.max(0, rawRemaining));
    if (remainingSec <= 0) {
      set({
        restTimer: {
          isRunning: false,
          durationSec: current.durationSec,
          remainingSec: 0,
          targetEndAtMs: null,
          notificationId: null,
        },
      });
      void runtimeDeps.haptics?.timerComplete();
    } else if (remainingSec !== current.remainingSec) {
      set({ restTimer: { ...current, remainingSec } });
    }
  },

  finishWorkout: (params = {}) => {
    const state = get();
    if (!state.sessionClientId || !state.startedAt) return null;

    const crypto = getCrypto();
    const startMs = Date.parse(state.startedAt);
    if (!Number.isFinite(startMs)) return null;
    const rawNowMs = getNowMs();
    const nowMs = Number.isFinite(rawNowMs) ? rawNowMs : startMs;
    const endedAtMs = Math.max(startMs, nowMs);
    const durationMin = round2(Math.max(1, (endedAtMs - startMs) / 60_000));
    const endedAt = new Date(endedAtMs).toISOString();

    const catalog = params.catalog ?? [];
    const exerciseMap = buildExerciseLookupMap(catalog);
    for (const ex of state.exercises) {
      if (!exerciseMap.has(ex.exerciseId)) {
        const fallback = buildFallbackExerciseDef(ex);
        exerciseMap.set(ex.exerciseId, fallback);
        if (ex.slug) exerciseMap.set(ex.slug, fallback);
      }
    }

    const safeBodyweightKg = sanitizePositiveBodyweight(state.bodyweightKg);
    const completedSets: StrengthSetInput[] = [];
    const setBreakdowns: WorkoutSummarySnapshot['setBreakdowns'] = [];
    let totalVolumeKg = 0;

    for (const ex of state.exercises) {
      let setIndex = 0;
      for (const s of ex.sets) {
        if (!s.isCompleted) continue;
        setIndex += 1;
        const roundedWeightInput = Number.isFinite(s.weightInputKg)
          ? round2(Math.max(0, Math.min(999999.99, s.weightInputKg)))
          : 0;
        const safeReps = Number.isFinite(s.reps)
          ? Math.max(1, Math.min(32767, Math.round(s.reps)))
          : 1;
        const roundedRpe =
          s.rpe !== null && Number.isFinite(s.rpe)
            ? round1(Math.max(1, Math.min(10, s.rpe)))
            : undefined;
        const exerciseRef = ex.slug ?? ex.exerciseId;

        completedSets.push({
          clientId: s.clientId,
          exerciseId: exerciseRef,
          setIndex,
          setType: s.setType,
          weightInputKg: roundedWeightInput,
          reps: safeReps,
          ...(roundedRpe !== undefined ? { rpe: roundedRpe } : {}),
          isCompleted: true,
          ...(ex.supersetGroupId ? { supersetGroupId: ex.supersetGroupId } : {}),
        });

        // Match exact server rounding and PG DECIMAL(8,2) ceiling: round wEff to 2dp BEFORE Epley e1RM.
        const rawWEff = computeEffectiveWeight(
          roundedWeightInput,
          ex.weightMode,
          safeBodyweightKg,
          ex.bodyweightFactor
        );
        const wEff = Number.isFinite(rawWEff)
          ? Math.min(PG_DECIMAL_8_2_MAX, Math.max(0, round2(rawWEff)))
          : 0;
        const volumeKg = round2(computeSetVolume(wEff, safeReps));
        const e1rmRaw = computeEpleyE1RM(wEff, safeReps, s.setType).value;
        const e1rmKg =
          e1rmRaw !== null && Number.isFinite(e1rmRaw) && e1rmRaw >= 0
            ? Math.min(PG_DECIMAL_8_2_MAX, round2(e1rmRaw))
            : null;

        if (s.setType !== 'warmup') {
          totalVolumeKg += volumeKg;
        }

        setBreakdowns.push({
          exerciseId: exerciseRef,
          nameZh: ex.nameZh,
          weightMode: ex.weightMode,
          isUnilateral: ex.isUnilateral,
          setType: s.setType,
          weightInputKg: roundedWeightInput,
          weightEffectiveKg: wEff,
          reps: safeReps,
          rpe: roundedRpe ?? null,
          e1rmKg,
          volumeKg,
        });
      }
    }

    if (completedSets.length === 0) {
      return null;
    }

    // Normalize priorBests across BOTH UUID `exerciseId` and built-in `slug` keys,
    // merging element-wise max so mixed slug+UUID entries produce zero false PRs.
    const rawPriors = params.priorBests ?? {};
    const normalizedPriors: Record<string, StrengthPriorBest> = { ...rawPriors };
    const pickMaxFinite = (a?: number, b?: number): number | undefined => {
      const validA = typeof a === 'number' && Number.isFinite(a) ? a : undefined;
      const validB = typeof b === 'number' && Number.isFinite(b) ? b : undefined;
      if (validA === undefined) return validB;
      if (validB === undefined) return validA;
      return Math.max(validA, validB);
    };
    for (const ex of state.exercises) {
      const exerciseRef = ex.slug ?? ex.exerciseId;
      const byId = rawPriors[ex.exerciseId];
      const bySlug = ex.slug ? rawPriors[ex.slug] : undefined;
      if (byId || bySlug) {
        const merged: StrengthPriorBest = {};
        const e1rmKg = pickMaxFinite(byId?.e1rmKg, bySlug?.e1rmKg);
        const maxWeightKg = pickMaxFinite(byId?.maxWeightKg, bySlug?.maxWeightKg);
        const sessionVolumeKg = pickMaxFinite(byId?.sessionVolumeKg, bySlug?.sessionVolumeKg);
        if (e1rmKg !== undefined) merged.e1rmKg = e1rmKg;
        if (maxWeightKg !== undefined) merged.maxWeightKg = maxWeightKg;
        if (sessionVolumeKg !== undefined) merged.sessionVolumeKg = sessionVolumeKg;
        normalizedPriors[exerciseRef] = merged;
      }
    }

    const sessionRpe =
      params.sessionRpe !== undefined && Number.isFinite(params.sessionRpe)
        ? round1(Math.max(1, Math.min(10, params.sessionRpe)))
        : undefined;
    const fatigue = computeStrengthMuscleFatigue(completedSets, exerciseMap, safeBodyweightKg);
    const loadResult = computeStrengthSessionLoad(durationMin, completedSets, sessionRpe);
    const prs = detectStrengthPRs(
      completedSets,
      exerciseMap,
      safeBodyweightKg,
      normalizedPriors
    );

    const syncPayload: StrengthSessionInput = {
      clientId: state.sessionClientId,
      title: clampWorkoutTitle(state.title, '力量训练'),
      startedAt: state.startedAt,
      endedAt,
      durationMin,
      ...(sessionRpe !== undefined ? { sessionRpe } : {}),
      ...(state.templateId ? { templateId: state.templateId } : {}),
      isOfflineCreated: true,
      sets: completedSets,
      ...(state.notes.trim().length > 0 ? { notes: state.notes.trim() } : {}),
    };

    const mutationId = crypto.randomUuid();
    let enqueued: OutboxRow | null = null;
    if (runtimeDeps.db) {
      enqueued = enqueueMutation(runtimeDeps.db, {
        mutationId,
        kind: 'upsert_strength_session',
        entityClientId: state.sessionClientId,
        payload: syncPayload,
        clientUpdatedAt: endedAt,
        nowMs: endedAtMs,
        draftToDeleteClientId: state.sessionClientId,
      });
    }

    const summary: WorkoutSummarySnapshot = {
      sessionClientId: state.sessionClientId,
      title: syncPayload.title,
      startedAt: syncPayload.startedAt,
      endedAt: syncPayload.endedAt,
      durationMin,
      bodyweightKg: safeBodyweightKg,
      loadAu: round2(loadResult.value),
      loadFormulaId: loadResult.formulaId,
      loadConfidence: loadResult.confidence,
      totalVolumeKg: round2(totalVolumeKg),
      totalCompletedSets: completedSets.length,
      totalEffectiveSets: round2(fatigue.totalEffectiveSets),
      fatigueByMuscle: fatigue.fatigueByMuscle,
      prs,
      setBreakdowns,
      posterPrHighlightEnabled: prs.length > 0,
      healthkitExportedAt: null,
      outboxMutationId: mutationId,
    };

    restTimerSeq += 1;
    if (runtimeDeps.notifications) {
      void runtimeDeps.notifications.cancelRestTimer();
    }

    if (prs.length > 0) {
      void runtimeDeps.haptics?.prSuccess();
    }

    set({
      sessionClientId: null,
      templateId: null,
      title: '力量训练',
      startedAt: null,
      notes: '',
      exercises: [],
      restTimer: { ...DEFAULT_REST_TIMER },
      lastSupersetSuggestion: null,
      lastCompletedSummary: summary,
    });

    if (enqueued) {
      runtimeDeps.onWorkoutEnqueued?.(enqueued);
    }

    return summary;
  },

  discardWorkout: () => {
    restTimerSeq += 1;
    const state = get();
    if (runtimeDeps.db && state.sessionClientId) {
      deleteDraft(runtimeDeps.db, state.sessionClientId);
    }
    if (runtimeDeps.notifications) {
      void runtimeDeps.notifications.cancelRestTimer();
    }
    set({
      sessionClientId: null,
      templateId: null,
      title: '力量训练',
      startedAt: null,
      notes: '',
      exercises: [],
      restTimer: { ...DEFAULT_REST_TIMER },
      lastSupersetSuggestion: null,
      lastCompletedSummary: null,
    });
  },

  togglePosterPrHighlight: () => {
    set((state) => {
      if (!state.lastCompletedSummary) return state;
      return {
        lastCompletedSummary: {
          ...state.lastCompletedSummary,
          posterPrHighlightEnabled: !state.lastCompletedSummary.posterPrHighlightEnabled,
        },
      };
    });
  },

  markSummaryHealthKitExported: (sessionClientId, exportedAtIso) => {
    const targetId = sessionClientId.trim();
    if (!targetId) return;
    set((state) => {
      const currentSummary = state.lastCompletedSummary;
      if (!currentSummary || currentSummary.sessionClientId.trim() !== targetId) {
        return state;
      }
      return {
        lastCompletedSummary: {
          ...currentSummary,
          healthkitExportedAt: exportedAtIso,
        },
      };
    });
  },
}));

export type { ExerciseRecord };
