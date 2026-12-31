import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTheme } from '@/theme/ThemeProvider';

interface ScreenHeaderProps {
  title: string;
  eyebrow?: string;
  showBack?: boolean;
  onBack?: () => void;
  rightAction?: React.ReactNode;
}

export function ScreenHeader({
  title,
  eyebrow,
  showBack = true,
  onBack,
  rightAction,
}: ScreenHeaderProps) {
  const router = useRouter();
  const { tokens } = useTheme();

  return (
    <View style={styles.row}>
      <View style={styles.left}>
        {showBack ? (
          <Pressable
            onPress={() => {
              if (onBack) {
                onBack();
              } else {
                router.back();
              }
            }}
            accessibilityRole="button"
            accessibilityLabel="返回"
            style={[
              styles.backBtn,
              { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
            ]}
          >
            <Text style={[styles.backText, { color: tokens.textPrimary }]}>←</Text>
          </Pressable>
        ) : null}
        <View style={styles.titleWrap}>
          {eyebrow ? (
            <Text style={[styles.eyebrow, { color: tokens.textMuted }]}>{eyebrow}</Text>
          ) : null}
          <Text style={[styles.title, { color: tokens.textPrimary }]} numberOfLines={1}>
            {title}
          </Text>
        </View>
      </View>
      {rightAction ? <View style={styles.right}>{rightAction}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  left: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
  backBtn: {
    minWidth: 44,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  backText: { fontSize: 18, fontWeight: '700' },
  titleWrap: { flex: 1, gap: 2 },
  eyebrow: { fontSize: 11, fontWeight: '600', letterSpacing: 0.8 },
  title: { fontSize: 22, fontWeight: '800' },
  right: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
