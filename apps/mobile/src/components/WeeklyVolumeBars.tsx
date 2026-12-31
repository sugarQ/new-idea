import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { MUSCLE_METADATA } from '@forgestride/science-engine';
import type { MuscleId, MuscleVolumeItem } from '@forgestride/shared-types';
import { buildVolumeBarLayout } from '@/features/insights/view-models';
import { useTheme } from '@/theme/ThemeProvider';
import { MIN_TOUCH_TARGET_PT, tabularNumsStyle } from '@/theme/tokens';

export interface WeeklyVolumeBarsProps {
  items: ReadonlyArray<MuscleVolumeItem>;
  onSelectMuscle?: (muscleId: MuscleId) => void;
}

export function WeeklyVolumeBars({ items, onSelectMuscle }: WeeklyVolumeBarsProps) {
  const { tokens } = useTheme();

  const zoneColor = (zone: MuscleVolumeItem['zoneStatus']) => {
    switch (zone) {
      case 'optimal':
        return tokens.brandAccent;
      case 'high':
        return tokens.semanticCaution;
      case 'excessive':
        return tokens.semanticDanger;
      case 'building':
        return tokens.semanticCardioText;
      default:
        return tokens.textMuted;
    }
  };

  return (
    <View style={styles.list}>
      {items.map((item) => {
        const meta = MUSCLE_METADATA[item.muscleId];
        const layout = buildVolumeBarLayout(item);
        const pillColor = zoneColor(item.zoneStatus);

        const content = (
          <View
            style={[
              styles.rowCard,
              { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
            ]}
          >
            <View style={styles.topRow}>
              <Text style={[styles.name, { color: tokens.textPrimary }]}>{meta.nameZh}</Text>
              <View style={styles.rightMeta}>
                <Text style={[styles.nums, tabularNumsStyle, { color: tokens.textSecondary }]}>
                  {item.strengthEffectiveSets.toFixed(1)} 力量 + {item.cardioEquivSets.toFixed(1)} 有氧 ={' '}
                  {item.totalEquivSets.toFixed(1)} 组
                </Text>
                <View
                  style={[
                    styles.zonePill,
                    { backgroundColor: `${pillColor}22`, borderColor: `${pillColor}44` },
                  ]}
                >
                  <Text style={[styles.zoneText, { color: pillColor }]}>{layout.zoneLabelZh}</Text>
                </View>
              </View>
            </View>

            <View style={[styles.trackWrap, { backgroundColor: tokens.bgElevated }]}>
              <View
                style={[
                  styles.mavBand,
                  {
                    left: `${layout.mavMinPct}%`,
                    width: `${Math.max(2, layout.mavMaxPct - layout.mavMinPct)}%`,
                    backgroundColor: `${tokens.brandAccent}1A`,
                  },
                ]}
              />
              <View style={styles.barFlex}>
                <View
                  style={[
                    styles.strengthSeg,
                    { width: `${layout.strengthPct}%`, backgroundColor: tokens.brandAccent },
                  ]}
                />
                <View
                  style={[
                    styles.cardioSeg,
                    { width: `${layout.cardioPct}%`, backgroundColor: tokens.semanticCardio },
                  ]}
                />
              </View>
              <View
                style={[styles.tick, { left: `${layout.mevPct}%`, backgroundColor: tokens.textMuted }]}
              />
              <View
                style={[styles.tick, { left: `${layout.mrvPct}%`, backgroundColor: tokens.semanticDanger }]}
              />
            </View>

            <View style={styles.tickLabels}>
              <Text style={[styles.tickText, tabularNumsStyle, { color: tokens.textMuted }]}>
                MEV {item.mev}
              </Text>
              <Text style={[styles.tickText, tabularNumsStyle, { color: tokens.textMuted }]}>
                MAV {item.mavMin}–{item.mavMax}
              </Text>
              <Text style={[styles.tickText, tabularNumsStyle, { color: tokens.textMuted }]}>
                MRV {item.mrv}
              </Text>
            </View>
          </View>
        );

        if (onSelectMuscle) {
          return (
            <Pressable
              key={item.muscleId}
              onPress={() => onSelectMuscle(item.muscleId)}
              style={styles.pressWrap}
            >
              {content}
            </Pressable>
          );
        }
        return <View key={item.muscleId}>{content}</View>;
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 10 },
  pressWrap: { minHeight: MIN_TOUCH_TARGET_PT },
  rowCard: { borderRadius: 14, borderWidth: 1, padding: 12, gap: 8 },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  name: { fontSize: 14, fontWeight: '800' },
  rightMeta: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  nums: { fontSize: 11, fontWeight: '600' },
  zonePill: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 8, paddingVertical: 2 },
  zoneText: { fontSize: 10, fontWeight: '700' },
  trackWrap: { height: 14, borderRadius: 7, overflow: 'hidden', position: 'relative', justifyContent: 'center' },
  mavBand: { position: 'absolute', top: 0, bottom: 0 },
  barFlex: { flexDirection: 'row', height: '100%', width: '100%' },
  strengthSeg: { height: '100%' },
  cardioSeg: { height: '100%' },
  tick: { position: 'absolute', top: 0, bottom: 0, width: 2 },
  tickLabels: { flexDirection: 'row', justifyContent: 'space-between' },
  tickText: { fontSize: 10, fontWeight: '600' },
});
