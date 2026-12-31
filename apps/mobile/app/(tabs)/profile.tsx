import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { canAccessFeature } from '@forgestride/shared-types';
import { useTheme } from '@/theme/ThemeProvider';

export default function ProfileScreen() {
  const { tokens, mode, toggleMode } = useTheme();
  const posterUnlocked = canAccessFeature('founding_free', 'poster_all_skins_stickers');

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScrollView contentContainerStyle={styles.container}>
        <Text style={[styles.eyebrow, { color: tokens.textMuted }]}>PROFILE & PREFERENCES</Text>
        <Text style={[styles.title, { color: tokens.textPrimary }]}>我的</Text>

        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <View style={styles.memberRow}>
            <Text style={[styles.memberTitle, { color: tokens.textPrimary }]}>创始内测会员</Text>
            <View style={[styles.badge, { backgroundColor: `${tokens.brandAccent}22` }]}>
              <Text style={[styles.badgeText, { color: tokens.brandAccent }]}>Founding Beta</Text>
            </View>
          </View>
          <Text style={[styles.body, { color: tokens.textSecondary }]}>
            V1.0 种子期全功能免费开放（战报全皮肤与透明贴纸权益：{posterUnlocked ? '已解锁' : '未解锁'}）。
          </Text>
        </View>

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
          <Pressable
            onPress={toggleMode}
            style={[styles.button, { backgroundColor: tokens.brandAccent }]}
          >
            <Text style={[styles.buttonText, { color: tokens.brandAccentText }]}>
              切换为 {mode === 'dark' ? '极简白瓷浅色' : '暗黑机能深色'}
            </Text>
          </Pressable>
        </View>

        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>
            Mac + iPhone 真机调试就绪检查
          </Text>
          <Text style={[styles.mono, { color: tokens.textSecondary }]}>
            pnpm install{'\n'}
            cd apps/mobile{'\n'}
            npx expo prebuild --platform ios{'\n'}
            npx expo run:ios --device
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 14, paddingBottom: 32 },
  eyebrow: { fontSize: 11, fontWeight: '600', letterSpacing: 1 },
  title: { fontSize: 28, fontWeight: '800' },
  card: { borderRadius: 18, borderWidth: 1, padding: 16, gap: 10 },
  memberRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  memberTitle: { fontSize: 18, fontWeight: '800' },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  badgeText: { fontSize: 11, fontWeight: '700' },
  sectionTitle: { fontSize: 16, fontWeight: '700' },
  body: { fontSize: 13, lineHeight: 19 },
  button: {
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  buttonText: { fontSize: 14, fontWeight: '700' },
  mono: { fontSize: 12, lineHeight: 20, fontFamily: 'Courier' },
});
