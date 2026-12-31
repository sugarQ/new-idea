import type { TextStyle } from 'react-native';

export type ThemeMode = 'dark' | 'light';

export interface ThemeTokens {
  mode: ThemeMode;
  bgCanvas: string;
  bgSurface: string;
  bgElevated: string;
  borderSubtle: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  brandAccent: string;
  brandAccentText: string;
  semanticCardio: string;
  semanticCaution: string;
  semanticDanger: string;
}

export const DARK_TOKENS: ThemeTokens = {
  mode: 'dark',
  bgCanvas: '#0A0B0E',
  bgSurface: '#13161C',
  bgElevated: '#1C2029',
  borderSubtle: 'rgba(255,255,255,0.08)',
  textPrimary: '#F4F6FA',
  textSecondary: '#9CA3AF',
  textMuted: '#636A78',
  brandAccent: '#C6FF00',
  brandAccentText: '#0A0B0E',
  semanticCardio: '#38BDF8',
  semanticCaution: '#F59E0B',
  semanticDanger: '#FF4D4F',
};

export const LIGHT_TOKENS: ThemeTokens = {
  mode: 'light',
  bgCanvas: '#F6F6F3',
  bgSurface: '#FFFFFF',
  bgElevated: '#EFEFE9',
  borderSubtle: 'rgba(17,24,39,0.08)',
  textPrimary: '#111318',
  textSecondary: '#5B6270',
  textMuted: '#8F96A3',
  brandAccent: '#5A8F00',
  brandAccentText: '#FFFFFF',
  semanticCardio: '#0284C7',
  semanticCaution: '#D97706',
  semanticDanger: '#DC2626',
};

export const tabularNumsStyle: TextStyle = {
  fontVariant: ['tabular-nums'],
};
