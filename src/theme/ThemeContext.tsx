import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { vaBridge } from '../api/bridge';
import { DEFAULT_FONT_PREFS } from '../fonts/fontLogic';
import { applyFontStacksToDom, loadReferencedCustomFonts } from '../fonts/fontRuntime';
import type { AppSettings, CustomFont, FontPreferences } from '../types/media';

type ResolvedTheme = 'dark' | 'light';

interface ThemeContextValue {
  settings: AppSettings;
  themeSetting: string;
  resolvedTheme: ResolvedTheme;
  fontStacks: { ui: string; cjk: string; mono: string };
  customFonts: CustomFont[];
  fontRevision: number;
  setTheme: (theme: string) => Promise<void>;
  previewFonts: (prefs: FontPreferences) => Promise<void>;
  persistFonts: (prefs: FontPreferences) => Promise<void>;
  reloadCustomFonts: () => Promise<CustomFont[]>;
  refreshSettings: () => Promise<void>;
  setShowAreaFill: (v: boolean) => Promise<void>;
  setYLogScale: (v: boolean) => Promise<void>;
}

const defaultSettings: AppSettings = {
  theme: 'dark',
  fonts: { ui: { ...DEFAULT_FONT_PREFS.ui }, cjk: { ...DEFAULT_FONT_PREFS.cjk }, mono: { ...DEFAULT_FONT_PREFS.mono } },
  recentFiles: [], bucketWidthSec: 1, showAreaFill: false, yLogScale: false,
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [settings, setSettings] = useState<AppSettings>(defaultSettings);
  const [systemDark, setSystemDark] = useState<boolean>(() => !window.matchMedia || window.matchMedia('(prefers-color-scheme: dark)').matches);
  const [customFonts, setCustomFonts] = useState<CustomFont[]>([]);
  const [stacks, setStacks] = useState(() => applyFontStacksToDom(defaultSettings.fonts));
  const [fontRevision, setFontRevision] = useState(0);

  const resolvedTheme: ResolvedTheme = settings.theme === 'light' ? 'light' : settings.theme === 'system' ? (systemDark ? 'dark' : 'light') : 'dark';

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', resolvedTheme);
  }, [resolvedTheme]);

  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const cb = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', cb);
    return () => mq.removeEventListener('change', cb);
  }, []);

  const reloadCustomFonts = useCallback(async () => {
    const list = await vaBridge.listCustomFonts();
    setCustomFonts(list);
    return list;
  }, []);

  const applyWithLoad = useCallback(async (fonts: FontPreferences, list: CustomFont[]) => {
    await loadReferencedCustomFonts(fonts, list, (id) => vaBridge.readCustomFontBase64(id));
    const s = applyFontStacksToDom(fonts);
    setStacks(s);
    setFontRevision((n) => n + 1);
    return s;
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const s = await vaBridge.getSettings();
        const fonts = await vaBridge.listCustomFonts();
        setCustomFonts(fonts);
        setSettings(s);
        await applyWithLoad(s.fonts, fonts);
      } catch (err) {
        console.warn('Settings init fallback:', err);
      }
    })();
  }, [applyWithLoad]);

  const setTheme = useCallback(async (theme: string) => {
    const s = await vaBridge.updateTheme(theme);
    setSettings(s);
  }, []);

  const previewFonts = useCallback(async (prefs: FontPreferences) => {
    setSettings((prev) => ({ ...prev, fonts: prefs }));
    await applyWithLoad(prefs, customFonts);
  }, [applyWithLoad, customFonts]);

  const persistFonts = useCallback(async (prefs: FontPreferences) => {
    const s = await vaBridge.saveFontPreferences(prefs);
    setSettings(s);
    await applyWithLoad(s.fonts, customFonts);
  }, [applyWithLoad, customFonts]);

  const refreshSettings = useCallback(async () => {
    const s = await vaBridge.getSettings();
    setSettings(s);
    await applyWithLoad(s.fonts, customFonts);
  }, [applyWithLoad, customFonts]);

  const setShowAreaFill = useCallback(async (v: boolean) => {
    const next = { ...settings, showAreaFill: v };
    setSettings(next);
    if (vaBridge.isTauri) await vaBridge.saveSettings(next);
  }, [settings]);

  const setYLogScale = useCallback(async (v: boolean) => {
    const next = { ...settings, yLogScale: v };
    setSettings(next);
    if (vaBridge.isTauri) await vaBridge.saveSettings(next);
  }, [settings]);

  const value = useMemo<ThemeContextValue>(() => ({
    settings, themeSetting: settings.theme, resolvedTheme, fontStacks: stacks, customFonts, fontRevision,
    setTheme, previewFonts, persistFonts, reloadCustomFonts, refreshSettings, setShowAreaFill, setYLogScale,
  }), [settings, resolvedTheme, stacks, customFonts, fontRevision, setTheme, previewFonts, persistFonts, reloadCustomFonts, refreshSettings, setShowAreaFill, setYLogScale]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
  return ctx;
}
