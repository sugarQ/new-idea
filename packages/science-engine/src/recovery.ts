import { MUSCLE_IDS, type MuscleId } from '@forgestride/shared-types';
import { getHeatmapBand, MUSCLE_METADATA } from './muscles';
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
      if (typeof initial !== 'number' || initial <= 0) continue;
      const hoursAgo = Math.max(0, (nowMs - ev.endedAtMs) / HOUR_MS);
      const residual = initial * Math.exp(-hoursAgo / meta.tauHours);
      residualFatigue += residual;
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
    const hoursToReady90 =
      residualFatigue > 10 ? meta.tauHours * Math.log(residualFatigue / 10) : 0;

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
