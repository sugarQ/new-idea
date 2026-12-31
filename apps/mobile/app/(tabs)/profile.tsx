import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import type { Sex } from '@forgestride/shared-types';
import { SafeAreaView } from 'react-native-safe-area-context';
import { NON_MEDICAL_DISCLAIMER_ZH, formatPaceFromSec, parsePaceInputToSec } from '@/features/onboarding/physiology';
import { useInsightsApi } from '@/features/insights/useInsightsApi';
import {
  INITIAL_DELETION_STATE,
  INITIAL_EXPORT_STATE,
  advanceDeletionToStep2,
  buildFeatureEntitlementSummary,
  cancelAccountDeletion,
  canSubmitAccountDeletion,
  executeAccountDeletion,
  openDeletionStep1,
  runArchiveExportFlow,
  updateDeletionAcknowledged,
  updateDeletionInput,
  type AccountDeletionState,
  type ExportState,
} from '@/features/profile/account-controller';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import type { ExportArchiveFormat } from '@/services/insights-api';
import { shareTextArchiveFile } from '@/services/poster-renderer';
import { useAuthStore } from '@/store/authStore';
import { useTheme } from '@/theme/ThemeProvider';
import { MIN_TOUCH_TARGET_PT, getContrastTextOn, tabularNumsStyle } from '@/theme/tokens';

export default function ProfileScreen() {
  const router = useRouter();
  const { tokens, mode, setMode } = useTheme();
  const insightsApi = useInsightsApi();
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const updateProfile = useAuthStore((s) => s.updateProfile);
  const deleteAccount = useAuthStore((s) => s.deleteAccount);
  const logout = useAuthStore((s) => s.logout);

  const tier = user?.membershipTier ?? 'founding_free';
  const entitlementSummary = useMemo(() => buildFeatureEntitlementSummary(tier), [tier]);

  const [sex, setSex] = useState<Sex>(user?.sex ?? 'male');
  const [birthYear, setBirthYear] = useState(user?.birthYear ? String(user.birthYear) : '1994');
  const [heightCm, setHeightCm] = useState(user?.heightCm ? String(user.heightCm) : '178');
  const [weightKg, setWeightKg] = useState(user?.currentWeightKg ? String(user.currentWeightKg) : '75');
  const [hrRest, setHrRest] = useState(user?.hrRest ? String(user.hrRest) : '58');
  const [hrMax, setHrMax] = useState(user?.hrMax ? String(user.hrMax) : '192');
  const [paceInput, setPaceInput] = useState(
    user?.thresholdPaceSecPerKm ? formatPaceFromSec(user.thresholdPaceSecPerKm) : '4:30'
  );
  const [proteinFactor, setProteinFactor] = useState(
    user?.proteinTargetGPerKg ? String(user.proteinTargetGPerKg) : '1.8'
  );

  const [profileBusy, setProfileBusy] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ text: string; isError: boolean } | null>(null);
  const [hkMsg, setHkMsg] = useState<string | null>(null);
  const [hkBusy, setHkBusy] = useState(false);
  const [exportState, setExportState] = useState<ExportState>(INITIAL_EXPORT_STATE);
  const [exportShareMsg, setExportShareMsg] = useState<{ text: string; isError: boolean } | null>(null);
  const [deletionState, setDeletionState] = useState<AccountDeletionState>(INITIAL_DELETION_STATE);
  const [entitlementsExpanded, setEntitlementsExpanded] = useState(false);

  const isProfileDirtyRef = useRef(false);
  const lastUserIdRef = useRef<string | null>(user?.id ?? null);
  const hkWriteBusyRef = useRef(false);
  const deleteInFlightRef = useRef(false);
  const exportReqSeqRef = useRef(0);

  useEffect(() => {
    if (!user) {
      lastUserIdRef.current = null;
      isProfileDirtyRef.current = false;
      return;
    }
    const switchedUser = lastUserIdRef.current !== user.id;
    lastUserIdRef.current = user.id;
    // Do not clobber unsaved physiology form edits when unrelated user fields (e.g. themeMode) update.
    if (!switchedUser && isProfileDirtyRef.current) {
      return;
    }
    isProfileDirtyRef.current = false;
    setSex(user.sex ?? 'male');
    if (user.birthYear) setBirthYear(String(user.birthYear));
    if (user.heightCm) setHeightCm(String(user.heightCm));
    if (user.currentWeightKg) setWeightKg(String(user.currentWeightKg));
    if (user.hrRest) setHrRest(String(user.hrRest));
    if (user.hrMax) setHrMax(String(user.hrMax));
    if (user.thresholdPaceSecPerKm) setPaceInput(formatPaceFromSec(user.thresholdPaceSecPerKm));
    if (user.proteinTargetGPerKg) setProteinFactor(String(user.proteinTargetGPerKg));
  }, [user]);

  const handleSaveProfile = async () => {
    if (!isAuthenticated) {
      setProfileMsg({ text: '请先登录后保存个人生理参数。', isError: true });
      return;
    }
    const currentYear = new Date().getFullYear();
    const birthTrim = birthYear.trim();
    let parsedBirthYear: number | null = null;
    if (birthTrim) {
      if (!/^\d{4}$/.test(birthTrim)) {
        setProfileMsg({ text: `出生年份需为 1900–${currentYear} 之间的 4 位整数。`, isError: true });
        return;
      }
      const val = Number(birthTrim);
      if (!Number.isInteger(val) || val < 1900 || val > currentYear) {
        setProfileMsg({ text: `出生年份需在 1900–${currentYear} 之间。`, isError: true });
        return;
      }
      parsedBirthYear = val;
    }

    const heightTrim = heightCm.trim();
    let parsedHeightCm: number | null = null;
    if (heightTrim) {
      const val = Number(heightTrim);
      if (!Number.isFinite(val) || val < 80 || val > 260) {
        setProfileMsg({ text: '身高需在 80–260 cm 之间。', isError: true });
        return;
      }
      parsedHeightCm = val;
    }

    const weightTrim = weightKg.trim();
    let parsedWeightKg: number | null = null;
    if (weightTrim) {
      const val = Number(weightTrim);
      if (!Number.isFinite(val) || val < 20 || val > 300) {
        setProfileMsg({ text: '体重需在 20–300 kg 之间。', isError: true });
        return;
      }
      parsedWeightKg = val;
    }

    const parsedHrRest = Number(hrRest.trim());
    const parsedHrMax = Number(hrMax.trim());
    if (!Number.isInteger(parsedHrRest) || parsedHrRest < 30 || parsedHrRest > 120) {
      setProfileMsg({ text: '静息心率需为 30–120 bpm 整数。', isError: true });
      return;
    }
    if (!Number.isInteger(parsedHrMax) || parsedHrMax < 120 || parsedHrMax <= parsedHrRest || parsedHrMax > 230) {
      setProfileMsg({ text: '最大心率需为 120–230 bpm 整数且大于静息心率。', isError: true });
      return;
    }
    const parsedPace = paceInput.trim() ? parsePaceInputToSec(paceInput) : null;
    if (paceInput.trim() && (parsedPace === null || parsedPace < 120 || parsedPace > 900)) {
      setProfileMsg({ text: '阈值配速格式示例：4:30（120–900 秒）。', isError: true });
      return;
    }
    const parsedProtein = Number(proteinFactor.trim());
    if (!Number.isFinite(parsedProtein) || parsedProtein < 0.8 || parsedProtein > 3.5) {
      setProfileMsg({ text: '蛋白质目标系数需在 0.8–3.5 g/kg 之间。', isError: true });
      return;
    }

    setProfileBusy(true);
    setProfileMsg(null);
    try {
      await updateProfile({
        sex,
        birthYear: parsedBirthYear,
        heightCm: parsedHeightCm,
        currentWeightKg: parsedWeightKg,
        hrRest: parsedHrRest,
        hrMax: parsedHrMax,
        thresholdPaceSecPerKm: parsedPace,
        proteinTargetGPerKg: Math.round(parsedProtein * 100) / 100,
      });
      isProfileDirtyRef.current = false;
      setProfileMsg({ text: '已保存并触发服务端有氧指标重新校准。', isError: false });
    } catch (err) {
      setProfileMsg({
        text: err instanceof Error ? err.message : '保存个人资料失败',
        isError: true,
      });
    } finally {
      setProfileBusy(false);
    }
  };

  const handleHealthKitSync = async () => {
    const runtime = getAppRuntime();
    if (!runtime) {
      setHkMsg('当前环境未初始化 HealthKit 协调器。');
      return;
    }
    setHkBusy(true);
    setHkMsg(null);
    try {
      const res = await runtime.healthKitCoordinator.runIncrementalSync({ force: true });
      setHkMsg(
        res.skipped
          ? `同步已跳过：${res.reason === 'unavailable' ? '当前环境不支持 HealthKit（需 iOS 真机 Dev Client）' : '5 分钟节流窗口内已同步过'}`
          : `同步完成：拉取 ${res.data.cardioWorkouts.length} 条有氧记录`
      );
    } catch (err) {
      setHkMsg(err instanceof Error ? err.message : 'HealthKit 同步不可用');
    } finally {
      setHkBusy(false);
    }
  };

  const handleToggleHkWrite = async () => {
    if (hkWriteBusyRef.current) return;
    if (!isAuthenticated || !user) {
      setHkMsg('请先登录后切换 Apple 健康力量回写权限。');
      return;
    }
    hkWriteBusyRef.current = true;
    setHkBusy(true);
    try {
      const nextEnabled = !user.healthkitWriteEnabled;
      await updateProfile({ healthkitWriteEnabled: nextEnabled });
      setHkMsg(nextEnabled ? '已开启力量训练回写开关。' : '已关闭力量训练回写开关。');
    } catch (err) {
      setHkMsg(err instanceof Error ? err.message : '切换回写开关失败');
    } finally {
      hkWriteBusyRef.current = false;
      setHkBusy(false);
    }
  };

  const handleExport = async (format: ExportArchiveFormat) => {
    const reqSeq = ++exportReqSeqRef.current;
    setExportShareMsg(null);
    if (!insightsApi || !isAuthenticated) {
      setExportState({
        status: 'error',
        format,
        filename: null,
        previewText: null,
        byteLength: 0,
        error: '请先登录后导出个人原始档案。',
      });
      return;
    }
    const res = await runArchiveExportFlow(
      format,
      (fmt) => insightsApi.exportUserArchive(fmt),
      (nextState) => {
        if (exportReqSeqRef.current === reqSeq) {
          setExportState(nextState);
        }
      }
    );
    if (exportReqSeqRef.current !== reqSeq || !res) {
      return;
    }
    try {
      const shareRes = await shareTextArchiveFile(res.filename, res.rawText, res.format);
      if (exportReqSeqRef.current === reqSeq) {
        setExportShareMsg({ text: shareRes.message, isError: !shareRes.ok });
      }
    } catch (err) {
      if (exportReqSeqRef.current === reqSeq) {
        setExportShareMsg({
          text: err instanceof Error ? `导出分享失败：${err.message}` : '导出分享失败',
          isError: true,
        });
      }
    }
  };

  const handleConfirmDelete = async () => {
    if (deleteInFlightRef.current) return;
    deleteInFlightRef.current = true;
    try {
      const ok = await executeAccountDeletion(
        deletionState,
        async () => {
          await deleteAccount();
        },
        setDeletionState
      );
      if (ok) {
        router.replace('/auth');
      }
    } finally {
      deleteInFlightRef.current = false;
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScrollView contentContainerStyle={styles.container}>
        <Text style={[styles.eyebrow, { color: tokens.textMuted }]}>PROFILE & PREFERENCES</Text>
        <Text style={[styles.title, { color: tokens.textPrimary }]}>我的</Text>

        {/* Membership & 11 FEATURE_KEYS Entitlement Preview */}
        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <View style={styles.memberRow}>
            <Text style={[styles.memberTitle, { color: tokens.textPrimary }]}>
              {entitlementSummary.tierBadgeZh}
            </Text>
            <View style={[styles.badge, { backgroundColor: `${tokens.brandAccent}22` }]}>
              <Text style={[styles.badgeText, { color: tokens.brandAccent }]}>
                {tier === 'founding_free' ? 'Founding Beta' : tier.toUpperCase()}
              </Text>
            </View>
          </View>
          <Text style={[styles.body, tabularNumsStyle, { color: tokens.textSecondary }]}>
            已解锁 {entitlementSummary.unlockedCount}/{entitlementSummary.totalCount} 项高级权益（免费版上限：模板 {entitlementSummary.freeTierLimits.maxTemplates} 个、负荷 {entitlementSummary.freeTierLimits.loadHistoryDays} 天、身体记录 {entitlementSummary.freeTierLimits.bodyLogHistoryDays} 天、水印锁定）。
          </Text>
          <Pressable
            onPress={() => setEntitlementsExpanded((v) => !v)}
            style={[styles.secondaryBtn, { borderColor: tokens.borderSubtle }]}
          >
            <Text style={[styles.secondaryBtnText, { color: tokens.brandAccent }]}>
              {entitlementsExpanded ? '收起权益清单' : '查看全部 11 项权益明细'}
            </Text>
          </Pressable>
          {entitlementsExpanded ? (
            <View style={styles.entitlementList}>
              {entitlementSummary.rows.map((row) => (
                <View key={row.key} style={styles.entitlementRow}>
                  <Text style={[styles.entitlementLabel, { color: tokens.textPrimary }]}>
                    {row.unlocked ? '✓' : '🔒'} {row.labelZh}
                  </Text>
                  <Text style={[styles.entitlementMeta, { color: tokens.textMuted }]}>
                    {row.unlocked ? '已解锁' : (row.freeLimitNote ?? '需升级')}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>

        {/* Quick Links */}
        <View style={styles.linksRow}>
          <Pressable
            onPress={() => router.push('/exercises')}
            style={[styles.linkTile, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}
          >
            <Text style={[styles.linkTileTitle, { color: tokens.textPrimary }]}>动作库管理</Text>
            <Text style={[styles.linkTileSub, { color: tokens.textMuted }]}>自定义动作</Text>
          </Pressable>
          <Pressable
            onPress={() => router.push('/poster/studio')}
            style={[styles.linkTile, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}
          >
            <Text style={[styles.linkTileTitle, { color: tokens.textPrimary }]}>战报工坊</Text>
            <Text style={[styles.linkTileSub, { color: tokens.textMuted }]}>透明贴纸</Text>
          </Pressable>
          <Pressable
            onPress={() => router.push('/insights/body')}
            style={[styles.linkTile, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}
          >
            <Text style={[styles.linkTileTitle, { color: tokens.textPrimary }]}>身体面板</Text>
            <Text style={[styles.linkTileSub, { color: tokens.textMuted }]}>蛋白与瘦体重</Text>
          </Pressable>
        </View>

        {/* Theme Switcher */}
        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>视觉主题</Text>
          <Text style={[styles.body, { color: tokens.textSecondary }]}>
            当前：{mode === 'dark' ? '暗黑机能风 (Dark Tactical)' : '极简杂志白瓷 (Swiss Light)'}
          </Text>
          <View style={styles.twoColRow}>
            <Pressable
              onPress={() => setMode('dark')}
              style={[
                styles.themePill,
                {
                  backgroundColor: mode === 'dark' ? tokens.brandAccent : tokens.bgElevated,
                  borderColor: mode === 'dark' ? tokens.brandAccent : tokens.borderSubtle,
                },
              ]}
            >
              <Text style={[styles.themePillText, { color: mode === 'dark' ? tokens.brandAccentText : tokens.textSecondary }]}>
                暗黑机能
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setMode('light')}
              style={[
                styles.themePill,
                {
                  backgroundColor: mode === 'light' ? tokens.brandAccent : tokens.bgElevated,
                  borderColor: mode === 'light' ? tokens.brandAccent : tokens.borderSubtle,
                },
              ]}
            >
              <Text style={[styles.themePillText, { color: mode === 'light' ? tokens.brandAccentText : tokens.textSecondary }]}>
                极简白瓷
              </Text>
            </Pressable>
          </View>
        </View>

        {/* Editable Physiology Profile */}
        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>个人生理参数</Text>
          <View style={styles.sexRow}>
            {(['male', 'female', 'unspecified'] as const).map((s) => {
              const active = sex === s;
              const label = s === 'male' ? '男' : s === 'female' ? '女' : '保密';
              return (
                <Pressable
                  key={s}
                  onPress={() => {
                    isProfileDirtyRef.current = true;
                    setSex(s);
                  }}
                  style={[
                    styles.sexChip,
                    {
                      backgroundColor: active ? tokens.brandAccent : tokens.bgElevated,
                      borderColor: active ? tokens.brandAccent : tokens.borderSubtle,
                    },
                  ]}
                >
                  <Text style={[styles.themePillText, { color: active ? tokens.brandAccentText : tokens.textSecondary }]}>
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.twoColRow}>
            <View style={styles.inputCol}>
              <Text style={[styles.fieldLabel, { color: tokens.textMuted }]}>出生年份</Text>
              <TextInput
                value={birthYear}
                onChangeText={(v) => {
                  isProfileDirtyRef.current = true;
                  setBirthYear(v);
                }}
                keyboardType="number-pad"
                style={[styles.input, tabularNumsStyle, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary }]}
              />
            </View>
            <View style={styles.inputCol}>
              <Text style={[styles.fieldLabel, { color: tokens.textMuted }]}>身高 (cm)</Text>
              <TextInput
                value={heightCm}
                onChangeText={(v) => {
                  isProfileDirtyRef.current = true;
                  setHeightCm(v);
                }}
                keyboardType="decimal-pad"
                style={[styles.input, tabularNumsStyle, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary }]}
              />
            </View>
          </View>

          <View style={styles.twoColRow}>
            <View style={styles.inputCol}>
              <Text style={[styles.fieldLabel, { color: tokens.textMuted }]}>体重 (kg)</Text>
              <TextInput
                value={weightKg}
                onChangeText={(v) => {
                  isProfileDirtyRef.current = true;
                  setWeightKg(v);
                }}
                keyboardType="decimal-pad"
                style={[styles.input, tabularNumsStyle, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary }]}
              />
            </View>
            <View style={styles.inputCol}>
              <Text style={[styles.fieldLabel, { color: tokens.textMuted }]}>蛋白系数 (g/kg)</Text>
              <TextInput
                value={proteinFactor}
                onChangeText={(v) => {
                  isProfileDirtyRef.current = true;
                  setProteinFactor(v);
                }}
                keyboardType="decimal-pad"
                style={[styles.input, tabularNumsStyle, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary }]}
              />
            </View>
          </View>

          <View style={styles.twoColRow}>
            <View style={styles.inputCol}>
              <Text style={[styles.fieldLabel, { color: tokens.textMuted }]}>静息心率</Text>
              <TextInput
                value={hrRest}
                onChangeText={(v) => {
                  isProfileDirtyRef.current = true;
                  setHrRest(v);
                }}
                keyboardType="number-pad"
                style={[styles.input, tabularNumsStyle, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary }]}
              />
            </View>
            <View style={styles.inputCol}>
              <Text style={[styles.fieldLabel, { color: tokens.textMuted }]}>最大心率</Text>
              <TextInput
                value={hrMax}
                onChangeText={(v) => {
                  isProfileDirtyRef.current = true;
                  setHrMax(v);
                }}
                keyboardType="number-pad"
                style={[styles.input, tabularNumsStyle, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary }]}
              />
            </View>
          </View>

          <View style={styles.inputCol}>
            <Text style={[styles.fieldLabel, { color: tokens.textMuted }]}>阈值配速 (mm:ss)</Text>
            <TextInput
              value={paceInput}
              onChangeText={(v) => {
                isProfileDirtyRef.current = true;
                setPaceInput(v);
              }}
              placeholder="4:30"
              placeholderTextColor={tokens.textMuted}
              style={[styles.input, tabularNumsStyle, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary }]}
            />
          </View>

          {profileMsg ? (
            <Text style={[styles.msgText, { color: profileMsg.isError ? tokens.semanticDanger : tokens.brandAccent }]}>
              {profileMsg.text}
            </Text>
          ) : null}
          <Pressable
            onPress={() => void handleSaveProfile()}
            disabled={profileBusy}
            style={[styles.button, { backgroundColor: tokens.brandAccent }]}
          >
            <Text style={[styles.buttonText, { color: tokens.brandAccentText }]}>
              {profileBusy ? '保存中…' : '保存生理参数'}
            </Text>
          </Pressable>
        </View>

        {/* Apple HealthKit Settings */}
        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>Apple HealthKit 同步</Text>
          <Text style={[styles.body, { color: tokens.textSecondary }]}>
            力量课回写开关：{user?.healthkitWriteEnabled ? '已开启（仍需手动确认）' : '默认关闭'}
          </Text>
          {hkMsg ? <Text style={[styles.msgText, { color: tokens.semanticCardioText }]}>{hkMsg}</Text> : null}
          <View style={styles.twoColRow}>
            <Pressable
              onPress={() => void handleHealthKitSync()}
              disabled={hkBusy}
              style={[styles.secondaryBtn, { flex: 1, borderColor: tokens.borderSubtle }]}
            >
              <Text style={[styles.secondaryBtnText, { color: tokens.semanticCardioText }]}>
                {hkBusy ? '同步中…' : '立即读取有氧'}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => void handleToggleHkWrite()}
              disabled={hkBusy}
              style={[styles.secondaryBtn, { flex: 1, borderColor: tokens.borderSubtle }]}
            >
              <Text style={[styles.secondaryBtnText, { color: tokens.textPrimary }]}>
                {user?.healthkitWriteEnabled ? '关闭回写' : '开启回写'}
              </Text>
            </Pressable>
          </View>
        </View>

        {/* GDPR Raw Data Export */}
        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>原始训练数据导出</Text>
          <Text style={[styles.body, { color: tokens.textSecondary }]}>
            导出全部力量组、有氧摘要、负荷快照、PR 与身体记录，支持 JSON 与 CSV（已做表格公式注入防护）。
          </Text>
          <View style={styles.twoColRow}>
            <Pressable
              onPress={() => void handleExport('json')}
              disabled={exportState.status === 'exporting'}
              style={[styles.secondaryBtn, { flex: 1, borderColor: tokens.borderSubtle }]}
            >
              <Text style={[styles.secondaryBtnText, { color: tokens.brandAccent }]}>
                {exportState.status === 'exporting' && exportState.format === 'json' ? '导出中…' : '导出 JSON'}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => void handleExport('csv')}
              disabled={exportState.status === 'exporting'}
              style={[styles.secondaryBtn, { flex: 1, borderColor: tokens.borderSubtle }]}
            >
              <Text style={[styles.secondaryBtnText, { color: tokens.semanticCardioText }]}>
                {exportState.status === 'exporting' && exportState.format === 'csv' ? '导出中…' : '导出 CSV'}
              </Text>
            </Pressable>
          </View>
          {exportState.status === 'ready' ? (
            <Text style={[styles.msgText, tabularNumsStyle, { color: tokens.brandAccent }]}>
              已就绪：{exportState.filename}（{exportState.byteLength} 字节）
            </Text>
          ) : exportState.status === 'error' ? (
            <Text style={[styles.msgText, { color: tokens.semanticDanger }]}>{exportState.error}</Text>
          ) : null}
          {exportShareMsg ? (
            <Text
              style={[
                styles.msgText,
                { color: exportShareMsg.isError ? tokens.semanticDanger : tokens.textSecondary },
              ]}
            >
              {exportShareMsg.text}
            </Text>
          ) : null}
        </View>

        {/* Auth & Account Deletion */}
        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>账号与安全</Text>
          {isAuthenticated ? (
            <>
              <Text style={[styles.body, { color: tokens.textSecondary }]}>
                已登录账号：{user?.phoneMasked ?? user?.nickname ?? 'Apple 用户'}
              </Text>
              <Pressable
                onPress={() =>
                  void logout()
                    .then(() => router.replace('/auth'))
                    .catch(() => router.replace('/auth'))
                }
                style={[styles.secondaryBtn, { borderColor: tokens.borderSubtle }]}
              >
                <Text style={[styles.secondaryBtnText, { color: tokens.textPrimary }]}>退出登录</Text>
              </Pressable>
              <Pressable
                onPress={() => setDeletionState((s) => openDeletionStep1(s))}
                style={[styles.dangerOutlineBtn, { borderColor: tokens.semanticDanger }]}
              >
                <Text style={[styles.dangerText, { color: tokens.semanticDanger }]}>注销账号</Text>
              </Pressable>
            </>
          ) : (
            <Pressable
              onPress={() => router.push('/auth')}
              style={[styles.button, { backgroundColor: tokens.brandAccent }]}
            >
              <Text style={[styles.buttonText, { color: tokens.brandAccentText }]}>登录 / 注册账号</Text>
            </Pressable>
          )}
        </View>

        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>运动科学非医疗声明</Text>
          <Text style={[styles.disclaimer, { color: tokens.textSecondary }]}>
            {NON_MEDICAL_DISCLAIMER_ZH}
          </Text>
        </View>
      </ScrollView>

      {/* Double-confirm Account Deletion Modal */}
      <Modal
        visible={deletionState.step !== 'idle' && deletionState.step !== 'deleted'}
        transparent
        animationType="fade"
        onRequestClose={() => setDeletionState((s) => cancelAccountDeletion(s))}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalCard,
              { backgroundColor: tokens.bgElevated, borderColor: tokens.semanticDanger },
            ]}
          >
            {deletionState.step === 'confirm_step_1' ? (
              <>
                <Text style={[styles.modalTitle, { color: tokens.semanticDanger }]}>
                  注销账号（第 1/2 步）
                </Text>
                <Text style={[styles.body, { color: tokens.textPrimary }]}>
                  注销后将立即撤销所有登录令牌，并进入 30 天冷静期软删除（到期彻底清除数据）。请确认您已导出需要的历史档案。
                </Text>
                <View style={styles.twoColRow}>
                  <Pressable
                    onPress={() => setDeletionState((s) => cancelAccountDeletion(s))}
                    style={[styles.secondaryBtn, { flex: 1, borderColor: tokens.borderSubtle }]}
                  >
                    <Text style={[styles.secondaryBtnText, { color: tokens.textPrimary }]}>取消</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setDeletionState((s) => advanceDeletionToStep2(s))}
                    style={[styles.dangerSolidBtn, { flex: 1, backgroundColor: tokens.semanticDanger }]}
                  >
                    <Text style={[styles.dangerSolidText, { color: getContrastTextOn(tokens.semanticDanger) }]}>继续确认</Text>
                  </Pressable>
                </View>
              </>
            ) : (
              <>
                <Text style={[styles.modalTitle, { color: tokens.semanticDanger }]}>
                  最终确认注销（第 2/2 步）
                </Text>
                <Text style={[styles.body, { color: tokens.textSecondary }]}>
                  请输入「注销」或「DELETE」并勾选知情确认：
                </Text>
                <TextInput
                  value={deletionState.confirmationInput}
                  onChangeText={(val) => setDeletionState((s) => updateDeletionInput(s, val))}
                  placeholder="输入 注销 或 DELETE"
                  placeholderTextColor={tokens.textMuted}
                  style={[styles.input, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle, color: tokens.textPrimary }]}
                />
                <Pressable
                  onPress={() =>
                    setDeletionState((s) => updateDeletionAcknowledged(s, !s.acknowledged))
                  }
                  style={[styles.ackRow, { borderColor: tokens.borderSubtle }]}
                >
                  <Text style={[styles.ackText, { color: tokens.textPrimary }]}>
                    {deletionState.acknowledged ? '☑' : '☐'} 我已知晓注销将撤销全部会话并清空本地缓存
                  </Text>
                </Pressable>
                {deletionState.error ? (
                  <Text style={[styles.msgText, { color: tokens.semanticDanger }]}>
                    {deletionState.error}
                  </Text>
                ) : null}
                <View style={styles.twoColRow}>
                  <Pressable
                    onPress={() => setDeletionState((s) => cancelAccountDeletion(s))}
                    disabled={deletionState.step === 'deleting'}
                    style={[styles.secondaryBtn, { flex: 1, borderColor: tokens.borderSubtle }]}
                  >
                    <Text style={[styles.secondaryBtnText, { color: tokens.textPrimary }]}>返回</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void handleConfirmDelete()}
                    disabled={!canSubmitAccountDeletion(deletionState)}
                    style={[
                      styles.dangerSolidBtn,
                      {
                        flex: 1,
                        backgroundColor: tokens.semanticDanger,
                        opacity: canSubmitAccountDeletion(deletionState) ? 1 : 0.45,
                      },
                    ]}
                  >
                    <Text style={[styles.dangerSolidText, { color: getContrastTextOn(tokens.semanticDanger) }]}>
                      {deletionState.step === 'deleting' ? '注销中…' : '确认注销账号'}
                    </Text>
                  </Pressable>
                </View>
              </>
            )}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 14, paddingBottom: 38 },
  eyebrow: { fontSize: 11, fontWeight: '600', letterSpacing: 1 },
  title: { fontSize: 28, fontWeight: '800' },
  card: { borderRadius: 18, borderWidth: 1, padding: 16, gap: 10 },
  memberRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  memberTitle: { fontSize: 18, fontWeight: '800' },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  badgeText: { fontSize: 11, fontWeight: '700' },
  body: { fontSize: 13, lineHeight: 19 },
  entitlementList: { gap: 6, marginTop: 4 },
  entitlementRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  entitlementLabel: { fontSize: 12, fontWeight: '600', flex: 1 },
  entitlementMeta: { fontSize: 11 },
  linksRow: { flexDirection: 'row', gap: 8 },
  linkTile: {
    flex: 1,
    minHeight: 68,
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
    justifyContent: 'center',
    gap: 2,
  },
  linkTileTitle: { fontSize: 13, fontWeight: '800' },
  linkTileSub: { fontSize: 11 },
  sectionTitle: { fontSize: 16, fontWeight: '800' },
  twoColRow: { flexDirection: 'row', gap: 8 },
  themePill: {
    flex: 1,
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  themePillText: { fontSize: 13, fontWeight: '700' },
  sexRow: { flexDirection: 'row', gap: 8 },
  sexChip: {
    flex: 1,
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inputCol: { flex: 1, gap: 4 },
  fieldLabel: { fontSize: 11, fontWeight: '600' },
  input: {
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    fontSize: 14,
  },
  msgText: { fontSize: 12, fontWeight: '700', lineHeight: 17 },
  button: {
    minHeight: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  buttonText: { fontSize: 14, fontWeight: '800' },
  secondaryBtn: {
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  secondaryBtnText: { fontSize: 13, fontWeight: '700' },
  dangerOutlineBtn: {
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dangerText: { fontSize: 13, fontWeight: '800' },
  dangerSolidBtn: {
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dangerSolidText: { fontSize: 13, fontWeight: '800' },
  disclaimer: { fontSize: 11, lineHeight: 17 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.68)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: { borderRadius: 20, borderWidth: 1, padding: 18, gap: 12 },
  modalTitle: { fontSize: 18, fontWeight: '800' },
  ackRow: { minHeight: MIN_TOUCH_TARGET_PT, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, justifyContent: 'center' },
  ackText: { fontSize: 12, lineHeight: 17 },
});
