import React, { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { SEED_EXERCISES } from '@/data/demoFixture';
import { useTheme } from '@/theme/ThemeProvider';

export default function TrainScreen() {
  const { tokens } = useTheme();
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SEED_EXERCISES;
    return SEED_EXERCISES.filter(
      (ex) =>
        ex.nameZh.toLowerCase().includes(q) ||
        ex.nameEn.toLowerCase().includes(q) ||
        ex.aliases.some((alias) => alias.toLowerCase().includes(q))
    );
  }, [query]);

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScrollView contentContainerStyle={styles.container}>
        <Text style={[styles.eyebrow, { color: tokens.textMuted }]}>M1 · 动作库预览（25 / 150）</Text>
        <Text style={[styles.title, { color: tokens.textPrimary }]}>训练与动作库</Text>

        <View style={styles.upcomingRow}>
          <View
            style={[
              styles.upcomingCard,
              { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
            ]}
          >
            <Text style={[styles.upcomingTag, { color: tokens.brandAccent }]}>W3 排期</Text>
            <Text style={[styles.upcomingTitle, { color: tokens.textPrimary }]}>
              极速录组 + 离线队列
            </Text>
          </View>
          <View
            style={[
              styles.upcomingCard,
              { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
            ]}
          >
            <Text style={[styles.upcomingTag, { color: tokens.semanticCardio }]}>W4 排期</Text>
            <Text style={[styles.upcomingTitle, { color: tokens.textPrimary }]}>
              HealthKit / FIT 导入
            </Text>
          </View>
        </View>

        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="搜索中文 / 英文 / 拼音首字母（如 sd、squat）"
          placeholderTextColor={tokens.textMuted}
          style={[
            styles.search,
            {
              backgroundColor: tokens.bgSurface,
              borderColor: tokens.borderSubtle,
              color: tokens.textPrimary,
            },
          ]}
        />

        <View style={styles.list}>
          {filtered.map((ex) => (
            <View
              key={ex.id}
              style={[
                styles.exerciseRow,
                { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
              ]}
            >
              <View style={styles.exerciseMain}>
                <Text style={[styles.nameZh, { color: tokens.textPrimary }]}>{ex.nameZh}</Text>
                <Text style={[styles.nameEn, { color: tokens.textSecondary }]}>{ex.nameEn}</Text>
              </View>
              <View style={[styles.modePill, { backgroundColor: tokens.bgElevated }]}>
                <Text style={[styles.modeText, { color: tokens.textSecondary }]}>
                  {ex.weightMode}
                </Text>
              </View>
            </View>
          ))}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 12, paddingBottom: 32 },
  eyebrow: { fontSize: 11, fontWeight: '600', letterSpacing: 1 },
  title: { fontSize: 28, fontWeight: '800' },
  upcomingRow: { flexDirection: 'row', gap: 10 },
  upcomingCard: { flex: 1, borderRadius: 14, borderWidth: 1, padding: 12, gap: 4 },
  upcomingTag: { fontSize: 11, fontWeight: '700' },
  upcomingTitle: { fontSize: 14, fontWeight: '600' },
  search: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    height: 44,
    fontSize: 14,
  },
  list: { gap: 8 },
  exerciseRow: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  exerciseMain: { flex: 1, gap: 2 },
  nameZh: { fontSize: 15, fontWeight: '700' },
  nameEn: { fontSize: 12 },
  modePill: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  modeText: { fontSize: 11, fontWeight: '600' },
});
