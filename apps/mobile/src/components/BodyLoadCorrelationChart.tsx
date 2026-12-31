import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Polyline, Rect, Text as SvgText } from 'react-native-svg';
import type { WeeklyCorrelationPoint } from '@/features/body-nutrition/math';
import { useTheme } from '@/theme/ThemeProvider';
import { MIN_TOUCH_TARGET_PT, tabularNumsStyle } from '@/theme/tokens';

type MetricOverlay = 'weight' | 'protein';

export interface BodyLoadCorrelationChartProps {
  points: ReadonlyArray<WeeklyCorrelationPoint>;
}

export function BodyLoadCorrelationChart({ points }: BodyLoadCorrelationChartProps) {
  const { tokens } = useTheme();
  const [overlay, setOverlay] = useState<MetricOverlay>('weight');

  const chartW = 328;
  const chartH = 200;
  const padL = 36;
  const padR = 38;
  const padT = 16;
  const padB = 26;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;

  const geometry = useMemo(() => {
    const safeLoads = points.map((p) =>
      typeof p.weeklyLoadAu === 'number' && Number.isFinite(p.weeklyLoadAu) && p.weeklyLoadAu > 0
        ? p.weeklyLoadAu
        : 0
    );
    const maxLoad = Math.max(100, ...safeLoads);
    const loadTop = Math.ceil(maxLoad / 50) * 50;

    const lineVals = points
      .map((p) => (overlay === 'weight' ? p.avgWeight7dMaKg : p.proteinAttainmentPct))
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

    let lineMin = 0;
    let lineMax = 100;
    if (overlay === 'weight' && lineVals.length > 0) {
      const lo = Math.min(...lineVals);
      const hi = Math.max(...lineVals);
      lineMin = Math.floor(lo - 1.5);
      lineMax = Math.ceil(hi + 1.5);
      if (lineMax <= lineMin) lineMax = lineMin + 2;
    }

    const slotW = points.length > 0 ? plotW / points.length : plotW;
    const barW = Math.max(3, Math.min(28, slotW * 0.56));
    const labelStep = Math.max(1, Math.ceil(points.length / 6));

    const bars = points.map((p, idx) => {
      const cx = padL + idx * slotW + slotW / 2;
      const loadVal = safeLoads[idx] ?? 0;
      const barH = (loadVal / loadTop) * plotH;
      const rawLineVal = overlay === 'weight' ? p.avgWeight7dMaKg : p.proteinAttainmentPct;
      const lineVal = typeof rawLineVal === 'number' && Number.isFinite(rawLineVal) ? rawLineVal : null;
      const lineY =
        lineVal !== null
          ? padT + plotH - ((lineVal - lineMin) / (lineMax - lineMin)) * plotH
          : null;
      return {
        key: p.weekStart,
        label: p.label,
        showLabel: idx % labelStep === 0 || idx === points.length - 1,
        cx,
        x: cx - barW / 2,
        w: barW,
        y: padT + plotH - barH,
        h: barH,
        lineVal,
        lineY,
      };
    });

    const lineCoords = bars
      .filter((b): b is typeof b & { lineY: number } => b.lineY !== null)
      .map((b) => `${b.cx.toFixed(1)},${b.lineY.toFixed(1)}`)
      .join(' ');

    return { loadTop, lineMin, lineMax, bars, lineCoords };
  }, [points, overlay, plotW, plotH]);

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
      ]}
    >
      <View style={styles.header}>
        <View style={styles.titleCol}>
          <Text style={[styles.title, { color: tokens.textPrimary }]}>
            身体指标 × 周混合负荷 (AU)
          </Text>
          <Text style={[styles.sub, { color: tokens.textSecondary }]}>
            柱状：周总负荷 AU · 折线：{overlay === 'weight' ? '7 日平均体重' : '蛋白质达标率 %'}
          </Text>
        </View>
      </View>

      <View style={[styles.toggleRow, { backgroundColor: tokens.bgElevated }]}>
        <Pressable
          onPress={() => setOverlay('weight')}
          style={[
            styles.toggleBtn,
            overlay === 'weight' && {
              backgroundColor: tokens.bgSurface,
              borderColor: tokens.brandAccent,
              borderWidth: 1,
            },
          ]}
        >
          <Text
            style={[
              styles.toggleText,
              { color: overlay === 'weight' ? tokens.brandAccent : tokens.textSecondary },
            ]}
          >
            7 日平均体重
          </Text>
        </Pressable>
        <Pressable
          onPress={() => setOverlay('protein')}
          style={[
            styles.toggleBtn,
            overlay === 'protein' && {
              backgroundColor: tokens.bgSurface,
              borderColor: tokens.semanticCardioText,
              borderWidth: 1,
            },
          ]}
        >
          <Text
            style={[
              styles.toggleText,
              { color: overlay === 'protein' ? tokens.semanticCardioText : tokens.textSecondary },
            ]}
          >
            蛋白质达标率
          </Text>
        </Pressable>
      </View>

      {points.length === 0 ? (
        <Text style={[styles.empty, { color: tokens.textMuted }]}>
          暂无足够周维度数据，记录体重/蛋白与训练后将自动绘制双轴关联图。
        </Text>
      ) : (
        <View style={styles.chartWrap}>
          <Svg width="100%" height={chartH} viewBox={`0 0 ${chartW} ${chartH}`}>
            {[0, 0.5, 1].map((frac) => {
              const y = padT + plotH * (1 - frac);
              const leftLabel = Math.round(geometry.loadTop * frac);
              const rightVal = geometry.lineMin + (geometry.lineMax - geometry.lineMin) * frac;
              const rightLabel =
                overlay === 'weight' ? `${rightVal.toFixed(1)}` : `${Math.round(rightVal)}%`;
              return (
                <React.Fragment key={frac}>
                  <Line
                    x1={padL}
                    y1={y}
                    x2={chartW - padR}
                    y2={y}
                    stroke={tokens.borderSubtle}
                    strokeWidth={1}
                  />
                  <SvgText x={padL - 6} y={y + 4} fontSize={9} fill={tokens.textMuted} textAnchor="end">
                    {leftLabel}
                  </SvgText>
                  <SvgText
                    x={chartW - padR + 6}
                    y={y + 4}
                    fontSize={9}
                    fill={overlay === 'weight' ? tokens.brandAccent : tokens.semanticCardioText}
                    textAnchor="start"
                  >
                    {rightLabel}
                  </SvgText>
                </React.Fragment>
              );
            })}

            {geometry.bars.map((b) => (
              <React.Fragment key={b.key}>
                {b.h > 0 ? (
                  <Rect
                    x={b.x}
                    y={b.y}
                    width={b.w}
                    height={b.h}
                    rx={3}
                    fill={tokens.semanticCardio}
                    fillOpacity={0.34}
                  />
                ) : null}
                {b.showLabel ? (
                  <SvgText
                    x={b.cx}
                    y={chartH - 7}
                    fontSize={9}
                    fill={tokens.textMuted}
                    textAnchor="middle"
                  >
                    {b.label}
                  </SvgText>
                ) : null}
              </React.Fragment>
            ))}

            {geometry.lineCoords ? (
              <Polyline
                points={geometry.lineCoords}
                fill="none"
                stroke={overlay === 'weight' ? tokens.brandAccent : tokens.semanticCardioText}
                strokeWidth={2.4}
              />
            ) : null}

            {geometry.bars.map((b) =>
              b.lineY !== null ? (
                <Circle
                  key={`dot-${b.key}`}
                  cx={b.cx}
                  cy={b.lineY}
                  r={3.5}
                  fill={overlay === 'weight' ? tokens.brandAccent : tokens.semanticCardioText}
                />
              ) : null
            )}
          </Svg>
        </View>
      )}

      {points.length > 0 ? (
        <View style={styles.summaryRow}>
          <Text style={[styles.summaryText, tabularNumsStyle, { color: tokens.textSecondary }]}>
            最近一周负荷：{points[points.length - 1]!.weeklyLoadAu.toFixed(1)} AU
          </Text>
          <Text style={[styles.summaryText, tabularNumsStyle, { color: tokens.textSecondary }]}>
            {overlay === 'weight'
              ? `均重：${points[points.length - 1]!.avgWeight7dMaKg?.toFixed(2) ?? '—'} kg`
              : `达标率：${points[points.length - 1]!.proteinAttainmentPct ?? '—'}%`}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 18, borderWidth: 1, padding: 14, gap: 12 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  titleCol: { gap: 3, flex: 1 },
  title: { fontSize: 16, fontWeight: '800' },
  sub: { fontSize: 12 },
  toggleRow: { flexDirection: 'row', borderRadius: 12, padding: 4, gap: 4 },
  toggleBtn: {
    flex: 1,
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toggleText: { fontSize: 12, fontWeight: '700' },
  empty: { fontSize: 12, lineHeight: 18, paddingVertical: 18, textAlign: 'center' },
  chartWrap: { alignItems: 'center' },
  summaryRow: { flexDirection: 'row', justifyContent: 'space-between' },
  summaryText: { fontSize: 11, fontWeight: '600' },
});
