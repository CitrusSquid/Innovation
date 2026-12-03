import type { ColorSchemeId } from './settings';

export interface ColorSchemeOption {
  id: ColorSchemeId;
  label: string;
  description: string;
  themeColor: string;
  previewTable: string;
  previewPanel: string;
  previewAccent: string;
}

export const COLOR_SCHEME_OPTIONS: ReadonlyArray<ColorSchemeOption> = [
  {
    id: 'classic',
    label: 'Classic',
    description: 'Warm archival sepia and brass gold.',
    themeColor: '#1C1714',
    previewTable: '#1C1714',
    previewPanel: '#27201B',
    previewAccent: '#C88A1E',
  },
  {
    id: 'obsidian',
    label: 'Obsidian',
    description: 'Deep pitch-black surfaces with crisp platinum.',
    themeColor: '#111217',
    previewTable: '#111217',
    previewPanel: '#0E0F13',
    previewAccent: '#C4C9D6',
  },
  {
    id: 'graphite',
    label: 'Graphite',
    description: 'Dark neutral charcoal with cool steel grey.',
    themeColor: '#141416',
    previewTable: '#141416',
    previewPanel: '#212125',
    previewAccent: '#989AA4',
  },
  {
    id: 'slate',
    label: 'Slate',
    description: 'Cool steel-blue slate panels and soft ice highlights.',
    themeColor: '#20242B',
    previewTable: '#20242B',
    previewPanel: '#2B303B',
    previewAccent: '#849DBB',
  },
  {
    id: 'stone',
    label: 'Stone',
    description: 'Warm medium ash grey with ivory highlights.',
    themeColor: '#43413E',
    previewTable: '#43413E',
    previewPanel: '#4E4B48',
    previewAccent: '#B9B7B3',
  },
  {
    id: 'amethyst',
    label: 'Amethyst',
    description: 'Deep cosmic violet with luminous lavender borders.',
    themeColor: '#110B1D',
    previewTable: '#110B1D',
    previewPanel: '#150E24',
    previewAccent: '#A879FF',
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
