import React, { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ScreenHeader } from '@/components/ScreenHeader';
import { useAuthStore } from '@/store/authStore';
import { useTheme } from '@/theme/ThemeProvider';
import { tabularNumsStyle } from '@/theme/tokens';

function normalizeChinaPhone(raw: string): string {
  const digits = raw.replace(/[\s-]/g, '');
  if (digits.startsWith('+')) return digits;
  if (/^1\d{10}$/.test(digits)) return `+86${digits}`;
  return digits;
}

export default function AuthScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const sendSmsOtp = useAuthStore((s) => s.sendSmsOtp);
  const loginWithSms = useAuthStore((s) => s.loginWithSms);
  const loginWithApple = useAuthStore((s) => s.loginWithApple);
  const isLoading = useAuthStore((s) => s.isLoading);
  const authError = useAuthStore((s) => s.authError);
  const clearError = useAuthStore((s) => s.clearError);

  const [phoneInput, setPhoneInput] = useState('');
  const [otpInput, setOtpInput] = useState('');
  const [cooldownSec, setCooldownSec] = useState(0);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const authInFlightRef = useRef(false);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldownSec]);

  const handleSendOtp = async () => {
    clearError();
    setLocalError(null);
    setStatusMessage(null);
    const normalized = normalizeChinaPhone(phoneInput);
    if (!/^\+[1-9]\d{6,14}$/.test(normalized)) {
      setLocalError('请输入有效的手机号（如 13800138000 或 +8613800138000）');
      return;
    }

    setSendingOtp(true);
    try {
      const res = await sendSmsOtp(normalized);
      setCooldownSec(res.cooldownSec || 60);
      setStatusMessage(`验证码已发送，有效期 ${Math.round(res.expiresInSec / 60)} 分钟`);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : '验证码发送失败');
    } finally {
      setSendingOtp(false);
    }
  };

  const handleVerifyOtp = async () => {
    if (authInFlightRef.current) return;
    clearError();
    setLocalError(null);
    const normalized = normalizeChinaPhone(phoneInput);
    if (!/^\+[1-9]\d{6,14}$/.test(normalized)) {
      setLocalError('请输入有效的手机号');
      return;
    }
    if (!/^\d{6}$/.test(otpInput.trim())) {
      setLocalError('请输入 6 位数字验证码');
      return;
    }

    authInFlightRef.current = true;
    try {
      await loginWithSms(normalized, otpInput.trim());
      const nextDone = useAuthStore.getState().hasCompletedOnboarding;
      router.replace(nextDone ? '/(tabs)/today' : '/onboarding');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : '验证失败，请重试');
    } finally {
      authInFlightRef.current = false;
    }
  };

  const handleAppleSignIn = async () => {
    if (authInFlightRef.current) return;
    clearError();
    setLocalError(null);
    authInFlightRef.current = true;
    try {
      await loginWithApple();
      const nextDone = useAuthStore.getState().hasCompletedOnboarding;
      router.replace(nextDone ? '/(tabs)/today' : '/onboarding');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Apple 登录失败');
    } finally {
      authInFlightRef.current = false;
    }
  };

  const displayedError = localError ?? authError;

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader title="登录铁步" eyebrow="FORGESTRIDE · ACCOUNT" />
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
          <View style={styles.hero}>
            <Text style={[styles.heroTitle, { color: tokens.textPrimary }]}>
              铁步 ForgeStride
            </Text>
            <Text style={[styles.heroSub, { color: tokens.textSecondary }]}>
              力量与耐力双轨科学训练台 · 登录后开启云端同步、模板备份与历史趋势。
            </Text>
          </View>

          <Pressable
            onPress={() => void handleAppleSignIn()}
            disabled={isLoading}
            style={[
              styles.appleBtn,
              {
                backgroundColor: tokens.mode === 'dark' ? '#FFFFFF' : '#111318',
              },
            ]}
          >
            <Text
              style={[
                styles.appleBtnText,
                { color: tokens.mode === 'dark' ? '#0A0B0E' : '#FFFFFF' },
              ]}
            >
                通过 Apple 登录
            </Text>
          </Pressable>

          <View style={styles.dividerRow}>
            <View style={[styles.dividerLine, { backgroundColor: tokens.borderSubtle }]} />
            <Text style={[styles.dividerText, { color: tokens.textMuted }]}>
              或使用中国大陆手机号
            </Text>
            <View style={[styles.dividerLine, { backgroundColor: tokens.borderSubtle }]} />
          </View>

          <View
            style={[
              styles.card,
              { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
            ]}
          >
            <Text style={[styles.label, { color: tokens.textSecondary }]}>手机号</Text>
            <TextInput
              value={phoneInput}
              onChangeText={setPhoneInput}
              placeholder="例如 13800138000 或 +8613800138000"
              placeholderTextColor={tokens.textMuted}
              keyboardType="phone-pad"
              autoCapitalize="none"
              style={[
                styles.input,
                {
                  backgroundColor: tokens.bgElevated,
                  borderColor: tokens.borderSubtle,
                  color: tokens.textPrimary,
                },
              ]}
            />

            <Text style={[styles.label, { color: tokens.textSecondary }]}>6 位验证码</Text>
            <View style={styles.otpRow}>
              <TextInput
                value={otpInput}
                onChangeText={(text) => setOtpInput(text.replace(/\D/g, '').slice(0, 6))}
                placeholder="请输入 6 位数字"
                placeholderTextColor={tokens.textMuted}
                keyboardType="number-pad"
                maxLength={6}
                style={[
                  styles.input,
                  styles.otpInput,
                  tabularNumsStyle,
                  {
                    backgroundColor: tokens.bgElevated,
                    borderColor: tokens.borderSubtle,
                    color: tokens.textPrimary,
                  },
                ]}
              />
              <Pressable
                onPress={() => void handleSendOtp()}
                disabled={sendingOtp || cooldownSec > 0}
                style={[
                  styles.sendBtn,
                  {
                    backgroundColor:
                      cooldownSec > 0 ? tokens.bgElevated : `${tokens.brandAccent}22`,
                    borderColor: cooldownSec > 0 ? tokens.borderSubtle : tokens.brandAccent,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.sendBtnText,
                    tabularNumsStyle,
                    { color: cooldownSec > 0 ? tokens.textMuted : tokens.brandAccent },
                  ]}
                >
                  {sendingOtp
                    ? '发送中…'
                    : cooldownSec > 0
                      ? `${cooldownSec}s 后重发`
                      : '获取验证码'}
                </Text>
              </Pressable>
            </View>

            {statusMessage ? (
              <Text style={[styles.statusMsg, { color: tokens.semanticCardio }]}>
                {statusMessage}
              </Text>
            ) : null}

            {displayedError ? (
              <Text style={[styles.errorMsg, { color: tokens.semanticDanger }]}>
                {displayedError}
              </Text>
            ) : null}

            <Pressable
              onPress={() => void handleVerifyOtp()}
              disabled={isLoading}
              style={[styles.primaryBtn, { backgroundColor: tokens.brandAccent }]}
            >
              <Text style={[styles.primaryBtnText, { color: tokens.brandAccentText }]}>
                {isLoading ? '验证中…' : '登录 / 注册'}
              </Text>
            </Pressable>
          </View>

          <Pressable
            onPress={() => router.replace('/(tabs)/today')}
            style={[styles.guestBtn, { borderColor: tokens.borderSubtle }]}
          >
            <Text style={[styles.guestBtnText, { color: tokens.textSecondary }]}>
              暂不登录，先体验离线演示模式
            </Text>
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  container: { padding: 16, gap: 16, paddingBottom: 40 },
  hero: { gap: 6, marginTop: 8 },
  heroTitle: { fontSize: 28, fontWeight: '800' },
  heroSub: { fontSize: 13, lineHeight: 19 },
  appleBtn: {
    minHeight: 50,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  appleBtnText: { fontSize: 15, fontWeight: '700' },
  dividerRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dividerLine: { flex: 1, height: 1 },
  dividerText: { fontSize: 12 },
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 16,
    gap: 10,
  },
  label: { fontSize: 12, fontWeight: '600' },
  input: {
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    fontSize: 15,
  },
  otpRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  otpInput: { flex: 1 },
  sendBtn: {
    minHeight: 46,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendBtnText: { fontSize: 13, fontWeight: '700' },
  statusMsg: { fontSize: 12, fontWeight: '600' },
  errorMsg: { fontSize: 12, fontWeight: '600' },
  primaryBtn: {
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
  },
  primaryBtnText: { fontSize: 15, fontWeight: '800' },
  guestBtn: {
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  guestBtnText: { fontSize: 13, fontWeight: '600' },
});
