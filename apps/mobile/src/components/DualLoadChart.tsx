import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Line, Polyline, Rect, Text as SvgText } from 'react-native-svg';
import type { EwmaStepResult } from '@forgestride/science-engine';
import type { LoadSeriesPoint } from '@forgestride/shared-types';
import {
  buildStackedBarGeometry,
  formatAcwrStatusLabel,
} from '@/features/insights/view-models';
import type { LoadSeriesRange } from '@/services/insights-api';
import { useTheme } from '@/theme/ThemeProvider';
import { MIN_TOUCH_TARGET_PT, tabularNumsStyle } from '@/theme/tokens';

const RANGES: ReadonlyArray<{ id: LoadSeriesRange; label: string }> = [
  { id: '7d', label: '7天' },
  { id: '28d', label: '28天' },
  { id: '90d', label: '90天' },
];

export interface DualLoadChartProps {
  series: ReadonlyArray<LoadSeriesPoint>;
  range: LoadSeriesRange;
  onChangeRange: (range: LoadSeriesRange) => void;
  acwr?: EwmaStepResult | null;
  limitedByFreeTier?: boolean;
  onOpenTraceability?: () => void;
}

export function DualLoadChart({
  series,
  range,
  onChangeRange,
  acwr,
  limitedByFreeTier = false,
  onOpenTraceability,
}: DualLoadChartProps) {
  const { tokens } = useTheme();
  const chartW = 328;
  const chartH = 212;

  const geometry = useMemo(
    () => buildStackedBarGeometry(series, chartW, chartH),
    [series]
  );

  const latestPoint = series.length > 0 ? series[series.length - 1] : null;
  const effectiveAcwr: EwmaStepResult = acwr ?? {
    atl: latestPoint?.atl ?? 0,
    ctl: latestPoint?.ctl ?? 0,
    rawAcwr: latestPoint?.rawAcwr ?? 0,
    acwrDisplay: latestPoint?.acwrDisplay ?? null,
    status: latestPoint?.status ?? 'calibrating',
    daysSinceFirstWorkout: latestPoint?.daysSinceFirstWorkout ?? 0,
  };
  const acwrDisplay = formatAcwrStatusLabel(effectiveAcwr);

  const statusColor =
    acwrDisplay.tone === 'danger'
      ? tokens.semanticDanger
      : acwrDisplay.tone === 'caution'
        ? tokens.semanticCaution
        : acwrDisplay.tone === 'optimal'
          ? tokens.brandAccent
          : tokens.semanticCardioText;

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
      ]}
    >
      <View style={styles.headerRow}>
        <View style={styles.statusCol}>
          <View style={styles.statusTitleRow}>
            <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
            <Text style={[styles.statusLabel, { color: statusColor }]}>
              {acwrDisplay.labelZh}
            </Text>
          </View>
          <Text style={[styles.acwrVal, tabularNumsStyle, { color: tokens.textPrimary }]}>
            ACWR {acwrDisplay.valueText}
          </Text>
          <Text style={[styles.statusDetail, { color: tokens.textSecondary }]}>
            {acwrDisplay.detailZh}
          </Text>
        </View>
        {onOpenTraceability ? (
          <Pressable
            onPress={onOpenTraceability}
            style={[
              styles.infoBtn,
              { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle },
            ]}
          >
            <Text style={[styles.infoBtnText, { color: tokens.brandAccent }]}>i 依据</Text>
          </Pressable>
        ) : null}
      </View>

      <View style={[styles.rangeBar, { backgroundColor: tokens.bgElevated }]}>
        {RANGES.map((opt) => {
          const active = range === opt.id;
          return (
            <Pressable
              key={opt.id}
              onPress={() => onChangeRange(opt.id)}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              style={[
                styles.rangeBtn,
                active && { backgroundColor: tokens.bgSurface, borderColor: tokens.brandAccent, borderWidth: 1 },
              ]}
            >
              <Text
                style={[
                  styles.rangeLabel,
                  { color: active ? tokens.brandAccent : tokens.textSecondary },
                ]}
              >
                {opt.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {limitedByFreeTier ? (
        <View
          style={[
            styles.noticeBox,
            { backgroundColor: `${tokens.semanticCaution}14`, borderColor: `${tokens.semanticCaution}44` },
          ]}
        >
          <Text style={[styles.noticeText, { color: tokens.semanticCaution }]}>
            免费版仅展示近 7 天双轨负荷趋势，创始内测/Pro 解锁完整 90 天历史。
          </Text>
        </View>
      ) : null}

      <View style={styles.chartWrap}>
        <Svg width="100%" height={chartH} viewBox={`0 0 ${chartW} ${chartH}`}>
          {geometry.yTicks.map((tick) => (
            <React.Fragment key={tick.value}>
              <Line
                x1={geometry.plotLeft}
                y1={tick.y}
                x2={geometry.plotRight}
                y2={tick.y}
                stroke={tokens.borderSubtle}
                strokeWidth={1}
              />
              <SvgText
                x={geometry.plotLeft - 6}
                y={tick.y + 4}
                fontSize={10}
                fill={tokens.textMuted}
                textAnchor="end"
              >
                {tick.value}
              </SvgText>
            </React.Fragment>
          ))}

          {geometry.bars.map((bar) => (
            <React.Fragment key={bar.localDate}>
              {bar.strengthH > 0 ? (
                <Rect
                  x={bar.x}
                  y={bar.strengthY}
                  width={bar.width}
                  height={bar.strengthH}
                  rx={2}
                  fill={tokens.brandAccent}
                  fillOpacity={0.82}
                />
              ) : null}
              {bar.cardioH > 0 ? (
                <Rect
                  x={bar.x}
                  y={bar.cardioY}
                  width={bar.width}
                  height={bar.cardioH}
                  rx={2}
                  fill={tokens.semanticCardio}
                  fillOpacity={0.88}
                />
              ) : null}
            </React.Fragment>
          ))}

          {geometry.ctlPoints ? (
            <Polyline
              points={geometry.ctlPoints}
              fill="none"
              stroke={tokens.textSecondary}
              strokeWidth={2}
              strokeDasharray="4 3"
            />
          ) : null}
          {geometry.atlPoints ? (
            <Polyline
              points={geometry.atlPoints}
              fill="none"
              stroke={tokens.semanticCaution}
              strokeWidth={2.2}
            />
          ) : null}

          {geometry.xLabels.map((lbl) => (
            <SvgText
              key={`${lbl.label}-${lbl.x}`}
              x={lbl.x}
              y={chartH - 6}
              fontSize={10}
              fill={tokens.textMuted}
              textAnchor="middle"
            >
              {lbl.label}
            </SvgText>
          ))}
        </Svg>
      </View>

      <View style={styles.legendRow}>
        <View style={styles.legendItem}>
          <View style={[styles.swatch, { backgroundColor: tokens.brandAccent }]} />
          <Text style={[styles.legendText, { color: tokens.textSecondary }]}>力量 L_str</Text>
        </View>
        <View style={styles.legendItem}>
          <View style={[styles.swatch, { backgroundColor: tokens.semanticCardio }]} />
          <Text style={[styles.legendText, { color: tokens.textSecondary }]}>有氧 L_cardio</Text>
        </View>
        <View style={styles.legendItem}>
          <View style={[styles.lineSwatch, { backgroundColor: tokens.semanticCaution }]} />
          <Text style={[styles.legendText, { color: tokens.textSecondary }]}>ATL 7d</Text>
        </View>
        <View style={styles.legendItem}>
          <View style={[styles.lineSwatch, { backgroundColor: tokens.textSecondary }]} />
          <Text style={[styles.legendText, { color: tokens.textSecondary }]}>CTL 28d</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 18, borderWidth: 1, padding: 14, gap: 12 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 },
  statusCol: { flex: 1, gap: 3 },
  statusTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  statusDot: { width: 10, height: 10, borderRadius: 5 },
  statusLabel: { fontSize: 13, fontWeight: '800' },
  acwrVal: { fontSize: 28, fontWeight: '800' },
  statusDetail: { fontSize: 12, lineHeight: 17 },
  infoBtn: {
    minHeight: MIN_TOUCH_TARGET_PT,
    minWidth: MIN_TOUCH_TARGET_PT,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoBtnText: { fontSize: 12, fontWeight: '700' },
  rangeBar: { flexDirection: 'row', borderRadius: 12, padding: 4, gap: 4 },
  rangeBtn: {
    flex: 1,
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rangeLabel: { fontSize: 12, fontWeight: '700' },
  noticeBox: { borderRadius: 10, borderWidth: 1, padding: 10 },
  noticeText: { fontSize: 12, fontWeight: '600', lineHeight: 17 },
  chartWrap: { alignItems: 'center' },
  legendRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, justifyContent: 'center' },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  swatch: { width: 10, height: 10, borderRadius: 2 },
  lineSwatch: { width: 14, height: 3, borderRadius: 2 },
  legendText: { fontSize: 11, fontWeight: '600' },
});
