export type ShowOpponentMovesMode = 'off' | 'dogma' | 'full';
export type PlayerTurnPopupsMode = 'off' | 'vertical' | 'on';
export type IconNamesMode = 'icons' | 'descriptors' | 'official';
export type LayoutMode = 'auto' | 'landscape' | 'portrait';
export type CardSizeMode = 'small' | 'medium' | 'large';
export type MobileViewMode = 'large_swipe' | 'compact' | 'large_vertical';
export type ChronicleDirection = 'chronological' | 'reverse' | 'turns_up_actions_down';
export type ColorSchemeId =
  | 'classic'
  | 'obsidian'
  | 'graphite'
  | 'slate'
  | 'stone'
  | 'amethyst';

export interface AppSettings {
  autoEndTurn: boolean;
  showOpponentMoves: ShowOpponentMovesMode;
  showHumanOpponentMoves: ShowOpponentMovesMode;
  playerTurnPopups: PlayerTurnPopupsMode;
  highlightOpponentLastTurn: boolean;
  achievementPopups: boolean;
  textSize: CardSizeMode;
  cardSize: CardSizeMode;
  colorScheme: ColorSchemeId;
  expandedHand: boolean;
  layoutMode: LayoutMode;
  mobileViewMode: MobileViewMode;
  mobileNavBar: boolean;
  colorBlindMode: boolean;
  iconNamesMode: IconNamesMode;
  chronicleDirection: ChronicleDirection;
  debugUnlocked: boolean;
  debugRevealHidden: boolean;
  debugShowFullChronicle: boolean;
  debugShowAiDecisions: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  autoEndTurn: true,
  showOpponentMoves: 'dogma',
  showHumanOpponentMoves: 'dogma',
  playerTurnPopups: 'vertical',
  highlightOpponentLastTurn: true,
  achievementPopups: true,
  textSize: 'small',
  cardSize: 'small',
  colorScheme: 'classic',
  expandedHand: false,
  layoutMode: 'auto',
  mobileViewMode: 'compact',
  mobileNavBar: false,
  colorBlindMode: false,
  iconNamesMode: 'icons',
  chronicleDirection: 'turns_up_actions_down',
  debugUnlocked: false,
  debugRevealHidden: false,
  debugShowFullChronicle: false,
  debugShowAiDecisions: false,
};

const SETTINGS_STORAGE_KEY = 'innovation_4e_settings_v1';

export function loadSettings(): AppSettings {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ...DEFAULT_SETTINGS };
    }
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const rawLegacy = parsed as Partial<AppSettings> & { useOfficialIconNames?: boolean };
    const parsedIconNamesMode: IconNamesMode =
      parsed.iconNamesMode === 'icons' ||
      parsed.iconNamesMode === 'descriptors' ||
      parsed.iconNamesMode === 'official'
        ? parsed.iconNamesMode
        : rawLegacy.useOfficialIconNames === true
        ? 'official'
        : DEFAULT_SETTINGS.iconNamesMode;
    const parsedCardSize: CardSizeMode =
      parsed.cardSize === 'small' || parsed.cardSize === 'medium' || parsed.cardSize === 'large'
        ? parsed.cardSize
        : DEFAULT_SETTINGS.cardSize;
    const parsedTextSize: CardSizeMode =
      parsed.textSize === undefined
        ? parsedCardSize
        : parsed.textSize === 'small' ||
          parsed.textSize === 'medium' ||
          parsed.textSize === 'large'
        ? parsed.textSize
        : DEFAULT_SETTINGS.textSize;
    return {
      autoEndTurn: typeof parsed.autoEndTurn === 'boolean' ? parsed.autoEndTurn : DEFAULT_SETTINGS.autoEndTurn,
      showOpponentMoves:
        parsed.showOpponentMoves === 'off' ||
        parsed.showOpponentMoves === 'dogma' ||
        parsed.showOpponentMoves === 'full'
          ? parsed.showOpponentMoves
          : DEFAULT_SETTINGS.showOpponentMoves,
      showHumanOpponentMoves:
        parsed.showHumanOpponentMoves === 'off' ||
        parsed.showHumanOpponentMoves === 'dogma' ||
        parsed.showHumanOpponentMoves === 'full'
          ? parsed.showHumanOpponentMoves
          : DEFAULT_SETTINGS.showHumanOpponentMoves,
      playerTurnPopups:
        parsed.playerTurnPopups === 'off' ||
        parsed.playerTurnPopups === 'vertical' ||
        parsed.playerTurnPopups === 'on'
          ? parsed.playerTurnPopups
          : DEFAULT_SETTINGS.playerTurnPopups,
      highlightOpponentLastTurn:
        typeof parsed.highlightOpponentLastTurn === 'boolean'
          ? parsed.highlightOpponentLastTurn
          : DEFAULT_SETTINGS.highlightOpponentLastTurn,
      achievementPopups:
        typeof parsed.achievementPopups === 'boolean'
          ? parsed.achievementPopups
          : DEFAULT_SETTINGS.achievementPopups,
      textSize: parsedTextSize,
      cardSize: parsedCardSize,
      colorScheme:
        parsed.colorScheme === 'classic' ||
        parsed.colorScheme === 'obsidian' ||
        parsed.colorScheme === 'graphite' ||
        parsed.colorScheme === 'slate' ||
        parsed.colorScheme === 'stone' ||
        parsed.colorScheme === 'amethyst'
          ? parsed.colorScheme
          : DEFAULT_SETTINGS.colorScheme,
      expandedHand: typeof parsed.expandedHand === 'boolean' ? parsed.expandedHand : DEFAULT_SETTINGS.expandedHand,
      layoutMode:
        parsed.layoutMode === 'auto' || parsed.layoutMode === 'landscape' || parsed.layoutMode === 'portrait'
          ? parsed.layoutMode
          : DEFAULT_SETTINGS.layoutMode,
      mobileViewMode:
        parsed.mobileViewMode === 'large_swipe' ||
        parsed.mobileViewMode === 'compact' ||
        parsed.mobileViewMode === 'large_vertical'
          ? parsed.mobileViewMode
          : DEFAULT_SETTINGS.mobileViewMode,
      mobileNavBar:
        typeof parsed.mobileNavBar === 'boolean' ? parsed.mobileNavBar : DEFAULT_SETTINGS.mobileNavBar,
      colorBlindMode:
        typeof parsed.colorBlindMode === 'boolean' ? parsed.colorBlindMode : DEFAULT_SETTINGS.colorBlindMode,
      iconNamesMode: parsedIconNamesMode,
      chronicleDirection:
        parsed.chronicleDirection === 'chronological' ||
        parsed.chronicleDirection === 'reverse' ||
        parsed.chronicleDirection === 'turns_up_actions_down'
          ? parsed.chronicleDirection
          : DEFAULT_SETTINGS.chronicleDirection,
      debugUnlocked:
        typeof parsed.debugUnlocked === 'boolean'
          ? parsed.debugUnlocked
          : DEFAULT_SETTINGS.debugUnlocked,
      debugRevealHidden:
        typeof parsed.debugRevealHidden === 'boolean'
          ? parsed.debugRevealHidden
          : DEFAULT_SETTINGS.debugRevealHidden,
      debugShowFullChronicle:
        typeof parsed.debugShowFullChronicle === 'boolean'
          ? parsed.debugShowFullChronicle
          : DEFAULT_SETTINGS.debugShowFullChronicle,
      debugShowAiDecisions:
        typeof parsed.debugShowAiDecisions === 'boolean'
          ? parsed.debugShowAiDecisions
          : DEFAULT_SETTINGS.debugShowAiDecisions,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota / sandbox restrictions
  }
}

export const AUTO_HORIZONTAL_MIN_WIDTH = 900;
export const AUTO_HORIZONTAL_MIN_ASPECT_RATIO = 1.25;

export function computeIsHorizontalView(
  layoutMode: LayoutMode,
  viewportWidth: number,
  viewportHeight: number
): boolean {
  if (layoutMode === 'landscape') return true;
  if (layoutMode === 'portrait') return false;
  const safeHeight = Math.max(1, viewportHeight);
  const aspectRatio = viewportWidth / safeHeight;
  return (
    viewportWidth >= AUTO_HORIZONTAL_MIN_WIDTH &&
    aspectRatio >= AUTO_HORIZONTAL_MIN_ASPECT_RATIO
  );
}

export function shouldShowPlayerTurnPopups(
  mode: PlayerTurnPopupsMode,
  isHorizontalView: boolean
): boolean {
  if (mode === 'off') return false;
  if (mode === 'vertical') return !isHorizontalView;
  return true;
}
