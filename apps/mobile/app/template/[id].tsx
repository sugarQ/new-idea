import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  FREE_TIER_LIMITS,
  canAccessFeature,
  type TemplateRecord,
} from '@forgestride/shared-types';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SEED_EXERCISES } from '@/data/demoFixture';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import { derivePriorStrengthData } from '@/features/workout/prior-history';
import {
  normalizeTemplateRepRange,
  pruneOrphanSupersetGroups,
  toggleSupersetWithPrevious,
} from '@/features/workout/template-draft';
import { defaultCryptoAdapter } from '@/services/crypto-adapter';
import {
  getExerciseSlug,
  searchExercises,
  type SearchableExercise,
} from '@/services/exercise-search';
import { QUERY_KEYS } from '@/services/query-client';
import { useActiveWorkoutStore } from '@/store/activeWorkoutStore';
import { useAuthStore } from '@/store/authStore';
import { useTheme } from '@/theme/ThemeProvider';
import { tabularNumsStyle } from '@/theme/tokens';

interface DraftTemplateExercise {
  key: string;
  exerciseId: string;
  nameZh: string;
  supersetGroupId: string | null;
  targetSets: string;
  targetRepMin: string;
  targetRepMax: string;
  restSec: string;
}

export default function TemplateDetailScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string }>();
  const { tokens } = useTheme();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const startFromTemplate = useActiveWorkoutStore((s) => s.startFromTemplate);
  const runtime = getAppRuntime();

  const isNew = !params.id || params.id === 'new';

  const templatesQuery = useQuery({
    queryKey: QUERY_KEYS.templates,
    enabled: Boolean(runtime && isAuthenticated),
    queryFn: async () => (runtime ? runtime.apiClient.getTemplates() : []),
  });

  const existing: TemplateRecord | null = useMemo(() => {
    if (isNew || !templatesQuery.data) return null;
    return templatesQuery.data.find((tpl) => tpl.id === params.id) ?? null;
  }, [isNew, params.id, templatesQuery.data]);

  const catalog: SearchableExercise[] = runtime ? runtime.getExerciseCatalog() : SEED_EXERCISES;

  const hydratedIdRef = useRef<string | null>(null);
  const [name, setName] = useState(existing?.name ?? '');
  const [description, setDescription] = useState(existing?.description ?? '');
  const [targetType, setTargetType] = useState<'strength' | 'hybrid'>(
    existing?.targetType ?? 'strength'
  );
  const [items, setItems] = useState<DraftTemplateExercise[]>(() => {
    if (existing) {
      return existing.exercises.map((ex) => ({
        key: ex.id,
        exerciseId: ex.exerciseSlug ?? ex.exerciseId,
        nameZh: ex.exerciseNameZh ?? ex.exerciseSlug ?? ex.exerciseId,
        supersetGroupId: ex.supersetGroupId,
        targetSets: String(ex.targetSets ?? 3),
        targetRepMin: String(ex.targetRepMin ?? 8),
        targetRepMax: String(ex.targetRepMax ?? 10),
        restSec: String(ex.restSec ?? 90),
      }));
    }
    return [];
  });

  useEffect(() => {
    if (isNew) {
      hydratedIdRef.current = null;
      return;
    }
    if (!existing || hydratedIdRef.current === existing.id) {
      return;
    }
    hydratedIdRef.current = existing.id;
    setName(existing.name);
    setDescription(existing.description ?? '');
    setTargetType(existing.targetType);
    setItems(
      existing.exercises.map((ex) => ({
        key: ex.id,
        exerciseId: ex.exerciseSlug ?? ex.exerciseId,
        nameZh: ex.exerciseNameZh ?? ex.exerciseSlug ?? ex.exerciseId,
        supersetGroupId: ex.supersetGroupId,
        targetSets: String(ex.targetSets ?? 3),
        targetRepMin: String(ex.targetRepMin ?? 8),
        targetRepMax: String(ex.targetRepMax ?? 10),
        restSec: String(ex.restSec ?? 90),
      }))
    );
  }, [isNew, existing]);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const tier = user?.membershipTier ?? 'founding_free';
  const unlimitedTemplates = canAccessFeature(tier, 'unlimited_templates');
  const templateCount = templatesQuery.data?.length ?? 0;
  const atFreeLimit = isNew && !unlimitedTemplates && templateCount >= FREE_TIER_LIMITS.maxTemplates;

  const pickerResults = useMemo(
    () => searchExercises(catalog, { query: pickerQuery }).slice(0, 40),
    [catalog, pickerQuery]
  );

  const handleAddExercise = (ex: SearchableExercise) => {
    const key = defaultCryptoAdapter.randomUuid();
    setItems((prev) => [
      ...prev,
      {
        key,
        exerciseId: getExerciseSlug(ex) ?? ex.id,
        nameZh: ex.nameZh,
        supersetGroupId: null,
        targetSets: '3',
        targetRepMin: '8',
        targetRepMax: '12',
        restSec: String(ex.defaultRestSec),
      },
    ]);
    setPickerOpen(false);
    setPickerQuery('');
  };

  const handleToggleSupersetWithPrev = (idx: number) => {
    if (idx <= 0) return;
    setItems((prev) =>
      toggleSupersetWithPrevious(prev, idx, () => defaultCryptoAdapter.randomUuid())
    );
  };

  const handleSave = async () => {
    setErrorMsg(null);
    if (!runtime || !isAuthenticated) {
      setErrorMsg('请先登录后再保存训练模板');
      return;
    }
    if (!name.trim()) {
      setErrorMsg('请输入模板名称');
      return;
    }
    if (items.length === 0) {
      setErrorMsg('请至少添加一个训练动作');
      return;
    }
    if (atFreeLimit) {
      setErrorMsg(`免费版最多可创建 ${FREE_TIER_LIMITS.maxTemplates} 个模板`);
      return;
    }

    const exercises = items.map((item, orderIndex) => {
      const { targetRepMin, targetRepMax } = normalizeTemplateRepRange(
        item.targetRepMin,
        item.targetRepMax
      );
      return {
        exerciseId: item.exerciseId,
        orderIndex,
        supersetGroupId: item.supersetGroupId,
        targetSets: Math.max(1, Math.min(30, Math.round(Number(item.targetSets) || 3))),
        targetRepMin,
        targetRepMax,
        restSec: Math.max(15, Math.min(600, Math.round(Number(item.restSec) || 90))),
      };
    });

    setSaving(true);
    try {
      if (isNew) {
        await runtime.apiClient.createTemplate({
          name: name.trim(),
          description: description.trim() || null,
          targetType,
          sortOrder: templateCount,
          exercises,
        });
      } else if (params.id) {
        await runtime.apiClient.updateTemplate(params.id, {
          name: name.trim(),
          description: description.trim() || null,
          targetType,
          exercises,
        });
      }
      await queryClient.invalidateQueries({ queryKey: QUERY_KEYS.templates });
      router.back();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存模板失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = () => {
    if (isNew || !params.id || !runtime) return;
    Alert.alert('删除模板', '确定要删除此训练模板吗？', [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              await runtime.apiClient.deleteTemplate(params.id as string);
              await queryClient.invalidateQueries({ queryKey: QUERY_KEYS.templates });
              router.back();
            } catch (err) {
              setErrorMsg(err instanceof Error ? err.message : '删除失败');
            }
          })();
        },
      },
    ]);
  };

  const handleLaunchWorkout = () => {
    if (existing) {
      const priorData = derivePriorStrengthData(runtime?.db ?? null);
      startFromTemplate({
        template: existing,
        catalog,
        bodyweightKg: user?.currentWeightKg ?? 75,
        priorByExercise: priorData.priorByExercise,
      });
      router.push('/workout/live');
    }
  };

  if (!isNew && templatesQuery.isLoading && !existing) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
        <ScreenHeader title="编辑模板" eyebrow="WORKOUT TEMPLATE" />
        <View style={styles.loadingWrap}>
          <Text style={[styles.limitText, { color: tokens.textSecondary }]}>正在加载模板…</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader
        title={isNew ? '新建模板' : '编辑模板'}
        eyebrow="WORKOUT TEMPLATE"
      />
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        {!unlimitedTemplates ? (
          <View
            style={[
              styles.limitBox,
              {
                backgroundColor: `${tokens.semanticCaution}18`,
                borderColor: `${tokens.semanticCaution}55`,
              },
            ]}
          >
            <Text style={[styles.limitText, { color: tokens.textSecondary }]}>
              免费版模板上限：{templateCount} / {FREE_TIER_LIMITS.maxTemplates} 个（升级 Founding Beta / Pro 可解锁无限模板）。
            </Text>
          </View>
        ) : null}

        {existing ? (
          <Pressable
            onPress={handleLaunchWorkout}
            style={[styles.launchBtn, { backgroundColor: tokens.brandAccent }]}
          >
            <Text style={[styles.launchBtnText, { color: tokens.brandAccentText }]}>
              ▶ 按此模板开始训练
            </Text>
          </Pressable>
        ) : null}

        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.label, { color: tokens.textSecondary }]}>模板名称</Text>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder="例如：上肢推日 A / 下肢力量"
            placeholderTextColor={tokens.textMuted}
            style={[
              styles.input,
              { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
            ]}
          />

          <Text style={[styles.label, { color: tokens.textSecondary }]}>备注</Text>
          <TextInput
            value={description}
            onChangeText={setDescription}
            placeholder="选填：训练重点或热身说明"
            placeholderTextColor={tokens.textMuted}
            style={[
              styles.input,
              { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
            ]}
          />

          <Text style={[styles.label, { color: tokens.textSecondary }]}>模板类型</Text>
          <View style={styles.row2}>
            {(['strength', 'hybrid'] as const).map((type) => (
              <Pressable
                key={type}
                onPress={() => setTargetType(type)}
                style={[
                  styles.typeChip,
                  {
                    backgroundColor: targetType === type ? tokens.brandAccent : tokens.bgElevated,
                    borderColor: targetType === type ? tokens.brandAccent : tokens.borderSubtle,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.typeChipText,
                    { color: targetType === type ? tokens.brandAccentText : tokens.textPrimary },
                  ]}
                >
                  {type === 'strength' ? '纯力量' : '混合训练'}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>
            动作编排（{items.length}）
          </Text>
          <Pressable
            onPress={() => setPickerOpen(true)}
            style={[styles.addExBtn, { backgroundColor: `${tokens.brandAccent}22` }]}
          >
            <Text style={[styles.addExText, { color: tokens.brandAccent }]}>+ 添加动作</Text>
          </Pressable>
        </View>

        {items.map((item, idx) => (
          <View
            key={item.key}
            style={[
              styles.itemCard,
              {
                backgroundColor: tokens.bgSurface,
                borderColor: item.supersetGroupId ? tokens.semanticCardio : tokens.borderSubtle,
              },
            ]}
          >
            <View style={styles.itemHeader}>
              <Text style={[styles.itemName, { color: tokens.textPrimary }]}>
                {idx + 1}. {item.nameZh}
              </Text>
              <Pressable
                onPress={() =>
                  setItems((prev) => pruneOrphanSupersetGroups(prev.filter((x) => x.key !== item.key)))
                }
                style={styles.removeBtn}
              >
                <Text style={[styles.removeText, { color: tokens.semanticDanger }]}>移除</Text>
              </Pressable>
            </View>
            <View style={styles.row3}>
              <View style={styles.fieldCol}>
                <Text style={[styles.miniLabel, { color: tokens.textMuted }]}>组数</Text>
                <TextInput
                  value={item.targetSets}
                  onChangeText={(v) =>
                    setItems((prev) =>
                      prev.map((x) => (x.key === item.key ? { ...x, targetSets: v } : x))
                    )
                  }
                  keyboardType="number-pad"
                  style={[
                    styles.miniInput,
                    tabularNumsStyle,
                    { backgroundColor: tokens.bgElevated, color: tokens.textPrimary, borderColor: tokens.borderSubtle },
                  ]}
                />
              </View>
              <View style={styles.fieldCol}>
                <Text style={[styles.miniLabel, { color: tokens.textMuted }]}>最少次</Text>
                <TextInput
                  value={item.targetRepMin}
                  onChangeText={(v) =>
                    setItems((prev) =>
                      prev.map((x) => (x.key === item.key ? { ...x, targetRepMin: v } : x))
                    )
                  }
                  keyboardType="number-pad"
                  style={[
                    styles.miniInput,
                    tabularNumsStyle,
                    { backgroundColor: tokens.bgElevated, color: tokens.textPrimary, borderColor: tokens.borderSubtle },
                  ]}
                />
              </View>
              <View style={styles.fieldCol}>
                <Text style={[styles.miniLabel, { color: tokens.textMuted }]}>最多次</Text>
                <TextInput
                  value={item.targetRepMax}
                  onChangeText={(v) =>
                    setItems((prev) =>
                      prev.map((x) => (x.key === item.key ? { ...x, targetRepMax: v } : x))
                    )
                  }
                  keyboardType="number-pad"
                  style={[
                    styles.miniInput,
                    tabularNumsStyle,
                    { backgroundColor: tokens.bgElevated, color: tokens.textPrimary, borderColor: tokens.borderSubtle },
                  ]}
                />
              </View>
              <View style={styles.fieldCol}>
                <Text style={[styles.miniLabel, { color: tokens.textMuted }]}>休息(s)</Text>
                <TextInput
                  value={item.restSec}
                  onChangeText={(v) =>
                    setItems((prev) =>
                      prev.map((x) => (x.key === item.key ? { ...x, restSec: v } : x))
                    )
                  }
                  keyboardType="number-pad"
                  style={[
                    styles.miniInput,
                    tabularNumsStyle,
                    { backgroundColor: tokens.bgElevated, color: tokens.textPrimary, borderColor: tokens.borderSubtle },
                  ]}
                />
              </View>
            </View>
            {idx > 0 ? (
              <Pressable
                onPress={() => handleToggleSupersetWithPrev(idx)}
                style={[styles.supersetBtn, { borderColor: tokens.borderSubtle }]}
              >
                <Text style={[styles.supersetText, { color: tokens.semanticCardio }]}>
                  {item.supersetGroupId && item.supersetGroupId === items[idx - 1]?.supersetGroupId
                    ? '✓ 已与上一动作组成超级组（点击解除）'
                    : '链接上一动作为超级组'}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ))}

        {errorMsg ? (
          <Text style={[styles.errText, { color: tokens.semanticDanger }]}>{errorMsg}</Text>
        ) : null}

        <Pressable
          onPress={() => void handleSave()}
          disabled={saving || atFreeLimit}
          style={[
            styles.saveBtn,
            { backgroundColor: atFreeLimit ? tokens.bgElevated : tokens.brandAccent },
          ]}
        >
          <Text
            style={[
              styles.saveBtnText,
              { color: atFreeLimit ? tokens.textMuted : tokens.brandAccentText },
            ]}
          >
            {saving ? '保存中…' : isNew ? '创建模板' : '保存模板'}
          </Text>
        </Pressable>

        {!isNew ? (
          <Pressable
            onPress={handleDelete}
            style={[styles.deleteBtn, { borderColor: tokens.semanticDanger }]}
          >
            <Text style={[styles.deleteBtnText, { color: tokens.semanticDanger }]}>删除此模板</Text>
          </Pressable>
        ) : null}
      </ScrollView>

      <Modal visible={pickerOpen} animationType="slide" onRequestClose={() => setPickerOpen(false)}>
        <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]}>
          <ScreenHeader
            title="选择动作"
            onBack={() => setPickerOpen(false)}
          />
          <View style={styles.pickerPad}>
            <TextInput
              value={pickerQuery}
              onChangeText={setPickerQuery}
              placeholder="搜索动作名称 / 拼音首字母"
              placeholderTextColor={tokens.textMuted}
              style={[
                styles.input,
                { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
              ]}
            />
          </View>
          <ScrollView contentContainerStyle={styles.pickerList} keyboardShouldPersistTaps="handled">
            {pickerResults.map((ex) => (
              <Pressable
                key={`${ex.id}:${getExerciseSlug(ex) ?? ''}`}
                onPress={() => handleAddExercise(ex)}
                style={[
                  styles.pickerRow,
                  { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
                ]}
              >
                <Text style={[styles.itemName, { color: tokens.textPrimary }]}>{ex.nameZh}</Text>
                <Text style={[styles.miniLabel, { color: tokens.textSecondary }]}>{ex.nameEn}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 12, paddingBottom: 44 },
  loadingWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  limitBox: { borderRadius: 12, borderWidth: 1, padding: 12 },
  limitText: { fontSize: 12, lineHeight: 18 },
  launchBtn: {
    minHeight: 50,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  launchBtnText: { fontSize: 15, fontWeight: '800' },
  card: { borderRadius: 16, borderWidth: 1, padding: 14, gap: 8 },
  label: { fontSize: 12, fontWeight: '600' },
  input: { minHeight: 44, borderRadius: 10, borderWidth: 1, paddingHorizontal: 12, fontSize: 14 },
  row2: { flexDirection: 'row', gap: 10 },
  typeChip: {
    flex: 1,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  typeChipText: { fontSize: 13, fontWeight: '700' },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sectionTitle: { fontSize: 16, fontWeight: '700' },
  addExBtn: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 10,
    justifyContent: 'center',
  },
  addExText: { fontSize: 13, fontWeight: '700' },
  itemCard: { borderRadius: 14, borderWidth: 1, padding: 12, gap: 8 },
  itemHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  itemName: { fontSize: 15, fontWeight: '700', flex: 1 },
  removeBtn: { minHeight: 44, minWidth: 48, alignItems: 'flex-end', justifyContent: 'center' },
  removeText: { fontSize: 12, fontWeight: '700' },
  row3: { flexDirection: 'row', gap: 8 },
  fieldCol: { flex: 1, gap: 4 },
  miniLabel: { fontSize: 11 },
  miniInput: {
    minHeight: 44,
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 8,
    textAlign: 'center',
    fontSize: 14,
  },
  supersetBtn: {
    minHeight: 44,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  supersetText: { fontSize: 12, fontWeight: '600' },
  errText: { fontSize: 13, fontWeight: '600' },
  saveBtn: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  saveBtnText: { fontSize: 15, fontWeight: '800' },
  deleteBtn: {
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteBtnText: { fontSize: 14, fontWeight: '700' },
  pickerPad: { paddingHorizontal: 16, paddingBottom: 10 },
  pickerList: { padding: 16, gap: 8 },
  pickerRow: { minHeight: 54, borderRadius: 12, borderWidth: 1, padding: 12, gap: 2 },
});
