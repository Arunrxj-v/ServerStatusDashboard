/**
 * Design tokens — the single source of truth for all visual values.
 * Mirrors docs/design-system.md exactly. Components import ONLY from here
 * (plus pure domain helpers); no screen or component hardcodes colors,
 * sizes, or type roles.
 */

import type { TextStyle, ViewStyle } from 'react-native';

export const palette = {
  bg: {
    /** App background. */
    base: '#0B1020',
    /** Glass card fill. */
    surface: '#171F35',
    /** Nested surfaces, chips, input fields. */
    elevated: '#202B43',
  },
  accent: {
    /** Primary actions, active nav, links, chart primary series. */
    primary: '#7C9CFF',
  },
  status: {
    /** Online, OK states, positive deltas. */
    healthy: '#34D399',
    /** Delayed/stale, elevated values, warnings. */
    warning: '#FBBF24',
    /** Offline, alerts, sustained high values. */
    critical: '#FB7185',
  },
  text: {
    primary: '#FFFFFF',
    secondary: '#9AA8C2',
    /** Darker fallback for warning text on elevated surfaces (<18pt). */
    warningDark: '#B98A00',
  },
  border: {
    /** 1px glass border: white at 6%. */
    subtle: 'rgba(255,255,255,0.06)',
  },
  chart: {
    /** First through fourth series. */
    series: ['#7C9CFF', '#34D399', '#FBBF24', '#FB7185'] as const,
  },
} as const;

/** 4pt grid: 4/8/12/16/20/24/32. */
export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
} as const;

/** Layout constants from the spacing & shape contract. */
export const layout = {
  screenPadding: 20,
  cardPadding: 16,
  cardGap: 12,
  /** Minimum touch target for all interactive elements. */
  touchTarget: 44,
} as const;

export const radius = {
  /** Cards. */
  card: 20,
  /** Chips. */
  chip: 10,
  /** Buttons. */
  button: 14,
} as const;

/** Android ambient-occlusion-style card elevation. */
export const elevation = {
  card: 6,
} as const;

export const type = {
  /** One per screen. */
  screenTitle: {
    fontSize: 28,
    fontWeight: '600',
    color: palette.text.primary,
  } as TextStyle,
  /** Section labels. */
  cardTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: palette.text.secondary,
    textTransform: 'uppercase',
    letterSpacing: 2,
  } as TextStyle,
  /** The number is the hero; tabular figures keep digits steady. */
  metricValue: {
    fontSize: 24,
    fontWeight: '600',
    color: palette.text.primary,
    fontVariant: ['tabular-nums'],
  } as TextStyle,
  /** "GB", "°C", "MB/s". */
  metricUnit: {
    fontSize: 12,
    fontWeight: '400',
    color: palette.text.secondary,
  } as TextStyle,
  body: {
    fontSize: 15,
    fontWeight: '400',
    color: palette.text.primary,
  } as TextStyle,
  /** "updated 12s ago". */
  caption: {
    fontSize: 12,
    fontWeight: '400',
    color: palette.text.secondary,
  } as TextStyle,
} as const;

/**
 * Glass card surface: `bg.surface` at 92% opacity over base, hairline border,
 * radius 20, elevation 6. No blur on Android — "glass" is conveyed by
 * layering and borders, per the design system.
 */
export const glassCard: ViewStyle = {
  backgroundColor: 'rgba(23,31,53,0.92)',
  borderWidth: 1,
  borderColor: palette.border.subtle,
  borderRadius: radius.card,
  elevation: elevation.card,
};

/** Restrained hero gradient overlay (summary cards only). */
export const heroGradientOverlay: ViewStyle = {
  backgroundColor: 'rgba(124,156,255,0.10)',
};

/** Motion contract: subtle only, 150–250ms. */
export const motion = {
  fastMs: 150,
  baseMs: 200,
  slowMs: 250,
} as const;
