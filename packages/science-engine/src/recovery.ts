import { MUSCLE_IDS, type MuscleId } from '@forgestride/shared-types';
import { getHeatmapBand, MUSCLE_METADATA } from './muscles';
import { parseStrictIsoTimestampMs } from './parsers/cardio-parser-utils';
import type {
  FatigueEventContributor,
  MuscleFatigueMap,
  MuscleRecoveryItem,
} from './types';

export type RecoveryViewFilter = 'combined' | 'strength_only' | 'cardio_only';

export interface FatigueEvent {
  id: string;
  title: string;
  source: 'strength' | 'cardio';
  endedAtMs: number;
  fatigueByMuscle: MuscleFatigueMap;
}

const FOURTEEN_DAYS_MS = 14 * 24 * 3600 * 1000;
const HOUR_MS = 3600 * 1000;

export function computeMuscleRecoverySnapshot(
  events: ReadonlyArray<FatigueEvent>,
  nowMs: number,
  filter: RecoveryViewFilter = 'combined'
): Record<MuscleId, MuscleRecoveryItem> {
  const cutoffMs = nowMs - FOURTEEN_DAYS_MS;
  const activeEvents = events.filter((ev) => {
    if (ev.endedAtMs > nowMs || ev.endedAtMs < cutoffMs) return false;
    if (filter === 'strength_only') return ev.source === 'strength';
    if (filter === 'cardio_only') return ev.source === 'cardio';
    return true;
  });

  const snapshot = {} as Record<MuscleId, MuscleRecoveryItem>;

  for (const muscleId of MUSCLE_IDS) {
    const meta = MUSCLE_METADATA[muscleId];
    let residualFatigue = 0;
    const contributors: FatigueEventContributor[] = [];

    for (const ev of activeEvents) {
      const initial = ev.fatigueByMuscle[muscleId];
      if (typeof initial !== 'number' || !Number.isFinite(initial) || initial <= 0) continue;
      if (!Number.isFinite(ev.endedAtMs) || !Number.isFinite(nowMs)) continue;
      const hoursAgo = Math.max(0, (nowMs - ev.endedAtMs) / HOUR_MS);
      const residual = initial * Math.exp(-hoursAgo / meta.tauHours);
      if (!Number.isFinite(residual)) continue;
      const nextResidual = residualFatigue + residual;
      residualFatigue = Number.isFinite(nextResidual) ? nextResidual : Number.MAX_VALUE;
      contributors.push({
        eventId: ev.id,
        title: ev.title,
        source: ev.source,
        endedAtMs: ev.endedAtMs,
        hoursAgo,
        initialFatigue: initial,
        residualFatigue: residual,
      });
    }

    contributors.sort((a, b) => b.residualFatigue - a.residualFatigue);

    const clampedResidual = Math.min(100, residualFatigue);
    const recoveryPct = Math.max(0, Math.min(100, 100 - clampedResidual));
    const rawHoursToReady90 =
      residualFatigue > 10 ? meta.tauHours * Math.log(residualFatigue / 10) : 0;
    const hoursToReady90 =
      Number.isFinite(rawHoursToReady90) && rawHoursToReady90 > 0 ? rawHoursToReady90 : 0;

    snapshot[muscleId] = {
      muscleId,
      residualFatigue,
      recoveryPct,
      hoursToReady90,
      band: getHeatmapBand(recoveryPct),
      topContributors: contributors.slice(0, 3),
    };
  }

  return snapshot;
}

export const CARDIO_EQUIV_SETS_FORMULA_ID = 'CARDIO_EQUIV_SETS_V1' as const;
export const CARDIO_IMPACT_PER_EQUIV_SET = 20;

export type MuscleVolumeZoneStatus =
  | 'below_mev'
  | 'building'
  | 'optimal'
  | 'high'
  | 'excessive';

export interface WeeklyMuscleVolumeEvent {
  sessionId: string;
  title: string;
  sessionType: 'strength' | 'cardio';
  startedAt: string;
  /** Optional epoch ms override (falls back to strict ISO-8601 parsing of startedAt). */
  startedAtMs?: number;
  /** Weighted effective sets per muscle (from computeStrengthMuscleFatigue.effectiveSetsByMuscle). */
  effectiveSetsByMuscle?: MuscleFatigueMap;
  /** Cardio impact per muscle (from computeCardioMuscleFatigue.fatigueByMuscle). */
  cardioImpactByMuscle?: MuscleFatigueMap;
}

export interface WeeklyMuscleVolumeOptions {
  /** Optional inclusive lower bound (epoch ms). */
  weekStartMs?: number;
  /** Optional exclusive upper bound (epoch ms) — half-open [start, end). */
  weekEndMs?: number;
}

export interface MuscleVolumeContributor {
  sessionId: string;
  title: string;
  sessionType: 'strength' | 'cardio';
  startedAt: string;
  effectiveSets: number;
  cardioEquivSets: number;
  totalEquivSets: number;
}

export interface WeeklyMuscleVolumeItem {
  muscleId: MuscleId;
  strengthEffectiveSets: number;
  cardioImpact: number;
  cardioEquivSets: number;
  totalEquivSets: number;
  mev: number;
  mavMin: number;
  mavMax: number;
  mrv: number;
  zoneStatus: MuscleVolumeZoneStatus;
  formulaId: typeof CARDIO_EQUIV_SETS_FORMULA_ID;
  topContributors: MuscleVolumeContributor[];
}

function round1(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const scaled = value * 10;
  if (!Number.isFinite(scaled)) return value;
  const rounded = Math.round(scaled) / 10;
  return rounded === 0 ? 0 : rounded;
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const scaled = value * 100;
  if (!Number.isFinite(scaled)) return value;
  const rounded = Math.round(scaled) / 100;
  return rounded === 0 ? 0 : rounded;
}

export function classifyMuscleVolumeZone(
  totalEquivSets: number,
  thresholds: { mev: number; mavMin: number; mavMax: number; mrv: number }
): MuscleVolumeZoneStatus {
  if (totalEquivSets === Number.POSITIVE_INFINITY) {
    return 'excessive';
  }
  if (!Number.isFinite(totalEquivSets) || totalEquivSets < thresholds.mev) {
    return 'below_mev';
  }
  if (totalEquivSets < thresholds.mavMin) {
    return 'building';
  }
  if (totalEquivSets <= thresholds.mavMax) {
    return 'optimal';
  }
  if (totalEquivSets <= thresholds.mrv) {
    return 'high';
  }
  return 'excessive';
}

export function computeWeeklyMuscleVolume(
  events: ReadonlyArray<WeeklyMuscleVolumeEvent>,
  options?: WeeklyMuscleVolumeOptions
): WeeklyMuscleVolumeItem[] {
  const hasStart =
    typeof options?.weekStartMs === 'number' && Number.isFinite(options.weekStartMs);
  const hasEnd =
    typeof options?.weekEndMs === 'number' && Number.isFinite(options.weekEndMs);

  const activeEvents: Array<{ event: WeeklyMuscleVolumeEvent; startedAtMs: number }> = [];
  for (const event of events) {
    const parsedMs = parseStrictIsoTimestampMs(event.startedAt, {
      requireTimezone: true,
      allowCompactOffset: false,
    });
    if (parsedMs === null) continue;
    const ms =
      typeof event.startedAtMs === 'number'
        ? event.startedAtMs
        : parsedMs;
    if (!Number.isFinite(ms)) continue;
    if (hasStart && ms < options!.weekStartMs!) continue;
    if (hasEnd && ms >= options!.weekEndMs!) continue;
    activeEvents.push({ event, startedAtMs: ms });
  }

  return MUSCLE_IDS.map((muscleId) => {
    const meta = MUSCLE_METADATA[muscleId];
    let rawStrengthSets = 0;
    let rawCardioImpact = 0;
    const contributors: Array<{ item: MuscleVolumeContributor; startedAtMs: number }> = [];

    for (const { event, startedAtMs } of activeEvents) {
      const sRaw = event.effectiveSetsByMuscle?.[muscleId];
      const cRaw = event.cardioImpactByMuscle?.[muscleId];
      const evStrengthSets =
        typeof sRaw === 'number' && Number.isFinite(sRaw) && sRaw > 0 ? sRaw : 0;
      const evCardioImpact =
        typeof cRaw === 'number' && Number.isFinite(cRaw) && cRaw > 0 ? cRaw : 0;

      if (evStrengthSets <= 0 && evCardioImpact <= 0) continue;

      const nextStrength = rawStrengthSets + evStrengthSets;
      rawStrengthSets = Number.isFinite(nextStrength) ? nextStrength : Number.MAX_VALUE;
      const nextCardio = rawCardioImpact + evCardioImpact;
      rawCardioImpact = Number.isFinite(nextCardio) ? nextCardio : Number.MAX_VALUE;

      const evStrengthRounded = round2(evStrengthSets);
      const evCardioEquiv = round1(evCardioImpact / CARDIO_IMPACT_PER_EQUIV_SET);
      const rawEvTotal = evStrengthRounded + evCardioEquiv;
      const evTotal = Number.isFinite(rawEvTotal) ? round2(rawEvTotal) : Number.MAX_VALUE;

      if (evStrengthRounded === 0 && evCardioEquiv === 0 && evTotal === 0) {
        continue;
      }

      contributors.push({
        startedAtMs,
        item: {
          sessionId: event.sessionId,
          title: event.title,
          sessionType: event.sessionType,
          startedAt: event.startedAt,
          effectiveSets: evStrengthRounded,
          cardioEquivSets: evCardioEquiv,
          totalEquivSets: evTotal,
        },
      });
    }

    contributors.sort((a, b) => {
      if (b.item.totalEquivSets !== a.item.totalEquivSets) {
        return b.item.totalEquivSets - a.item.totalEquivSets;
      }
      if (b.startedAtMs !== a.startedAtMs) {
        return b.startedAtMs - a.startedAtMs;
      }
      return a.item.sessionId.localeCompare(b.item.sessionId);
    });

    const strengthEffectiveSets = round2(rawStrengthSets);
    const cardioImpact = round2(rawCardioImpact);
    const cardioEquivSets = round1(rawCardioImpact / CARDIO_IMPACT_PER_EQUIV_SET);
    const rawTotal = strengthEffectiveSets + cardioEquivSets;
    const totalEquivSets = Number.isFinite(rawTotal) ? round2(rawTotal) : Number.MAX_VALUE;

    return {
      muscleId,
      strengthEffectiveSets,
      cardioImpact,
      cardioEquivSets,
      totalEquivSets,
      mev: meta.mev,
      mavMin: meta.mavMin,
      mavMax: meta.mavMax,
      mrv: meta.mrv,
      zoneStatus: classifyMuscleVolumeZone(totalEquivSets, meta),
      formulaId: CARDIO_EQUIV_SETS_FORMULA_ID,
      topContributors: contributors.slice(0, 3).map((entry) => entry.item),
    };
  });
}
