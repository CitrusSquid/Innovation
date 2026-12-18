import { CARD_DEF_BY_ID } from '../data/cards/catalog';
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

let slotIdCounter = 0;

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
  persistFailed?: boolean;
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

function compactCardForStorage(card: CardInstance): CardInstance {
  if (!card || card.isPlaceholder || !CARD_DEF_BY_ID.has(card.defId)) {
    return card;
  }
  return { instanceId: card.instanceId, defId: card.defId } as unknown as CardInstance;
}

function compactCardsListForStorage(cards: CardInstance[]): CardInstance[] {
  return cards.map(compactCardForStorage);
}

function compactPromptForStorage(prompt: PendingPrompt): PendingPrompt {
  const next = { ...prompt } as unknown as Record<string, unknown>;
  if (Array.isArray(next.candidates)) {
    next.candidates = compactCardsListForStorage(next.candidates as CardInstance[]);
  }
  if (Array.isArray(next.secondaryCandidates)) {
    next.secondaryCandidates = compactCardsListForStorage(next.secondaryCandidates as CardInstance[]);
  }
  if (Array.isArray(next.cards)) {
    next.cards = compactCardsListForStorage(next.cards as CardInstance[]);
  }
  if (Array.isArray(next.options)) {
    next.options = (next.options as unknown[]).map((opt) =>
      opt && typeof opt === 'object' && 'defId' in opt && 'instanceId' in opt
        ? compactCardForStorage(opt as CardInstance)
        : opt
    );
  }
  return next as unknown as PendingPrompt;
}

export function toCompactGameStateForStorage(state: GameState): GameState {
  const decks = { ...state.decks };
  for (const age of ALL_AGES) {
    decks[age] = compactCardsListForStorage(state.decks[age]);
  }
  const players = state.players.map((p) => {
    const board = { ...p.board };
    for (const color of ALL_COLORS) {
      board[color] = {
        ...p.board[color],
        cards: compactCardsListForStorage(p.board[color].cards),
      };
    }
    return {
      ...p,
      hand: compactCardsListForStorage(p.hand),
      scorePile: compactCardsListForStorage(p.scorePile),
      board,
      achievements: p.achievements.map((ach) =>
        ach.card ? { ...ach, card: compactCardForStorage(ach.card) } : ach
      ),
    };
  });

  let activeDogma = state.activeDogma;
  if (activeDogma?.subState) {
    const sub = activeDogma.subState;
    activeDogma = {
      ...activeDogma,
      subState: {
        ...sub,
        ...(sub.tempCards ? { tempCards: compactCardsListForStorage(sub.tempCards) } : {}),
        ...(sub.postReturnCard
          ? { postReturnCard: compactCardForStorage(sub.postReturnCard) }
          : {}),
        ...(sub.postReturnCards
          ? { postReturnCards: compactCardsListForStorage(sub.postReturnCards) }
          : {}),
      },
    };
  }

  return {
    ...state,
    decks,
    standardAchievements: compactCardsListForStorage(state.standardAchievements),
    junk: compactCardsListForStorage(state.junk),
    players,
    pendingPrompts: state.pendingPrompts.map(compactPromptForStorage),
    ...(activeDogma !== undefined ? { activeDogma } : {}),
    ...(state.selfExecuteEvents
      ? {
          selfExecuteEvents: state.selfExecuteEvents.map((ev) => ({
            ...ev,
            card: compactCardForStorage(ev.card),
          })),
        }
      : {}),
    ...(state.repeatDrawEvents
      ? {
          repeatDrawEvents: state.repeatDrawEvents.map((ev) => ({
            ...ev,
            card: compactCardForStorage(ev.card),
          })),
        }
      : {}),
    ...(state.dogmaFailureEvents
      ? {
          dogmaFailureEvents: state.dogmaFailureEvents.map((ev) => ({
            ...ev,
            ...(ev.cards
              ? {
                  cards: ev.cards.map((entry) => ({
                    ...entry,
                    card: compactCardForStorage(entry.card),
                  })),
                }
              : {}),
          })),
        }
      : {}),
  };
}

export function serializeGameState(
  state: GameState,
  options?: { compact?: boolean }
): string {
  return JSON.stringify(options?.compact ? toCompactGameStateForStorage(state) : state);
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
  const def = !card.isPlaceholder && card.defId ? CARD_DEF_BY_ID.get(card.defId) : undefined;
  if (def) {
    if (!card.name) card.name = def.name;
    if (card.age === undefined) card.age = def.age;
    if (!card.set) card.set = def.set;
    if (!card.color) card.color = def.color;
    if (!card.featuredIcon) card.featuredIcon = def.featuredIcon;
    if (!card.icons) card.icons = { ...def.icons };
    if (card.isPlaceholder === undefined) card.isPlaceholder = false;
  }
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
    for (const c of state.standardAchievements) {
      if (c && typeof c === 'object' && 'card' in (c as object)) {
        normalizeLegacyCardInstance((c as unknown as { card?: CardInstance }).card);
      } else {
        normalizeLegacyCardInstance(c);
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
    if (state.activeDogma.subState) {
      const sub = state.activeDogma.subState;
      if (sub.chosenIcon) {
        sub.chosenIcon = normalizeLegacyIconSlot(sub.chosenIcon) as FunctionalIcon;
      }
      if (Array.isArray(sub.tempCards)) {
        for (const c of sub.tempCards) normalizeLegacyCardInstance(c);
      }
      if (sub.postReturnCard) {
        normalizeLegacyCardInstance(sub.postReturnCard);
      }
      if (Array.isArray(sub.postReturnCards)) {
        for (const c of sub.postReturnCards) normalizeLegacyCardInstance(c);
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

export function hydrateGameState(parsed: unknown): GameState {
  const candidate = parsed as Partial<GameState>;
  if (
    !candidate ||
    typeof candidate !== 'object' ||
    typeof candidate.version !== 'number' ||
    !Array.isArray(candidate.players) ||
    candidate.players.length === 0 ||
    !candidate.decks ||
    typeof candidate.decks !== 'object' ||
    !candidate.phase
  ) {
    throw new Error('Invalid Innovation save state JSON.');
  }
  for (const age of ALL_AGES) {
    if (!Array.isArray(candidate.decks[age])) {
      throw new Error(`Invalid Innovation save state: missing Age ${age} deck.`);
    }
  }
  const state = candidate as GameState;
  if (
    typeof state.currentPlayerIndex !== 'number' ||
    state.currentPlayerIndex < 0 ||
    state.currentPlayerIndex >= state.players.length
  ) {
    state.currentPlayerIndex = 0;
  }
  if (!Array.isArray(state.standardAchievements)) state.standardAchievements = [];
  if (!Array.isArray(state.junk)) state.junk = [];
  if (!Array.isArray(state.pendingPrompts)) state.pendingPrompts = [];
  if (!Array.isArray(state.log)) state.log = [];
  if (!Array.isArray(state.revealedCardIds)) state.revealedCardIds = [];
  if (!Array.isArray(state.junkedStandardAges)) state.junkedStandardAges = [];
  migrateLegacyCoinIcons(state);
  if (!state.specialAchievementStatus) {
    state.specialAchievementStatus = getAllSpecialAchievementStatuses(state);
  }
  if (state.undoMode !== 'fair' && state.undoMode !== 'full') {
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

export function deserializeGameState(raw: string): GameState {
  return hydrateGameState(JSON.parse(raw));
}

export function saveAutoMatch(state: GameState): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    window.localStorage.setItem(AUTO_SAVE_KEY, serializeGameState(state, { compact: true }));
    return true;
  } catch {
    return false;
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
  slotIdCounter += 1;
  const record: SaveSlotRecord = {
    id: `slot_${Date.now()}_${slotIdCounter}_${Math.random().toString(36).slice(2, 6)}`,
    label:
      label?.trim() ||
      `${state.variant} · Turn ${state.turnNumber} (${state.players.map((p) => p.name).join(' vs ')})`,
    savedAt: new Date().toISOString(),
    variant: state.variant,
    controlMode: state.controlMode,
    turnNumber: state.turnNumber,
    stateJson: serializeGameState(state, { compact: true }),
  };
  const next = [record, ...slots].slice(0, 8);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(SLOTS_KEY, JSON.stringify(next));
    } catch {
      record.persistFailed = true;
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
    undoStack: history.undoStack.slice(-MAX_PERSISTED_UNDO_STATES).map(toCompactGameStateForStorage),
    redoStack: history.redoStack.slice(-MAX_PERSISTED_UNDO_STATES).map(toCompactGameStateForStorage),
  };
  try {
    window.localStorage.setItem(UNDO_HISTORY_KEY, JSON.stringify(normalized));
  } catch {
    try {
      const compact: PersistedUndoHistory = {
        seed: history.seed,
        undoMode: history.undoMode,
        undoStack: normalized.undoStack.slice(-3),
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
    const undoStack = parsed.undoStack.map((s) => hydrateGameState(s));
    const redoStack = parsed.redoStack.map((s) => hydrateGameState(s));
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
