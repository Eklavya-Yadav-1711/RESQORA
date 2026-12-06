import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';

const DARK_COLORS = {
  bg: '#09090B',
  surface: '#131316',
  elevated: '#1C1C21',
  border: 'rgba(255,255,255,0.09)',
  divider: 'rgba(255,255,255,0.06)',
  scrim: 'rgba(0,0,0,0.65)',

  text: '#FAFAFA',    // 18.9:1
  muted: '#A1A1AA',   //  7.4:1
  subtle: '#71717A',  //  4.6:1 — the floor for anything readable

  danger: '#EF4444',
  dangerDeep: '#B91C1C',
  dangerSoft: 'rgba(239,68,68,0.13)',
  safe: '#22C55E',
  safeDeep: '#15803D',
  safeSoft: 'rgba(34,197,94,0.13)',
  info: '#60A5FA',
  infoSoft: 'rgba(96,165,250,0.13)',
  warn: '#F59E0B',
  warnSoft: 'rgba(245,158,11,0.13)',

  onColor: '#FFFFFF',
  map: '#0D1117',
};

const LIGHT_COLORS = {
  ...DARK_COLORS,
  bg: '#E5E7EB',
  surface: '#F9FAFB',
  elevated: '#D1D5DB',
  border: 'rgba(31,41,51,0.16)',
  divider: 'rgba(31,41,51,0.1)',
  scrim: 'rgba(15,23,42,0.45)',
  text: '#1F2933',
  muted: '#52606D',
  subtle: '#68737D',
  dangerSoft: 'rgba(220,38,38,0.12)',
  safeSoft: 'rgba(22,163,74,0.12)',
  infoSoft: 'rgba(37,99,235,0.12)',
  warnSoft: 'rgba(217,119,6,0.14)',
  map: '#E5E7EB',
};

export const Colors = { ...DARK_COLORS };
export const THEME_STORAGE_KEY = 'resqora:theme:v1';
let activeTheme = 'dark';
const themedStyleCache = new WeakMap();

export function colorsForTheme(mode) {
  return mode === 'light' ? LIGHT_COLORS : DARK_COLORS;
}

function mapStyleColors(style) {
  if (Array.isArray(style)) return style.map(mapStyleColors);
  if (!style || typeof style !== 'object') return style;
  return Object.fromEntries(Object.entries(style).map(([key, value]) => [
    key,
    typeof value === 'string' ? lightColorFor(value) : mapStyleColors(value),
  ]));
}

const lightColorMap = new Map(
  Object.keys(DARK_COLORS).map((key) => [DARK_COLORS[key], LIGHT_COLORS[key]])
);

function lightColorFor(value) {
  return lightColorMap.get(value) || value;
}

export function themeStyles(styles) {
  // StyleSheet values are created once, so remap their captured colors when the theme changes.
  return new Proxy(styles, {
    get(target, property, receiver) {
      const style = Reflect.get(target, property, receiver);
      if (activeTheme !== 'light' || !style || typeof style !== 'object') return style;
      let themed = themedStyleCache.get(style);
      if (!themed) {
        themed = mapStyleColors(style);
        themedStyleCache.set(style, themed);
      }
      return themed;
    },
  });
}

const ThemeContext = createContext({ mode: 'dark', toggleTheme: () => {} });

export function ThemeProvider({ children }) {
  const [mode, setMode] = useState('dark');

  useEffect(() => {
    AsyncStorage.getItem(THEME_STORAGE_KEY).then((stored) => {
      if (stored === 'light' || stored === 'dark') setMode(stored);
    }).catch(() => {});
  }, []);

  activeTheme = mode;
  Object.assign(Colors, colorsForTheme(mode));
  useEffect(() => {
    AsyncStorage.setItem(THEME_STORAGE_KEY, mode).catch(() => {});
  }, [mode]);

  const value = useMemo(() => ({
    mode,
    toggleTheme: () => setMode((current) => current === 'dark' ? 'light' : 'dark'),
  }), [mode]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  return useContext(ThemeContext);
}

// 4pt rhythm.
export const Space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };

export const Radius = { sm: 10, md: 14, lg: 18, xl: 26, pill: 999 };

// Minimum interactive size (Apple 44pt / Material 48dp).
export const HIT = 48;

export const Font = {
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
};

// Type scale. Body never drops below 15.
export const Type = {
  display: { fontFamily: Font.bold, fontSize: 34, lineHeight: 40, letterSpacing: -0.5 },
  title: { fontFamily: Font.bold, fontSize: 22, lineHeight: 28, letterSpacing: -0.3 },
  heading: { fontFamily: Font.semibold, fontSize: 17, lineHeight: 23 },
  body: { fontFamily: Font.regular, fontSize: 15, lineHeight: 22 },
  bodyStrong: { fontFamily: Font.medium, fontSize: 15, lineHeight: 22 },
  label: { fontFamily: Font.medium, fontSize: 13, lineHeight: 18 },
  caption: { fontFamily: Font.regular, fontSize: 13, lineHeight: 18 },
  overline: { fontFamily: Font.semibold, fontSize: 11, lineHeight: 14, letterSpacing: 1.1 },
  // Timers and distances: tabular figures stop the layout twitching.
  numeric: { fontFamily: Font.bold, fontSize: 26, lineHeight: 32, fontVariant: ['tabular-nums'] },
};

export const Motion = { fast: 140, base: 220, slow: 320 };
