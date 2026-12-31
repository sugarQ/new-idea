import React, { useEffect, useRef } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  ALL_LITERATURE_REFERENCES,
  NON_MEDICAL_DISCLAIMER_ZH,
  buildTraceabilityEntry,
  type TraceabilityEntry,
  type TraceabilityMetricType,
} from '@/features/insights/traceability-catalog';
import { trackEvent } from '@/services/telemetry';
import { useTheme } from '@/theme/ThemeProvider';
import { MIN_TOUCH_TARGET_PT, tabularNumsStyle } from '@/theme/tokens';

const SUPPORTED_CITATIONS = [
  'Epley 1985',
  'Banister 1991',
  'Edwards 1993',
  'Williams 2017',
  'Daniels 2013',
  'Israetel 2020',
] as const;

export type TraceabilityScreenName =
  | 'today'
  | 'train'
  | 'insights'
  | 'summary'
  | 'heatmap'
  | 'load'
  | 'hexagon'
  | 'exercise_trend';

export interface TraceabilityDrawerProps {
  visible: boolean;
  onClose: () => void;
  metricType?: TraceabilityMetricType;
  entries?: ReadonlyArray<TraceabilityEntry>;
  screen?: TraceabilityScreenName;
}

export function TraceabilityDrawer({
  visible,
  onClose,
  metricType = 'load_au',
  entries,
  screen = 'today',
}: TraceabilityDrawerProps) {
  const { tokens } = useTheme();
  const wasVisibleRef = useRef(false);
  const lastKeyRef = useRef<string | null>(null);
  const activeMetricType = entries?.[0]?.metricType ?? metricType;

  useEffect(() => {
    if (!visible) {
      wasVisibleRef.current = false;
      lastKeyRef.current = null;
      return;
    }
    const openKey = `${screen}:${activeMetricType}`;
    if (wasVisibleRef.current && lastKeyRef.current === openKey) {
      return;
    }
    wasVisibleRef.current = true;
    lastKeyRef.current = openKey;
    trackEvent({
      eventName: 'traceability_drawer_opened',
      occurredAt: new Date().toISOString(),
      properties: {
        metric_type: activeMetricType,
        screen,
      },
    });
  }, [visible, activeMetricType, screen]);

  const resolvedEntries =
    entries && entries.length > 0 ? entries : [buildTraceabilityEntry(metricType)];

  const confidenceLabel = (confidence: TraceabilityEntry['confidence']) =>
    confidence === 'high' ? '高可信度' : confidence === 'medium' ? '中可信度' : '低可信度（估算）';

  const confidenceColor = (confidence: TraceabilityEntry['confidence']) =>
    confidence === 'high'
      ? tokens.brandAccent
      : confidence === 'medium'
        ? tokens.semanticCardioText
        : tokens.semanticCaution;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable
          style={styles.backdropTouch}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="关闭算法依据抽屉"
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
                SCIENTIFIC TRACEABILITY · 双层溯源
              </Text>
              <Text style={[styles.title, { color: tokens.textPrimary }]}>算法依据与文献来源</Text>
            </View>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="关闭"
              style={[
                styles.iconClose,
                { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
              ]}
            >
              <Text style={[styles.iconCloseText, { color: tokens.textPrimary }]}>×</Text>
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.scrollBody}>
            {resolvedEntries.map((entry) => {
              const badgeColor = confidenceColor(entry.confidence);
              return (
                <View
                  key={`${entry.metricType}-${entry.formulaId}`}
                  style={[
                    styles.card,
                    { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
                  ]}
                >
                  <View style={styles.cardHeader}>
                    <Text style={[styles.cardTitle, { color: tokens.textPrimary }]}>
                      {entry.titleZh}
                    </Text>
                    <View
                      style={[
                        styles.confBadge,
                        { backgroundColor: `${badgeColor}22`, borderColor: `${badgeColor}44` },
                      ]}
                    >
                      <Text style={[styles.confText, { color: badgeColor }]}>
                        {confidenceLabel(entry.confidence)}
                      </Text>
                    </View>
                  </View>

                  <Text style={[styles.formulaId, { color: tokens.brandAccent }]}>
                    {entry.formulaId}
                  </Text>
                  <View style={[styles.formulaBox, { backgroundColor: tokens.bgElevated }]}>
                    <Text style={[styles.formulaText, { color: tokens.textPrimary }]}>
                      {entry.formulaText}
                    </Text>
                  </View>

                  <Text style={[styles.summary, { color: tokens.textSecondary }]}>
                    {entry.summaryZh}
                  </Text>

                  <View style={styles.breakdownList}>
                    {entry.breakdownLines.map((line, idx) => (
                      <Text
                        key={idx}
                        style={[styles.breakdownLine, tabularNumsStyle, { color: tokens.textPrimary }]}
                      >
                        • {line}
                      </Text>
                    ))}
                  </View>

                  <View style={[styles.refBox, { borderTopColor: tokens.borderSubtle }]}>
                    <Text style={[styles.refTitle, { color: tokens.textMuted }]}>参考文献</Text>
                    {entry.references.map((ref) => (
                      <Text key={ref.id} style={[styles.refText, { color: tokens.textSecondary }]}>
                        [{ref.year}] {ref.citation}
                      </Text>
                    ))}
                  </View>
                </View>
              );
            })}

            <View
              style={[
                styles.catalogBox,
                { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
              ]}
            >
              <Text style={[styles.refTitle, { color: tokens.textMuted }]}>
                核心运动科学文献索引（{ALL_LITERATURE_REFERENCES.length} 篇）
              </Text>
              <Text style={[styles.catalogHint, { color: tokens.textSecondary }]}>
                {SUPPORTED_CITATIONS.join(' · ')}
              </Text>
            </View>

            <View
              style={[
                styles.disclaimerBox,
                { backgroundColor: `${tokens.semanticCaution}14`, borderColor: `${tokens.semanticCaution}44` },
              ]}
            >
              <Text style={[styles.disclaimerTitle, { color: tokens.semanticCaution }]}>
                非医疗声明
              </Text>
              <Text style={[styles.disclaimerText, { color: tokens.textSecondary }]}>
                {NON_MEDICAL_DISCLAIMER_ZH}
              </Text>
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
    maxHeight: '78%',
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
    gap: 12,
  },
  titleCol: { flex: 1, gap: 2 },
  eyebrow: { fontSize: 10, fontWeight: '700', letterSpacing: 0.9 },
  title: { fontSize: 20, fontWeight: '800' },
  iconClose: {
    minWidth: MIN_TOUCH_TARGET_PT,
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconCloseText: { fontSize: 20, fontWeight: '700', lineHeight: 22 },
  scrollBody: { gap: 12, paddingBottom: 8 },
  card: { borderRadius: 16, borderWidth: 1, padding: 14, gap: 8 },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  cardTitle: { fontSize: 15, fontWeight: '800', flex: 1 },
  confBadge: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 8, paddingVertical: 3 },
  confText: { fontSize: 11, fontWeight: '700' },
  formulaId: { fontSize: 11, fontWeight: '700', letterSpacing: 0.4 },
  formulaBox: { borderRadius: 10, padding: 10 },
  formulaText: { fontSize: 12, fontFamily: 'Courier', lineHeight: 18 },
  summary: { fontSize: 12, lineHeight: 18 },
  breakdownList: { gap: 4 },
  breakdownLine: { fontSize: 12, lineHeight: 18 },
  refBox: { borderTopWidth: 1, paddingTop: 8, gap: 3 },
  refTitle: { fontSize: 11, fontWeight: '700' },
  refText: { fontSize: 11, lineHeight: 16 },
  catalogBox: { borderRadius: 14, borderWidth: 1, padding: 12, gap: 4 },
  catalogHint: { fontSize: 11, lineHeight: 16 },
  disclaimerBox: { borderRadius: 14, borderWidth: 1, padding: 12, gap: 4 },
  disclaimerTitle: { fontSize: 12, fontWeight: '800' },
  disclaimerText: { fontSize: 11, lineHeight: 17 },
  closeBtn: {
    minHeight: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtnText: { fontSize: 15, fontWeight: '800' },
});
