# Homelab Monitor — Design System (glassmorphism, dark)

The design language: a premium, calm, dark instrument panel. The widget is the
hero product; the app is its detailed companion. Readability always wins over
decoration.

## Palette

| Token | Hex | Use |
|---|---|---|
| `bg.base` | `#0B1020` | app background |
| `bg.surface` | `#171F35` | glass card fill |
| `bg.elevated` | `#202B43` | nested surfaces, chips, input fields |
| `accent.primary` | `#7C9CFF` | primary actions, active nav, links, chart primary series |
| `status.healthy` | `#34D399` | online, OK states, positive deltas |
| `status.warning` | `#FBBF24` | delayed/stale, elevated values, warnings |
| `status.critical` | `#FB7185` | offline, alerts, sustained high values |
| `text.primary` | `#FFFFFF` | primary text (E0/E5 on Android widget for softness: `#E8ECF4`) |
| `text.secondary` | `#9AA8C2` | labels, captions, muted values |
| `chart.series` | `#7C9CFF`, `#34D399`, `#FBBF24`, `#FB7185` | first through fourth series |

Contrast: `text.secondary` on `bg.surface` ≈ 7.4:1 and `text.primary` on
`bg.surface` ≈ 14:1 — both exceed WCAG AA. Never place `status.warning` text on
`bg.elevated` below 18pt without a darker text fallback (`#B98A00` reserved).

## Glass card

- Fill `bg.surface` at 92% opacity over `bg.base`; 1px border `#FFFFFF` at 6%
  (`borderColor: 'rgba(255,255,255,0.06)'`), radius 20, NO blur on Android cards
  (blur is expensive and unavailable in remote views; "glass" is conveyed by
  surface layering + soft borders, not blur).
- Restrained gradients allowed: at most a 2-stop vertical from
  `rgba(124,156,255,0.10)` to transparent on hero/summary cards only.
- Shadows: `elevation: 6` (Android) with ambient occlusion feel; consistent.

## Typography scale

| Role | Size/weight | Notes |
|---|---|---|
| Screen title | 28 semibold | one per screen |
| Card title | 13 semibold, `text.secondary`, uppercase, +2 tracking | section labels |
| Metric value | 24 semibold, tabular figures | the number is the hero |
| Metric unit | 12 regular, `text.secondary` | "GB", "°C", "MB/s" |
| Body | 15 regular | |
| Caption/meta | 12 regular, `text.secondary` | "updated 12s ago" |

## Spacing & shape

4pt grid: spacing tokens 4/8/12/16/20/24/32. Screen padding 20. Card padding 16.
Card gap 12. Radius: cards 20, chips 10, buttons 14. Touch targets >= 44pt.

## Component inventory (single implementations, reused everywhere)

- `StatusDot` — colored dot + optional pulse for online; color by node status.
- `MetricCard` (glass) — title, value, unit, optional `StatusDot`, optional trend
  sparkline. THE one metric card; per-core CPU grids are MetricCards in compact
  mode, not a separate component.
- `ProgressBar` — rounded track `bg.elevated`, fill by severity (<70 healthy,
  <90 warning, >=90 critical).
- `Sparkline` / `MetricChart` (Victory Native XL, Skia) — shared chart wrapper:
  axes styled per tokens, `chart.series` colors, area fill 12% opacity.
- `FreshnessChip` — "live / delayed / stale / offline" with the honest age
  ("updated 3m ago"); present on EVERY data surface.
- `EmptyState`, `ErrorState` (with Retry), `LoadingSkeleton` — screen-level.
- `NodeCard` — overview machine card: StatusDot, CPU/RAM MetricCards compact,
  a compact GPU summary (model · utilization · temperature) when a GPU is
  reported, temperatures, throughput, uptime, Docker role. Same card used in
  widget design proportions (visual continuity widget <-> app).
- `SectionHeader`, `Chip`, `Tag` (Docker state/health), `KeyValue` row.

## Motion

Subtle only: 150–250ms opacity/translate transitions on data refresh; skeleton
shimmer while loading; number transitions on metric values; no bouncing, no
parallax. Reanimated for the chart enter animation only.

## Per-screen layout contract

1. **Overview** — gateway status header (FreshnessChip + gateway reachable dot),
   2 NodeCards stacked, Docker cluster strip (managers/workers/ready), Ollama
   badge if any node reports it, alerts preview row.
2. **Machine details** — header with hostname + status; GPU full-width first when
   reported (device header, PCIe, clocks, power, VRAM bar, two live 4-minute
   utilization charts and a per-process GPU table), then CPU (value + per-core
   grid + load averages + frequency), Memory (total/used/available + swap +
   cached), Storage (per-mount bars + I/O), Network (per-interface rates +
   totals), Sensors (temperatures, fans), System info, Docker node info.
   Integrated GPUs use a simpler header + available metrics, no charts.
3. **Processes** — machine selector, search field, sort segmented control
   (CPU/RAM), list rows (pid, name, user, state, threads, cpu, mem), pagination.
4. **Docker** — cluster overview (nodes + roles + availability), services list
   (desired vs running replicas), containers list grouped by node with health tag
   and restart counts.
5. **Analytics** — range selector (1h/6h/24h/7d), CPU/memory/network charts from
   /history, per-node series.
6. **Alerts** — open/resolved filter, alert rows with severity color, node,
   rule, opened/resolved times.
7. **Settings** — gateway connection (URL, client id/secret via Keychain),
   monitoring service toggle (native bridge, with truthful state + Android 15
   dataSync-budget explanation text), background mode toggle (WorkManager),
   polling interval, theme is dark-only.
8. **Diagnostics** — gateway reachability check, auth check, WS status, last
   errors, agent versions, schema versions, "send test refresh" action.

## Widget visual rules (Glance)

Opaque dark surfaces (legible on any wallpaper); two machine rows always
visible; the two biggest numbers are CPU% and RAM%; status conveyed by dot color
+ a single word; "updated Xm ago" footer ALWAYS; no decorative icons; only
Glance-compatible primitives; small layout hides temperature/throughput rather
than shrinking text below 11sp.

## Iconography

No emoji as icons, anywhere. A minimal geometric icon set (status rings,
container hexes) only where it clarifies; prefer typography and dots.

## Accessibility

All interactive elements >= 44pt; chart summaries also rendered as text;
status never encoded by color alone (always paired with a word: "online",
"stale", "offline"); dynamic type respected; test with TalkBack naming
("CPU usage 23 percent, live").
