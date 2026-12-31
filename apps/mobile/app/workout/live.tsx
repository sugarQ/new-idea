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
import { useRouter } from 'expo-router';
import type { SetType } from '@forgestride/shared-types';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SEED_EXERCISES } from '@/data/demoFixture';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import { derivePriorStrengthData } from '@/features/workout/prior-history';
import {
  getActiveFieldErrorMessages,
  makeLiveFieldKey,
  removeSetFieldErrors,
  setFieldError,
  validateLiveRepsDraft,
  validateLiveWeightDraft,
} from '@/features/workout/live-input-validation';
import {
  getExerciseSlug,
  searchExercises,
  type SearchableExercise,
} from '@/services/exercise-search';
import { trackEvent } from '@/services/telemetry';
import {
  RPE_DIAL_VALUES,
  formatWeightModeDisplay,
  rpeToRir,
  useActiveWorkoutStore,
  type ActiveExerciseDraft,
} from '@/store/activeWorkoutStore';
import { useAuthStore } from '@/store/authStore';
import { useSyncStore } from '@/store/syncStore';
import { useTheme } from '@/theme/ThemeProvider';
import { getContrastTextOn, tabularNumsStyle } from '@/theme/tokens';

const SET_TYPE_META: Readonly<Record<SetType, { labelZh: string; short: string }>> = {
  warmup: { labelZh: '热身', short: 'W' },
  working: { labelZh: '正式', short: 'S' },
  dropset: { labelZh: '递减', short: 'D' },
  failure: { labelZh: '力竭', short: 'F' },
};

function formatTimer(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export default function LiveWorkoutScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const runtime = getAppRuntime();
  const user = useAuthStore((s) => s.user);
  const isOnline = useSyncStore((s) => s.isOnline);
  const pendingCount = useSyncStore((s) => s.pendingCount);

  const sessionClientId = useActiveWorkoutStore((s) => s.sessionClientId);
  const templateId = useActiveWorkoutStore((s) => s.templateId);
  const title = useActiveWorkoutStore((s) => s.title);
  const exercises = useActiveWorkoutStore((s) => s.exercises);
  const restTimer = useActiveWorkoutStore((s) => s.restTimer);
  const lastSupersetSuggestion = useActiveWorkoutStore((s) => s.lastSupersetSuggestion);

  const startQuickWorkout = useActiveWorkoutStore((s) => s.startQuickWorkout);
  const setTitle = useActiveWorkoutStore((s) => s.setTitle);
  const addExercise = useActiveWorkoutStore((s) => s.addExercise);
  const removeExercise = useActiveWorkoutStore((s) => s.removeExercise);
  const addSet = useActiveWorkoutStore((s) => s.addSet);
  const updateSet = useActiveWorkoutStore((s) => s.updateSet);
  const cycleSetType = useActiveWorkoutStore((s) => s.cycleSetType);
  const removeSet = useActiveWorkoutStore((s) => s.removeSet);
  const toggleSetComplete = useActiveWorkoutStore((s) => s.toggleSetComplete);
  const linkSuperset = useActiveWorkoutStore((s) => s.linkSuperset);
  const unlinkSuperset = useActiveWorkoutStore((s) => s.unlinkSuperset);
  const adjustRestTimer = useActiveWorkoutStore((s) => s.adjustRestTimer);
  const skipRestTimer = useActiveWorkoutStore((s) => s.skipRestTimer);
  const tickRestTimer = useActiveWorkoutStore((s) => s.tickRestTimer);
  const finishWorkout = useActiveWorkoutStore((s) => s.finishWorkout);
  const discardWorkout = useActiveWorkoutStore((s) => s.discardWorkout);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [rpeModalTarget, setRpeModalTarget] = useState<{
    instanceId: string;
    setClientId: string;
    currentRpe: number | null;
  } | null>(null);
  const [rpeMode, setRpeMode] = useState<'rpe' | 'rir'>('rpe');
  const [weightDrafts, setWeightDrafts] = useState<Record<string, string>>({});
  const [repsDrafts, setRepsDrafts] = useState<Record<string, string>>({});
  const [sessionRpe, setSessionRpe] = useState<number | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const startedEventSessionIdRef = useRef<string | null>(null);
  const startedOfflineBySessionRef = useRef<Map<string, boolean>>(new Map());

  useEffect(() => {
    if (!sessionClientId) {
      startQuickWorkout({
        title: '自由力量训练',
        bodyweightKg: user?.currentWeightKg ?? 75,
      });
    }
  }, [sessionClientId, startQuickWorkout, user?.currentWeightKg]);

  useEffect(() => {
    if (!sessionClientId || startedEventSessionIdRef.current === sessionClientId) return;
    startedEventSessionIdRef.current = sessionClientId;
    const startedOffline = !isOnline;
    startedOfflineBySessionRef.current.set(sessionClientId, startedOffline);
    trackEvent({
      eventName: 'workout_started',
      occurredAt: new Date().toISOString(),
      properties: {
        type: 'strength',
        from_template: templateId !== null,
        is_offline_created: startedOffline,
      },
    });
  }, [sessionClientId, templateId, isOnline]);

  useEffect(() => {
    if (!restTimer.isRunning) return;
    const interval = setInterval(() => {
      tickRestTimer(Date.now());
    }, 500);
    return () => clearInterval(interval);
  }, [restTimer.isRunning, tickRestTimer]);

  const catalog: SearchableExercise[] = runtime ? runtime.getExerciseCatalog() : SEED_EXERCISES;
  const pickerResults = useMemo(
    () => searchExercises(catalog, { query: pickerQuery }).slice(0, 50),
    [catalog, pickerQuery]
  );

  const completedSetsTotal = useMemo(
    () => exercises.reduce((acc, ex) => acc + ex.sets.filter((s) => s.isCompleted).length, 0),
    [exercises]
  );

  const clearWeightDraft = (setClientId: string) => {
    setWeightDrafts((prev) => {
      if (!(setClientId in prev)) return prev;
      const copy = { ...prev };
      delete copy[setClientId];
      return copy;
    });
  };

  const clearRepsDraft = (setClientId: string) => {
    setRepsDrafts((prev) => {
      if (!(setClientId in prev)) return prev;
      const copy = { ...prev };
      delete copy[setClientId];
      return copy;
    });
  };

  const activeFieldErrorMessages = useMemo(
    () => getActiveFieldErrorMessages(fieldErrors),
    [fieldErrors]
  );

  const handleRemoveExercise = (ex: ActiveExerciseDraft) => {
    const removedIds = ex.sets.map((s) => s.clientId);
    setFieldErrors((prev) => removeSetFieldErrors(prev, removedIds));
    setWeightDrafts((prev) => {
      const next = { ...prev };
      for (const id of removedIds) delete next[id];
      return next;
    });
    setRepsDrafts((prev) => {
      const next = { ...prev };
      for (const id of removedIds) delete next[id];
      return next;
    });
    removeExercise(ex.instanceId);
  };

  const handleRemoveSet = (instanceId: string, setClientId: string) => {
    setFieldErrors((prev) => removeSetFieldErrors(prev, [setClientId]));
    clearWeightDraft(setClientId);
    clearRepsDraft(setClientId);
    removeSet(instanceId, setClientId);
  };

  const handleFinish = () => {
    if (Object.keys(fieldErrors).length > 0) {
      Alert.alert('输入待修正', activeFieldErrorMessages.join('\n') || '请修正红色高亮的输入项');
      return;
    }
    const priorData = derivePriorStrengthData(runtime?.db ?? null);
    const summary = finishWorkout({
      catalog,
      priorBests: priorData.priorBests,
      ...(sessionRpe !== null ? { sessionRpe } : {}),
    });
    if (!summary) {
      Alert.alert('尚未完成任何组', '请至少勾选完成一组训练后再结束。');
      return;
    }
    const isOfflineCreated =
      (sessionClientId ? startedOfflineBySessionRef.current.get(sessionClientId) : undefined) ??
      !isOnline;
    if (sessionClientId) {
      startedOfflineBySessionRef.current.delete(sessionClientId);
    }
    trackEvent({
      eventName: 'workout_completed',
      occurredAt: new Date().toISOString(),
      properties: {
        type: 'strength',
        duration_min: Number.isFinite(summary.durationMin)
          ? Math.min(1440, Math.max(0, summary.durationMin))
          : 0,
        is_offline_created: isOfflineCreated,
        pr_count: Math.min(500, Math.max(0, Math.trunc(summary.prs.length))),
      },
    });
    router.replace('/workout/summary');
  };

  const handleDiscard = () => {
    Alert.alert('放弃当前训练', '确定丢弃当前草稿吗？未完成的组将不会被保存。', [
      { text: '继续训练', style: 'cancel' },
      {
        text: '放弃草稿',
        style: 'destructive',
        onPress: () => {
          discardWorkout();
          router.back();
        },
      },
    ]);
  };

  const renderExerciseCard = (ex: ActiveExerciseDraft, idx: number) => {
    const prev = idx > 0 ? exercises[idx - 1] : undefined;
    const next = idx < exercises.length - 1 ? exercises[idx + 1] : undefined;
    const sameAsPrev = Boolean(ex.supersetGroupId && prev?.supersetGroupId === ex.supersetGroupId);
    const sameAsNext = Boolean(ex.supersetGroupId && next?.supersetGroupId === ex.supersetGroupId);
    const modeDisplay = formatWeightModeDisplay(ex.weightMode, ex.isUnilateral);

    return (
      <View key={ex.instanceId} style={styles.exerciseWrapper}>
        {ex.supersetGroupId ? (
          <View
            style={[
              styles.supersetRail,
              {
                backgroundColor: tokens.semanticCardio,
                top: sameAsPrev ? -12 : 12,
                bottom: sameAsNext ? -12 : 12,
              },
            ]}
          />
        ) : null}
        <View
          style={[
            styles.exCard,
            {
              backgroundColor: tokens.bgSurface,
              borderColor: ex.supersetGroupId ? tokens.semanticCardio : tokens.borderSubtle,
              marginLeft: ex.supersetGroupId ? 10 : 0,
            },
          ]}
        >
          <View style={styles.exHeader}>
            <View style={styles.exTitleCol}>
              <Text style={[styles.exNameZh, { color: tokens.textPrimary }]}>{ex.nameZh}</Text>
              <Text style={[styles.exNameEn, { color: tokens.textSecondary }]}>
                {ex.nameEn}
              </Text>
            </View>
            <Pressable
              onPress={() => handleRemoveExercise(ex)}
              style={[styles.iconBtn, { borderColor: tokens.borderSubtle }]}
            >
              <Text style={[styles.iconBtnText, { color: tokens.semanticDanger }]}>移除</Text>
            </Pressable>
          </View>

          {/* F-21 Explicit Weight-Mode Badge + Unilateral Label */}
          <View
            style={[
              styles.modeBanner,
              {
                backgroundColor:
                  ex.weightMode === 'per_hand'
                    ? `${tokens.semanticCaution}18`
                    : tokens.bgElevated,
                borderColor:
                  ex.weightMode === 'per_hand'
                    ? `${tokens.semanticCaution}55`
                    : tokens.borderSubtle,
              },
            ]}
          >
            <View
              style={[
                styles.modeBadge,
                {
                  backgroundColor:
                    ex.weightMode === 'per_hand' ? tokens.semanticCaution : tokens.brandAccent,
                },
              ]}
            >
              <Text
                style={[
                  styles.modeBadgeText,
                  {
                    color: getContrastTextOn(
                      ex.weightMode === 'per_hand' ? tokens.semanticCaution : tokens.brandAccent
                    ),
                  },
                ]}
              >
                {modeDisplay.badgeZh}
              </Text>
            </View>
            <Text style={[styles.modeNote, { color: tokens.textSecondary }]}>
              {modeDisplay.repNoteZh}
            </Text>
          </View>

          {/* Set Table Header */}
          <View style={styles.setHeaderRow}>
            <Text style={[styles.colHeader, styles.colType, { color: tokens.textMuted }]}>类型</Text>
            <Text style={[styles.colHeader, styles.colInput, { color: tokens.textMuted }]}>
              重量(kg)
            </Text>
            <Text style={[styles.colHeader, styles.colInput, { color: tokens.textMuted }]}>
              {ex.isUnilateral ? '次/侧' : '次数'}
            </Text>
            <Text style={[styles.colHeader, styles.colRpe, { color: tokens.textMuted }]}>RPE</Text>
            <Text style={[styles.colHeader, styles.colCheck, { color: tokens.textMuted }]}>完成</Text>
          </View>

          {ex.sets.map((s, setIdx) => {
            const setMeta = SET_TYPE_META[s.setType];
            const typeColor =
              s.setType === 'warmup'
                ? tokens.textMuted
                : s.setType === 'failure'
                  ? tokens.semanticDanger
                  : s.setType === 'dropset'
                    ? tokens.semanticCaution
                    : tokens.brandAccent;

            return (
              <View key={s.clientId} style={styles.setBlock}>
                {s.priorPrefill ? (
                  <Text style={[styles.prefillText, tabularNumsStyle, { color: tokens.textMuted }]}>
                    上次第 {setIdx + 1} 组：{s.priorPrefill.weightInputKg} kg × {s.priorPrefill.reps}
                  </Text>
                ) : null}
                <View style={styles.setRow}>
                  <Pressable
                    onPress={() => cycleSetType(ex.instanceId, s.clientId)}
                    style={[
                      styles.typeBtn,
                      { backgroundColor: `${typeColor}22`, borderColor: `${typeColor}66` },
                    ]}
                  >
                    <Text style={[styles.typeBtnText, { color: typeColor }]}>
                      {setMeta.short}
                    </Text>
                  </Pressable>

                  <TextInput
                    value={
                      weightDrafts[s.clientId] !== undefined
                        ? weightDrafts[s.clientId]
                        : s.weightInputKg === 0
                          ? ''
                          : String(s.weightInputKg)
                    }
                    onChangeText={(txt) => {
                      const fieldKey = makeLiveFieldKey('weight', s.clientId);
                      setWeightDrafts((prev) => ({ ...prev, [s.clientId]: txt }));
                      const result = validateLiveWeightDraft(txt);
                      if (result.valid) {
                        setFieldErrors((prev) => setFieldError(prev, fieldKey, null));
                        if (result.parsedKg !== null) {
                          updateSet(ex.instanceId, s.clientId, { weightInputKg: result.parsedKg });
                        }
                        return;
                      }
                      setFieldErrors((prev) => setFieldError(prev, fieldKey, result.error));
                    }}
                    onBlur={() => {
                      const draft = weightDrafts[s.clientId];
                      if (draft === undefined) return;
                      const fieldKey = makeLiveFieldKey('weight', s.clientId);
                      const trimmed = draft.trim();
                      if (trimmed === '.') {
                        setFieldErrors((prev) => setFieldError(prev, fieldKey, null));
                        clearWeightDraft(s.clientId);
                        return;
                      }
                      const result = validateLiveWeightDraft(draft);
                      if (result.valid && result.parsedKg !== null) {
                        updateSet(ex.instanceId, s.clientId, { weightInputKg: result.parsedKg });
                        setFieldErrors((prev) => setFieldError(prev, fieldKey, null));
                        clearWeightDraft(s.clientId);
                      }
                    }}
                    placeholder="0"
                    placeholderTextColor={tokens.textMuted}
                    keyboardType="decimal-pad"
                    style={[
                      styles.numInput,
                      tabularNumsStyle,
                      {
                        backgroundColor: tokens.bgElevated,
                        borderColor: fieldErrors[makeLiveFieldKey('weight', s.clientId)]
                          ? tokens.semanticDanger
                          : tokens.borderSubtle,
                        color: tokens.textPrimary,
                      },
                    ]}
                  />

                  <TextInput
                    value={
                      repsDrafts[s.clientId] !== undefined
                        ? repsDrafts[s.clientId]
                        : String(s.reps)
                    }
                    onChangeText={(txt) => {
                      const fieldKey = makeLiveFieldKey('reps', s.clientId);
                      setRepsDrafts((prev) => ({ ...prev, [s.clientId]: txt }));
                      const result = validateLiveRepsDraft(txt);
                      if (result.valid) {
                        setFieldErrors((prev) => setFieldError(prev, fieldKey, null));
                        if (result.parsedReps !== null) {
                          updateSet(ex.instanceId, s.clientId, { reps: result.parsedReps });
                        }
                        return;
                      }
                      setFieldErrors((prev) => setFieldError(prev, fieldKey, result.error));
                    }}
                    onBlur={() => {
                      const draft = repsDrafts[s.clientId];
                      if (draft === undefined) return;
                      const fieldKey = makeLiveFieldKey('reps', s.clientId);
                      if (draft.trim() === '') {
                        setFieldErrors((prev) => setFieldError(prev, fieldKey, null));
                        clearRepsDraft(s.clientId);
                        return;
                      }
                      const result = validateLiveRepsDraft(draft);
                      if (result.valid && result.parsedReps !== null) {
                        updateSet(ex.instanceId, s.clientId, { reps: result.parsedReps });
                        setFieldErrors((prev) => setFieldError(prev, fieldKey, null));
                        clearRepsDraft(s.clientId);
                      }
                    }}
                    keyboardType="number-pad"
                    style={[
                      styles.numInput,
                      tabularNumsStyle,
                      {
                        backgroundColor: tokens.bgElevated,
                        borderColor: fieldErrors[makeLiveFieldKey('reps', s.clientId)]
                          ? tokens.semanticDanger
                          : tokens.borderSubtle,
                        color: tokens.textPrimary,
                      },
                    ]}
                  />

                  <Pressable
                    onPress={() =>
                      setRpeModalTarget({
                        instanceId: ex.instanceId,
                        setClientId: s.clientId,
                        currentRpe: s.rpe,
                      })
                    }
                    style={[
                      styles.rpeBtn,
                      {
                        backgroundColor: tokens.bgElevated,
                        borderColor: s.rpe !== null ? tokens.semanticCardio : tokens.borderSubtle,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.rpeBtnText,
                        tabularNumsStyle,
                        { color: s.rpe !== null ? tokens.semanticCardio : tokens.textMuted },
                      ]}
                    >
                      {s.rpe !== null ? s.rpe.toFixed(1) : '—'}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => toggleSetComplete(ex.instanceId, s.clientId)}
                    style={[
                      styles.checkBtn,
                      {
                        backgroundColor: s.isCompleted ? tokens.brandAccent : tokens.bgElevated,
                        borderColor: s.isCompleted ? tokens.brandAccent : tokens.borderSubtle,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.checkText,
                        { color: s.isCompleted ? tokens.brandAccentText : tokens.textMuted },
                      ]}
                    >
                      {s.isCompleted ? '✓' : '○'}
                    </Text>
                  </Pressable>
                </View>
                {ex.sets.length > 1 && !s.isCompleted ? (
                  <Pressable
                    onPress={() => handleRemoveSet(ex.instanceId, s.clientId)}
                    style={styles.delSetBtn}
                  >
                    <Text style={[styles.delSetText, { color: tokens.textMuted }]}>删除该组</Text>
                  </Pressable>
                ) : null}
              </View>
            );
          })}

          <View style={styles.exFooter}>
            <Pressable
              onPress={() => addSet(ex.instanceId)}
              style={[styles.footerBtn, { backgroundColor: tokens.bgElevated }]}
            >
              <Text style={[styles.footerBtnText, { color: tokens.textPrimary }]}>+ 加一组</Text>
            </Pressable>

            {idx > 0 && prev ? (
              <Pressable
                onPress={() => {
                  if (sameAsPrev) {
                    unlinkSuperset(ex.instanceId);
                  } else {
                    linkSuperset(prev.instanceId, ex.instanceId);
                  }
                }}
                style={[styles.footerBtn, { backgroundColor: `${tokens.semanticCardio}20` }]}
              >
                <Text style={[styles.footerBtnText, { color: tokens.semanticCardio }]}>
                  {sameAsPrev ? '解除超级组' : '与上项组成超级组'}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader
        title="极速录组"
        eyebrow={`${isOnline ? '在线同步' : '离线暂存'}${pendingCount > 0 ? ` · 待传 ${pendingCount}` : ''} · 已完 ${completedSetsTotal} 组`}
        rightAction={
          <Pressable
            onPress={handleFinish}
            style={[styles.finishBtn, { backgroundColor: tokens.brandAccent }]}
          >
            <Text style={[styles.finishBtnText, { color: tokens.brandAccentText }]}>完成</Text>
          </Pressable>
        }
      />

      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <TextInput
          value={title}
          onChangeText={setTitle}
          maxLength={120}
          placeholder="训练标题（如：下肢力量课）"
          placeholderTextColor={tokens.textMuted}
          style={[
            styles.titleInput,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
          ]}
        />

        {activeFieldErrorMessages.length > 0 ? (
          <Text style={[styles.inlineErr, { color: tokens.semanticDanger }]}>
            {activeFieldErrorMessages.join('；')}
          </Text>
        ) : null}

        {lastSupersetSuggestion ? (
          <View
            style={[
              styles.suggestionBanner,
              {
                backgroundColor: `${tokens.semanticCardio}1F`,
                borderColor: tokens.semanticCardio,
              },
            ]}
          >
            <Text style={[styles.suggestionText, { color: tokens.textPrimary }]}>
              超级组交替提示：下一组建议切换至「{lastSupersetSuggestion.nameZh}」
            </Text>
          </View>
        ) : null}

        {exercises.map((ex, idx) => renderExerciseCard(ex, idx))}

        <View style={styles.sessionRpeRow}>
          <Text style={[styles.sessionRpeLabel, { color: tokens.textSecondary }]}>
            整场体感 sRPE（可选）
          </Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.sessionRpeChips}>
            {[null, 6, 7, 8, 9, 10].map((val) => {
              const active = sessionRpe === val;
              return (
                <Pressable
                  key={val === null ? 'none' : String(val)}
                  onPress={() => setSessionRpe(val)}
                  style={[
                    styles.sessionRpeChip,
                    {
                      backgroundColor: active ? tokens.semanticCardio : tokens.bgSurface,
                      borderColor: active ? tokens.semanticCardio : tokens.borderSubtle,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.sessionRpeChipText,
                      tabularNumsStyle,
                      { color: active ? getContrastTextOn(tokens.semanticCardio) : tokens.textSecondary },
                    ]}
                  >
                    {val === null ? '自动' : `${val}`}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        <Pressable
          onPress={() => setPickerOpen(true)}
          style={[
            styles.addExerciseBtn,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.brandAccent },
          ]}
        >
          <Text style={[styles.addExerciseText, { color: tokens.brandAccent }]}>
            + 添加动作（{catalog.length} 项双语库）
          </Text>
        </Pressable>

        <Pressable
          onPress={handleDiscard}
          style={[styles.discardBtn, { borderColor: tokens.borderSubtle }]}
        >
          <Text style={[styles.discardText, { color: tokens.textMuted }]}>放弃本次草稿</Text>
        </Pressable>
      </ScrollView>

      {/* Sticky Rest Timer Bar */}
      {restTimer.isRunning ? (
        <View
          style={[
            styles.timerBar,
            {
              backgroundColor: tokens.bgElevated,
              borderColor: tokens.brandAccent,
            },
          ]}
        >
          <View style={styles.timerLeft}>
            <Text style={[styles.timerLabel, { color: tokens.textSecondary }]}>组间休息</Text>
            <Text style={[styles.timerValue, tabularNumsStyle, { color: tokens.brandAccent }]}>
              {formatTimer(restTimer.remainingSec)}
            </Text>
          </View>
          <View style={styles.timerActions}>
            <Pressable
              onPress={() => adjustRestTimer(-15)}
              style={[styles.timerBtn, { backgroundColor: tokens.bgSurface }]}
            >
              <Text style={[styles.timerBtnText, { color: tokens.textPrimary }]}>-15s</Text>
            </Pressable>
            <Pressable
              onPress={() => adjustRestTimer(15)}
              style={[styles.timerBtn, { backgroundColor: tokens.bgSurface }]}
            >
              <Text style={[styles.timerBtnText, { color: tokens.textPrimary }]}>+15s</Text>
            </Pressable>
            <Pressable
              onPress={skipRestTimer}
              style={[styles.timerBtn, { backgroundColor: tokens.brandAccent }]}
            >
              <Text style={[styles.timerBtnText, { color: tokens.brandAccentText }]}>跳过</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {/* Exercise Picker Modal */}
      <Modal visible={pickerOpen} animationType="slide" onRequestClose={() => setPickerOpen(false)}>
        <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]}>
          <ScreenHeader title="添加训练动作" onBack={() => setPickerOpen(false)} />
          <View style={styles.modalPad}>
            <TextInput
              value={pickerQuery}
              onChangeText={setPickerQuery}
              placeholder="搜索中文 / 英文 / 拼音首字母"
              placeholderTextColor={tokens.textMuted}
              style={[
                styles.titleInput,
                { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
              ]}
            />
          </View>
          <ScrollView contentContainerStyle={styles.pickerList} keyboardShouldPersistTaps="handled">
            {pickerResults.map((ex) => {
              const modeInfo = formatWeightModeDisplay(ex.weightMode, ex.isUnilateral);
              return (
                <Pressable
                  key={`${ex.id}:${getExerciseSlug(ex) ?? ''}`}
                  onPress={() => {
                    const priorData = derivePriorStrengthData(runtime?.db ?? null);
                    const slug = getExerciseSlug(ex);
                    const prior =
                      priorData.priorByExercise[ex.id] ??
                      (slug ? priorData.priorByExercise[slug] : undefined);
                    addExercise(ex, prior);
                    setPickerOpen(false);
                    setPickerQuery('');
                  }}
                  style={[
                    styles.pickerRow,
                    { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
                  ]}
                >
                  <View style={styles.exTitleCol}>
                    <Text style={[styles.exNameZh, { color: tokens.textPrimary }]}>{ex.nameZh}</Text>
                    <Text style={[styles.exNameEn, { color: tokens.textSecondary }]}>
                      {ex.nameEn} · {modeInfo.badgeZh}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
        </SafeAreaView>
      </Modal>

      {/* RPE 6.0-10.0 / RIR 0-4 Dial Modal */}
      <Modal
        visible={rpeModalTarget !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setRpeModalTarget(null)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.rpeSheet,
              { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle },
            ]}
          >
            <View style={styles.rpeHeader}>
              <Text style={[styles.rpeTitle, { color: tokens.textPrimary }]}>
                自觉力竭度 ({rpeMode === 'rpe' ? 'RPE 6.0–10.0' : 'RIR 保留次数 0–4'})
              </Text>
              <Pressable
                onPress={() => setRpeMode((m) => (m === 'rpe' ? 'rir' : 'rpe'))}
                style={[styles.modeSwitchBtn, { backgroundColor: tokens.bgSurface }]}
              >
                <Text style={[styles.modeSwitchText, { color: tokens.semanticCardio }]}>
                  切换 {rpeMode === 'rpe' ? 'RIR' : 'RPE'}
                </Text>
              </Pressable>
            </View>
            <View style={styles.dialGrid}>
              {RPE_DIAL_VALUES.map((rpeVal) => {
                const selected = rpeModalTarget?.currentRpe === rpeVal;
                return (
                  <Pressable
                    key={rpeVal}
                    onPress={() => {
                      if (rpeModalTarget) {
                        updateSet(rpeModalTarget.instanceId, rpeModalTarget.setClientId, {
                          rpe: rpeVal,
                        });
                      }
                      setRpeModalTarget(null);
                    }}
                    style={[
                      styles.dialBtn,
                      {
                        backgroundColor: selected ? tokens.brandAccent : tokens.bgSurface,
                        borderColor: selected ? tokens.brandAccent : tokens.borderSubtle,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.dialBtnText,
                        tabularNumsStyle,
                        { color: selected ? tokens.brandAccentText : tokens.textPrimary },
                      ]}
                    >
                      {rpeMode === 'rpe' ? rpeVal.toFixed(1) : `RIR ${rpeToRir(rpeVal).toFixed(1)}`}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <View style={styles.rpeActions}>
              <Pressable
                onPress={() => {
                  if (rpeModalTarget) {
                    updateSet(rpeModalTarget.instanceId, rpeModalTarget.setClientId, {
                      rpe: null,
                    });
                  }
                  setRpeModalTarget(null);
                }}
                style={[styles.rpeActionBtn, { borderColor: tokens.borderSubtle }]}
              >
                <Text style={[styles.rpeActionText, { color: tokens.textSecondary }]}>留空（默认）</Text>
              </Pressable>
              <Pressable
                onPress={() => setRpeModalTarget(null)}
                style={[styles.rpeActionBtn, { backgroundColor: tokens.bgSurface }]}
              >
                <Text style={[styles.rpeActionText, { color: tokens.textPrimary }]}>关闭</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 12, paddingBottom: 120 },
  finishBtn: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  finishBtnText: { fontSize: 14, fontWeight: '800' },
  titleInput: {
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    fontSize: 15,
    fontWeight: '700',
  },
  suggestionBanner: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
  },
  suggestionText: { fontSize: 13, fontWeight: '600' },
  inlineErr: { fontSize: 12, fontWeight: '700' },
  sessionRpeRow: { gap: 6, marginTop: 4 },
  sessionRpeLabel: { fontSize: 12, fontWeight: '600' },
  sessionRpeChips: { gap: 8 },
  sessionRpeChip: {
    minHeight: 44,
    minWidth: 48,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sessionRpeChipText: { fontSize: 13, fontWeight: '700' },
  exerciseWrapper: { position: 'relative' },
  supersetRail: {
    position: 'absolute',
    left: 0,
    width: 4,
    borderRadius: 4,
  },
  exCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    gap: 10,
  },
  exHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  exTitleCol: { flex: 1, gap: 2 },
  exNameZh: { fontSize: 16, fontWeight: '800' },
  exNameEn: { fontSize: 12 },
  iconBtn: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnText: { fontSize: 12, fontWeight: '700' },
  modeBanner: {
    borderRadius: 10,
    borderWidth: 1,
    padding: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  modeBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  modeBadgeText: { fontSize: 11, fontWeight: '800' },
  modeNote: { fontSize: 11, lineHeight: 15, flex: 1 },
  setHeaderRow: { flexDirection: 'row', gap: 6, paddingHorizontal: 2 },
  colHeader: { fontSize: 11, fontWeight: '600', textAlign: 'center' },
  colType: { width: 44 },
  colInput: { flex: 1 },
  colRpe: { width: 54 },
  colCheck: { width: 46 },
  setBlock: { gap: 4 },
  prefillText: { fontSize: 11, paddingLeft: 4 },
  setRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  typeBtn: {
    width: 44,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  typeBtnText: { fontSize: 13, fontWeight: '800' },
  numInput: {
    flex: 1,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    textAlign: 'center',
    fontSize: 15,
    fontWeight: '700',
  },
  rpeBtn: {
    width: 54,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rpeBtnText: { fontSize: 13, fontWeight: '700' },
  checkBtn: {
    width: 46,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkText: { fontSize: 18, fontWeight: '800' },
  delSetBtn: { alignSelf: 'flex-end', minHeight: 44, justifyContent: 'center', paddingHorizontal: 6 },
  delSetText: { fontSize: 11 },
  exFooter: { flexDirection: 'row', gap: 8, marginTop: 4 },
  footerBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerBtnText: { fontSize: 13, fontWeight: '700' },
  addExerciseBtn: {
    minHeight: 52,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addExerciseText: { fontSize: 15, fontWeight: '800' },
  discardBtn: {
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  discardText: { fontSize: 13, fontWeight: '600' },
  timerBar: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 20,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  timerLeft: { gap: 2 },
  timerLabel: { fontSize: 11, fontWeight: '600' },
  timerValue: { fontSize: 22, fontWeight: '800' },
  timerActions: { flexDirection: 'row', gap: 6 },
  timerBtn: {
    minHeight: 44,
    minWidth: 48,
    paddingHorizontal: 10,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  timerBtnText: { fontSize: 13, fontWeight: '700' },
  modalPad: { paddingHorizontal: 16, paddingBottom: 10 },
  pickerList: { padding: 16, gap: 8 },
  pickerRow: { minHeight: 56, borderRadius: 12, borderWidth: 1, padding: 12, justifyContent: 'center' },
  modalBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.6)' },
  rpeSheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    padding: 20,
    gap: 14,
    paddingBottom: 34,
  },
  rpeHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  rpeTitle: { fontSize: 16, fontWeight: '800', flex: 1 },
  modeSwitchBtn: {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
    justifyContent: 'center',
  },
  modeSwitchText: { fontSize: 12, fontWeight: '700' },
  dialGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  dialBtn: {
    width: '31%',
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dialBtnText: { fontSize: 14, fontWeight: '700' },
  rpeActions: { flexDirection: 'row', gap: 10 },
  rpeActionBtn: {
    flex: 1,
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rpeActionText: { fontSize: 14, fontWeight: '700' },
});
