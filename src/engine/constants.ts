import type { IconNamesMode } from './settings';
import type {
  Age,
  CardColor,
  FunctionalIcon,
  SpecialAchievementDef,
  SpecialAchievementId,
} from './types';

export const ALL_AGES: readonly Age[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

export const STANDARD_ACHIEVEMENT_AGES: readonly Age[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

export const ALL_COLORS: readonly CardColor[] = ['red', 'yellow', 'green', 'blue', 'purple'];

export const ALL_FUNCTIONAL_ICONS: readonly FunctionalIcon[] = [
  'tower',
  'crown',
  'leaf',
  'lightbulb',
  'factory',
  'clock',
  'persona',
];

export const EMPIRE_ICONS: readonly FunctionalIcon[] = [
  'tower',
  'crown',
  'leaf',
  'lightbulb',
  'factory',
  'clock',
];

export const AGE_NAMES: Record<Age, string> = {
  1: 'Prehistory',
  2: 'Classical',
  3: 'Medieval',
  4: 'Discovery',
  5: 'Exploration',
  6: 'Enlightenment',
  7: 'Romance',
  8: 'Modern',
  9: 'Postmodern',
  10: 'Information',
  11: 'Prudence',
};

export const COLOR_LABELS: Record<CardColor, string> = {
  red: 'Red',
  yellow: 'Yellow',
  green: 'Green',
  blue: 'Blue',
  purple: 'Purple',
};

export const ICON_LABELS: Record<FunctionalIcon, string> = {
  tower: 'Tower',
  crown: 'Crown',
  leaf: 'Leaf',
  lightbulb: 'Lightbulb',
  factory: 'Factory',
  clock: 'Clock',
  persona: 'Persona',
};

export const OFFICIAL_ICON_LABELS: Record<FunctionalIcon, string> = {
  tower: 'Authority',
  crown: 'Prosperity',
  leaf: 'Health',
  lightbulb: 'Concept',
  factory: 'Industry',
  clock: 'Efficiency',
  persona: 'Persona',
};

export function getIconLabels(
  modeOrOfficial: IconNamesMode | boolean
): Record<FunctionalIcon, string> {
  return modeOrOfficial === 'official' || modeOrOfficial === true
    ? OFFICIAL_ICON_LABELS
    : ICON_LABELS;
}

const OFFICIAL_ICON_WORD_MAP: Record<string, string> = {
  tower: 'authority',
  coin: 'prosperity',
  crown: 'prosperity',
  leaf: 'health',
  lightbulb: 'concept',
  factory: 'industry',
  clock: 'efficiency',
  persona: 'persona',
};

const ICON_WORD_PATTERN = /\b(tower|coin|crown|leaf|lightbulb|factory|clock|persona)\b/gi;
const ICON_TOKEN_PATTERN = /\{\{(tower|crown|leaf|lightbulb|factory|clock|persona)\}\}/gi;

export type IconTextSegment =
  | { kind: 'text'; text: string }
  | { kind: 'icon'; icon: FunctionalIcon };

/**
 * Splits prose containing `{{icon}}` tokens into alternating text and FunctionalIcon segments.
 */
export function tokenizeIconText(text: string): IconTextSegment[] {
  if (!text) return [];
  const segments: IconTextSegment[] = [];
  let lastIndex = 0;
  ICON_TOKEN_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ICON_TOKEN_PATTERN.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ kind: 'text', text: text.slice(lastIndex, match.index) });
    }
    const icon = match[1].toLowerCase() as FunctionalIcon;
    segments.push({ kind: 'icon', icon });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    segments.push({ kind: 'text', text: text.slice(lastIndex) });
  }
  return segments;
}

/**
 * Formats prose containing `{{icon}}` tokens (and any legacy un-tokenized icon words)
 * for plain-text rendering. Defaults `'icons'` mode plain-text fallback to Descriptors
 * (`Crown`, `Leaf`, `Lightbulb`, `Tower`, `Factory`, `Clock`, `Persona`), switching to
 * Official names (`Prosperity`, `Health`, `Concept`, `Authority`, `Industry`, `Efficiency`, `Persona`)
 * when `'official'` is selected.
 */
export function formatIconText(
  text: string,
  modeOrOfficial: IconNamesMode | boolean = 'descriptors'
): string {
  if (!text) return text;
  const useOfficial = modeOrOfficial === 'official' || modeOrOfficial === true;
  const targetLabels = useOfficial ? OFFICIAL_ICON_LABELS : ICON_LABELS;

  let formatted = text.replace(ICON_TOKEN_PATTERN, (_m, rawIcon: string) => {
    const icon = rawIcon.toLowerCase() as FunctionalIcon;
    return targetLabels[icon] ?? rawIcon;
  });

  if (useOfficial && ICON_WORD_PATTERN.test(formatted)) {
    ICON_WORD_PATTERN.lastIndex = 0;
    formatted = formatted.replace(ICON_WORD_PATTERN, (match) => {
      const base = OFFICIAL_ICON_WORD_MAP[match.toLowerCase()];
      if (!base) return match;
      if (match === match.toUpperCase()) {
        return base.toUpperCase();
      }
      if (match[0] === match[0].toUpperCase()) {
        return base[0].toUpperCase() + base.slice(1);
      }
      return base;
    });
  } else {
    ICON_WORD_PATTERN.lastIndex = 0;
  }
  return formatted;
}

export const SPECIAL_ACHIEVEMENT_IDS: readonly SpecialAchievementId[] = [
  'monument',
  'empire',
  'world',
  'wonder',
  'universe',
];

export const SPECIAL_ACHIEVEMENTS: Record<SpecialAchievementId, SpecialAchievementDef> = {
  monument: {
    id: 'monument',
    name: 'Monument',
    description: 'Claim this special achievement at the end of any action if you have at least four top cards with a DEMAND effect.',
    altCardName: 'Masonry',
    altCardAge: 1,
  },
  empire: {
    id: 'empire',
    name: 'Empire',
    description: 'Claim this special achievement at the end of any action if you have at least three icons on your board of each of these six types: {{tower}}, {{lightbulb}}, {{leaf}}, {{factory}}, {{clock}}, {{crown}}.',
    altCardName: 'Construction',
    altCardAge: 2,
  },
  world: {
    id: 'world',
    name: 'World',
    description: 'Claim this special achievement at the end of any action if you have at least twelve {{clock}} on your board.',
    altCardName: 'Translation',
    altCardAge: 3,
  },
  wonder: {
    id: 'wonder',
    name: 'Wonder',
    description: 'Claim this special achievement at the end of any action if you have five colors splayed on your board, and each is splayed either right, up, or aslant.',
    altCardName: 'Invention',
    altCardAge: 4,
  },
  universe: {
    id: 'universe',
    name: 'Universe',
    description: 'Claim this special achievement at the end of any action if you have five top cards, and each is of value at least 8.',
    altCardName: 'Astronomy',
    altCardAge: 5,
  },
};

export interface AgeCountItem {
  age: Age;
  count: number;
}

/** Groups items by age, ordered highest age on the left to lowest on the right. */
export function groupCountByAge(items: ReadonlyArray<{ age: Age }>): AgeCountItem[] {
  const map = new Map<Age, number>();
  for (const item of items) {
    map.set(item.age, (map.get(item.age) ?? 0) + 1);
  }
  return Array.from(map.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([age, count]) => ({ age, count }));
}

export function formatAgeCountsCompact(items: ReadonlyArray<{ age: Age }>): string {
  const grouped = groupCountByAge(items);
  if (grouped.length === 0) return 'Empty';
  return grouped.map((g) => `[${g.age}]×${g.count}`).join(' · ');
}

/** Formats age counts compactly without a card-count prefix (`[2]`, `3 [1]`, or `[5]×2 · [1]×1`). */
export function formatAgeBadgesSummary(items: ReadonlyArray<{ age: Age }>): string {
  if (items.length === 0) return 'none';
  if (items.length === 1) return `[${items[0].age}]`;
  const grouped = groupCountByAge(items);
  if (grouped.length === 1) return `${items.length} [${grouped[0].age}]`;
  return grouped.map((g) => `[${g.age}]×${g.count}`).join(' · ');
}

/** Formats an age-based notice phrase (`[2]`, `3 [1]`, or `3 card(s) ([5]×2 · [1]×1)`). */
export function formatAgeNoticeSummary(
  items: ReadonlyArray<{ age: Age }>,
  nounPlural = 'card(s)'
): string {
  if (items.length === 0) return `0 ${nounPlural}`;
  if (items.length === 1) return `[${items[0].age}]`;
  const grouped = groupCountByAge(items);
  if (grouped.length === 1) return `${items.length} [${grouped[0].age}]`;
  return `${items.length} ${nounPlural} (${grouped.map((g) => `[${g.age}]×${g.count}`).join(' · ')})`;
}
