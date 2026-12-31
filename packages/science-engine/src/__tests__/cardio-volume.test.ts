import { describe, expect, it } from 'vitest';
import {
  MuscleRecoveryItemSchema,
  MuscleVolumeItemSchema,
  MuscleVolumeResponseSchema,
  MUSCLE_IDS,
  SPORT_SUBTYPES,
} from '@forgestride/shared-types';
import {
  binHrSamplesIntoZones,
  CARDIO_EQUIV_SETS_FORMULA_ID,
  CARDIO_MUSCLE_SHARES,
  classifyMuscleVolumeZone,
  computeCardioMuscleFatigue,
  computeMuscleRecoverySnapshot,
  computeWeeklyMuscleVolume,
  detectCardioPRs,
  MUSCLE_METADATA,
} from '../index';

describe('CARDIO_MUSCLE_SHARES and swim/elliptical fatigue', () => {
  it('covers all 10 SPORT_SUBTYPES with muscle shares summing to 1.0', () => {
    for (const subtype of SPORT_SUBTYPES) {
      const shares = CARDIO_MUSCLE_SHARES[subtype];
      expect(shares.length).toBeGreaterThan(0);
      const sum = shares.reduce((acc, [, w]) => acc + w, 0);
      expect(sum, subtype).toBeCloseTo(1.0, 10);
    }
  });

  it('computes exact swim and elliptical fatigue including HR-less default rpe=6.5 (gamma=1.12)', () => {
    const profile = { hrRest: 60, hrMax: 200 };

    const swim = computeCardioMuscleFatigue(
      { sportSubtype: 'swim', durationMin: 60 },
      profile
    );
    expect(swim.intensityFactor).toBeCloseTo(1.12, 10);
    expect(swim.baseImpact).toBeCloseTo(85 * 1.12, 6);
    expect(swim.fatigueByMuscle.lats).toBeCloseTo(85 * 1.12 * 0.3, 6);
    expect(swim.fatigueByMuscle.front_delts).toBeCloseTo(85 * 1.12 * 0.2, 6);
    expect(swim.fatigueByMuscle.abs).toBeCloseTo(85 * 1.12 * 0.1, 6);

    const elliptical = computeCardioMuscleFatigue(
      { sportSubtype: 'elliptical', durationMin: 60, avgHr: 158 }, // HRR = 0.70 -> gamma = 1.05
      profile
    );
    expect(elliptical.intensityFactor).toBe(1.05);
    expect(elliptical.baseImpact).toBeCloseTo(65 * 1.05, 6);
    expect(elliptical.fatigueByMuscle.quads).toBeCloseTo(65 * 1.05 * 0.35, 6);
    expect(elliptical.fatigueByMuscle.front_delts).toBeCloseTo(65 * 1.05 * 0.05, 6);
  });
});

describe('binHrSamplesIntoZones (Karvonen 5-zone)', () => {
  it('handles exact 0.6/0.7/0.8/0.9 cutoffs, bounds, invalid HR, and invalid profile', () => {
    // hrRest=60, hrMax=200 (reserve=140): 0.6=144, 0.7=158, 0.8=172, 0.9=186
    const zones = binHrSamplesIntoZones(
      [
        { hr: 143, durationSec: 10 }, // z1
        { hr: 144, durationSec: 20 }, // z2
        { hr: 158, durationSec: 30 }, // z3
        { hr: 172, durationSec: 40 }, // z4
        { hr: 186, durationSec: 50 }, // z5
        { hr: 30, durationSec: 5 },   // z1 (clamped below hrRest)
        { hr: 235, durationSec: 7 },  // z5 (clamped above hrMax)
        { hr: 29, durationSec: 99 },  // invalid <30
        { hr: 236, durationSec: 99 }, // invalid >235
        { hr: Number.NaN, durationSec: 99 },
      ],
      60,
      200
    );
    expect(zones).toEqual({ z1: 15, z2: 20, z3: 30, z4: 40, z5: 57 });

    expect(binHrSamplesIntoZones([], 60, 200)).toEqual({ z1: 0, z2: 0, z3: 0, z4: 0, z5: 0 });
    expect(binHrSamplesIntoZones([{ hr: 150, durationSec: 60 }], 180, 180)).toEqual({
      z1: 0,
      z2: 0,
      z3: 0,
      z4: 0,
      z5: 0,
    });
  });

  it('supports unsorted timestamps, preserves invalid-HR dropouts for dt, and enforces maxGapSec', () => {
    const t0 = 1_700_000_000_000;
    const zones = binHrSamplesIntoZones(
      [
        { hr: 180, timestampMs: t0 + 30_000 }, // trailing point (no forward dt)
        { hr: 0, timestampMs: t0 + 10_000 },   // dropout preserves 10s gap for t0, drops its own 20s
        { hr: 150, timestampMs: t0 },          // z2 for 10s
      ],
      60,
      200
    );
    expect(zones).toEqual({ z1: 0, z2: 10, z3: 0, z4: 0, z5: 0 });

    const withGap = binHrSamplesIntoZones(
      [
        { hr: 150, timestampMs: t0 },
        { hr: 150, timestampMs: t0 + 600_000 }, // 600s > maxGapSec 300s
        { hr: 150, timestampMs: t0 + 600_000 }, // dt=0
        { hr: 175, timestampMs: t0 + 620_000 }, // 20s
      ],
      60,
      200,
      { maxGapSec: 300 }
    );
    expect(withGap).toEqual({ z1: 0, z2: 20, z3: 0, z4: 0, z5: 0 });

    // Single timestamped sample -> 0 sec
    expect(binHrSamplesIntoZones([{ hr: 150, timestampMs: t0 }], 60, 200)).toEqual({
      z1: 0,
      z2: 0,
      z3: 0,
      z4: 0,
      z5: 0,
    });
  });
});

describe('detectCardioPRs', () => {
  it('applies exact ±0.5% tolerance without IEEE-754 drift and excludes non-running sports', () => {
    const passingDistances: Array<[number, string]> = [
      [4975, 'cardio_5k'],
      [5025, 'cardio_5k'],
      [9950, 'cardio_10k'],
      [10050, 'cardio_10k'],
      [20992.0125, 'cardio_half'],
      [21202.9875, 'cardio_half'],
    ];
    for (const [distanceM, expectedType] of passingDistances) {
      const prs = detectCardioPRs({
        sportSubtype: 'run',
        durationMin: 30,
        distanceM,
      });
      expect(prs.map((p) => p.recordType), `dist=${distanceM}`).toEqual([expectedType]);
    }

    const failingDistances = [4974.99, 5025.01, 9949.99, 10050.01, 20992.01, 21202.99];
    for (const distanceM of failingDistances) {
      const prs = detectCardioPRs({
        sportSubtype: 'run',
        durationMin: 30,
        distanceM,
      });
      expect(prs, `dist=${distanceM}`).toEqual([]);
    }

    // Cycling 10km must NOT emit running 10K PR
    expect(
      detectCardioPRs({ sportSubtype: 'cycle', durationMin: 20, distanceM: 10000 })
    ).toEqual([]);
    // trail_run IS eligible
    expect(
      detectCardioPRs({ sportSubtype: 'trail_run', durationMin: 25, distanceM: 5000 }).map(
        (p) => p.recordType
      )
    ).toEqual(['cardio_5k']);
  });

  it('extracts shortest 5k via O(n) sliding window checking both breakpoint directions and teleport guard', () => {
    // Slow 1km warmup (600s), fast 5km (1200s), cool down (600s) -> best 5k = 1200s
    const trackPoints = [
      { distanceM: 0, elapsedSec: 0 },
      { distanceM: 1000, elapsedSec: 600 },
      { distanceM: 6000, elapsedSec: 1800 },
      { distanceM: 7000, elapsedSec: 2400 },
    ];
    const prs = detectCardioPRs(
      { sportSubtype: 'run', durationMin: 40, distanceM: 7000, trackPoints },
      { cardio5kSec: 1205 }
    );
    expect(prs).toHaveLength(1);
    expect(prs[0]?.recordType).toBe('cardio_5k');
    expect(prs[0]?.value).toBeCloseTo(1200, 3);
    expect(prs[0]?.source).toBe('track_window');

    // Tolerance 0.01s: 1200.005 is NOT better than 1200
    expect(
      detectCardioPRs(
        { sportSubtype: 'run', durationMin: 40, distanceM: 7000, trackPoints },
        { cardio5kSec: 1200.005 }
      )
    ).toEqual([]);

    // Non-monotonic GPS jitter absorbed + teleport (>12 m/s) breaks segment
    const teleportTrack = [
      { distanceM: 0, elapsedSec: 0 },
      { distanceM: 2500, elapsedSec: 600 },
      { distanceM: 2490, elapsedSec: 605 }, // tiny backward GPS jitter
      { distanceM: 10000, elapsedSec: 610 }, // teleport jump -> segment break!
      { distanceM: 11000, elapsedSec: 910 },
    ];
    expect(
      detectCardioPRs({
        sportSubtype: 'run',
        durationMin: 16,
        distanceM: 11000,
        trackPoints: teleportTrack,
      })
    ).toEqual([]);
  });

  it('falls back to contiguous splits and ignores non-contiguous km gaps', () => {
    const splits = [
      { km: 1, distanceM: 1000, durationSec: 360, paceSecPerKm: 360 },
      { km: 2, distanceM: 1000, durationSec: 240, paceSecPerKm: 240 },
      { km: 3, distanceM: 1000, durationSec: 240, paceSecPerKm: 240 },
      { km: 4, distanceM: 1000, durationSec: 240, paceSecPerKm: 240 },
      { km: 5, distanceM: 1000, durationSec: 240, paceSecPerKm: 240 },
      { km: 6, distanceM: 1000, durationSec: 240, paceSecPerKm: 240 },
    ];
    const prs = detectCardioPRs({
      sportSubtype: 'run',
      durationMin: 26,
      distanceM: 6000,
      splits,
    });
    expect(prs).toHaveLength(1);
    expect(prs[0]?.value).toBeCloseTo(1200, 3);
    expect(prs[0]?.source).toBe('splits');

    // Gap at km=4 prevents bridging into a 5km segment
    const gapped = splits.filter((s) => s.km !== 4);
    expect(
      detectCardioPRs({
        sportSubtype: 'run',
        durationMin: 22,
        distanceM: 6000,
        splits: gapped,
      })
    ).toEqual([]);
  });

  it('checks cardio_ef raw HRR bounds, duration>=20m, and 0.001 tolerance', () => {
    // Raw HRR > 0.78 must NOT be clamped into eligibility
    expect(
      detectCardioPRs({
        sportSubtype: 'run',
        durationMin: 30,
        distanceM: 6000,
        avgHr: 150,
        hrr: 0.95,
      })
    ).toEqual([]);

    expect(
      detectCardioPRs({
        sportSubtype: 'run',
        durationMin: 19.99,
        distanceM: 4000,
        avgHr: 140,
        hrr: 0.65,
      })
    ).toEqual([]);

    const efPrs = detectCardioPRs(
      {
        sportSubtype: 'cycle',
        durationMin: 20,
        distanceM: 8000,
        avgHr: 140,
        hrr: 0.55,
      },
      { cardioEf: 2.856 }
    );
    expect(efPrs).toHaveLength(1);
    expect(efPrs[0]?.recordType).toBe('cardio_ef');
    expect(efPrs[0]?.value).toBeCloseTo(8000 / 20 / 140, 6);

    // Fails 0.001 tolerance
    expect(
      detectCardioPRs(
        {
          sportSubtype: 'cycle',
          durationMin: 20,
          distanceM: 8000,
          avgHr: 140,
          hrr: 0.78,
        },
        { cardioEf: 8000 / 20 / 140 - 0.0005 }
      )
    ).toEqual([]);
  });
});

describe('computeWeeklyMuscleVolume', () => {
  it('classifies all 5 M1-locked zoneStatus boundaries accurately', () => {
    const thresholds = { mev: 6, mavMin: 12, mavMax: 18, mrv: 22 };
    expect(classifyMuscleVolumeZone(5.99, thresholds)).toBe('below_mev');
    expect(classifyMuscleVolumeZone(6, thresholds)).toBe('building');
    expect(classifyMuscleVolumeZone(11.99, thresholds)).toBe('building');
    expect(classifyMuscleVolumeZone(12, thresholds)).toBe('optimal');
    expect(classifyMuscleVolumeZone(18, thresholds)).toBe('optimal');
    expect(classifyMuscleVolumeZone(18.01, thresholds)).toBe('high');
    expect(classifyMuscleVolumeZone(22, thresholds)).toBe('high');
    expect(classifyMuscleVolumeZone(22.01, thresholds)).toBe('excessive');
  });

  it('returns 18 muscles in MUSCLE_IDS order, round1(cardioImpact/20), max 3 contributors, and passes Zod', () => {
    const weekStartMs = Date.parse('2026-11-02T00:00:00Z');
    const weekEndMs = Date.parse('2026-11-09T00:00:00Z');

    const items = computeWeeklyMuscleVolume(
      [
        {
          sessionId: '11111111-1111-4111-8111-111111111111',
          title: 'Leg Day 1',
          sessionType: 'strength',
          startedAt: '2026-11-02T00:00:00Z', // inclusive start -> IN
          effectiveSetsByMuscle: { quads: 6 },
        },
        {
          sessionId: '22222222-2222-4222-8222-222222222222',
          title: 'Leg Day 2',
          sessionType: 'strength',
          startedAt: '2026-11-04T10:00:00Z',
          effectiveSetsByMuscle: { quads: 5 },
        },
        {
          sessionId: '33333333-3333-4333-8333-333333333333',
          title: 'Tempo Run',
          sessionType: 'cardio',
          startedAt: '2026-11-05T10:00:00Z',
          cardioImpactByMuscle: { quads: 46 }, // 46/20 = 2.3
        },
        {
          sessionId: '44444444-4444-4444-8444-444444444444',
          title: 'Easy Run',
          sessionType: 'cardio',
          startedAt: '2026-11-06T10:00:00Z',
          cardioImpactByMuscle: { quads: 15 }, // total cardioImpact=61 -> round1(61/20)=3.1
        },
        {
          sessionId: '55555555-5555-4555-8555-555555555555',
          title: 'Next Week Midnight',
          sessionType: 'strength',
          startedAt: '2026-11-09T00:00:00Z', // exclusive end -> OUT
          effectiveSetsByMuscle: { quads: 10 },
        },
      ],
      { weekStartMs, weekEndMs }
    );

    expect(items).toHaveLength(18);
    expect(items.map((i) => i.muscleId)).toEqual([...MUSCLE_IDS]);

    const quads = items.find((i) => i.muscleId === 'quads')!;
    expect(quads.strengthEffectiveSets).toBe(11);
    expect(quads.cardioImpact).toBe(61);
    expect(quads.cardioEquivSets).toBe(3.1); // round1(61 / 20)
    expect(quads.totalEquivSets).toBe(14.1);
    expect(quads.mev).toBe(MUSCLE_METADATA.quads.mev);
    expect(quads.formulaId).toBe(CARDIO_EQUIV_SETS_FORMULA_ID);
    expect(quads.topContributors).toHaveLength(3);
    expect(quads.topContributors[0]?.sessionId).toBe(
      '11111111-1111-4111-8111-111111111111'
    );

    const parsed = MuscleVolumeResponseSchema.safeParse({
      weekStart: '2026-11-02',
      weekEnd: '2026-11-08',
      items,
    });
    expect(parsed.success).toBe(true);
  });

  it('handles M3 iter-2 regressions: Infinity zone, 1e308 overflow, and all-zero contributor omission', () => {
    expect(classifyMuscleVolumeZone(Number.POSITIVE_INFINITY, MUSCLE_METADATA.quads)).toBe(
      'excessive'
    );
    expect(classifyMuscleVolumeZone(Number.NEGATIVE_INFINITY, MUSCLE_METADATA.quads)).toBe(
      'below_mev'
    );
    expect(classifyMuscleVolumeZone(Number.NaN, MUSCLE_METADATA.quads)).toBe('below_mev');

    const overflowItems = computeWeeklyMuscleVolume([
      {
        sessionId: '11111111-1111-4111-8111-111111111111',
        title: 'a',
        sessionType: 'strength',
        startedAt: '2026-11-04T10:00:00Z',
        effectiveSetsByMuscle: { quads: 1e308 },
      },
      {
        sessionId: '22222222-2222-4222-8222-222222222222',
        title: 'b',
        sessionType: 'strength',
        startedAt: '2026-11-05T10:00:00Z',
        effectiveSetsByMuscle: { quads: 1e308 },
      },
    ]);
    const overflowQuads = overflowItems.find((i) => i.muscleId === 'quads')!;
    expect(Number.isFinite(overflowQuads.totalEquivSets)).toBe(true);
    expect(overflowQuads.zoneStatus).toBe('excessive');
    expect(
      MuscleVolumeResponseSchema.safeParse({
        weekStart: '2026-11-02',
        weekEnd: '2026-11-08',
        items: overflowItems,
      }).success
    ).toBe(true);

    // Tiny rounded-to-zero contributor omitted while raw sum still accrues
    const tinyEvents = Array.from({ length: 100 }, (_, i) => ({
      sessionId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      title: 'tiny',
      sessionType: 'strength' as const,
      startedAt: '2026-11-04T10:00:00Z',
      effectiveSetsByMuscle: { quads: 0.004 },
    }));
    const tinyItems = computeWeeklyMuscleVolume([
      ...tinyEvents,
      {
        sessionId: '99999999-9999-4999-8999-999999999999',
        title: 'tiny-cardio',
        sessionType: 'cardio',
        startedAt: '2026-11-04T11:00:00Z',
        cardioImpactByMuscle: { hamstrings: 0.5 },
      },
    ]);
    const tinyQuads = tinyItems.find((i) => i.muscleId === 'quads')!;
    expect(tinyQuads.strengthEffectiveSets).toBe(0.4);
    expect(tinyQuads.topContributors).toEqual([]);
    const tinyHams = tinyItems.find((i) => i.muscleId === 'hamstrings')!;
    expect(tinyHams.topContributors).toEqual([]);
  });

  it('handles M3 iter-3 regressions: rejects invalid calendar dates and non-canonical TZ offsets, and guards recovery snapshot against NaN/Infinity', () => {
    const items = computeWeeklyMuscleVolume([
      {
        sessionId: '11111111-1111-4111-8111-111111111111',
        title: 'BadDate',
        sessionType: 'strength',
        startedAt: '2026-02-30T08:00:00Z',
        effectiveSetsByMuscle: { chest: 10 },
      },
      {
        sessionId: '22222222-2222-4222-8222-222222222222',
        title: 'CompactOffset',
        sessionType: 'strength',
        startedAt: '2026-06-01T12:00:00+0800',
        effectiveSetsByMuscle: { chest: 8 },
      },
      {
        sessionId: '33333333-3333-4333-8333-333333333333',
        title: 'HourOnlyOffset',
        sessionType: 'strength',
        startedAt: '2026-06-01T12:00:00+08',
        effectiveSetsByMuscle: { chest: 6 },
      },
      {
        sessionId: '44444444-4444-4444-8444-444444444444',
        title: 'TzLess',
        sessionType: 'strength',
        startedAt: '2026-06-01T12:00:00',
        effectiveSetsByMuscle: { chest: 4 },
      },
      {
        sessionId: '55555555-5555-4555-8555-555555555555',
        title: 'LowerZ',
        sessionType: 'strength',
        startedAt: '2026-06-01T12:00:00z',
        effectiveSetsByMuscle: { chest: 2 },
      },
      {
        sessionId: '66666666-6666-4666-8666-666666666666',
        title: 'ValidColonOffset',
        sessionType: 'strength',
        startedAt: '2026-06-01T12:00:00+08:00',
        effectiveSetsByMuscle: { chest: 5 },
      },
    ]);
    const chest = items.find((i) => i.muscleId === 'chest')!;
    expect(chest.strengthEffectiveSets).toBe(5);
    expect(chest.topContributors).toHaveLength(1);
    expect(chest.topContributors[0]?.sessionId).toBe('66666666-6666-4666-8666-666666666666');
    expect(
      MuscleVolumeResponseSchema.safeParse({
        weekStart: '2026-06-01',
        weekEnd: '2026-06-07',
        items,
      }).success
    ).toBe(true);

    const snap = computeMuscleRecoverySnapshot(
      [
        {
          id: 'bad',
          title: 'NonFinite',
          source: 'strength',
          endedAtMs: 1000,
          fatigueByMuscle: {
            quads: Number.POSITIVE_INFINITY,
            chest: Number.NaN,
            lats: Number.NEGATIVE_INFINITY,
          },
        },
        {
          id: 'huge-1',
          title: 'Huge1',
          source: 'strength',
          endedAtMs: 1000,
          fatigueByMuscle: { calves: 1e308 },
        },
        {
          id: 'huge-2',
          title: 'Huge2',
          source: 'strength',
          endedAtMs: 1000,
          fatigueByMuscle: { calves: 1e308 },
        },
      ],
      2000
    );
    expect(snap.quads.residualFatigue).toBe(0);
    expect(snap.quads.hoursToReady90).toBe(0);
    expect(snap.chest.recoveryPct).toBe(100);
    expect(snap.lats.residualFatigue).toBe(0);
    expect(Number.isFinite(snap.calves.residualFatigue)).toBe(true);
    expect(Number.isFinite(snap.calves.hoursToReady90)).toBe(true);
    for (const m of MUSCLE_IDS) {
      expect(MuscleRecoveryItemSchema.safeParse(snap[m]).success).toBe(true);
    }
  });

  it('handles M3 gen2 regression: validates startedAt unconditionally even when startedAtMs is supplied', () => {
    const overrideMs = Date.parse('2026-03-04T08:00:00Z');
    const window = {
      weekStartMs: Date.parse('2026-03-04T00:00:00Z'),
      weekEndMs: Date.parse('2026-03-11T00:00:00Z'),
    };
    const invalidEvents = [
      {
        sessionId: '11111111-1111-4111-8111-111111111111',
        title: 'BadCalendarWithMs',
        sessionType: 'strength' as const,
        startedAt: '2026-02-30T08:00:00Z',
        startedAtMs: overrideMs,
        effectiveSetsByMuscle: { chest: 10 },
      },
      {
        sessionId: '22222222-2222-4222-8222-222222222222',
        title: 'CompactOffsetWithMs',
        sessionType: 'strength' as const,
        startedAt: '2026-03-02T08:00:00+0800',
        startedAtMs: overrideMs,
        effectiveSetsByMuscle: { chest: 9 },
      },
      {
        sessionId: '33333333-3333-4333-8333-333333333333',
        title: 'GarbageWithMs',
        sessionType: 'strength' as const,
        startedAt: 'not-a-date',
        startedAtMs: overrideMs,
        effectiveSetsByMuscle: { chest: 8 },
      },
      {
        sessionId: '44444444-4444-4444-8444-444444444444',
        title: 'EmptyWithMs',
        sessionType: 'strength' as const,
        startedAt: '',
        startedAtMs: overrideMs,
        effectiveSetsByMuscle: { chest: 7 },
      },
      {
        sessionId: '55555555-5555-4555-8555-555555555555',
        title: 'LeadingSpaceWithMs',
        sessionType: 'strength' as const,
        startedAt: ' 2026-03-02T08:00:00Z',
        startedAtMs: overrideMs,
        effectiveSetsByMuscle: { chest: 6 },
      },
      {
        sessionId: '66666666-6666-4666-8666-666666666666',
        title: 'NbspWithMs',
        sessionType: 'strength' as const,
        startedAt: '\u00A02026-03-02T08:00:00Z',
        startedAtMs: overrideMs,
        effectiveSetsByMuscle: { chest: 5 },
      },
    ];
    const validNonFiniteMs = {
      sessionId: '77777777-7777-4777-8777-777777777777',
      title: 'ValidWithNonFiniteMs',
      sessionType: 'strength' as const,
      startedAt: '2026-03-05T08:00:00Z',
      startedAtMs: Number.NaN,
      effectiveSetsByMuscle: { chest: 4 },
    };
    const validOverride = {
      sessionId: '88888888-8888-4888-8888-888888888888',
      title: 'ValidWithOverrideMs',
      sessionType: 'strength' as const,
      startedAt: '2026-03-02T08:00:00Z',
      startedAtMs: overrideMs,
      effectiveSetsByMuscle: { chest: 3 },
    };

    const items = computeWeeklyMuscleVolume(
      [...invalidEvents, validNonFiniteMs, validOverride],
      window
    );
    const chest = items.find((i) => i.muscleId === 'chest')!;
    expect(chest.strengthEffectiveSets).toBe(3);
    expect(chest.topContributors).toHaveLength(1);
    expect(chest.topContributors[0]?.sessionId).toBe(validOverride.sessionId);
    expect(MuscleVolumeItemSchema.safeParse(chest).success).toBe(true);
    expect(
      MuscleVolumeResponseSchema.safeParse({
        weekStart: '2026-03-04',
        weekEnd: '2026-03-10',
        items,
      }).success
    ).toBe(true);

    // Pair each invalid fixture individually so none is hidden behind topContributors.slice(0, 3)
    for (const bad of invalidEvents) {
      const pairItems = computeWeeklyMuscleVolume([bad, validOverride], window);
      const pairChest = pairItems.find((i) => i.muscleId === 'chest')!;
      expect(pairChest.strengthEffectiveSets, bad.title).toBe(3);
      expect(pairChest.topContributors, bad.title).toHaveLength(1);
      expect(pairChest.topContributors[0]?.sessionId, bad.title).toBe(validOverride.sessionId);
      expect(MuscleVolumeItemSchema.safeParse(pairChest).success, `item zod ${bad.title}`).toBe(true);
      expect(
        MuscleVolumeResponseSchema.safeParse({
          weekStart: '2026-03-04',
          weekEnd: '2026-03-10',
          items: pairItems,
        }).success,
        `resp zod ${bad.title}`
      ).toBe(true);
    }
  });
});

describe('detectCardioPRs M3 iter-2 regressions', () => {
  it('blocks teleport jumps from leaking into whole_run totalDistanceM PRs', () => {
    expect(
      detectCardioPRs({
        sportSubtype: 'run',
        durationMin: 1201 / 60,
        trackPoints: [
          { distanceM: 0, elapsedSec: 0 },
          { distanceM: 4000, elapsedSec: 1200 },
          { distanceM: 5000, elapsedSec: 1201 }, // 1000 m/s teleport!
        ],
      })
    ).toEqual([]);

    expect(
      detectCardioPRs({
        sportSubtype: 'run',
        durationMin: 20,
        trackPoints: [
          { distanceM: 0, elapsedSec: 0 },
          { distanceM: 5000, elapsedSec: 0 }, // dt=0 jump!
          { distanceM: 5000, elapsedSec: 1200 },
        ],
      })
    ).toEqual([]);
  });

  it('keeps valid timestampMs points, falls back to splits when trackData.segments is empty, suppresses +Infinity priors, and avoids EF 0.001 IEEE-754 drift', () => {
    const t0 = Date.parse('2026-11-05T08:00:00Z');
    const partialTs = detectCardioPRs({
      sportSubtype: 'run',
      durationMin: 30,
      distanceM: 7000,
      trackPoints: [
        { distanceM: 0, timestampMs: t0 },
        { distanceM: 100 }, // single missing timestamp point must NOT drop valid siblings
        { distanceM: 5000, timestampMs: t0 + 1200_000 },
        { distanceM: 7000, timestampMs: t0 + 1800_000 },
      ],
    });
    expect(partialTs.some((p) => p.recordType === 'cardio_5k' && p.source === 'track_window')).toBe(
      true
    );

    const fast5kSplits = [
      { km: 1, distanceM: 1000, durationSec: 240, paceSecPerKm: 240 },
      { km: 2, distanceM: 1000, durationSec: 240, paceSecPerKm: 240 },
      { km: 3, distanceM: 1000, durationSec: 240, paceSecPerKm: 240 },
      { km: 4, distanceM: 1000, durationSec: 240, paceSecPerKm: 240 },
      { km: 5, distanceM: 1000, durationSec: 240, paceSecPerKm: 240 },
    ];
    const fallback = detectCardioPRs({
      sportSubtype: 'run',
      durationMin: 26,
      distanceM: 6000,
      trackPoints: [{ distanceM: Number.NaN, elapsedSec: Number.NaN }],
      splits: fast5kSplits,
    });
    expect(fallback.some((p) => p.recordType === 'cardio_5k' && p.source === 'splits')).toBe(true);

    // +Infinity prior must suppress PR firing
    expect(
      detectCardioPRs(
        { sportSubtype: 'run', durationMin: 25, distanceM: 5000, avgHr: 140, hrr: 0.65 },
        { cardio5kSec: Number.POSITIVE_INFINITY, cardioEf: Number.POSITIVE_INFINITY }
      )
    ).toEqual([]);

    // Non-finite NaN / -Infinity / negative priors treated consistently as no prior
    const nonFinite = detectCardioPRs(
      { sportSubtype: 'run', durationMin: 25, distanceM: 5000, avgHr: 140, hrr: 0.65 },
      { cardio5kSec: Number.NaN, cardioEf: Number.NEGATIVE_INFINITY }
    );
    expect(nonFinite).toHaveLength(2);
    nonFinite.forEach((p) => expect(p.previousValue).toBeNull());

    // Exact 0.001 EF delta (1.001 -> 1.002) must NOT trigger due to IEEE-754 drift
    expect(
      detectCardioPRs(
        { sportSubtype: 'cycle', durationMin: 25, efficiencyFactor: 1.002, hrr: 0.65 },
        { cardioEf: 1.001 }
      )
    ).toEqual([]);
    expect(
      detectCardioPRs(
        { sportSubtype: 'cycle', durationMin: 25, efficiencyFactor: 1.0021, hrr: 0.65 },
        { cardioEf: 1.001 }
      )
    ).toHaveLength(1);
  });
});
