/**
 * Deterministic, collision-safe React keys.
 *
 * Entity identifiers are preferred, but real telemetry can contain duplicates:
 * two mounts can share the same `device` string, two containers can lack an
 * id/name, and a process list can repeat a PID. Using a bare entity id then
 * triggers React's "two children with the same key" warning and causes rows to
 * be reused incorrectly. `uniqueKeys` appends a stable occurrence suffix only
 * when the base key actually collides, so normal rows keep their identity and
 * duplicates remain stable across re-renders of the same ordered list.
 */

export function uniqueKeys<T>(
  items: readonly T[],
  base: (item: T, index: number) => string,
): string[] {
  const seen = new Map<string, number>();
  return items.map((item, index) => {
    const raw = base(item, index).trim() || `item-${index}`;
    const occurrence = seen.get(raw) ?? 0;
    seen.set(raw, occurrence + 1);
    return occurrence === 0 ? raw : `${raw}#${occurrence}`;
  });
}
