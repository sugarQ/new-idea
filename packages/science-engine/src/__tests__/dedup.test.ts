import { describe, expect, it } from 'vitest';
import { parseStrictIsoTimestampMs } from '../parsers/cardio-parser-utils';
import {
  buildExactDedupKey,
  type CardioDedupCandidate,
  compareFuzzyCardioDuplicate,
  evaluateCardioDedup,
  isExactCardioDuplicate,
  isFuzzyCardioDuplicate,
  selectCardioDedupWinner,
} from '../index';

function makeCandidate(overrides: Partial<CardioDedupCandidate> = {}): CardioDedupCandidate {
  return {
    id: 'c1',
    sessionType: 'cardio',
    source: 'healthkit',
    externalId: null,
    sportSubtype: 'run',
    startedAt: '2026-11-05T08:00:00Z',
    durationSec: 1800,
    ...overrides,
  };
}

describe('cardio exact dedup key', () => {
  it('builds collision-free exact keys and ignores empty/whitespace/null', () => {
    expect(buildExactDedupKey('fit_file', null)).toBeNull();
    expect(buildExactDedupKey('fit_file', undefined)).toBeNull();
    expect(buildExactDedupKey('fit_file', '')).toBeNull();
    expect(buildExactDedupKey('fit_file', '   ')).toBeNull();
    expect(buildExactDedupKey('fit_file', '  sha256:abc  ')).toBe('fit_file:sha256:abc');

    expect(
      isExactCardioDuplicate(
        { source: 'fit_file', externalId: 'abc' },
        { source: 'fit_file', externalId: ' abc ' }
      )
    ).toBe(true);
    expect(
      isExactCardioDuplicate(
        { source: 'fit_file', externalId: 'abc' },
        { source: 'gpx_file', externalId: 'abc' }
      )
    ).toBe(false);
    expect(
      isExactCardioDuplicate(
        { source: 'fit_file', externalId: null },
        { source: 'fit_file', externalId: null }
      )
    ).toBe(false);
  });
});

describe('fuzzy cardio dedup comparator', () => {
  it('enforces ±300s start window and ±5% duration ratio with zero-duration guard', () => {
    const base = makeCandidate({ id: 'a' });

    // Exact boundary matches: 300s and 5% (1800 vs 1710)
    expect(
      isFuzzyCardioDuplicate(
        base,
        makeCandidate({
          id: 'b',
          source: 'fit_file',
          startedAt: '2026-11-05T08:05:00Z',
          durationSec: 1710,
        })
      )
    ).toBe(true);

    // 301s fails
    expect(
      compareFuzzyCardioDuplicate(
        base,
        makeCandidate({
          id: 'b',
          source: 'fit_file',
          startedAt: '2026-11-05T08:05:01Z',
          durationSec: 1800,
        })
      ).reason
    ).toBe('start_diff_exceeded');

    // >5% fails
    expect(
      compareFuzzyCardioDuplicate(
        base,
        makeCandidate({ id: 'b', source: 'fit_file', durationSec: 1709 })
      ).reason
    ).toBe('duration_diff_exceeded');

    // Zero duration guarded safely (no NaN / Infinity)
    const zero = compareFuzzyCardioDuplicate(
      makeCandidate({ durationSec: 0 }),
      makeCandidate({ id: 'b', source: 'fit_file', durationSec: 0 })
    );
    expect(zero.isMatch).toBe(false);
    expect(zero.durationDiffRatio).toBe(0);
    expect(zero.reason).toBe('zero_duration');

    // Different sport subtype fails
    expect(
      compareFuzzyCardioDuplicate(
        base,
        makeCandidate({ id: 'b', source: 'fit_file', sportSubtype: 'cycle' })
      ).reason
    ).toBe('sport_mismatch');

    // Non-cardio fails
    expect(
      compareFuzzyCardioDuplicate(
        makeCandidate({ sessionType: 'strength' }),
        makeCandidate({ id: 'b', source: 'fit_file' })
      ).reason
    ).toBe('not_cardio');

    // Same source allowed by default, rejected when requireDifferentSource=true
    const sameSrc = makeCandidate({ id: 'b', source: 'healthkit' });
    expect(isFuzzyCardioDuplicate(base, sameSrc)).toBe(true);
    expect(
      compareFuzzyCardioDuplicate(base, sameSrc, { requireDifferentSource: true }).reason
    ).toBe('same_source');
  });
});

describe('selectCardioDedupWinner precedence and tie-break matrix', () => {
  it('follows fit_file / healthkit(w/ HR) > gpx_file > healthkit(no HR) > manual', () => {
    const manual = makeCandidate({ id: 'manual', source: 'manual' });
    const hkNoHr = makeCandidate({ id: 'hk-no-hr', source: 'healthkit' });
    const gpx = makeCandidate({ id: 'gpx', source: 'gpx_file' });
    const hkHr = makeCandidate({ id: 'hk-hr', source: 'healthkit', avgHr: 155 });
    const fitNoHr = makeCandidate({ id: 'fit-no-hr', source: 'fit_file' });

    expect(selectCardioDedupWinner(manual, hkNoHr).winner.id).toBe('hk-no-hr');
    expect(selectCardioDedupWinner(hkNoHr, gpx).winner.id).toBe('gpx');
    expect(selectCardioDedupWinner(gpx, hkHr).winner.id).toBe('hk-hr');
    expect(selectCardioDedupWinner(gpx, fitNoHr).winner.id).toBe('fit-no-hr');
  });

  it('applies tie-breaks: hasPolyline -> hrSampleCount -> HR present -> fit_file > healthkit -> keep_first', () => {
    // 1. hasPolyline
    const poly = selectCardioDedupWinner(
      makeCandidate({ id: 'fit-a', source: 'fit_file', hrSampleCount: 500 }),
      makeCandidate({
        id: 'hk-poly',
        source: 'healthkit',
        avgHr: 155,
        routePolyline: '_p~iF~ps|U',
      })
    );
    expect(poly.winner.id).toBe('hk-poly');
    expect(poly.reason).toBe('tie_break:has_polyline');

    // 2. hrSampleCount
    const samples = selectCardioDedupWinner(
      makeCandidate({ id: 'fit-10', source: 'fit_file', hrSampleCount: 10 }),
      makeCandidate({ id: 'hk-200', source: 'healthkit', hrSampleCount: 200 })
    );
    expect(samples.winner.id).toBe('hk-200');
    expect(samples.reason).toBe('tie_break:hr_sample_count');

    // 3. HR present (fit w/o HR vs healthkit w/ HR tie at rank 3)
    const hrPres = selectCardioDedupWinner(
      makeCandidate({ id: 'fit-no-hr', source: 'fit_file' }),
      makeCandidate({ id: 'hk-hr', source: 'healthkit', avgHr: 150 })
    );
    expect(hrPres.winner.id).toBe('hk-hr');
    expect(hrPres.reason).toBe('tie_break:hr_present');

    // 4. fit_file > healthkit
    const fitOverHk = selectCardioDedupWinner(
      makeCandidate({ id: 'hk', source: 'healthkit', avgHr: 150, hasPolyline: true }),
      makeCandidate({ id: 'fit', source: 'fit_file', avgHr: 150, hasPolyline: true })
    );
    expect(fitOverHk.winner.id).toBe('fit');
    expect(fitOverHk.reason).toBe('tie_break:fit_file>healthkit');

    // 5. deterministic fallback keeps first
    const keepFirst = selectCardioDedupWinner(
      makeCandidate({ id: 'first', source: 'fit_file', avgHr: 150 }),
      makeCandidate({ id: 'second', source: 'fit_file', avgHr: 150 })
    );
    expect(keepFirst.winner.id).toBe('first');
    expect(keepFirst.loser.id).toBe('second');
    expect(keepFirst.reason).toBe('tie_break:keep_first');
  });

  it('evaluateCardioDedup classifies exact, fuzzy, and non-duplicates cleanly', () => {
    const existing = makeCandidate({ id: 'ex', source: 'fit_file', externalId: 'h1', avgHr: 150 });
    const exact = evaluateCardioDedup(
      makeCandidate({ id: 'cand', source: 'fit_file', externalId: 'h1' }),
      existing
    );
    expect(exact.matchType).toBe('exact');
    expect(exact.isDuplicate).toBe(true);
    expect(exact.winner?.id).toBe('ex');

    const fuzzy = evaluateCardioDedup(
      makeCandidate({ id: 'cand', source: 'manual', externalId: 'm1' }),
      existing
    );
    expect(fuzzy.matchType).toBe('fuzzy');
    expect(fuzzy.winner?.id).toBe('ex');
    expect(fuzzy.loser?.id).toBe('cand');

    const none = evaluateCardioDedup(
      makeCandidate({ id: 'cand', source: 'manual', startedAt: '2026-11-05T10:00:00Z' }),
      existing
    );
    expect(none.matchType).toBe('none');
    expect(none.isDuplicate).toBe(false);
    expect(none.winner).toBeNull();
  });

  it('handles M3 iter-2 regressions: decimal 5% duration boundary, avgHr=0 tie-break, and invalid ISO rollover', () => {
    // IEEE-754 exact 5% decimal pairs (0.1 vs 0.095) match cleanly; >5% (1000 vs 949.999) rejected
    expect(
      isFuzzyCardioDuplicate(
        makeCandidate({ durationSec: 0.1 }),
        makeCandidate({ id: 'b', source: 'fit_file', durationSec: 0.095 })
      )
    ).toBe(true);
    expect(
      compareFuzzyCardioDuplicate(
        makeCandidate({ durationSec: 1000 }),
        makeCandidate({ id: 'b', source: 'fit_file', durationSec: 949.999 })
      ).reason
    ).toBe('duration_diff_exceeded');

    // avgHr: 0 with hrSampleCount: 0 must NOT beat avgHr: 150
    const hrDecision = selectCardioDedupWinner(
      makeCandidate({ id: 'fit-zero', source: 'fit_file', hasHr: true, avgHr: 0, hrSampleCount: 0 }),
      makeCandidate({ id: 'hk-real', source: 'healthkit', hasHr: false, avgHr: 150, hrSampleCount: 0 })
    );
    expect(hrDecision.winner.id).toBe('hk-real');
    expect(hrDecision.reason).toBe('tie_break:hr_present');

    // Invalid calendar date 2026-02-30 must NOT silently roll over to 2026-03-02
    expect(
      compareFuzzyCardioDuplicate(
        makeCandidate({ startedAt: '2026-02-30T08:00:00Z' }),
        makeCandidate({ id: 'b', source: 'fit_file', startedAt: '2026-03-02T08:00:00Z' })
      ).reason
    ).toBe('invalid_timestamp');

    // M3 iter-3: TZ-less timestamp rejected when requireTimezone is true and by dedup comparator
    expect(parseStrictIsoTimestampMs('2026-01-01T08:00:00', { requireTimezone: true })).toBeNull();
    expect(parseStrictIsoTimestampMs('2026-01-01T08:00:00Z', { requireTimezone: true })).not.toBeNull();
    expect(
      parseStrictIsoTimestampMs('2026-01-01T08:00:00+0800', { requireTimezone: true })
    ).not.toBeNull();
    expect(
      compareFuzzyCardioDuplicate(
        makeCandidate({ startedAt: '2026-01-01T08:00:00' }),
        makeCandidate({ id: 'b', source: 'fit_file', startedAt: '2026-01-01T08:00:00Z' })
      ).reason
    ).toBe('invalid_timestamp');
  });
});
