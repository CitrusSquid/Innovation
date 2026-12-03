import type { ColorSchemeId } from './settings';

export interface ColorSchemeOption {
  id: ColorSchemeId;
  label: string;
  themeColor: string;
}

export const COLOR_SCHEME_OPTIONS: ReadonlyArray<ColorSchemeOption> = [
  {
    id: 'classic',
    label: 'Classic',
    themeColor: '#1C1714',
  },
  {
    id: 'obsidian',
    label: 'Obsidian',
    themeColor: '#111217',
  },
  {
    id: 'graphite',
    label: 'Graphite',
    themeColor: '#141416',
  },
  {
    id: 'slate',
    label: 'Slate',
    themeColor: '#20242B',
  },
  {
    id: 'stone',
    label: 'Stone',
    themeColor: '#43413E',
  },
  {
    id: 'amethyst',
    label: 'Amethyst',
    themeColor: '#110B1D',
  },
];

export function getColorSchemeOption(id: ColorSchemeId): ColorSchemeOption {
  return COLOR_SCHEME_OPTIONS.find((opt) => opt.id === id) ?? COLOR_SCHEME_OPTIONS[0];
}

export function applyColorSchemeToDocument(scheme: ColorSchemeId): void {
  if (typeof document === 'undefined') return;
  const option = getColorSchemeOption(scheme);
  document.documentElement.dataset.theme = option.id;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', option.themeColor);
  }
}
