import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Polyline, Text as SvgText } from 'react-native-svg';
import type { ExerciseTrendPoint } from '@forgestride/shared-types';
import {
  buildExerciseTrendGeometry,
  type ExerciseTrendMetric,
} from '@/features/insights/view-models';
import type { ExerciseTrendRange } from '@/services/insights-api';
import { useTheme } from '@/theme/ThemeProvider';
import { MIN_TOUCH_TARGET_PT, tabularNumsStyle } from '@/theme/tokens';

const METRIC_OPTIONS: ReadonlyArray<{ id: ExerciseTrendMetric; label: string }> = [
  { id: 'bestE1rmKg', label: 'e1RM' },
  { id: 'maxWeightKg', label: '最大重量' },
  { id: 'sessionVolumeKg', label: '总容量' },
];

const RANGE_OPTIONS: ReadonlyArray<{ id: ExerciseTrendRange; label: string }> = [
  { id: '1M', label: '1M' },
  { id: '3M', label: '3M' },
  { id: '6M', label: '6M' },
  { id: '1Y', label: '1Y' },
  { id: 'ALL', label: 'ALL' },
];

const SET_TYPE_ZH: Readonly<Record<string, string>> = {
  warmup: '热身',
  working: '正式',
  dropset: '递减',
  failure: '力竭',
};

export interface ExerciseTrendChartProps {
  points: ReadonlyArray<ExerciseTrendPoint>;
  range: ExerciseTrendRange;
  onChangeRange: (range: ExerciseTrendRange) => void;
}

export function ExerciseTrendChart({
  points,
  range,
  onChangeRange,
}: ExerciseTrendChartProps) {
  const { tokens } = useTheme();
  const [metric, setMetric] = useState<ExerciseTrendMetric>('bestE1rmKg');

  const chartW = 328;
  const chartH = 190;

  const geometry = useMemo(
    () => buildExerciseTrendGeometry(points, metric, chartW, chartH),
    [points, metric]
  );

  return (
    <View style={styles.wrapper}>
      <View
        style={[
          styles.card,
          { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
        ]}
      >
        <View style={[styles.pillBar, { backgroundColor: tokens.bgElevated }]}>
          {METRIC_OPTIONS.map((opt) => {
            const active = metric === opt.id;
            return (
              <Pressable
                key={opt.id}
                onPress={() => setMetric(opt.id)}
                style={[
                  styles.pillBtn,
                  active && { backgroundColor: tokens.bgSurface, borderColor: tokens.brandAccent, borderWidth: 1 },
                ]}
              >
                <Text
                  style={[
                    styles.pillText,
                    { color: active ? tokens.brandAccent : tokens.textSecondary },
                  ]}
                >
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.rangeRow}>
          {RANGE_OPTIONS.map((opt) => {
            const active = range === opt.id;
            return (
              <Pressable
                key={opt.id}
                onPress={() => onChangeRange(opt.id)}
                style={[
                  styles.rangeChip,
                  {
                    backgroundColor: active ? tokens.brandAccent : tokens.bgElevated,
                    borderColor: active ? tokens.brandAccent : tokens.borderSubtle,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.rangeText,
                    { color: active ? tokens.brandAccentText : tokens.textSecondary },
                  ]}
                >
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {geometry.dots.length === 0 ? (
          <Text style={[styles.empty, { color: tokens.textMuted }]}>
            该时间范围内暂无有效训练点。
          </Text>
        ) : (
          <View style={styles.svgWrap}>
            <Svg width="100%" height={chartH} viewBox={`0 0 ${chartW} ${chartH}`}>
              {[0, 0.5, 1].map((frac) => {
                const y = 14 + (chartH - 38) * (1 - frac);
                const val = geometry.minVal + (geometry.maxVal - geometry.minVal) * frac;
                return (
                  <React.Fragment key={frac}>
                    <Line
                      x1={40}
                      y1={y}
                      x2={chartW - 14}
                      y2={y}
                      stroke={tokens.borderSubtle}
                      strokeWidth={1}
                    />
                    <SvgText x={34} y={y + 4} fontSize={9} fill={tokens.textMuted} textAnchor="end">
                      {val.toFixed(0)}
                    </SvgText>
                  </React.Fragment>
                );
              })}

              {geometry.polylinePoints ? (
                <Polyline
                  points={geometry.polylinePoints}
                  fill="none"
                  stroke={tokens.brandAccent}
                  strokeWidth={2.5}
                />
              ) : null}

              {geometry.dots.map((dot, idx) => (
                <Circle
                  key={`${dot.localDate}-${idx}`}
                  cx={dot.x}
                  cy={dot.y}
                  r={4}
                  fill={tokens.brandAccent}
                />
              ))}

              {geometry.dots.length > 0 ? (
                <>
                  <SvgText
                    x={geometry.dots[0]!.x}
                    y={chartH - 6}
                    fontSize={9}
                    fill={tokens.textMuted}
                    textAnchor={geometry.dots.length === 1 ? 'middle' : 'start'}
                  >
                    {geometry.dots[0]!.localDate.slice(5)}
                  </SvgText>
                  {geometry.dots.length > 1 ? (
                    <SvgText
                      x={geometry.dots[geometry.dots.length - 1]!.x}
                      y={chartH - 6}
                      fontSize={9}
                      fill={tokens.textMuted}
                      textAnchor="end"
                    >
                      {geometry.dots[geometry.dots.length - 1]!.localDate.slice(5)}
                    </SvgText>
                  ) : null}
                </>
              ) : null}
            </Svg>
          </View>
        )}
      </View>

      <View
        style={[
          styles.card,
          { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
        ]}
      >
        <Text style={[styles.tableTitle, { color: tokens.textPrimary }]}>逐次训练组明细</Text>
        {points.length === 0 ? (
          <Text style={[styles.empty, { color: tokens.textMuted }]}>暂无训练组记录。</Text>
        ) : (
          [...points].reverse().map((pt) => (
            <View
              key={pt.sessionId}
              style={[styles.sessionBlock, { borderBottomColor: tokens.borderSubtle }]}
            >
              <View style={styles.sessionHead}>
                <Text style={[styles.sessionDate, tabularNumsStyle, { color: tokens.textPrimary }]}>
                  {pt.localDate}
                </Text>
                <Text style={[styles.sessionRollup, tabularNumsStyle, { color: tokens.textSecondary }]}>
                  e1RM {pt.bestE1rmKg?.toFixed(1) ?? '—'} · 容量 {pt.sessionVolumeKg.toFixed(0)} kg
                </Text>
              </View>
              {pt.sets.map((s) => (
                <View key={s.id} style={styles.setRow}>
                  <Text style={[styles.setIdx, tabularNumsStyle, { color: tokens.textMuted }]}>
                    #{s.setIndex}
                  </Text>
                  <Text
                    style={[
                      styles.setTypeBadge,
                      {
                        color:
                          s.setType === 'warmup'
                            ? tokens.textMuted
                            : s.setType === 'failure'
                              ? tokens.semanticDanger
                              : tokens.brandAccent,
                      },
                    ]}
                  >
                    {SET_TYPE_ZH[s.setType] ?? s.setType}
                  </Text>
                  <Text style={[styles.setVals, tabularNumsStyle, { color: tokens.textPrimary }]}>
                    {s.weightInputKg} kg × {s.reps}
                    {s.rpe !== null ? ` @RPE ${s.rpe}` : ''}
                    {!s.isCompleted ? '（未完成）' : ''}
                  </Text>
                </View>
              ))}
            </View>
          ))
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: 12 },
  card: { borderRadius: 16, borderWidth: 1, padding: 14, gap: 10 },
  pillBar: { flexDirection: 'row', borderRadius: 12, padding: 4, gap: 4 },
  pillBtn: {
    flex: 1,
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillText: { fontSize: 12, fontWeight: '700' },
  rangeRow: { flexDirection: 'row', gap: 6 },
  rangeChip: {
    flex: 1,
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rangeText: { fontSize: 12, fontWeight: '700' },
  empty: { fontSize: 12, textAlign: 'center', paddingVertical: 18 },
  svgWrap: { alignItems: 'center' },
  tableTitle: { fontSize: 15, fontWeight: '800' },
  sessionBlock: { borderBottomWidth: 1, paddingBottom: 10, gap: 5 },
  sessionHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sessionDate: { fontSize: 13, fontWeight: '800' },
  sessionRollup: { fontSize: 11, fontWeight: '600' },
  setRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  setIdx: { width: 24, fontSize: 11 },
  setTypeBadge: { width: 34, fontSize: 11, fontWeight: '700' },
  setVals: { fontSize: 12, flex: 1 },
});
