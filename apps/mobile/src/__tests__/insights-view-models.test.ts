import { describe, expect, it } from 'vitest';
import { MUSCLE_IDS } from '@forgestride/shared-types';
import { computeHexagonRadar, getHeatmapBand } from '@forgestride/science-engine';
import {
  BACK_MUSCLE_PATHS,
  FRONT_MUSCLE_PATHS,
  getCoveredSvgMuscleIds,
} from '@/components/musclePaths';
import {
  ALL_LITERATURE_REFERENCES,
  NON_MEDICAL_DISCLAIMER_ZH,
  buildTraceabilityEntry,
} from '@/features/insights/traceability-catalog';
import {
  AXIS_QUICK_ACTION_CTAS,
  HEATMAP_VIEW_OPTIONS,
  buildExerciseTrendGeometry,
  buildGoldenM6DemoBundle,
  buildHexagonChartGeometry,
  buildMuscleDrawerModel,
  buildSameDayDoubleTip,
  buildStackedBarGeometry,
  buildVolumeBarLayout,
  formatAcwrStatusLabel,
  formatDurationMmSs,
  formatPrValue,
  sortInterferenceWarnings,
} from '@/features/insights/view-models';
import {
  clearBufferedTelemetryEvents,
  getBufferedTelemetryEvents,
  trackEvent,
} from '@/services/telemetry';

describe('insights view-models, SVG paths, traceability & telemetry', () => {
  it('covers all 18 MUSCLE_IDS in SVG paths with side_delts & forearms on both sides', () => {
    const covered = new Set(getCoveredSvgMuscleIds());
    for (const id of MUSCLE_IDS) {
      expect(covered.has(id), `missing SVG path for ${id}`).toBe(true);
    }
    expect(FRONT_MUSCLE_PATHS.side_delts?.length).toBeGreaterThan(0);
    expect(BACK_MUSCLE_PATHS.side_delts?.length).toBeGreaterThan(0);
    expect(FRONT_MUSCLE_PATHS.forearms?.length).toBeGreaterThan(0);
    expect(BACK_MUSCLE_PATHS.forearms?.length).toBeGreaterThan(0);
  });

  it('exposes all 3 heatmap views and ACWR <14d calibrating guard', () => {
    expect(HEATMAP_VIEW_OPTIONS.map((v) => v.id)).toEqual([
      'combined',
      'strength_only',
      'cardio_only',
    ]);
    const calibrating = formatAcwrStatusLabel({
      atl: 50,
      ctl: 30,
      rawAcwr: 1.67,
      acwrDisplay: null,
      status: 'calibrating',
      daysSinceFirstWorkout: 8,
    });
    expect(calibrating.isCalibrating).toBe(true);
    expect(calibrating.tone).toBe('calibrating');
    expect(calibrating.labelZh).toContain('8/14');
    expect(calibrating.valueText).toBe('—');
  });

  it('sorts INT_01..INT_05 warnings by severity and extracts INT_05 double tip', () => {
    const sorted = sortInterferenceWarnings([
      {
        ruleId: 'INT_05_SAME_DAY_DOUBLE',
        severity: 'info',
        titleZh: '同日双练提示',
        adviceZh: '间隔 6 小时以上',
        evidence: {},
      },
      {
        ruleId: 'INT_01_LEG_HI_RUN',
        severity: 'danger',
        titleZh: '下肢撞车',
        adviceZh: '降强度',
        evidence: {},
      },
      {
        ruleId: 'INT_04_CARDIO_CROWDING',
        severity: 'caution',
        titleZh: '有氧挤占',
        adviceZh: '观察',
        evidence: {},
      },
    ]);
    expect(sorted.map((w) => w.severity)).toEqual(['danger', 'caution', 'info']);
    const tip = buildSameDayDoubleTip(sorted);
    expect(tip?.spacingText).toContain('6 小时');
  });

  it('provides traceability catalog for all 6 literature refs and all 8 metric types', () => {
    const years = ALL_LITERATURE_REFERENCES.map((r) => r.year);
    expect(years).toEqual([1985, 1991, 1993, 2017, 2013, 2020]);
    expect(NON_MEDICAL_DISCLAIMER_ZH).toContain('不构成医疗诊断');
    const types = [
      'muscle_recovery',
      'acwr',
      'interference',
      'hexagon_tier',
      'e1rm',
      'aerobic_ef',
      'weekly_volume',
      'load_au',
    ] as const;
    for (const t of types) {
      const entry = buildTraceabilityEntry(t);
      expect(entry.formulaId.length).toBeGreaterThan(0);
      expect(entry.formulaText.length).toBeGreaterThan(0);
      expect(entry.references.length).toBeGreaterThan(0);
    }
  });

  it('provides Golden A demo bundle, PR formatting, and radar unlock CTAs', () => {
    const bundle = buildGoldenM6DemoBundle();
    expect(bundle.muscleVolume).toHaveLength(18);
    expect(bundle.loadSeries).toHaveLength(28);
    expect(formatPrValue({ recordType: 'e1rm', value: 120 })).toBe('120.0 kg');
    expect(formatPrValue({ recordType: 'cardio_5k', value: 1265 })).toBe('21:05');
    expect(formatPrValue({ recordType: 'cardio_ef', value: 1.286 })).toBe('1.286 m/bpm');

    const provisional = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: 75,
      upperPushE1rmKg: 90,
      bestVdot: 42,
    });
    expect(provisional.isProvisional).toBe(true);
    for (const axis of provisional.missingAxes) {
      expect(AXIS_QUICK_ACTION_CTAS[axis].labelZh.length).toBeGreaterThan(0);
    }
  });

  it('enforces closed analytics allowlist in telemetry emitter', () => {
    clearBufferedTelemetryEvents();
    const ok = trackEvent({
      eventName: 'poster_exported',
      occurredAt: new Date().toISOString(),
      properties: {
        poster_type: 'strength_session',
        skin: 'transparent_overlay',
        ratio: '3:4',
        watermark_enabled: false,
        text_color: 'lime',
        action: 'save',
      },
    });
    expect(ok.accepted).toBe(true);
    const bad = trackEvent({
      eventName: 'poster_exported',
      occurredAt: new Date().toISOString(),
      properties: {
        poster_type: 'strength_session',
        skin: 'cyber_dark',
        ratio: '3:4',
        watermark_enabled: true,
        // @ts-expect-error testing runtime strictness
        phone: '+8613800138000',
      },
    });
    expect(bad.accepted).toBe(false);
    expect(getBufferedTelemetryEvents()).toHaveLength(1);
    clearBufferedTelemetryEvents();
  });

  it('guards all view-model geometries, recovery bands, and formatters against NaN/Infinity/negatives and formats >=3600s as H:MM:SS', () => {
    const nanDays = formatAcwrStatusLabel({
      atl: 50,
      ctl: 30,
      rawAcwr: Number.NaN,
      acwrDisplay: null,
      status: 'danger',
      daysSinceFirstWorkout: Number.NaN,
    });
    expect(nanDays.isCalibrating).toBe(true);
    expect(nanDays.labelZh).toContain('0/14');
    expect(nanDays.valueText).toBe('—');

    const nanRatio = formatAcwrStatusLabel({
      atl: 50,
      ctl: 30,
      rawAcwr: Number.NaN,
      acwrDisplay: null,
      status: 'optimal',
      daysSinceFirstWorkout: 20,
    });
    expect(nanRatio.valueText).toBe('—');

    const bars = buildStackedBarGeometry(
      [
        {
          localDate: '2026-11-01',
          strengthLoadAu: -20,
          cardioLoadAu: Number.NaN,
          totalLoadAu: 0,
          atl: Number.POSITIVE_INFINITY,
          ctl: -5,
          rawAcwr: 0,
          acwrDisplay: null,
          status: 'calibrating',
          daysSinceFirstWorkout: 1,
          restingHr: null,
          hrvSdnnMs: null,
          activeWarnings: [],
        },
      ],
      320,
      200
    );
    expect(Number.isFinite(bars.maxValue)).toBe(true);
    expect(bars.bars[0]?.strengthH).toBe(0);
    expect(bars.bars[0]?.cardioH).toBe(0);
    expect(bars.atlPoints).not.toContain('NaN');
    expect(bars.ctlPoints).not.toContain('NaN');

    const hex = buildHexagonChartGeometry(
      { upper_push: Number.NaN, upper_pull: 80 },
      ['upper_push', 'upper_pull'],
      160,
      56
    );
    expect(hex.valuePolygon).not.toContain('NaN');
    expect(hex.axes.find((a) => a.axis === 'upper_push')?.unlocked).toBe(false);
    expect(hex.axes.find((a) => a.axis === 'upper_pull')?.score).toBe(80);

    const trend = buildExerciseTrendGeometry(
      [
        {
          sessionId: 's1',
          localDate: '2026-11-01',
          bestE1rmKg: Number.POSITIVE_INFINITY,
          maxWeightKg: Number.NaN,
          sessionVolumeKg: 1000,
          sets: [],
        },
        {
          sessionId: 's2',
          localDate: '2026-11-03',
          bestE1rmKg: 120,
          maxWeightKg: 100,
          sessionVolumeKg: 1200,
          sets: [],
        },
      ],
      'bestE1rmKg',
      320,
      190
    );
    expect(trend.dots).toHaveLength(1);
    expect(trend.polylinePoints).not.toContain('NaN');

    const vol = buildVolumeBarLayout({
      muscleId: 'quads',
      strengthEffectiveSets: Number.NaN,
      cardioEquivSets: -2,
      totalEquivSets: Number.POSITIVE_INFINITY,
      mev: 6,
      mavMin: 12,
      mavMax: 18,
      mrv: 24,
      zoneStatus: 'below_mev',
      formulaId: 'CARDIO_EQUIV_SETS_V1',
      topContributors: [],
    });
    expect(vol.strengthPct).toBe(0);
    expect(vol.cardioPct).toBe(0);
    expect(Number.isFinite(vol.scaleMax)).toBe(true);

    const drawerNan = buildMuscleDrawerModel('quads', {
      muscleId: 'quads',
      recoveryPct: Number.NaN,
      residualFatigue: 0,
      band: getHeatmapBand(0),
      hoursToReady90: Number.NaN,
      topContributors: [],
    });
    expect(drawerNan.recoveryPct).toBe(0);
    expect(drawerNan.readyText).not.toContain('NaN');

    const drawerEdge40 = buildMuscleDrawerModel('quads', {
      muscleId: 'quads',
      recoveryPct: 39.99,
      residualFatigue: 60,
      band: getHeatmapBand(39.99),
      hoursToReady90: 24,
      topContributors: [],
    });
    expect(drawerEdge40.recoveryPct).toBe(40);
    expect(drawerEdge40.band.id).toBe('fatigued');

    const drawerEdge90 = buildMuscleDrawerModel('quads', {
      muscleId: 'quads',
      recoveryPct: 89.99,
      residualFatigue: 10,
      band: getHeatmapBand(89.99),
      hoursToReady90: 1,
      topContributors: [],
    });
    expect(drawerEdge90.recoveryPct).toBe(90);
    expect(drawerEdge90.band.id).toBe('ready');

    expect(formatDurationMmSs(3600)).toBe('1:00:00');
    expect(formatDurationMmSs(5730)).toBe('1:35:30');
    expect(formatDurationMmSs(Number.NaN)).toBe('—');
    expect(formatPrValue({ recordType: 'e1rm', value: Number.NaN })).toBe('—');
    expect(formatPrValue({ recordType: 'cardio_half', value: 3600 })).toBe('1:00:00');
    expect(formatPrValue({ recordType: 'cardio_ef', value: Number.POSITIVE_INFINITY })).toBe('—');
  });
});
