/**
 * Design tokens — the single source of truth for visual values.
 *
 * The product is dark-first (deep navy infrastructure console), with a
 * restrained accent system and status colors that are always paired with a
 * word, never used alone. No screen or component hardcodes a color/size.
 */

import type { TextStyle, ViewStyle } from 'react-native';

export const palette = {
  bg: {
    /** App background: near-black navy. */
    base: '#060910',
    /** Card / primary surface. */
    surface: '#0D1422',
    /** Nested surfaces: inputs, chips, table headers. */
    elevated: '#141D2E',
    /** Highest contrast surface (selected segments, soft banners). */
    overlay: '#1A2539',
  },
  accent: {
    /** Primary actions, active nav, links, primary chart series. */
    primary: '#7C9CFF',
    /** Secondary information accent (live/network). */
    secondary: '#67E8F9',
    /** Translucent accent wash for selected states. */
    soft: 'rgba(124,156,255,0.14)',
  },
  status: {
    /** Online / healthy / positive. */
    healthy: '#34D399',
    /** Delayed / stale / warning. */
    warning: '#FBBF24',
    /** Offline / critical / destructive. */
    critical: '#FB7185',
    /** Neutral informational. */
    info: '#67E8F9',
    /** Degraded/unknown. */
    neutral: '#94A3B8',
  },
  text: {
    primary: '#F8FAFC',
    secondary: '#93A1B8',
    muted: '#64748B',
    /** Darker warning text fallback for small text on elevated surfaces. */
    warningDark: '#B98A00',
  },
  border: {
    /** Hairline card border. */
    subtle: 'rgba(148,163,184,0.14)',
    /** Emphasized border (selected/focus). */
    strong: 'rgba(148,163,184,0.28)',
  },
  chart: {
    series: ['#7C9CFF', '#34D399', '#FBBF24', '#FB7185'] as const,
    grid: 'rgba(148,163,184,0.14)',
    axis: '#64748B',
  },
} as const;

/** 4pt grid. */
export const spacing = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
} as const;

export const layout = {
  screenPadding: 20,
  cardPadding: 16,
  cardGap: 14,
  /** Minimum touch target for all interactive elements. */
  touchTarget: 44,
  headerHeight: 56,
} as const;

export const radius = {
  /** Cards and major surfaces. */
  card: 18,
  /** Nested blocks. */
  inner: 12,
  /** Chips / tags. */
  chip: 8,
  /** Buttons and inputs. */
  button: 12,
} as const;

export const elevation = {
  card: 2,
} as const;

export const iconSize = {
  xs: 12,
  sm: 16,
  md: 18,
  lg: 22,
  xl: 28,
} as const;

export const type = {
  /** Rare brand eyebrow: HOMELAB MONITOR. */
  eyebrow: {
    fontSize: 10,
    fontWeight: '700',
    color: palette.accent.primary,
    letterSpacing: 1.8,
    textTransform: 'uppercase',
  } as TextStyle,
  /** One title per screen. */
  screenTitle: {
    fontSize: 26,
    fontWeight: '700',
    color: palette.text.primary,
    letterSpacing: -0.4,
  } as TextStyle,
  /** Section labels. */
  cardTitle: {
    fontSize: 11,
    fontWeight: '700',
    color: palette.text.secondary,
    textTransform: 'uppercase',
    letterSpacing: 1.4,
  } as TextStyle,
  /** Hero metric number. */
  metricValue: {
    fontSize: 26,
    fontWeight: '700',
    color: palette.text.primary,
    fontVariant: ['tabular-nums'],
    letterSpacing: -0.5,
  } as TextStyle,
  /** Unit suffix. */
  metricUnit: {
    fontSize: 12,
    fontWeight: '500',
    color: palette.text.secondary,
  } as TextStyle,
  body: {
    fontSize: 14,
    fontWeight: '400',
    color: palette.text.primary,
    lineHeight: 20,
  } as TextStyle,
  bodyStrong: {
    fontSize: 14,
    fontWeight: '600',
    color: palette.text.primary,
  } as TextStyle,
  /** Metadata / timestamps. */
  caption: {
    fontSize: 12,
    fontWeight: '400',
    color: palette.text.secondary,
    lineHeight: 17,
  } as TextStyle,
  /** Micro labels above numbers. */
  microLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: palette.text.secondary,
    textTransform: 'uppercase',
    letterSpacing: 1,
  } as TextStyle,
} as const;

/**
 * Card surface: layered navy with a hairline border and low elevation.
 * No blur — Android cards get depth from surface contrast, not decoration.
 */
export const glassCard: ViewStyle = {
  backgroundColor: palette.bg.surface,
  borderWidth: 1,
  borderColor: palette.border.subtle,
  borderRadius: radius.card,
  elevation: elevation.card,
};

/** Selected/interactive surface. */
export const selectedSurface: ViewStyle = {
  backgroundColor: palette.accent.soft,
  borderColor: palette.accent.primary,
};

/** Restrained accent wash for hero/command-centre surfaces. */
export const heroGradientOverlay: ViewStyle = {
  backgroundColor: 'rgba(124,156,255,0.08)',
};

/** Motion contract: subtle only. */
export const motion = {
  fastMs: 150,
  baseMs: 200,
  slowMs: 250,
} as const;
