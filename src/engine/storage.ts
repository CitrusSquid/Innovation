import { BASE_CARD_DATABASE } from '../data/cards/catalog';
import { ALL_AGES, ALL_COLORS } from './constants';
import { getAllSpecialAchievementStatuses } from './keywords';
import type { CanonicalAIBackend } from './tdWeights';
import type {
  CardAbility,
  CardDefinition,
  CardInstance,
  FunctionalIcon,
  GameState,
  IconSlot,
  PendingPrompt,
} from './types';

const CARD_DEF_BY_ID = new Map<string, CardDefinition>(
  BASE_CARD_DATABASE.map((def) => [def.id, def])
);

const AUTO_SAVE_KEY = 'innovation_4e_autosave_v1';
const SLOTS_KEY = 'innovation_4e_saveslots_v1';
const UNDO_HISTORY_KEY = 'innovation_4e_undohistory_v1';
const MATCH_SETUP_KEY = 'innovation_4e_match_setup_v1';
const MAX_PERSISTED_UNDO_STATES = 20;

export interface PersistedUndoHistory {
  seed: number;
  undoMode: NonNullable<GameState['undoMode']>;
  undoStack: GameState[];
  redoStack: GameState[];
}

export interface SaveSlotRecord {
  id: string;
  label: string;
  savedAt: string;
  variant: GameState['variant'];
  controlMode: GameState['controlMode'];
  turnNumber: number;
  stateJson: string;
}

export function isLocalStorageAvailable(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    const probeKey = '__innovation_4e_storage_probe__';
    window.localStorage.setItem(probeKey, '1');
    window.localStorage.removeItem(probeKey);
    return true;
  } catch {
    return false;
  }
}

export function serializeGameState(state: GameState): string {
  return JSON.stringify(state);
}

function normalizeLegacyIconSlot<T extends string>(icon: T): T {
  return (icon === 'coin' ? 'crown' : icon) as T;
}

function hydrateCardAbilityFromDef(
  ability: CardAbility,
  def: CardDefinition | undefined
): CardAbility {
  const normalizedIcon = normalizeLegacyIconSlot(ability.icon) as FunctionalIcon;
  const canonical = def?.abilities.find((entry) => entry.index === ability.index);
  if (!canonical) {
    return ability.icon === normalizedIcon ? ability : { ...ability, icon: normalizedIcon };
  }
  return {
    ...ability,
    icon: canonical.icon,
    isDemand: canonical.isDemand,
    text: canonical.text,
  };
}

function normalizeLegacyCardInstance(card: CardInstance | undefined): void {
  if (!card || typeof card !== 'object') return;
  if (card.featuredIcon) {
    card.featuredIcon = normalizeLegacyIconSlot(card.featuredIcon) as FunctionalIcon;
  }
  if (card.icons) {
    for (const slot of ['tl', 'bl', 'bc', 'br'] as const) {
      if (card.icons[slot]) {
        card.icons[slot] = normalizeLegacyIconSlot(card.icons[slot]) as IconSlot;
      }
    }
  }
  const def = !card.isPlaceholder && card.defId ? CARD_DEF_BY_ID.get(card.defId) : undefined;
  if (Array.isArray(card.abilities)) {
    card.abilities = card.abilities.map((ab) => hydrateCardAbilityFromDef(ab, def));
  } else if (def) {
    card.abilities = def.abilities.map((ab) => ({ ...ab }));
  }
}

function normalizeLegacyPrompt(prompt: PendingPrompt | undefined): void {
  if (!prompt || typeof prompt !== 'object') return;
  if ('candidates' in prompt && Array.isArray(prompt.candidates)) {
    for (const c of prompt.candidates) normalizeLegacyCardInstance(c);
  }
  if ('secondaryCandidates' in prompt && Array.isArray(prompt.secondaryCandidates)) {
    for (const c of prompt.secondaryCandidates) normalizeLegacyCardInstance(c);
  }
  if ('cards' in prompt && Array.isArray(prompt.cards)) {
    for (const c of prompt.cards) normalizeLegacyCardInstance(c);
  }
  if ('options' in prompt && Array.isArray(prompt.options)) {
    for (const opt of prompt.options) {
      if (opt && typeof opt === 'object' && 'defId' in opt) {
        normalizeLegacyCardInstance(opt as CardInstance);
      }
    }
  }
}

function migrateLegacyCoinIcons(state: GameState): void {
  for (const age of ALL_AGES) {
    const deck = state.decks?.[age];
    if (Array.isArray(deck)) {
      for (const c of deck) normalizeLegacyCardInstance(c);
    }
  }
  if (Array.isArray(state.standardAchievements)) {
    for (const ach of state.standardAchievements) {
      if (ach && typeof ach === 'object' && 'card' in ach) {
        normalizeLegacyCardInstance((ach as { card?: CardInstance }).card);
      }
    }
  }
  if (Array.isArray(state.junk)) {
    for (const c of state.junk) normalizeLegacyCardInstance(c);
  }
  for (const player of state.players ?? []) {
    if (Array.isArray(player.hand)) {
      for (const c of player.hand) normalizeLegacyCardInstance(c);
    }
    if (Array.isArray(player.scorePile)) {
      for (const c of player.scorePile) normalizeLegacyCardInstance(c);
    }
    for (const color of ALL_COLORS) {
      const cards = player.board?.[color]?.cards;
      if (Array.isArray(cards)) {
        for (const c of cards) normalizeLegacyCardInstance(c);
      }
    }
    if (Array.isArray(player.achievements)) {
      for (const ach of player.achievements) {
        if (ach && typeof ach === 'object' && 'card' in ach) {
          normalizeLegacyCardInstance((ach as { card?: CardInstance }).card);
        }
      }
    }
  }
  if (state.activeDogma) {
    const activeDef = state.activeDogma.sourceCardDefId
      ? CARD_DEF_BY_ID.get(state.activeDogma.sourceCardDefId)
      : undefined;
    if (state.activeDogma.featuredIcon) {
      state.activeDogma.featuredIcon = normalizeLegacyIconSlot(
        state.activeDogma.featuredIcon
      ) as FunctionalIcon;
    }
    if (Array.isArray(state.activeDogma.lockedAbilities)) {
      state.activeDogma.lockedAbilities = state.activeDogma.lockedAbilities.map((ab) =>
        hydrateCardAbilityFromDef(ab, activeDef)
      );
    }
    for (const step of state.activeDogma.steps ?? []) {
      if (step && typeof step === 'object' && 'ability' in step) {
        const ability = (step as { ability?: CardAbility }).ability;
        if (ability) {
          (step as { ability?: CardAbility }).ability = hydrateCardAbilityFromDef(
            ability,
            activeDef
          );
        }
      }
      if (step && typeof step === 'object' && step.sourceAbility) {
        const stepDef = step.sourceCardDefId
          ? CARD_DEF_BY_ID.get(step.sourceCardDefId)
          : activeDef;
        step.sourceAbility = hydrateCardAbilityFromDef(step.sourceAbility, stepDef);
      }
    }
  }
  for (const p of state.pendingPrompts ?? []) {
    normalizeLegacyPrompt(p);
  }
  for (const ev of state.selfExecuteEvents ?? []) {
    normalizeLegacyCardInstance(ev.card);
  }
  for (const ev of state.repeatDrawEvents ?? []) {
    normalizeLegacyCardInstance(ev.card);
  }
  for (const ev of state.dogmaFailureEvents ?? []) {
    for (const entry of ev.cards ?? []) {
      normalizeLegacyCardInstance(entry.card);
    }
  }
}

export function deserializeGameState(raw: string): GameState {
  const parsed = JSON.parse(raw) as Partial<GameState>;
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    typeof parsed.version !== 'number' ||
    !Array.isArray(parsed.players) ||
    !parsed.decks ||
    !parsed.phase
  ) {
    throw new Error('Invalid Innovation save state JSON.');
  }
  const state = parsed as GameState;
  migrateLegacyCoinIcons(state);
  if (!state.specialAchievementStatus) {
    state.specialAchievementStatus = getAllSpecialAchievementStatuses(state);
  }
  if (!state.undoMode) {
    state.undoMode = 'off';
  }
  if (
    state.aiAssistanceMode !== 'on' &&
    state.aiAssistanceMode !== 'full'
  ) {
    state.aiAssistanceMode = 'off';
  }
  if (typeof state.drawSeq !== 'number') {
    state.drawSeq = 0;
  }
  if (typeof state.revealSeq !== 'number') {
    state.revealSeq = 0;
  }
  if (typeof state.opponentStepSeq !== 'number') {
    state.opponentStepSeq = 0;
  }
  return state;
}

export function saveAutoMatch(state: GameState): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(AUTO_SAVE_KEY, serializeGameState(state));
  } catch {
    // Ignore quota errors cleanly
  }
}

export function loadAutoMatch(): GameState | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(AUTO_SAVE_KEY);
    if (!raw) return null;
    return deserializeGameState(raw);
  } catch {
    return null;
  }
}

export function clearAutoMatch(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.removeItem(AUTO_SAVE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function listSaveSlots(): SaveSlotRecord[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(SLOTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SaveSlotRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveNamedSlot(state: GameState, label?: string): SaveSlotRecord {
  const slots = listSaveSlots();
  const record: SaveSlotRecord = {
    id: `slot_${Date.now()}`,
    label:
      label?.trim() ||
      `${state.variant} · Turn ${state.turnNumber} (${state.players.map((p) => p.name).join(' vs ')})`,
    savedAt: new Date().toISOString(),
    variant: state.variant,
    controlMode: state.controlMode,
    turnNumber: state.turnNumber,
    stateJson: serializeGameState(state),
  };
  const next = [record, ...slots].slice(0, 8);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(SLOTS_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota errors
    }
  }
  return record;
}

export function deleteSaveSlot(slotId: string): SaveSlotRecord[] {
  const next = listSaveSlots().filter((s) => s.id !== slotId);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(SLOTS_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
  }
  return next;
}

export function saveUndoHistory(history: PersistedUndoHistory): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  const normalized: PersistedUndoHistory = {
    seed: history.seed,
    undoMode: history.undoMode,
    undoStack: history.undoStack.slice(-MAX_PERSISTED_UNDO_STATES),
    redoStack: history.redoStack.slice(-MAX_PERSISTED_UNDO_STATES),
  };
  try {
    window.localStorage.setItem(UNDO_HISTORY_KEY, JSON.stringify(normalized));
  } catch {
    try {
      const compact: PersistedUndoHistory = {
        seed: history.seed,
        undoMode: history.undoMode,
        undoStack: history.undoStack.slice(-3),
        redoStack: [],
      };
      window.localStorage.setItem(UNDO_HISTORY_KEY, JSON.stringify(compact));
    } catch {
      try {
        window.localStorage.removeItem(UNDO_HISTORY_KEY);
      } catch {
        // Ignore storage errors
      }
    }
  }
}

export function loadUndoHistory(
  expectedSeed: number,
  expectedUndoMode: GameState['undoMode']
): PersistedUndoHistory | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(UNDO_HISTORY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedUndoHistory>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.seed !== expectedSeed ||
      !expectedUndoMode ||
      parsed.undoMode !== expectedUndoMode ||
      !Array.isArray(parsed.undoStack) ||
      !Array.isArray(parsed.redoStack)
    ) {
      return null;
    }
    const undoStack = parsed.undoStack.map((s) => deserializeGameState(JSON.stringify(s)));
    const redoStack = parsed.redoStack.map((s) => deserializeGameState(JSON.stringify(s)));
    return {
      seed: expectedSeed,
      undoMode: expectedUndoMode,
      undoStack,
      redoStack,
    };
  } catch {
    return null;
  }
}

export function clearUndoHistory(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.removeItem(UNDO_HISTORY_KEY);
  } catch {
    // Ignore storage errors
  }
}

export interface PersistedMatchSetup {
  undoMode: NonNullable<GameState['undoMode']>;
  aiAssistanceEnabled?: boolean;
  playerAIBackends: [
    CanonicalAIBackend,
    CanonicalAIBackend,
    CanonicalAIBackend,
    CanonicalAIBackend,
  ];
}

const VALID_BACKENDS = new Set([
  'heuristic',
  'td_very_easy',
  'td_easy',
  'td_medium',
  'td_hard',
  'td_expert',
  'td_full',
]);

export function saveLastMatchSetup(setup: PersistedMatchSetup): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(MATCH_SETUP_KEY, JSON.stringify(setup));
  } catch {
    // Ignore storage errors
  }
}

export function loadLastMatchSetup(): PersistedMatchSetup | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(MATCH_SETUP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedMatchSetup>;
    if (!parsed || typeof parsed !== 'object') return null;
    const undoMode: PersistedMatchSetup['undoMode'] =
      parsed.undoMode === 'fair' || parsed.undoMode === 'full' ? parsed.undoMode : 'off';
    const rawBackends = Array.isArray(parsed.playerAIBackends) ? parsed.playerAIBackends : [];
    const normalizeBackend = (val: unknown): CanonicalAIBackend => {
      if (typeof val !== 'string' || !VALID_BACKENDS.has(val)) return 'td_hard';
      return val === 'td_full' ? 'td_expert' : (val as CanonicalAIBackend);
    };
    return {
      undoMode,
      aiAssistanceEnabled: Boolean(parsed.aiAssistanceEnabled),
      playerAIBackends: [
        normalizeBackend(rawBackends[0]),
        normalizeBackend(rawBackends[1]),
        normalizeBackend(rawBackends[2]),
        normalizeBackend(rawBackends[3]),
      ],
    };
  } catch {
    return null;
  }
}
