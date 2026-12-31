export function pruneOrphanSupersetGroups<T extends { supersetGroupId: string | null }>(
  items: ReadonlyArray<T>
): T[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.supersetGroupId) {
      counts.set(item.supersetGroupId, (counts.get(item.supersetGroupId) ?? 0) + 1);
    }
  }
  return items.map((item) => {
    if (item.supersetGroupId && (counts.get(item.supersetGroupId) ?? 0) < 2) {
      return { ...item, supersetGroupId: null };
    }
    return item;
  });
}

export function normalizeTemplateRepRange(
  rawMin: string,
  rawMax: string
): { targetRepMin: number; targetRepMax: number } {
  const targetRepMin = Math.max(1, Math.min(200, Math.round(Number(rawMin) || 8)));
  const targetRepMax = Math.max(
    targetRepMin,
    Math.min(200, Math.round(Number(rawMax) || 12))
  );
  return { targetRepMin, targetRepMax };
}

export function toggleSupersetWithPrevious<T extends { supersetGroupId: string | null }>(
  items: ReadonlyArray<T>,
  idx: number,
  createGroupId: () => string
): T[] {
  if (idx <= 0) return [...items];
  const copy = [...items];
  const previous = copy[idx - 1];
  const current = copy[idx];
  if (!previous || !current) return [...items];

  if (current.supersetGroupId && current.supersetGroupId === previous.supersetGroupId) {
    copy[idx] = { ...current, supersetGroupId: null };
  } else {
    const groupId = previous.supersetGroupId ?? createGroupId();
    copy[idx - 1] = { ...previous, supersetGroupId: groupId };
    copy[idx] = { ...current, supersetGroupId: groupId };
  }
  return pruneOrphanSupersetGroups(copy);
}
