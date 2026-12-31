import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Polygon, Text as SvgText } from 'react-native-svg';
import type { RadarResult } from '@forgestride/science-engine';
import type { RadarAxis } from '@forgestride/shared-types';
import {
  AXIS_LABELS_ZH,
  AXIS_QUICK_ACTION_CTAS,
  buildHexagonChartGeometry,
  resolveTierDisplay,
} from '@/features/insights/view-models';
import { useTheme } from '@/theme/ThemeProvider';
import { MIN_TOUCH_TARGET_PT, tabularNumsStyle } from '@/theme/tokens';

export interface HexagonRadarChartProps {
  radar: RadarResult;
  size?: number;
  compact?: boolean;
  onUnlockAxisPress?: (axis: RadarAxis, route: '/(tabs)/train' | '/cardio/manual') => void;
}

export function HexagonRadarChart({
  radar,
  size = 276,
  compact = false,
  onUnlockAxisPress,
}: HexagonRadarChartProps) {
  const { tokens } = useTheme();
  const radius = Math.round(size * 0.34);

  const geometry = useMemo(
    () => buildHexagonChartGeometry(radar.axisScores, radar.unlockedAxes, size, radius),
    [radar.axisScores, radar.unlockedAxes, size, radius]
  );

  const tierDisplay = resolveTierDisplay(radar);

  return (
    <View style={styles.container}>
      {!compact ? (
        <View style={styles.tierHeader}>
          <View style={styles.tierTitleCol}>
            <Text style={[styles.tierName, { color: tokens.brandAccent }]}>
              {tierDisplay.titleZh} · {tierDisplay.subtitleEn}
            </Text>
            <View
              style={[
                styles.tierBadge,
                {
                  backgroundColor: `${tierDisplay.isProvisional ? tokens.semanticCaution : tokens.brandAccent}22`,
                  borderColor: `${tierDisplay.isProvisional ? tokens.semanticCaution : tokens.brandAccent}44`,
                },
              ]}
            >
              <Text
                style={[
                  styles.tierBadgeText,
                  { color: tierDisplay.isProvisional ? tokens.semanticCaution : tokens.brandAccent },
                ]}
              >
                {tierDisplay.badgeText}
              </Text>
            </View>
          </View>
          <View style={styles.scoreCol}>
            <Text style={[styles.totalScore, tabularNumsStyle, { color: tokens.textPrimary }]}>
              {radar.totalScore !== null ? radar.totalScore.toFixed(1) : '—'}
            </Text>
            <Text style={[styles.balanceText, tabularNumsStyle, { color: tokens.textMuted }]}>
              平衡系数 ×{radar.balanceModifier.toFixed(2)}
            </Text>
          </View>
        </View>
      ) : null}

      <View style={styles.svgCenter}>
        <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          {geometry.gridPolygons.map((pts, idx) => (
            <Polygon
              key={idx}
              points={pts}
              fill="none"
              stroke={tokens.borderSubtle}
              strokeWidth={1}
            />
          ))}

          {geometry.axes.map((axis) => {
            const isCardio = axis.axis === 'aerobic_speed' || axis.axis === 'aerobic_endurance';
            const strokeColor = axis.unlocked
              ? isCardio
                ? tokens.semanticCardio
                : tokens.brandAccent
              : tokens.textMuted;
            return (
              <React.Fragment key={axis.axis}>
                <Line
                  x1={geometry.cx}
                  y1={geometry.cy}
                  x2={axis.outerX}
                  y2={axis.outerY}
                  stroke={strokeColor}
                  strokeWidth={axis.unlocked ? 1.3 : 1.2}
                  strokeOpacity={axis.unlocked ? 0.55 : 0.75}
                  strokeDasharray={axis.unlocked ? undefined : '4 4'}
                />
                {!compact ? (
                  <>
                    <SvgText
                      x={axis.labelX}
                      y={axis.labelY - 2}
                      fontSize={10}
                      fontWeight="700"
                      fill={axis.unlocked ? tokens.textPrimary : tokens.textMuted}
                      textAnchor="middle"
                    >
                      {AXIS_LABELS_ZH[axis.axis]}
                    </SvgText>
                    <SvgText
                      x={axis.labelX}
                      y={axis.labelY + 11}
                      fontSize={10}
                      fontWeight="700"
                      fill={
                        axis.unlocked
                          ? isCardio
                            ? tokens.semanticCardioText
                            : tokens.brandAccent
                          : tokens.textMuted
                      }
                      textAnchor="middle"
                    >
                      {axis.score !== null ? axis.score.toFixed(0) : '待解锁'}
                    </SvgText>
                  </>
                ) : null}
              </React.Fragment>
            );
          })}

          <Polygon
            points={geometry.valuePolygon}
            fill={tokens.brandAccent}
            fillOpacity={0.22}
            stroke={tokens.brandAccent}
            strokeWidth={2}
          />

          {geometry.axes.map((axis) => {
            if (!axis.unlocked) return null;
            const isCardio = axis.axis === 'aerobic_speed' || axis.axis === 'aerobic_endurance';
            return (
              <Circle
                key={`dot-${axis.axis}`}
                cx={axis.valueX}
                cy={axis.valueY}
                r={compact ? 3 : 4.5}
                fill={isCardio ? tokens.semanticCardio : tokens.brandAccent}
              />
            );
          })}
        </Svg>
      </View>

      {!compact && radar.missingAxes.length > 0 && onUnlockAxisPress ? (
        <View style={styles.missingList}>
          <Text style={[styles.missingHeading, { color: tokens.textSecondary }]}>
            待解锁维度（{radar.missingAxes.length}）
          </Text>
          {radar.missingAxes.map((axis) => {
            const cta = AXIS_QUICK_ACTION_CTAS[axis];
            return (
              <Pressable
                key={axis}
                onPress={() => onUnlockAxisPress(axis, cta.route)}
                style={[
                  styles.ctaRow,
                  { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle },
                ]}
              >
                <Text style={[styles.ctaAxis, { color: tokens.textPrimary }]}>
                  {AXIS_LABELS_ZH[axis]}
                </Text>
                <Text style={[styles.ctaAction, { color: tokens.brandAccent }]}>{cta.labelZh} →</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 12 },
  tierHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  tierTitleCol: { flex: 1, gap: 6 },
  tierName: { fontSize: 22, fontWeight: '800' },
  tierBadge: {
    alignSelf: 'flex-start',
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  tierBadgeText: { fontSize: 11, fontWeight: '700' },
  scoreCol: { alignItems: 'flex-end', gap: 2 },
  totalScore: { fontSize: 34, fontWeight: '800', lineHeight: 38 },
  balanceText: { fontSize: 11, fontWeight: '600' },
  svgCenter: { alignItems: 'center' },
  missingList: { gap: 8 },
  missingHeading: { fontSize: 12, fontWeight: '700' },
  ctaRow: {
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  ctaAxis: { fontSize: 13, fontWeight: '700' },
  ctaAction: { fontSize: 12, fontWeight: '700' },
});
