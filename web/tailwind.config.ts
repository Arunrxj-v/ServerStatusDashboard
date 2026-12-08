import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: {
          base: '#060910',
          surface: '#0D1422',
          elevated: '#141D2E',
          overlay: '#1A2539',
        },
        accent: {
          DEFAULT: '#7C9CFF',
          soft: 'rgba(124,156,255,0.14)',
          secondary: '#67E8F9',
        },
        status: {
          healthy: '#34D399',
          warning: '#FBBF24',
          critical: '#FB7185',
          neutral: '#94A3B8',
        },
        ink: {
          primary: '#F8FAFC',
          secondary: '#93A1B8',
          muted: '#64748B',
        },
        line: {
          subtle: 'rgba(148,163,184,0.14)',
          strong: 'rgba(148,163,184,0.28)',
        },
      },
      borderRadius: {
        card: '18px',
        inner: '12px',
        chip: '8px',
      },
      boxShadow: {
        card: '0 12px 32px rgba(0,0,0,0.22)',
        popover: '0 20px 60px rgba(0,0,0,0.45)',
      },
      fontFamily: {
        sans: [
          'ui-sans-serif',
          'system-ui',
          '-apple-system',
          'BlinkMacSystemFont',
          '"Segoe UI"',
          'sans-serif',
        ],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      fontSize: {
        eyebrow: ['10px', { lineHeight: '14px', letterSpacing: '0.16em' }],
        micro: ['10px', { lineHeight: '14px', letterSpacing: '0.08em' }],
      },
      keyframes: {
        pulseSoft: {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.45' },
        },
      },
      animation: {
        'pulse-soft': 'pulseSoft 2s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};

export default config;
