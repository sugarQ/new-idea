import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import { useSyncStore } from '@/store/syncStore';
import { useTheme } from '@/theme/ThemeProvider';
import { getContrastTextOn } from '@/theme/tokens';

export function DedupToastBanner({ onUndone }: { onUndone?: () => void }) {
  const { tokens } = useTheme();
  const dedupToast = useSyncStore((s) => s.dedupToast);
  const clearDedupToast = useSyncStore((s) => s.clearDedupToast);
  const undoInFlightRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const toastSessionId = dedupToast?.sessionId ?? null;
  const toastMergedIntoId = dedupToast?.mergedIntoSessionId ?? null;
  useEffect(() => {
    setErrorMsg(null);
  }, [toastSessionId, toastMergedIntoId]);

  if (!dedupToast) return null;

  const handleUndo = async () => {
    if (undoInFlightRef.current) return;
    const runtime = getAppRuntime();
    if (!runtime) {
      setErrorMsg('当前离线或未连接到同步服务');
      return;
    }
    const targetSessionId = dedupToast.sessionId;
    const targetMergedIntoId = dedupToast.mergedIntoSessionId;
    undoInFlightRef.current = true;
    setBusy(true);
    setErrorMsg(null);
    try {
      await runtime.syncEngine.undoMerge(targetSessionId);
      const currentToast = useSyncStore.getState().dedupToast;
      if (
        currentToast &&
        currentToast.sessionId === targetSessionId &&
        currentToast.mergedIntoSessionId === targetMergedIntoId
      ) {
        clearDedupToast();
      }
      onUndone?.();
    } catch (err) {
      const currentToast = useSyncStore.getState().dedupToast;
      if (
        currentToast &&
        currentToast.sessionId === targetSessionId &&
        currentToast.mergedIntoSessionId === targetMergedIntoId
      ) {
        setErrorMsg(err instanceof Error ? err.message : '撤销合并失败');
      }
    } finally {
      undoInFlightRef.current = false;
      setBusy(false);
    }
  };

  return (
    <View
      style={[
        styles.banner,
        {
          backgroundColor: tokens.bgElevated,
          borderColor: tokens.semanticCardio,
        },
      ]}
    >
      <View style={styles.textCol}>
        <Text style={[styles.title, { color: tokens.textPrimary }]}>{dedupToast.message}</Text>
        {errorMsg ? (
          <Text style={[styles.error, { color: tokens.semanticDanger }]}>{errorMsg}</Text>
        ) : (
          <Text style={[styles.subtitle, { color: tokens.textSecondary }]}>
            检测到时间与时长高度吻合的同源/跨源有氧记录，已自动保留更完整的一条。
          </Text>
        )}
      </View>
      <View style={styles.actions}>
        <Pressable
          onPress={() => void handleUndo()}
          disabled={busy}
          style={[styles.undoBtn, { backgroundColor: tokens.semanticCardio }]}
        >
          <Text style={[styles.undoText, { color: getContrastTextOn(tokens.semanticCardio) }]}>
            {busy ? '处理中…' : '撤销合并/保留两条'}
          </Text>
        </Pressable>
        <Pressable
          onPress={clearDedupToast}
          disabled={busy}
          style={[styles.dismissBtn, { borderColor: tokens.borderSubtle }]}
        >
          <Text style={[styles.dismissText, { color: tokens.textSecondary }]}>知道了</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    gap: 10,
  },
  textCol: { gap: 4 },
  title: { fontSize: 14, fontWeight: '700' },
  subtitle: { fontSize: 12, lineHeight: 17 },
  error: { fontSize: 12, fontWeight: '600' },
  actions: { flexDirection: 'row', gap: 8 },
  undoBtn: {
    minHeight: 44,
    borderRadius: 10,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 1,
  },
  undoText: { fontSize: 13, fontWeight: '700' },
  dismissBtn: {
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dismissText: { fontSize: 13, fontWeight: '600' },
});
