import React, { useMemo, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { MUSCLE_METADATA } from '@forgestride/science-engine';
import {
  CreateCustomExerciseSchema,
  EXERCISE_CATEGORIES,
  EXERCISE_EQUIPMENTS,
  EXERCISE_MECHANICS,
  MUSCLE_IDS,
  WEIGHT_MODES,
  type ExerciseCategory,
  type ExerciseEquipment,
  type ExerciseMechanics,
  type MuscleId,
  type WeightMode,
} from '@forgestride/shared-types';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ScreenHeader } from '@/components/ScreenHeader';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import { isCustomExercise, isExerciseArchived } from '@/services/exercise-search';
import { QUERY_KEYS } from '@/services/query-client';
import { useAuthStore } from '@/store/authStore';
import { useTheme } from '@/theme/ThemeProvider';
import { getContrastTextOn } from '@/theme/tokens';

export default function ExerciseCreateScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string }>();
  const { tokens } = useTheme();
  const queryClient = useQueryClient();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const runtime = getAppRuntime();

  const existing = useMemo(() => {
    if (!params.id || !runtime) return null;
    return runtime.getExerciseCatalog().find((ex) => ex.id === params.id) ?? null;
  }, [params.id, runtime]);

  const isBuiltIn = existing !== null && !isCustomExercise(existing);
  const isEditing = existing !== null && isCustomExercise(existing);

  const [nameZh, setNameZh] = useState(existing?.nameZh ?? '');
  const [nameEn, setNameEn] = useState(existing?.nameEn ?? '');
  const [aliasesText, setAliasesText] = useState(existing?.aliases.join(', ') ?? '');
  const [category, setCategory] = useState<ExerciseCategory>(existing?.category ?? 'push');
  const [equipment, setEquipment] = useState<ExerciseEquipment>(existing?.equipment ?? 'dumbbell');
  const [mechanics, setMechanics] = useState<ExerciseMechanics>(existing?.mechanics ?? 'compound');
  const [weightMode, setWeightMode] = useState<WeightMode>(existing?.weightMode ?? 'per_hand');
  const [isUnilateral, setIsUnilateral] = useState(existing?.isUnilateral ?? false);
  const [bodyweightFactor, setBodyweightFactor] = useState(
    String(existing?.bodyweightFactor ?? 0)
  );
  const [defaultRestSec, setDefaultRestSec] = useState(
    String(existing?.defaultRestSec ?? 90)
  );
  const [primaryMuscles, setPrimaryMuscles] = useState<MuscleId[]>(
    existing?.primaryMuscles.map((m) => m.muscleId) ?? ['chest']
  );
  const [secondaryMuscles, setSecondaryMuscles] = useState<MuscleId[]>(
    existing?.secondaryMuscles.map((m) => m.muscleId) ?? []
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const togglePrimary = (m: MuscleId) => {
    if (isBuiltIn) return;
    setSecondaryMuscles((prev) => prev.filter((item) => item !== m));
    setPrimaryMuscles((prev) => {
      if (prev.includes(m)) {
        return prev.length > 1 ? prev.filter((item) => item !== m) : prev;
      }
      if (prev.length >= 3) return [...prev.slice(1), m];
      return [...prev, m];
    });
  };

  const toggleSecondary = (m: MuscleId) => {
    if (isBuiltIn || primaryMuscles.includes(m)) return;
    setSecondaryMuscles((prev) =>
      prev.includes(m) ? prev.filter((item) => item !== m) : [...prev, m]
    );
  };

  const handleSave = async () => {
    if (isBuiltIn) return;
    setErrorMsg(null);
    if (!runtime || !isAuthenticated) {
      setErrorMsg('请先登录后再创建或编辑自定义动作');
      return;
    }

    const aliases = aliasesText
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);

    const bwFactorTrimmed = bodyweightFactor.trim();
    const bwFactorRaw = Number(bwFactorTrimmed);
    if (
      bwFactorTrimmed === '' ||
      !Number.isFinite(bwFactorRaw) ||
      bwFactorRaw < 0 ||
      bwFactorRaw > 1
    ) {
      setErrorMsg('自重系数需在 0–1 之间');
      return;
    }
    const restSecTrimmed = defaultRestSec.trim();
    const restSecRaw = Number(restSecTrimmed);
    if (
      restSecTrimmed === '' ||
      !Number.isInteger(restSecRaw) ||
      restSecRaw < 15 ||
      restSecRaw > 600
    ) {
      setErrorMsg('默认组间休息需为 15–600 秒之间的整数');
      return;
    }

    const existingPrimaryWeights = new Map<MuscleId, number>(
      isEditing && existing ? existing.primaryMuscles.map((m) => [m.muscleId, m.weight]) : []
    );
    const existingSecondaryWeights = new Map<MuscleId, number>(
      isEditing && existing ? existing.secondaryMuscles.map((m) => [m.muscleId, m.weight]) : []
    );

    const parsedInput = CreateCustomExerciseSchema.safeParse({
      nameZh: nameZh.trim(),
      nameEn: nameEn.trim(),
      aliases,
      category,
      equipment,
      mechanics,
      isUnilateral,
      weightMode,
      bodyweightFactor: bwFactorRaw,
      primaryMuscles: primaryMuscles.map((muscleId) => ({
        muscleId,
        weight: existingPrimaryWeights.get(muscleId) ?? 1.0,
      })),
      secondaryMuscles: secondaryMuscles.map((muscleId) => ({
        muscleId,
        weight: existingSecondaryWeights.get(muscleId) ?? 0.4,
      })),
      defaultRestSec: restSecRaw,
      radarAxis: isEditing && existing ? existing.radarAxis : null,
      ...(isEditing && existing && existing.radarBenchmarkRatio !== undefined
        ? { radarBenchmarkRatio: existing.radarBenchmarkRatio }
        : {}),
    });

    if (!parsedInput.success) {
      setErrorMsg(parsedInput.error.issues[0]?.message ?? '请检查动作参数是否合法');
      return;
    }

    setSaving(true);
    try {
      if (isEditing && existing) {
        await runtime.apiClient.updateExercise(existing.id, parsedInput.data);
      } else {
        await runtime.apiClient.createExercise(parsedInput.data);
      }
      await runtime.refreshExerciseCatalogFromApi();
      await queryClient.invalidateQueries({ queryKey: QUERY_KEYS.exercises });
      router.back();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存动作失败');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleArchive = async () => {
    if (!isEditing || !existing || !runtime) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      await runtime.apiClient.updateExercise(existing.id, {
        isArchived: !isExerciseArchived(existing),
      });
      await runtime.refreshExerciseCatalogFromApi();
      await queryClient.invalidateQueries({ queryKey: QUERY_KEYS.exercises });
      router.back();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '归档状态更新失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader
        title={isBuiltIn ? '标准动作详情' : isEditing ? '编辑自定义动作' : '新建自定义动作'}
        eyebrow="EXERCISE EDITOR"
      />
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        {isBuiltIn ? (
          <View
            style={[
              styles.notice,
              {
                backgroundColor: `${tokens.semanticCardio}18`,
                borderColor: `${tokens.semanticCardio}55`,
              },
            ]}
          >
            <Text style={[styles.noticeText, { color: tokens.textSecondary }]}>
              这是系统标准内置动作，不可直接修改或归档，以保证科学算法与跨用户 PR 可比性。如需变式请返回创建自定义动作。
            </Text>
          </View>
        ) : null}

        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.label, { color: tokens.textSecondary }]}>中文名称</Text>
          <TextInput
            value={nameZh}
            editable={!isBuiltIn}
            onChangeText={setNameZh}
            placeholder="例如：上斜器械推胸"
            placeholderTextColor={tokens.textMuted}
            style={[
              styles.input,
              { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
            ]}
          />

          <Text style={[styles.label, { color: tokens.textSecondary }]}>英文名称</Text>
          <TextInput
            value={nameEn}
            editable={!isBuiltIn}
            onChangeText={setNameEn}
            placeholder="e.g. Incline Machine Chest Press"
            placeholderTextColor={tokens.textMuted}
            style={[
              styles.input,
              { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
            ]}
          />

          <Text style={[styles.label, { color: tokens.textSecondary }]}>
            别名 / 拼音首字母（逗号分隔）
          </Text>
          <TextInput
            value={aliasesText}
            editable={!isBuiltIn}
            onChangeText={setAliasesText}
            placeholder="如：sxqxtc, incline press"
            placeholderTextColor={tokens.textMuted}
            style={[
              styles.input,
              { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
            ]}
          />

          <Text style={[styles.label, { color: tokens.textSecondary }]}>分类</Text>
          <View style={styles.chipWrap}>
            {EXERCISE_CATEGORIES.map((item) => (
              <Pressable
                key={item}
                disabled={isBuiltIn}
                onPress={() => setCategory(item)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: category === item ? tokens.brandAccent : tokens.bgElevated,
                    borderColor: category === item ? tokens.brandAccent : tokens.borderSubtle,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    { color: category === item ? tokens.brandAccentText : tokens.textPrimary },
                  ]}
                >
                  {item}
                </Text>
              </Pressable>
            ))}
          </View>

          <Text style={[styles.label, { color: tokens.textSecondary }]}>器械</Text>
          <View style={styles.chipWrap}>
            {EXERCISE_EQUIPMENTS.map((item) => (
              <Pressable
                key={item}
                disabled={isBuiltIn}
                onPress={() => setEquipment(item)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: equipment === item ? tokens.brandAccent : tokens.bgElevated,
                    borderColor: equipment === item ? tokens.brandAccent : tokens.borderSubtle,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    { color: equipment === item ? tokens.brandAccentText : tokens.textPrimary },
                  ]}
                >
                  {item}
                </Text>
              </Pressable>
            ))}
          </View>

          <Text style={[styles.label, { color: tokens.textSecondary }]}>力学类型与单侧属性</Text>
          <View style={styles.chipWrap}>
            {EXERCISE_MECHANICS.map((item) => (
              <Pressable
                key={item}
                disabled={isBuiltIn}
                onPress={() => setMechanics(item)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: mechanics === item ? tokens.brandAccent : tokens.bgElevated,
                    borderColor: mechanics === item ? tokens.brandAccent : tokens.borderSubtle,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    { color: mechanics === item ? tokens.brandAccentText : tokens.textPrimary },
                  ]}
                >
                  {item === 'compound' ? '复合动作' : '孤立动作'}
                </Text>
              </Pressable>
            ))}
            <Pressable
              disabled={isBuiltIn}
              onPress={() => setIsUnilateral((v) => !v)}
              style={[
                styles.chip,
                {
                  backgroundColor: isUnilateral ? tokens.semanticCardio : tokens.bgElevated,
                  borderColor: isUnilateral ? tokens.semanticCardio : tokens.borderSubtle,
                },
              ]}
            >
              <Text
                style={[
                  styles.chipText,
                  { color: isUnilateral ? getContrastTextOn(tokens.semanticCardio) : tokens.textPrimary },
                ]}
              >
                {isUnilateral ? '✓ 单侧动作' : '双侧动作'}
              </Text>
            </Pressable>
          </View>

          <Text style={[styles.label, { color: tokens.textSecondary }]}>计重模式</Text>
          <View style={styles.chipWrap}>
            {WEIGHT_MODES.map((item) => (
              <Pressable
                key={item}
                disabled={isBuiltIn}
                onPress={() => {
                  setWeightMode(item);
                  if (item === 'total' || item === 'per_hand') {
                    setBodyweightFactor('0');
                  } else if (Number(bodyweightFactor) <= 0) {
                    setBodyweightFactor('0.7');
                  }
                }}
                style={[
                  styles.chip,
                  {
                    backgroundColor: weightMode === item ? tokens.brandAccent : tokens.bgElevated,
                    borderColor: weightMode === item ? tokens.brandAccent : tokens.borderSubtle,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    { color: weightMode === item ? tokens.brandAccentText : tokens.textPrimary },
                  ]}
                >
                  {item}
                </Text>
              </Pressable>
            ))}
          </View>

          <View style={styles.row2}>
            <View style={styles.col}>
              <Text style={[styles.label, { color: tokens.textSecondary }]}>
                自重系数 (0–1)
              </Text>
              <TextInput
                value={bodyweightFactor}
                editable={!isBuiltIn}
                onChangeText={setBodyweightFactor}
                keyboardType="decimal-pad"
                style={[
                  styles.input,
                  { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
                ]}
              />
            </View>
            <View style={styles.col}>
              <Text style={[styles.label, { color: tokens.textSecondary }]}>默认组间休息 (秒)</Text>
              <TextInput
                value={defaultRestSec}
                editable={!isBuiltIn}
                onChangeText={(v) => setDefaultRestSec(v.replace(/\D/g, '').slice(0, 3))}
                keyboardType="number-pad"
                style={[
                  styles.input,
                  { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
                ]}
              />
            </View>
          </View>

          <Text style={[styles.label, { color: tokens.textSecondary }]}>
            主动肌（1–3 块，权重 1.0）
          </Text>
          <View style={styles.chipWrap}>
            {MUSCLE_IDS.map((m) => (
              <Pressable
                key={`p-${m}`}
                disabled={isBuiltIn}
                onPress={() => togglePrimary(m)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: primaryMuscles.includes(m)
                      ? tokens.brandAccent
                      : tokens.bgElevated,
                    borderColor: primaryMuscles.includes(m)
                      ? tokens.brandAccent
                      : tokens.borderSubtle,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    {
                      color: primaryMuscles.includes(m)
                        ? tokens.brandAccentText
                        : tokens.textSecondary,
                    },
                  ]}
                >
                  {MUSCLE_METADATA[m].nameZh}
                </Text>
              </Pressable>
            ))}
          </View>

          <Text style={[styles.label, { color: tokens.textSecondary }]}>
            协同肌（可选，权重 0.4）
          </Text>
          <View style={styles.chipWrap}>
            {MUSCLE_IDS.map((m) => {
              const disabled = isBuiltIn || primaryMuscles.includes(m);
              return (
                <Pressable
                  key={`s-${m}`}
                  disabled={disabled}
                  onPress={() => toggleSecondary(m)}
                  style={[
                    styles.chip,
                    {
                      opacity: primaryMuscles.includes(m) ? 0.35 : 1,
                      backgroundColor: secondaryMuscles.includes(m)
                        ? tokens.semanticCardio
                        : tokens.bgElevated,
                      borderColor: secondaryMuscles.includes(m)
                        ? tokens.semanticCardio
                        : tokens.borderSubtle,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      {
                        color: secondaryMuscles.includes(m)
                          ? getContrastTextOn(tokens.semanticCardio)
                          : tokens.textSecondary,
                      },
                    ]}
                  >
                    {MUSCLE_METADATA[m].nameZh}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {errorMsg ? (
          <Text style={[styles.errText, { color: tokens.semanticDanger }]}>{errorMsg}</Text>
        ) : null}

        {!isBuiltIn ? (
          <Pressable
            onPress={() => void handleSave()}
            disabled={saving}
            style={[styles.primaryBtn, { backgroundColor: tokens.brandAccent }]}
          >
            <Text style={[styles.primaryBtnText, { color: tokens.brandAccentText }]}>
              {saving ? '保存中…' : isEditing ? '保存修改' : '创建自定义动作'}
            </Text>
          </Pressable>
        ) : null}

        {isEditing && existing ? (
          <Pressable
            onPress={() => void handleToggleArchive()}
            disabled={saving}
            style={[styles.archiveBtn, { borderColor: tokens.semanticCaution }]}
          >
            <Text style={[styles.archiveBtnText, { color: tokens.semanticCaution }]}>
              {isExerciseArchived(existing) ? '取消归档' : '归档此自定义动作'}
            </Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 12, paddingBottom: 44 },
  notice: { borderRadius: 12, borderWidth: 1, padding: 12 },
  noticeText: { fontSize: 12, lineHeight: 18 },
  card: { borderRadius: 18, borderWidth: 1, padding: 16, gap: 10 },
  label: { fontSize: 12, fontWeight: '600', marginTop: 4 },
  input: { minHeight: 44, borderRadius: 10, borderWidth: 1, paddingHorizontal: 12, fontSize: 14 },
  row2: { flexDirection: 'row', gap: 10 },
  col: { flex: 1, gap: 6 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  chipText: { fontSize: 12, fontWeight: '700' },
  errText: { fontSize: 13, fontWeight: '600' },
  primaryBtn: {
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: { fontSize: 15, fontWeight: '800' },
  archiveBtn: {
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  archiveBtnText: { fontSize: 14, fontWeight: '700' },
});
