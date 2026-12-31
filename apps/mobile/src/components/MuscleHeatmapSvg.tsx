import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { G, Path } from 'react-native-svg';
import { MUSCLE_METADATA, type MuscleRecoveryItem } from '@forgestride/science-engine';
import type { HeatmapView, MuscleId } from '@forgestride/shared-types';
import {
  BACK_MUSCLE_PATHS,
  BODY_SILHOUETTE_PATH,
  FRONT_MUSCLE_PATHS,
} from '@/components/musclePaths';
import { HEATMAP_VIEW_OPTIONS } from '@/features/insights/view-models';
import { defaultHapticsAdapter } from '@/services/haptics';
import { useTheme } from '@/theme/ThemeProvider';
import {
  MIN_TOUCH_TARGET_PT,
  getHeatmapBandColor,
  tabularNumsStyle,
} from '@/theme/tokens';

// Explicit literal inventory of all 18 canonical MUSCLE_IDS in front/back anatomical order.
const FRONT_MUSCLE_IDS: ReadonlyArray<MuscleId> = [
  'front_delts',
  'side_delts',
  'chest',
  'biceps',
  'forearms',
  'abs',
  'obliques',
  'quads',
  'adductors',
  'tibialis',
];

const BACK_MUSCLE_IDS: ReadonlyArray<MuscleId> = [
  'traps',
  'rear_delts',
  'side_delts',
  'mid_back',
  'lats',
  'triceps',
  'forearms',
  'glutes',
  'hamstrings',
  'calves',
];

const ALL_18_MUSCLE_IDS: ReadonlyArray<MuscleId> = [
  'chest',
  'lats',
  'mid_back',
  'quads',
  'hamstrings',
  'glutes',
  'front_delts',
  'side_delts',
  'rear_delts',
  'traps',
  'abs',
  'obliques',
  'adductors',
  'biceps',
  'triceps',
  'forearms',
  'calves',
  'tibialis',
];

export interface MuscleHeatmapSvgProps {
  recoveryByMuscle: Partial<Record<MuscleId, MuscleRecoveryItem>>;
  view: HeatmapView;
  onChangeView?: (view: HeatmapView) => void;
  selectedMuscleId?: MuscleId | null;
  onSelectMuscle?: (muscleId: MuscleId) => void;
  compact?: boolean;
  showChips?: boolean;
  showViewSwitcher?: boolean;
}

export function MuscleHeatmapSvg({
  recoveryByMuscle,
  view,
  onChangeView,
  selectedMuscleId = null,
  onSelectMuscle,
  compact = false,
  showChips = !compact,
  showViewSwitcher = true,
}: MuscleHeatmapSvgProps) {
  const { tokens } = useTheme();
  const svgW = compact ? 132 : 156;
  const svgH = compact ? 240 : 284;
  const silhouetteFill = tokens.mode === 'dark' ? '#1C2029' : '#E5E5DF';
  const silhouetteStroke = tokens.mode === 'dark' ? 'rgba(255,255,255,0.16)' : 'rgba(17,24,39,0.18)';

  const handleSelect = (muscleId: MuscleId) => {
    void defaultHapticsAdapter.selection();
    onSelectMuscle?.(muscleId);
  };

  const handleViewChange = (nextView: HeatmapView) => {
    void defaultHapticsAdapter.selection();
    onChangeView?.(nextView);
  };

  const renderBodySvg = (
    label: string,
    muscleIds: ReadonlyArray<MuscleId>,
    pathMap: Readonly<Partial<Record<MuscleId, ReadonlyArray<string>>>>
  ) => (
    <View style={styles.bodyCol}>
      <Svg width={svgW} height={svgH} viewBox="0 0 220 400" accessibilityLabel={`人体热力图 ${label}`}>
        <Path
          d={BODY_SILHOUETTE_PATH}
          fill={silhouetteFill}
          stroke={silhouetteStroke}
          strokeWidth={2}
        />
        {muscleIds.map((muscleId) => {
          const paths = pathMap[muscleId];
          if (!paths) return null;
          const item = recoveryByMuscle[muscleId];
          const fill = item ? getHeatmapBandColor(item.band, tokens.mode) : silhouetteFill;
          const isSelected = selectedMuscleId === muscleId;
          const stroke = isSelected
            ? tokens.textPrimary
            : tokens.mode === 'dark'
              ? 'rgba(10,11,14,0.55)'
              : 'rgba(255,255,255,0.75)';
          return (
            <G key={`${label}-${muscleId}`}>
              {paths.map((d, idx) => (
                <Path
                  key={`${muscleId}-${idx}`}
                  d={d}
                  fill={fill}
                  fillOpacity={item ? (isSelected ? 0.96 : 0.8) : 0.45}
                  stroke={stroke}
                  strokeWidth={isSelected ? 2.6 : 1.1}
                  onPress={onSelectMuscle ? () => handleSelect(muscleId) : undefined}
                />
              ))}
            </G>
          );
        })}
      </Svg>
      <Text style={[styles.bodyCaption, { color: tokens.textMuted }]}>{label}</Text>
    </View>
  );

  return (
    <View style={styles.wrapper}>
      {showViewSwitcher && onChangeView ? (
        <View style={[styles.switcher, { backgroundColor: tokens.bgElevated }]}>
          {HEATMAP_VIEW_OPTIONS.map((opt) => {
            const active = view === opt.id;
            return (
              <Pressable
                key={opt.id}
                onPress={() => handleViewChange(opt.id)}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                style={[
                  styles.switchPill,
                  active && { backgroundColor: tokens.bgSurface, borderColor: tokens.brandAccent, borderWidth: 1 },
                ]}
              >
                <Text
                  style={[
                    styles.switchLabel,
                    { color: active ? tokens.brandAccent : tokens.textSecondary },
                  ]}
                  numberOfLines={1}
                >
                  {opt.labelZh}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      <View style={styles.svgRow}>
        {renderBodySvg('正面', FRONT_MUSCLE_IDS, FRONT_MUSCLE_PATHS)}
        {renderBodySvg('背面', BACK_MUSCLE_IDS, BACK_MUSCLE_PATHS)}
      </View>

      <View style={styles.legendRow}>
        {(
          [
            { id: 'ready', label: '≥90% 就绪' },
            { id: 'good', label: '70–89% 良好' },
            { id: 'fatigued', label: '40–69% 疲劳' },
            { id: 'depleted', label: '<40% 高疲劳' },
          ] as const
        ).map((band) => (
          <View key={band.id} style={styles.legendItem}>
            <View
              style={[
                styles.legendDot,
                { backgroundColor: getHeatmapBandColor(band.id, tokens.mode) },
              ]}
            />
            <Text style={[styles.legendText, tabularNumsStyle, { color: tokens.textSecondary }]}>
              {band.label}
            </Text>
          </View>
        ))}
      </View>

      {showChips && onSelectMuscle ? (
        <View style={styles.chipGrid}>
          {ALL_18_MUSCLE_IDS.map((muscleId) => {
            const item = recoveryByMuscle[muscleId];
            const meta = MUSCLE_METADATA[muscleId];
            const bandColor = item
              ? getHeatmapBandColor(item.band, tokens.mode)
              : tokens.textMuted;
            const active = selectedMuscleId === muscleId;
            return (
              <Pressable
                key={muscleId}
                onPress={() => handleSelect(muscleId)}
                accessibilityRole="button"
                accessibilityLabel={`${meta.nameZh} ${item ? Math.round(item.recoveryPct) : 0}%`}
                style={[
                  styles.muscleChip,
                  {
                    backgroundColor: active ? tokens.bgElevated : tokens.bgSurface,
                    borderColor: active ? bandColor : tokens.borderSubtle,
                  },
                ]}
              >
                <Text style={[styles.chipName, { color: tokens.textPrimary }]} numberOfLines={1}>
                  {meta.nameZh}
                </Text>
                <Text style={[styles.chipPct, tabularNumsStyle, { color: bandColor }]}>
                  {item ? `${Math.round(item.recoveryPct)}%` : '—'}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: 12 },
  switcher: {
    flexDirection: 'row',
    borderRadius: 12,
    padding: 4,
    gap: 4,
  },
  switchPill: {
    flex: 1,
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  switchLabel: { fontSize: 12, fontWeight: '700' },
  svgRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    paddingVertical: 4,
  },
  bodyCol: { alignItems: 'center', gap: 4 },
  bodyCaption: { fontSize: 11, fontWeight: '600', letterSpacing: 0.6 },
  legendRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: 6,
  },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  legendDot: { width: 8, height: 8, borderRadius: 4 },
  legendText: { fontSize: 11, fontWeight: '600' },
  chipGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  muscleChip: {
    minHeight: MIN_TOUCH_TARGET_PT,
    minWidth: 96,
    flexGrow: 1,
    flexBasis: '30%',
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  chipName: { fontSize: 12, fontWeight: '600', flexShrink: 1 },
  chipPct: { fontSize: 12, fontWeight: '800' },
});
