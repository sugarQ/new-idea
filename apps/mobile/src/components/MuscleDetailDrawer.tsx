import React, { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { HeatmapView } from '@forgestride/shared-types';
import {
  VOLUME_ZONE_LABELS_ZH,
  type MuscleDrawerModel,
} from '@/features/insights/view-models';
import { trackEvent } from '@/services/telemetry';
import { useTheme } from '@/theme/ThemeProvider';
import {
  MIN_TOUCH_TARGET_PT,
  getHeatmapBandColor,
  tabularNumsStyle,
} from '@/theme/tokens';

export interface MuscleDetailDrawerProps {
  visible: boolean;
  onClose: () => void;
  model: MuscleDrawerModel | null;
  view: HeatmapView;
  onOpenTraceability?: () => void;
}

export function MuscleDetailDrawer({
  visible,
  onClose,
  model,
  view,
  onOpenTraceability,
}: MuscleDetailDrawerProps) {
  const { tokens } = useTheme();
  const [traceExpanded, setTraceExpanded] = useState(false);

  const muscleId = model?.muscleId ?? null;
  useEffect(() => {
    setTraceExpanded(false);
    if (!visible || !muscleId) return;
    trackEvent({
      eventName: 'muscle_detail_opened',
      occurredAt: new Date().toISOString(),
      properties: {
        muscle_id: muscleId,
        view,
      },
    });
  }, [visible, muscleId, view]);

  if (!model) return null;

  const bandColor = getHeatmapBandColor(model.band, tokens.mode);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable
          style={styles.backdropTouch}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="关闭肌群详情抽屉"
        />
        <View
          style={[
            styles.sheet,
            { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle },
          ]}
        >
          <View style={styles.headerRow}>
            <View style={styles.titleCol}>
              <Text style={[styles.eyebrow, { color: tokens.textMuted }]}>
                {model.nameEn.toUpperCase()}
              </Text>
              <Text style={[styles.title, { color: tokens.textPrimary }]}>{model.nameZh}</Text>
            </View>
            <View style={[styles.pctBadge, { backgroundColor: `${bandColor}22`, borderColor: `${bandColor}44` }]}>
              <Text style={[styles.pctValue, tabularNumsStyle, { color: bandColor }]}>
                {model.recoveryPct}%
              </Text>
              <Text style={[styles.pctLabel, { color: bandColor }]}>{model.band.labelZh}</Text>
            </View>
          </View>

          <ScrollView contentContainerStyle={styles.scrollBody}>
            <View
              style={[
                styles.card,
                { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
              ]}
            >
              <Text style={[styles.readyText, tabularNumsStyle, { color: tokens.textPrimary }]}>
                {model.readyText}
              </Text>
              <Text style={[styles.adviceText, { color: tokens.textSecondary }]}>
                {model.band.adviceZh}
              </Text>
            </View>

            <View style={styles.kpiRow}>
              <View
                style={[
                  styles.kpiBox,
                  { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
                ]}
              >
                <Text style={[styles.kpiLabel, { color: tokens.textMuted }]}>7d 力量有效组</Text>
                <Text style={[styles.kpiNum, tabularNumsStyle, { color: tokens.brandAccent }]}>
                  {model.strengthEffectiveSets.toFixed(1)}
                </Text>
              </View>
              <View
                style={[
                  styles.kpiBox,
                  { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
                ]}
              >
                <Text style={[styles.kpiLabel, { color: tokens.textMuted }]}>有氧等效组</Text>
                <Text style={[styles.kpiNum, tabularNumsStyle, { color: tokens.semanticCardioText }]}>
                  {model.cardioEquivSets.toFixed(1)}
                </Text>
              </View>
              <View
                style={[
                  styles.kpiBox,
                  { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
                ]}
              >
                <Text style={[styles.kpiLabel, { color: tokens.textMuted }]}>容量区间</Text>
                <Text style={[styles.kpiZone, { color: tokens.textPrimary }]} numberOfLines={1}>
                  {model.zoneStatus ? VOLUME_ZONE_LABELS_ZH[model.zoneStatus] : '恢复视图'}
                </Text>
              </View>
            </View>

            <View
              style={[
                styles.card,
                { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
              ]}
            >
              <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>
                Top 3 疲劳/容量贡献来源
              </Text>
              {model.topContributors.length === 0 ? (
                <Text style={[styles.emptyText, { color: tokens.textMuted }]}>
                  近 14 天暂无显著刺激记录，该肌群处于满状态。
                </Text>
              ) : (
                model.topContributors.map((item) => (
                  <View
                    key={item.id}
                    style={[styles.contribRow, { borderBottomColor: tokens.borderSubtle }]}
                  >
                    <View style={styles.contribTop}>
                      <Text style={[styles.contribTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
                        {item.title}
                      </Text>
                      <Text
                        style={[
                          styles.contribTag,
                          {
                            color:
                              item.source === 'cardio'
                                ? tokens.semanticCardioText
                                : tokens.brandAccent,
                          },
                        ]}
                      >
                        {item.source === 'cardio' ? '有氧' : '力量'}
                      </Text>
                    </View>
                    <Text style={[styles.contribDetail, tabularNumsStyle, { color: tokens.textSecondary }]}>
                      {item.detailLine}
                    </Text>
                  </View>
                ))
              )}
            </View>

            <View
              style={[
                styles.card,
                { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
              ]}
            >
              <Pressable
                onPress={() => setTraceExpanded((prev) => !prev)}
                style={styles.collapseHeader}
              >
                <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>
                  算法依据（{model.formulaId}）
                </Text>
                <Text style={[styles.collapseToggle, { color: tokens.brandAccent }]}>
                  {traceExpanded ? '收起' : '展开'}
                </Text>
              </Pressable>
              {traceExpanded ? (
                <View style={styles.traceBody}>
                  <Text style={[styles.adviceText, { color: tokens.textSecondary }]}>
                    采用 14 天指数衰减模型计算残留疲劳，按每 20 点有氧冲击折算 1 组等效容量 (CARDIO_EQUIV_SETS_V1)。
                  </Text>
                  {onOpenTraceability ? (
                    <Pressable
                      onPress={() => {
                        onClose();
                        onOpenTraceability();
                      }}
                      style={[
                        styles.linkBtn,
                        { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle },
                      ]}
                    >
                      <Text style={[styles.linkBtnText, { color: tokens.brandAccent }]}>
                        查看完整公式与文献
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
            </View>
          </ScrollView>

          <Pressable
            onPress={onClose}
            style={[styles.closeBtn, { backgroundColor: tokens.brandAccent }]}
          >
            <Text style={[styles.closeBtnText, { color: tokens.brandAccentText }]}>知道了</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.62)',
  },
  backdropTouch: { flex: 1, minHeight: MIN_TOUCH_TARGET_PT },
  sheet: {
    maxHeight: '76%',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 28,
    gap: 12,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  titleCol: { flex: 1, gap: 2 },
  eyebrow: { fontSize: 10, fontWeight: '700', letterSpacing: 0.9 },
  title: { fontSize: 22, fontWeight: '800' },
  pctBadge: {
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 6,
    alignItems: 'center',
  },
  pctValue: { fontSize: 18, fontWeight: '800' },
  pctLabel: { fontSize: 11, fontWeight: '700' },
  scrollBody: { gap: 10, paddingBottom: 8 },
  card: { borderRadius: 16, borderWidth: 1, padding: 14, gap: 8 },
  readyText: { fontSize: 15, fontWeight: '800' },
  adviceText: { fontSize: 12, lineHeight: 18 },
  kpiRow: { flexDirection: 'row', gap: 8 },
  kpiBox: {
    flex: 1,
    borderRadius: 14,
    borderWidth: 1,
    padding: 10,
    gap: 4,
    alignItems: 'center',
  },
  kpiLabel: { fontSize: 11, fontWeight: '600' },
  kpiNum: { fontSize: 18, fontWeight: '800' },
  kpiZone: { fontSize: 12, fontWeight: '700', marginTop: 3 },
  sectionTitle: { fontSize: 14, fontWeight: '800' },
  emptyText: { fontSize: 12, lineHeight: 18 },
  contribRow: { borderBottomWidth: 1, paddingVertical: 8, gap: 3 },
  contribTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  contribTitle: { fontSize: 13, fontWeight: '700', flex: 1 },
  contribTag: { fontSize: 11, fontWeight: '700' },
  contribDetail: { fontSize: 12 },
  collapseHeader: {
    minHeight: MIN_TOUCH_TARGET_PT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  collapseToggle: { fontSize: 12, fontWeight: '700' },
  traceBody: { gap: 8 },
  linkBtn: {
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  linkBtnText: { fontSize: 13, fontWeight: '700' },
  closeBtn: {
    minHeight: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtnText: { fontSize: 15, fontWeight: '800' },
});
