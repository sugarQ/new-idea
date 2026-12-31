import React, { useMemo, useRef, useState } from 'react';
import {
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
import { ScreenHeader } from '@/components/ScreenHeader';
import {
  NON_MEDICAL_DISCLAIMER_ZH,
  TRAINING_GOALS,
  estimateHrMax,
  formatPaceFromSec,
  validateAndBuildOnboardingPayload,
  type OnboardingDraft,
  type PrimaryTrainingGoal,
} from '@/features/onboarding/physiology';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import { captureException } from '@/services/error-monitor';
import { trackEvent } from '@/services/telemetry';
import { useAuthStore } from '@/store/authStore';
import { useTheme } from '@/theme/ThemeProvider';
import { getContrastTextOn, tabularNumsStyle } from '@/theme/tokens';

const SEX_LABELS: ReadonlyArray<{ id: Sex; labelZh: string }> = [
  { id: 'male', labelZh: '男' },
  { id: 'female', labelZh: '女' },
  { id: 'unspecified', labelZh: '暂不填写' },
];

export default function OnboardingScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const user = useAuthStore((s) => s.user);
  const completeOnboarding = useAuthStore((s) => s.completeOnboarding);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const [step, setStep] = useState<'physiology' | 'healthkit'>('physiology');
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [hkStatusMessage, setHkStatusMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof OnboardingDraft, string>>>({});

  const currentYear = new Date().getUTCFullYear();
  const maxBirthYear = currentYear - 10;

  const saveInFlightRef = useRef(false);
  const hkInFlightRef = useRef(false);
  const hkPermissionTrackedRef = useRef(false);
  const onboardingEventSentRef = useRef(false);
  const [hkBusy, setHkBusy] = useState(false);
  const [hkIsError, setHkIsError] = useState(false);

  const emitOnboardingCompleted = (skippedHealthkit: boolean) => {
    if (onboardingEventSentRef.current) return;
    onboardingEventSentRef.current = true;
    trackEvent({
      eventName: 'onboarding_completed',
      occurredAt: new Date().toISOString(),
      properties: {
        skipped_healthkit: skippedHealthkit,
        has_physiology_profile: isAuthenticated,
      },
    });
  };

  const [draft, setDraft] = useState<OnboardingDraft>(() => {
    const rawBirthYear = user?.birthYear;
    const validUserBirthYear =
      typeof rawBirthYear === 'number' &&
      Number.isInteger(rawBirthYear) &&
      rawBirthYear >= 1900 &&
      rawBirthYear <= maxBirthYear
        ? rawBirthYear
        : null;
    const initialYear = validUserBirthYear ?? 1994;
    const autoInitialHrMax = estimateHrMax(initialYear, currentYear);
    const savedHrMax = user?.hrMax;
    const hasSavedHrMax = typeof savedHrMax === 'number' && Number.isFinite(savedHrMax);
    const safeInitialHrMax = hasSavedHrMax ? savedHrMax : autoInitialHrMax;
    const hrMaxOverridden =
      hasSavedHrMax && (validUserBirthYear === null || safeInitialHrMax !== autoInitialHrMax);
    return {
      nickname: user?.nickname ?? '铁步训练者',
      sex: user?.sex ?? 'male',
      birthYear: String(initialYear),
      heightCm: user?.heightCm ? String(user.heightCm) : '175',
      currentWeightKg: user?.currentWeightKg ? String(user.currentWeightKg) : '75',
      primaryGoal: 'hybrid' as PrimaryTrainingGoal,
      hrRest: String(user?.hrRest ?? 58),
      hrMax: String(safeInitialHrMax),
      hrMaxOverridden,
      thresholdPaceSecPerKm: user?.thresholdPaceSecPerKm
        ? formatPaceFromSec(user.thresholdPaceSecPerKm)
        : '4:45',
      proteinTargetGPerKg: String(user?.proteinTargetGPerKg ?? 1.8),
    };
  });

  const autoHrMax = useMemo(() => {
    const year = Number(draft.birthYear.trim());
    if (!Number.isInteger(year) || year < 1900 || year > maxBirthYear) return 190;
    return estimateHrMax(year, currentYear);
  }, [draft.birthYear, currentYear, maxBirthYear]);

  const handleSavePhysiology = async () => {
    if (saveInFlightRef.current || saving) return;
    setSubmitError(null);
    const result = validateAndBuildOnboardingPayload(draft);
    if (!result.valid || !result.payload) {
      setFieldErrors(result.errors);
      return;
    }
    setFieldErrors({});

    if (!isAuthenticated) {
      setStep('healthkit');
      return;
    }

    saveInFlightRef.current = true;
    setSaving(true);
    try {
      await completeOnboarding(result.payload);
      setStep('healthkit');
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : '保存档案失败');
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  };

  const handleAuthorizeHealthKit = async () => {
    if (hkInFlightRef.current || hkBusy) return;
    const runtime = getAppRuntime();
    if (!runtime) {
      if (!hkPermissionTrackedRef.current) {
        hkPermissionTrackedRef.current = true;
        trackEvent({
          eventName: 'healthkit_permission_result',
          occurredAt: new Date().toISOString(),
          properties: {
            granted: false,
            status: 'unavailable',
            write_enabled: false,
          },
        });
      }
      setHkIsError(false);
      setHkStatusMessage('当前环境无法调用 Apple HealthKit，已自动跳过，后续可在「我的」页开启。');
      return;
    }
    hkInFlightRef.current = true;
    setHkBusy(true);
    setHkIsError(false);
    setHkStatusMessage(null);
    try {
      const perm = await runtime.healthKitAdapter.requestPermissions();
      hkPermissionTrackedRef.current = true;
      trackEvent({
        eventName: 'healthkit_permission_result',
        occurredAt: new Date().toISOString(),
        properties: {
          granted: perm.granted,
          status: perm.status,
          write_enabled: perm.writeGranted,
        },
      });
      if (perm.granted) {
        emitOnboardingCompleted(false);
        setHkStatusMessage('已获得 HealthKit 读取/写入授权。');
        router.replace('/(tabs)/today');
      } else if (perm.status === 'unavailable') {
        setHkStatusMessage('当前设备未启用 HealthKit 原生能力（需 iOS 真机 Dev Client / TestFlight）。');
      } else {
        setHkStatusMessage('未授予 HealthKit 权限，你仍可随时通过 .fit/.gpx 导入有氧数据。');
      }
    } catch (err) {
      captureException(err, { tags: { stage: 'healthkit_permission' } });
      setHkIsError(true);
      setHkStatusMessage(err instanceof Error ? err.message : '请求 HealthKit 权限失败，请稍后重试。');
    } finally {
      hkInFlightRef.current = false;
      setHkBusy(false);
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader
        title={step === 'physiology' ? '建立生理档案' : '连接 Apple 健康'}
        eyebrow={step === 'physiology' ? 'ONBOARDING · 1 / 2' : 'ONBOARDING · 2 / 2'}
        showBack={step === 'healthkit'}
        onBack={() => setStep('physiology')}
      />
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        {step === 'physiology' ? (
          <>
            <View
              style={[
                styles.disclaimerBox,
                {
                  backgroundColor: `${tokens.semanticCaution}16`,
                  borderColor: `${tokens.semanticCaution}55`,
                },
              ]}
            >
              <Text style={[styles.disclaimerTitle, { color: tokens.semanticCaution }]}>
                运动科学声明（非医疗建议）
              </Text>
              <Text style={[styles.disclaimerText, { color: tokens.textSecondary }]}>
                {NON_MEDICAL_DISCLAIMER_ZH}
              </Text>
            </View>

            <View
              style={[
                styles.card,
                { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
              ]}
            >
              <Text style={[styles.label, { color: tokens.textSecondary }]}>昵称</Text>
              <TextInput
                value={draft.nickname}
                onChangeText={(v) => setDraft((d) => ({ ...d, nickname: v }))}
                placeholder="你的训练代号"
                placeholderTextColor={tokens.textMuted}
                style={[
                  styles.input,
                  { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
                ]}
              />
              {fieldErrors.nickname ? (
                <Text style={[styles.err, { color: tokens.semanticDanger }]}>{fieldErrors.nickname}</Text>
              ) : null}

              <Text style={[styles.label, { color: tokens.textSecondary }]}>生理性别（用于 TRIMP 性别系数）</Text>
              <View style={styles.chipRow}>
                {SEX_LABELS.map((item) => {
                  const active = draft.sex === item.id;
                  return (
                    <Pressable
                      key={item.id}
                      onPress={() => setDraft((d) => ({ ...d, sex: item.id }))}
                      style={[
                        styles.chip,
                        {
                          backgroundColor: active ? tokens.brandAccent : tokens.bgElevated,
                          borderColor: active ? tokens.brandAccent : tokens.borderSubtle,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          { color: active ? tokens.brandAccentText : tokens.textPrimary },
                        ]}
                      >
                        {item.labelZh}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <View style={styles.row2}>
                <View style={styles.col}>
                  <Text style={[styles.label, { color: tokens.textSecondary }]}>出生年份</Text>
                  <TextInput
                    value={draft.birthYear}
                    onChangeText={(v) =>
                      setDraft((d) => {
                        const clean = v.replace(/\D/g, '').slice(0, 4);
                        const yr = Number(clean);
                        const canEstimate =
                          clean.length === 4 &&
                          Number.isInteger(yr) &&
                          yr >= 1900 &&
                          yr <= maxBirthYear;
                        return {
                          ...d,
                          birthYear: clean,
                          hrMax:
                            d.hrMaxOverridden || !canEstimate
                              ? d.hrMax
                              : String(estimateHrMax(yr, currentYear)),
                        };
                      })
                    }
                    keyboardType="number-pad"
                    style={[
                      styles.input,
                      tabularNumsStyle,
                      { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
                    ]}
                  />
                  {fieldErrors.birthYear ? (
                    <Text style={[styles.err, { color: tokens.semanticDanger }]}>{fieldErrors.birthYear}</Text>
                  ) : null}
                </View>
                <View style={styles.col}>
                  <Text style={[styles.label, { color: tokens.textSecondary }]}>身高 (cm)</Text>
                  <TextInput
                    value={draft.heightCm}
                    onChangeText={(v) => setDraft((d) => ({ ...d, heightCm: v }))}
                    keyboardType="decimal-pad"
                    style={[
                      styles.input,
                      tabularNumsStyle,
                      { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
                    ]}
                  />
                  {fieldErrors.heightCm ? (
                    <Text style={[styles.err, { color: tokens.semanticDanger }]}>{fieldErrors.heightCm}</Text>
                  ) : null}
                </View>
              </View>

              <View style={styles.row2}>
                <View style={styles.col}>
                  <Text style={[styles.label, { color: tokens.textSecondary }]}>体重 (kg)</Text>
                  <TextInput
                    value={draft.currentWeightKg}
                    onChangeText={(v) => setDraft((d) => ({ ...d, currentWeightKg: v }))}
                    keyboardType="decimal-pad"
                    style={[
                      styles.input,
                      tabularNumsStyle,
                      { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
                    ]}
                  />
                  {fieldErrors.currentWeightKg ? (
                    <Text style={[styles.err, { color: tokens.semanticDanger }]}>
                      {fieldErrors.currentWeightKg}
                    </Text>
                  ) : null}
                </View>
                <View style={styles.col}>
                  <Text style={[styles.label, { color: tokens.textSecondary }]}>蛋白目标 (g/kg)</Text>
                  <TextInput
                    value={draft.proteinTargetGPerKg}
                    onChangeText={(v) => setDraft((d) => ({ ...d, proteinTargetGPerKg: v }))}
                    keyboardType="decimal-pad"
                    style={[
                      styles.input,
                      tabularNumsStyle,
                      { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
                    ]}
                  />
                  {fieldErrors.proteinTargetGPerKg ? (
                    <Text style={[styles.err, { color: tokens.semanticDanger }]}>
                      {fieldErrors.proteinTargetGPerKg}
                    </Text>
                  ) : null}
                </View>
              </View>

              <View style={styles.row2}>
                <View style={styles.col}>
                  <Text style={[styles.label, { color: tokens.textSecondary }]}>静息心率 (bpm)</Text>
                  <TextInput
                    value={draft.hrRest}
                    onChangeText={(v) => setDraft((d) => ({ ...d, hrRest: v.replace(/\D/g, '').slice(0, 3) }))}
                    keyboardType="number-pad"
                    style={[
                      styles.input,
                      tabularNumsStyle,
                      { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
                    ]}
                  />
                  {fieldErrors.hrRest ? (
                    <Text style={[styles.err, { color: tokens.semanticDanger }]}>{fieldErrors.hrRest}</Text>
                  ) : null}
                </View>
                <View style={styles.col}>
                  <Text style={[styles.label, { color: tokens.textSecondary }]}>
                    最大心率（默认 {autoHrMax}）
                  </Text>
                  <TextInput
                    value={draft.hrMaxOverridden ? draft.hrMax : String(autoHrMax)}
                    onChangeText={(v) =>
                      setDraft((d) => ({
                        ...d,
                        hrMax: v.replace(/\D/g, '').slice(0, 3),
                        hrMaxOverridden: true,
                      }))
                    }
                    keyboardType="number-pad"
                    style={[
                      styles.input,
                      tabularNumsStyle,
                      { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
                    ]}
                  />
                  {fieldErrors.hrMax ? (
                    <Text style={[styles.err, { color: tokens.semanticDanger }]}>{fieldErrors.hrMax}</Text>
                  ) : null}
                </View>
              </View>

              <Text style={[styles.formulaHint, { color: tokens.textMuted }]}>
                默认最大心率采用 Tanaka 公式估算：208 − 0.7 × 年龄（可手动覆盖，需大于静息心率）。
              </Text>

              <Text style={[styles.label, { color: tokens.textSecondary }]}>
                乳酸阈配速（选填，如 4:45 /km）
              </Text>
              <TextInput
                value={draft.thresholdPaceSecPerKm}
                onChangeText={(v) => setDraft((d) => ({ ...d, thresholdPaceSecPerKm: v }))}
                placeholder="例如 4:45 或 285"
                placeholderTextColor={tokens.textMuted}
                style={[
                  styles.input,
                  tabularNumsStyle,
                  { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
                ]}
              />
              {fieldErrors.thresholdPaceSecPerKm ? (
                <Text style={[styles.err, { color: tokens.semanticDanger }]}>
                  {fieldErrors.thresholdPaceSecPerKm}
                </Text>
              ) : null}

              <Text style={[styles.label, { color: tokens.textSecondary }]}>主训练目标</Text>
              <View style={styles.goalGrid}>
                {TRAINING_GOALS.map((g) => {
                  const active = draft.primaryGoal === g.id;
                  return (
                    <Pressable
                      key={g.id}
                      onPress={() => setDraft((d) => ({ ...d, primaryGoal: g.id }))}
                      style={[
                        styles.goalCard,
                        {
                          backgroundColor: active ? `${tokens.brandAccent}1F` : tokens.bgElevated,
                          borderColor: active ? tokens.brandAccent : tokens.borderSubtle,
                        },
                      ]}
                    >
                      <Text style={[styles.goalTitle, { color: tokens.textPrimary }]}>{g.labelZh}</Text>
                      <Text style={[styles.goalDesc, { color: tokens.textSecondary }]}>{g.descZh}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {submitError ? (
              <Text style={[styles.err, { color: tokens.semanticDanger }]}>{submitError}</Text>
            ) : null}

            <Pressable
              onPress={() => void handleSavePhysiology()}
              disabled={saving}
              style={[styles.primaryBtn, { backgroundColor: tokens.brandAccent }]}
            >
              <Text style={[styles.primaryBtnText, { color: tokens.brandAccentText }]}>
                {saving ? '保存中…' : '保存并继续'}
              </Text>
            </Pressable>
          </>
        ) : (
          <View
            style={[
              styles.card,
              { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
            ]}
          >
            <Text style={[styles.hkTitle, { color: tokens.textPrimary }]}>
              同步 Apple HealthKit（可选）
            </Text>
            <Text style={[styles.hkBody, { color: tokens.textSecondary }]}>
              授权后可增量读取有氧记录、静息心率、HRV 与体重变化，并在你确认时将力量课回写至系统健康。数据绝不用于广告或第三方追踪。
            </Text>

            {hkStatusMessage ? (
              <Text
                style={[
                  styles.hkStatus,
                  { color: hkIsError ? tokens.semanticDanger : tokens.semanticCardio },
                ]}
              >
                {hkStatusMessage}
              </Text>
            ) : null}

            <Pressable
              onPress={() => void handleAuthorizeHealthKit()}
              disabled={hkBusy}
              style={[styles.primaryBtn, { backgroundColor: tokens.semanticCardio }]}
            >
              <Text style={[styles.primaryBtnText, { color: getContrastTextOn(tokens.semanticCardio) }]}>
                {hkBusy ? '授权中…' : '开启 HealthKit 同步'}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                if (!hkPermissionTrackedRef.current) {
                  hkPermissionTrackedRef.current = true;
                  trackEvent({
                    eventName: 'healthkit_permission_result',
                    occurredAt: new Date().toISOString(),
                    properties: {
                      granted: false,
                      status: 'skipped',
                      write_enabled: false,
                    },
                  });
                }
                emitOnboardingCompleted(true);
                router.replace('/(tabs)/today');
              }}
              style={[styles.skipBtn, { borderColor: tokens.borderSubtle }]}
            >
              <Text style={[styles.skipBtnText, { color: tokens.textSecondary }]}>
                跳过，稍后在设置中开启
              </Text>
            </Pressable>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 14, paddingBottom: 40 },
  disclaimerBox: { borderRadius: 14, borderWidth: 1, padding: 12, gap: 4 },
  disclaimerTitle: { fontSize: 12, fontWeight: '700' },
  disclaimerText: { fontSize: 12, lineHeight: 18 },
  card: { borderRadius: 18, borderWidth: 1, padding: 16, gap: 10 },
  label: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  input: { minHeight: 44, borderRadius: 10, borderWidth: 1, paddingHorizontal: 12, fontSize: 15 },
  row2: { flexDirection: 'row', gap: 10 },
  col: { flex: 1, gap: 6 },
  chipRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  chip: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 16,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipText: { fontSize: 13, fontWeight: '700' },
  formulaHint: { fontSize: 11, lineHeight: 16 },
  goalGrid: { gap: 8 },
  goalCard: { minHeight: 54, borderRadius: 12, borderWidth: 1, padding: 12, gap: 2 },
  goalTitle: { fontSize: 14, fontWeight: '700' },
  goalDesc: { fontSize: 12 },
  err: { fontSize: 12, fontWeight: '600' },
  primaryBtn: {
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: { fontSize: 15, fontWeight: '800' },
  hkTitle: { fontSize: 19, fontWeight: '800' },
  hkBody: { fontSize: 13, lineHeight: 20 },
  hkStatus: { fontSize: 13, fontWeight: '600', lineHeight: 19 },
  skipBtn: {
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  skipBtnText: { fontSize: 14, fontWeight: '600' },
});
