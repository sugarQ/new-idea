import React, { useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DedupToastBanner } from '@/components/DedupToastBanner';
import { SEED_EXERCISES } from '@/data/demoFixture';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import { derivePriorStrengthData } from '@/features/workout/prior-history';
import {
  getExerciseSlug,
  searchExercises,
  type SearchableExercise,
} from '@/services/exercise-search';
import { QUERY_KEYS } from '@/services/query-client';
import { formatWeightModeDisplay, useActiveWorkoutStore } from '@/store/activeWorkoutStore';
import { useAuthStore } from '@/store/authStore';
import { useSyncStore } from '@/store/syncStore';
import { useTheme } from '@/theme/ThemeProvider';
import { tabularNumsStyle } from '@/theme/tokens';

export default function TrainScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);
  const activeSessionClientId = useActiveWorkoutStore((s) => s.sessionClientId);
  const activeTitle = useActiveWorkoutStore((s) => s.title);
  const startQuickWorkout = useActiveWorkoutStore((s) => s.startQuickWorkout);

  const pendingCount = useSyncStore((s) => s.pendingCount);
  const retryWaitCount = useSyncStore((s) => s.retryWaitCount);
  const deadLetterCount = useSyncStore((s) => s.deadLetterCount);
  const deadLetters = useSyncStore((s) => s.deadLetters);
  const isOnline = useSyncStore((s) => s.isOnline);
  const isSyncing = useSyncStore((s) => s.isSyncing);

  const runtime = getAppRuntime();

  const DEAD_LETTER_KIND_LABELS: Readonly<Record<string, string>> = {
    upsert_strength_session: '力量训练上传',
    upsert_cardio_session: '有氧记录上传',
    delete_session: '删除训练记录',
    upsert_body_log: '身体数据更新',
  };

  const exercisesQuery = useQuery({
    queryKey: QUERY_KEYS.exercises,
    enabled: Boolean(runtime && isAuthenticated),
    queryFn: async () => {
      if (!runtime) return SEED_EXERCISES;
      return runtime.refreshExerciseCatalogFromApi();
    },
    initialData: runtime ? runtime.getExerciseCatalog() : SEED_EXERCISES,
  });

  const templatesQuery = useQuery({
    queryKey: QUERY_KEYS.templates,
    enabled: Boolean(runtime && isAuthenticated),
    queryFn: async () => {
      if (!runtime) return [];
      return runtime.apiClient.getTemplates();
    },
  });

  const catalog: SearchableExercise[] = exercisesQuery.data ?? SEED_EXERCISES;
  const templates = templatesQuery.data ?? [];

  const filtered = useMemo(
    () => searchExercises(catalog, { query }),
    [catalog, query]
  );

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await runtime?.syncEngine.flush('manual');
      if (isAuthenticated) {
        await Promise.all([exercisesQuery.refetch(), templatesQuery.refetch()]);
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleQuickStart = () => {
    if (!activeSessionClientId) {
      startQuickWorkout({
        title: '自由力量训练',
        bodyweightKg: user?.currentWeightKg ?? 75,
      });
    }
    router.push('/workout/live');
  };

  const queuedTotal = pendingCount + retryWaitCount;

  const listHeader = (
    <View style={styles.header}>
      <View style={styles.topRow}>
        <View>
          <Text style={[styles.eyebrow, { color: tokens.textMuted }]}>
            动作库（{catalog.length} 项）
          </Text>
          <Text style={[styles.title, { color: tokens.textPrimary }]}>训练与动作库</Text>
        </View>
        <Pressable
          onPress={() => router.push('/history')}
          style={[
            styles.pillBtn,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.pillBtnText, { color: tokens.textPrimary }]}>训练历史</Text>
        </Pressable>
      </View>

      <DedupToastBanner />

      {!isAuthenticated ? (
        <Pressable
          onPress={() => router.push('/auth')}
          style={[
            styles.authCard,
            { backgroundColor: `${tokens.brandAccent}18`, borderColor: `${tokens.brandAccent}55` },
          ]}
        >
          <View style={styles.authTextWrap}>
            <Text style={[styles.authTitle, { color: tokens.textPrimary }]}>
              登录同步你的训练与云端模板
            </Text>
            <Text style={[styles.authSub, { color: tokens.textSecondary }]}>
              未登录也可先离线录组；支持 Apple 登录与短信验证码。
            </Text>
          </View>
          <Text style={[styles.authCta, { color: tokens.brandAccent }]}>去登录 →</Text>
        </Pressable>
      ) : null}

      {(queuedTotal > 0 || deadLetterCount > 0 || !isOnline || isSyncing) ? (
        <View
          style={[
            styles.syncBar,
            {
              backgroundColor: tokens.bgSurface,
              borderColor: deadLetterCount > 0 ? tokens.semanticDanger : tokens.borderSubtle,
            },
          ]}
        >
          <Text style={[styles.syncText, tabularNumsStyle, { color: tokens.textSecondary }]}>
            {!isOnline
              ? '离线模式'
              : isSyncing
                ? '正在同步…'
                : '同步队列'}
            {queuedTotal > 0 ? ` · 待传 ${queuedTotal} 条` : ''}
            {deadLetterCount > 0 ? ` · 失败 ${deadLetterCount} 条` : ''}
          </Text>
          <Pressable
            onPress={() => void handleRefresh()}
            style={[styles.syncBtn, { backgroundColor: tokens.bgElevated }]}
          >
            <Text style={[styles.syncBtnText, { color: tokens.textPrimary }]}>立即同步</Text>
          </Pressable>
        </View>
      ) : null}

      {deadLetters.length > 0 ? (
        <View
          style={[
            styles.deadLetterCard,
            {
              backgroundColor: `${tokens.semanticDanger}12`,
              borderColor: tokens.semanticDanger,
            },
          ]}
        >
          <Text style={[styles.deadLetterTitle, { color: tokens.semanticDanger }]}>
            待处理同步失败项（{deadLetters.length}）
          </Text>
          {deadLetters.slice(0, 5).map((item) => (
            <View
              key={item.mutationId}
              style={[styles.deadLetterRow, { borderTopColor: `${tokens.semanticDanger}33` }]}
            >
              <View style={styles.deadLetterInfo}>
                <Text style={[styles.deadLetterKind, { color: tokens.textPrimary }]}>
                  {DEAD_LETTER_KIND_LABELS[item.kind] ?? item.kind}
                </Text>
                <Text
                  style={[styles.deadLetterErr, { color: tokens.textSecondary }]}
                  numberOfLines={2}
                >
                  {item.lastError ?? '服务端拒绝或数据格式异常'}
                </Text>
              </View>
              <View style={styles.deadLetterActions}>
                <Pressable
                  onPress={() => {
                    void runtime?.syncEngine.retryDeadLetter(item.mutationId);
                  }}
                  style={[styles.deadLetterBtn, { backgroundColor: tokens.brandAccent }]}
                >
                  <Text style={[styles.deadLetterBtnText, { color: tokens.brandAccentText }]}>
                    重试
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    runtime?.syncEngine.dismissDeadLetter(item.mutationId);
                  }}
                  style={[
                    styles.deadLetterBtn,
                    { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle, borderWidth: 1 },
                  ]}
                >
                  <Text style={[styles.deadLetterBtnText, { color: tokens.textSecondary }]}>
                    忽略
                  </Text>
                </Pressable>
              </View>
            </View>
          ))}
        </View>
      ) : null}

      {/* Primary Strength Start CTA */}
      <Pressable
        onPress={handleQuickStart}
        style={[styles.primaryCta, { backgroundColor: tokens.brandAccent }]}
      >
        <Text style={[styles.primaryCtaTitle, { color: tokens.brandAccentText }]}>
          {activeSessionClientId ? `继续训练：${activeTitle}` : '开始自由力量训练'}
        </Text>
        <Text style={[styles.primaryCtaSub, { color: tokens.brandAccentText }]}>
          {activeSessionClientId
            ? '离线草稿已自动保存，点击返回极速录组'
            : '单手极速录组 · 自动计时 · 弱网离线队列'}
        </Text>
      </Pressable>

      {/* Quick Action Grid */}
      <View style={styles.actionGrid}>
        <Pressable
          onPress={() => router.push('/cardio/import')}
          style={[
            styles.actionCard,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.actionTag, { color: tokens.semanticCardio }]}>M1B · 导入</Text>
          <Text style={[styles.actionTitle, { color: tokens.textPrimary }]}>
            FIT / GPX 导入
          </Text>
        </Pressable>
        <Pressable
          onPress={() => router.push('/cardio/manual')}
          style={[
            styles.actionCard,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.actionTag, { color: tokens.semanticCardio }]}>M1B · 补录</Text>
          <Text style={[styles.actionTitle, { color: tokens.textPrimary }]}>
            手动补录有氧
          </Text>
        </Pressable>
      </View>

      <View style={styles.actionGrid}>
        <Pressable
          onPress={() => router.push('/exercises')}
          style={[
            styles.actionCard,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.actionTag, { color: tokens.brandAccent }]}>筛选 / 检索</Text>
          <Text style={[styles.actionTitle, { color: tokens.textPrimary }]}>
            完整双语动作库
          </Text>
        </Pressable>
        <Pressable
          onPress={() => router.push('/template/new')}
          style={[
            styles.actionCard,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.actionTag, { color: tokens.brandAccent }]}>模板 CRUD</Text>
          <Text style={[styles.actionTitle, { color: tokens.textPrimary }]}>
            新建训练模板
          </Text>
        </Pressable>
      </View>

      {/* Templates Strip */}
      <View style={styles.sectionBlock}>
        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>
            我的模板（{templates.length}）
          </Text>
          <Pressable
            onPress={() => router.push('/template/new')}
            style={styles.inlineLinkBtn}
          >
            <Text style={[styles.inlineLink, { color: tokens.brandAccent }]}>+ 新建</Text>
          </Pressable>
        </View>
        {templates.length === 0 ? (
          <Text style={[styles.emptyHint, { color: tokens.textSecondary }]}>
            {isAuthenticated
              ? '暂无模板，点击「新建训练模板」或在历史记录中「保存为模板」。'
              : '登录后可创建和云端同步力量/混合训练模板。'}
          </Text>
        ) : (
          <View style={styles.templateList}>
            {templates.slice(0, 4).map((tpl) => (
              <Pressable
                key={tpl.id}
                onPress={() => router.push(`/template/${tpl.id}`)}
                style={[
                  styles.templateCard,
                  { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
                ]}
              >
                <View style={styles.templateMain}>
                  <Text style={[styles.templateName, { color: tokens.textPrimary }]}>
                    {tpl.name}
                  </Text>
                  <Text style={[styles.templateMeta, { color: tokens.textSecondary }]}>
                    {tpl.targetType === 'hybrid' ? '混合' : '力量'} · {tpl.exercises.length} 个动作
                  </Text>
                </View>
                <Text style={[styles.arrow, { color: tokens.textMuted }]}>›</Text>
              </Pressable>
            ))}
          </View>
        )}
      </View>

      {/* Inline Quick Search */}
      <View style={styles.sectionBlock}>
        <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>
          快速检索动作（{filtered.length}）
        </Text>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="搜索中文 / 英文 / 拼音首字母（如 glsd、sd、squat）"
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
      </View>
    </View>
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <FlatList
        data={filtered}
        keyExtractor={(item) => `${item.id}:${getExerciseSlug(item) ?? ''}`}
        ListHeaderComponent={listHeader}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void handleRefresh()}
            tintColor={tokens.brandAccent}
          />
        }
        renderItem={({ item: ex }) => {
          const modeInfo = formatWeightModeDisplay(ex.weightMode, ex.isUnilateral);
          return (
            <Pressable
              onPress={() => {
                const priorData = derivePriorStrengthData(runtime?.db ?? null);
                const slug = getExerciseSlug(ex);
                const prior =
                  priorData.priorByExercise[ex.id] ??
                  (slug ? priorData.priorByExercise[slug] : undefined);
                if (!activeSessionClientId) {
                  startQuickWorkout({
                    title: '自由力量训练',
                    bodyweightKg: user?.currentWeightKg ?? 75,
                    initialExercises: [ex],
                    priorByExercise: priorData.priorByExercise,
                  });
                } else {
                  useActiveWorkoutStore.getState().addExercise(ex, prior);
                }
                router.push('/workout/live');
              }}
              style={[
                styles.exerciseRow,
                { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
              ]}
            >
              <View style={styles.exerciseMain}>
                <Text style={[styles.nameZh, { color: tokens.textPrimary }]}>{ex.nameZh}</Text>
                <Text style={[styles.nameEn, { color: tokens.textSecondary }]}>
                  {ex.nameEn}
                </Text>
              </View>
              <View style={[styles.modePill, { backgroundColor: tokens.bgElevated }]}>
                <Text style={[styles.modeText, { color: tokens.textSecondary }]}>
                  {modeInfo.shortLabelZh}
                </Text>
              </View>
            </Pressable>
          );
        }}
        ListEmptyComponent={
          <Text style={[styles.emptySearch, { color: tokens.textMuted }]}>
            未找到匹配动作，可前往「完整双语动作库」创建自定义动作。
          </Text>
        }
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  listContent: { padding: 16, gap: 8, paddingBottom: 36 },
  header: { gap: 12, marginBottom: 4 },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  eyebrow: { fontSize: 11, fontWeight: '600', letterSpacing: 0.8 },
  title: { fontSize: 28, fontWeight: '800', marginTop: 2 },
  pillBtn: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillBtnText: { fontSize: 13, fontWeight: '700' },
  authCard: {
    minHeight: 60,
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  authTextWrap: { flex: 1, gap: 2 },
  authTitle: { fontSize: 14, fontWeight: '700' },
  authSub: { fontSize: 12, lineHeight: 16 },
  authCta: { fontSize: 13, fontWeight: '800' },
  syncBar: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  syncText: { fontSize: 12, fontWeight: '600', flex: 1 },
  syncBtn: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
    justifyContent: 'center',
  },
  syncBtnText: { fontSize: 12, fontWeight: '700' },
  deadLetterCard: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    gap: 8,
  },
  deadLetterTitle: { fontSize: 13, fontWeight: '800' },
  deadLetterRow: {
    borderTopWidth: 1,
    paddingTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  deadLetterInfo: { flex: 1, gap: 2 },
  deadLetterKind: { fontSize: 13, fontWeight: '700' },
  deadLetterErr: { fontSize: 11, lineHeight: 16 },
  deadLetterActions: { flexDirection: 'row', gap: 6 },
  deadLetterBtn: {
    minHeight: 44,
    minWidth: 48,
    paddingHorizontal: 12,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deadLetterBtnText: { fontSize: 12, fontWeight: '700' },
  primaryCta: {
    minHeight: 68,
    borderRadius: 16,
    padding: 16,
    justifyContent: 'center',
    gap: 4,
  },
  primaryCtaTitle: { fontSize: 17, fontWeight: '800' },
  primaryCtaSub: { fontSize: 12, opacity: 0.85 },
  actionGrid: { flexDirection: 'row', gap: 10 },
  actionCard: {
    flex: 1,
    minHeight: 68,
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
    justifyContent: 'center',
    gap: 4,
  },
  actionTag: { fontSize: 11, fontWeight: '700' },
  actionTitle: { fontSize: 14, fontWeight: '700' },
  sectionBlock: { gap: 8, marginTop: 4 },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sectionTitle: { fontSize: 16, fontWeight: '700' },
  inlineLinkBtn: {
    minHeight: 44,
    minWidth: 44,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  inlineLink: { fontSize: 13, fontWeight: '700' },
  emptyHint: { fontSize: 12, lineHeight: 18 },
  templateList: { gap: 8 },
  templateCard: {
    minHeight: 56,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  templateMain: { flex: 1, gap: 2 },
  templateName: { fontSize: 15, fontWeight: '700' },
  templateMeta: { fontSize: 12 },
  arrow: { fontSize: 22, fontWeight: '400', marginLeft: 8 },
  search: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    height: 44,
    fontSize: 14,
  },
  exerciseRow: {
    minHeight: 56,
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  exerciseMain: { flex: 1, gap: 2 },
  nameZh: { fontSize: 15, fontWeight: '700' },
  nameEn: { fontSize: 12 },
  modePill: { paddingHorizontal: 8, paddingVertical: 5, borderRadius: 6 },
  modeText: { fontSize: 11, fontWeight: '600' },
  emptySearch: { textAlign: 'center', fontSize: 13, paddingVertical: 20 },
});
