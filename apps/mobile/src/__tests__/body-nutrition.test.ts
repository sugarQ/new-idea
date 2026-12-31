import { describe, expect, it } from 'vitest';
import {
  classifyProteinStatus,
  computeLeanMassKg,
  computeProteinTargetRange,
  computeWeight7dMovingAverage,
  correlateBodyWithWeeklyLoad,
  mergeBodyLogPatch,
} from '@/features/body-nutrition/math';

describe('body-nutrition math & PUT merge safety', () => {
  it('computes lean body mass matching Scenario 7 precision', () => {
    expect(computeLeanMassKg(74.8, 15.4)).toBe(63.28);
    expect(computeLeanMassKg(null, 15.4)).toBeNull();
    expect(computeLeanMassKg(75, 1)).toBeNull();
  });

  it('computes inclusive 7-calendar-day moving average handling gaps and nulls', () => {
    const out = computeWeight7dMovingAverage([
      { localDate: '2026-10-29', weightKg: 76.0 },
      { localDate: '2026-10-31', weightKg: 75.6 },
      { localDate: '2026-11-01', weightKg: null },
      { localDate: '2026-11-04', weightKg: 74.8 },
      { localDate: '2026-11-12', weightKg: 74.0 },
    ]);
    // Window for 2026-11-04 is [2026-10-29 .. 2026-11-04] => mean(76.0, 75.6, 74.8) = 75.47
    expect(out.find((x) => x.localDate === '2026-11-04')?.weight7dMaKg).toBe(75.47);
    // Exact 7-day pair [76.0, 74.8] avg = 75.4
    const pair = computeWeight7dMovingAverage([
      { localDate: '2026-10-29', weightKg: 76.0 },
      { localDate: '2026-11-04', weightKg: 74.8 },
    ]);
    expect(pair[1]?.weight7dMaKg).toBe(75.4);
    // Gap beyond 7 days resets window
    expect(out.find((x) => x.localDate === '2026-11-12')?.weight7dMaKg).toBe(74.0);
  });

  it('computes 1.6-2.0 g/kg protein range and matches server deriveProteinStatus 1:1', () => {
    const range = computeProteinTargetRange(75, 1.8);
    expect(range.minG).toBe(120);
    expect(range.recommendedG).toBe(135);
    expect(range.maxG).toBe(150);

    // 75 * 1.8 = 135; low < 121.5; high > 148.5
    expect(classifyProteinStatus(120, 75, 1.8)).toBe('low');
    expect(classifyProteinStatus(121.5, 75, 1.8)).toBe('target');
    expect(classifyProteinStatus(135, 75, 1.8)).toBe('target');
    expect(classifyProteinStatus(148.5, 75, 1.8)).toBe('target');
    expect(classifyProteinStatus(149, 75, 1.8)).toBe('high');
    expect(classifyProteinStatus(null, 75, 1.8)).toBeNull();
    expect(classifyProteinStatus(130, 0, 1.8)).toBeNull();
  });

  it('preserves omitted fields when merging body log patch for full-replacement PUT', () => {
    const merged = mergeBodyLogPatch(
      '2026-11-05',
      { weightKg: 75.2, bodyFatPct: 15.1, proteinGrams: 138, proteinStatus: 'target', source: 'manual' },
      { proteinGrams: 160 },
      1.8
    );
    expect(merged.weightKg).toBe(75.2);
    expect(merged.bodyFatPct).toBe(15.1);
    expect(merged.proteinGrams).toBe(160);
    expect(merged.proteinStatus).toBe('high');
  });

  it('correlates weekly body logs with summed hybrid load AU', () => {
    const points = correlateBodyWithWeeklyLoad(
      [
        { localDate: '2026-11-02', weightKg: 75.0, weight7dMaKg: 75.2, proteinGrams: 140, proteinStatus: 'target' },
        { localDate: '2026-11-04', weightKg: 74.8, weight7dMaKg: 75.0, proteinGrams: 100, proteinStatus: 'low' },
      ],
      [
        { localDate: '2026-11-02', totalLoadAu: 80 },
        { localDate: '2026-11-04', totalLoadAu: 95 },
      ],
      1.8
    );
    expect(points).toHaveLength(1);
    expect(points[0]?.weeklyLoadAu).toBe(175);
    expect(points[0]?.avgWeight7dMaKg).toBe(75.1);
    expect(points[0]?.proteinAttainmentPct).toBe(50);
  });

  it('handles explicit null clears and rejects non-finite/negative values in mergeBodyLogPatch & classifyProteinStatus', () => {
    expect(classifyProteinStatus(Number.NaN, 75, 1.8)).toBeNull();
    expect(classifyProteinStatus(140, Number.POSITIVE_INFINITY, 1.8)).toBeNull();
    expect(classifyProteinStatus(-5, 75, 1.8)).toBeNull();

    const base = {
      weightKg: 75,
      bodyFatPct: 15.2,
      proteinGrams: 140,
      proteinStatus: 'target' as const,
      source: 'manual' as const,
    };
    const clearedStatus = mergeBodyLogPatch('2026-11-05', base, { proteinStatus: null }, 1.8);
    expect(clearedStatus.proteinStatus).toBeUndefined();

    const clearedWeight = mergeBodyLogPatch('2026-11-05', base, { weightKg: null }, 1.8);
    expect(clearedWeight.weightKg).toBeUndefined();
    expect(clearedWeight.proteinStatus).toBeUndefined();

    const clearedProtein = mergeBodyLogPatch('2026-11-05', base, { proteinGrams: null }, 1.8);
    expect(clearedProtein.proteinGrams).toBeUndefined();
    expect(clearedProtein.proteinStatus).toBeUndefined();

    const badPatch = mergeBodyLogPatch(
      '2026-11-05',
      null,
      { weightKg: -5, bodyFatPct: Number.NaN, proteinGrams: -10 },
      1.8
    );
    expect(badPatch.weightKg).toBeUndefined();
    expect(badPatch.bodyFatPct).toBeUndefined();
    expect(badPatch.proteinGrams).toBeUndefined();
    expect(badPatch.proteinStatus).toBeUndefined();
  });

  it('rejects impossible calendar dates, deduplicates same-date entries (last write wins), and filters Infinity in correlation', () => {
    const ma = computeWeight7dMovingAverage([
      { localDate: '2026-02-30', weightKg: 120 },
      { localDate: '2026-03-02', weightKg: 70 },
      { localDate: '2026-03-02', weightKg: 80 },
    ]);
    expect(ma.find((x) => x.localDate === '2026-02-30')?.weight7dMaKg).toBeNull();
    const marRows = ma.filter((x) => x.localDate === '2026-03-02');
    expect(marRows).toHaveLength(1);
    expect(marRows[0]?.weightKg).toBe(80);
    expect(marRows[0]?.weight7dMaKg).toBe(80);

    const corr = correlateBodyWithWeeklyLoad(
      [
        { localDate: '2026-11-02', weightKg: 70, weight7dMaKg: Number.POSITIVE_INFINITY, proteinGrams: 130, proteinStatus: 'target' },
        { localDate: '2026-11-02', weightKg: 80, weight7dMaKg: 79.5, proteinGrams: 140, proteinStatus: 'target' },
      ],
      [
        { localDate: '2026-11-02', totalLoadAu: Number.POSITIVE_INFINITY },
        { localDate: '2026-11-03', totalLoadAu: 90 },
        { localDate: '2026-02-30', totalLoadAu: 999 },
      ],
      1.8
    );
    expect(corr).toHaveLength(1);
    expect(corr[0]?.weeklyLoadAu).toBe(90);
    expect(corr[0]?.avgWeight7dMaKg).toBe(79.5);
    expect(corr[0]?.logDays).toBe(1);
  });
});
