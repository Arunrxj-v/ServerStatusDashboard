export function cn(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ');
}

export function uniqueKeys<T>(items: readonly T[], base: (item: T, index: number) => string): string[] {
  const seen = new Map<string, number>();
  return items.map((item, index) => {
    const raw = base(item, index).trim() || `item-${index}`;
    const occurrence = seen.get(raw) ?? 0;
    seen.set(raw, occurrence + 1);
    return occurrence === 0 ? raw : `${raw}#${occurrence}`;
  });
}
