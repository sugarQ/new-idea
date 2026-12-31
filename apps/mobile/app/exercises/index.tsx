import React, { useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { MUSCLE_METADATA } from '@forgestride/science-engine';
import {
  EXERCISE_CATEGORIES,
  EXERCISE_EQUIPMENTS,
  MUSCLE_IDS,
  type ExerciseCategory,
  type ExerciseEquipment,
  type MuscleId,
} from '@forgestride/shared-types';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SEED_EXERCISES } from '@/data/demoFixture';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import {
  getExerciseSlug,
  isCustomExercise,
  isExerciseArchived,
  searchExercises,
  type SearchableExercise,
} from '@/services/exercise-search';
import { QUERY_KEYS } from '@/services/query-client';
import { formatWeightModeDisplay } from '@/store/activeWorkoutStore';
import { useAuthStore } from '@/store/authStore';
import { useTheme } from '@/theme/ThemeProvider';

const CATEGORY_LABELS_ZH: Readonly<Record<ExerciseCategory, string>> = {
  push: '推',
  pull: '拉',
  lower: '下肢',
  core: '核心',
  functional: '功能性',
};

const EQUIPMENT_LABELS_ZH: Readonly<Record<ExerciseEquipment, string>> = {
  barbell: '杠铃',
  dumbbell: '哑铃',
  cable: '绳索',
  machine: '固定器械',
  kettlebell: '壶铃',
  bodyweight: '自重',
  smith: '史密斯',
  erg: '有氧划船/风阻',
};

export default function ExercisesIndexScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const runtime = getAppRuntime();

  const [query, setQuery] = useState('');
  const [selectedMuscle, setSelectedMuscle] = useState<MuscleId | null>(null);
  const [selectedEquipment, setSelectedEquipment] = useState<ExerciseEquipment | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<ExerciseCategory | null>(null);
  const [includeArchived, setIncludeArchived] = useState(false);

  const exercisesQuery = useQuery({
    queryKey: QUERY_KEYS.exercises,
    enabled: Boolean(runtime && isAuthenticated),
    queryFn: async () => (runtime ? runtime.refreshExerciseCatalogFromApi() : SEED_EXERCISES),
    initialData: runtime ? runtime.getExerciseCatalog() : SEED_EXERCISES,
  });

  const catalog: SearchableExercise[] = exercisesQuery.data ?? SEED_EXERCISES;

  const filtered = useMemo(
    () =>
      searchExercises(catalog, {
        query,
        muscle: selectedMuscle,
        equipment: selectedEquipment,
        category: selectedCategory,
        includeArchived,
      }),
    [catalog, query, selectedMuscle, selectedEquipment, selectedCategory, includeArchived]
  );

  const renderChip = (
    key: string,
    label: string,
    active: boolean,
    onPress: () => void
  ) => (
    <Pressable
      key={key}
      onPress={onPress}
      style={[
        styles.chip,
        {
          backgroundColor: active ? tokens.brandAccent : tokens.bgSurface,
          borderColor: active ? tokens.brandAccent : tokens.borderSubtle,
        },
      ]}
    >
      <Text
        style={[
          styles.chipText,
          { color: active ? tokens.brandAccentText : tokens.textSecondary },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );

  const header = (
    <View style={styles.filterBlock}>
      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder="搜索中文 / 英文 / 拼音首字母（如 glsd、ytxs、squat）"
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

      <Text style={[styles.filterLabel, { color: tokens.textMuted }]}>动作分类</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
        {renderChip('cat-all', '全部', selectedCategory === null, () => setSelectedCategory(null))}
        {EXERCISE_CATEGORIES.map((cat) =>
          renderChip(`cat-${cat}`, CATEGORY_LABELS_ZH[cat], selectedCategory === cat, () =>
            setSelectedCategory(selectedCategory === cat ? null : cat)
          )
        )}
      </ScrollView>

      <Text style={[styles.filterLabel, { color: tokens.textMuted }]}>器械（8 类）</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
        {renderChip('eq-all', '全部', selectedEquipment === null, () => setSelectedEquipment(null))}
        {EXERCISE_EQUIPMENTS.map((eq) =>
          renderChip(`eq-${eq}`, EQUIPMENT_LABELS_ZH[eq], selectedEquipment === eq, () =>
            setSelectedEquipment(selectedEquipment === eq ? null : eq)
          )
        )}
      </ScrollView>

      <Text style={[styles.filterLabel, { color: tokens.textMuted }]}>主练肌群（18 块）</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
        {renderChip('m-all', '全部', selectedMuscle === null, () => setSelectedMuscle(null))}
        {MUSCLE_IDS.map((m) =>
          renderChip(`m-${m}`, MUSCLE_METADATA[m].nameZh, selectedMuscle === m, () =>
            setSelectedMuscle(selectedMuscle === m ? null : m)
          )
        )}
      </ScrollView>

      <View style={styles.metaRow}>
        <Text style={[styles.countText, { color: tokens.textSecondary }]}>
          共 {filtered.length} 个动作
        </Text>
        <Pressable
          onPress={() => setIncludeArchived((v) => !v)}
          style={[
            styles.archiveToggle,
            {
              borderColor: includeArchived ? tokens.brandAccent : tokens.borderSubtle,
              backgroundColor: includeArchived ? `${tokens.brandAccent}18` : tokens.bgSurface,
            },
          ]}
        >
          <Text
            style={[
              styles.archiveText,
              { color: includeArchived ? tokens.brandAccent : tokens.textSecondary },
            ]}
          >
            {includeArchived ? '✓ 包含已归档' : '显示已归档'}
          </Text>
        </Pressable>
      </View>
    </View>
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader
        title="双语动作库"
        eyebrow={`EXERCISES · ${catalog.length}`}
        rightAction={
          <Pressable
            onPress={() => router.push('/exercises/create')}
            style={[styles.addBtn, { backgroundColor: tokens.brandAccent }]}
          >
            <Text style={[styles.addBtnText, { color: tokens.brandAccentText }]}>+ 自定义</Text>
          </Pressable>
        }
      />
      <FlatList
        data={filtered}
        keyExtractor={(item) => `${item.id}:${getExerciseSlug(item) ?? ''}`}
        ListHeaderComponent={header}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item: ex }) => {
          const custom = isCustomExercise(ex);
          const archived = isExerciseArchived(ex);
          const modeInfo = formatWeightModeDisplay(ex.weightMode, ex.isUnilateral);
          return (
            <Pressable
              onPress={() =>
                router.push(`/exercises/create?id=${encodeURIComponent(ex.id)}`)
              }
              style={[
                styles.row,
                {
                  backgroundColor: archived ? tokens.bgElevated : tokens.bgSurface,
                  borderColor: archived ? tokens.semanticCaution : tokens.borderSubtle,
                  borderStyle: archived ? 'dashed' : 'solid',
                },
              ]}
            >
              <View style={styles.rowMain}>
                <View style={styles.titleLine}>
                  <Text style={[styles.nameZh, { color: tokens.textPrimary }]}>{ex.nameZh}</Text>
                  {custom ? (
                    <View style={[styles.badge, { backgroundColor: `${tokens.brandAccent}22` }]}>
                      <Text style={[styles.badgeText, { color: tokens.brandAccent }]}>自定义</Text>
                    </View>
                  ) : null}
                  {archived ? (
                    <View style={[styles.badge, { backgroundColor: `${tokens.semanticCaution}22` }]}>
                      <Text style={[styles.badgeText, { color: tokens.semanticCaution }]}>已归档</Text>
                    </View>
                  ) : null}
                </View>
                <Text style={[styles.nameEn, { color: tokens.textSecondary }]}>
                  {ex.nameEn} · {EQUIPMENT_LABELS_ZH[ex.equipment]} · {modeInfo.badgeZh}
                </Text>
              </View>
              <Text style={[styles.chevron, { color: tokens.textMuted }]}>›</Text>
            </Pressable>
          );
        }}
        ListEmptyComponent={
          <Text style={[styles.empty, { color: tokens.textMuted }]}>
            没有匹配的动作，可点击右上角「+ 自定义」新增。
          </Text>
        }
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  addBtn: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addBtnText: { fontSize: 13, fontWeight: '800' },
  listContent: { padding: 16, gap: 8, paddingBottom: 36 },
  filterBlock: { gap: 8, marginBottom: 6 },
  search: {
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    fontSize: 14,
  },
  filterLabel: { fontSize: 11, fontWeight: '700', marginTop: 2 },
  chipRow: { gap: 8, paddingVertical: 2 },
  chip: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipText: { fontSize: 12, fontWeight: '700' },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  countText: { fontSize: 12, fontWeight: '600' },
  archiveToggle: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    justifyContent: 'center',
  },
  archiveText: { fontSize: 12, fontWeight: '600' },
  row: {
    minHeight: 60,
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  rowMain: { flex: 1, gap: 3 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  nameZh: { fontSize: 15, fontWeight: '700' },
  nameEn: { fontSize: 12 },
  badge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 },
  badgeText: { fontSize: 10, fontWeight: '700' },
  chevron: { fontSize: 22, marginLeft: 8 },
  empty: { textAlign: 'center', fontSize: 13, paddingVertical: 24 },
});
