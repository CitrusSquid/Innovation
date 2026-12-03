import { getAllSpecialAchievementStatuses } from './keywords';
import type { CanonicalAIBackend } from './tdWeights';
import type { GameState } from './types';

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
  if (!state.specialAchievementStatus) {
    state.specialAchievementStatus = getAllSpecialAchievementStatuses(state);
  }
  if (!state.undoMode) {
    state.undoMode = 'off';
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
  playerAIBackends: [
    CanonicalAIBackend,
    CanonicalAIBackend,
    CanonicalAIBackend,
    CanonicalAIBackend,
  ];
}

const VALID_BACKENDS = new Set(['heuristic', 'td_easy', 'td_medium', 'td_hard', 'td_full']);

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
    const normalizeBackend = (val: unknown): CanonicalAIBackend =>
      typeof val === 'string' && VALID_BACKENDS.has(val)
        ? (val as CanonicalAIBackend)
        : 'td_hard';
    return {
      undoMode,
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
