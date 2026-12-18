import {
  debugSwapHumanAndAI,
  debugTakeAnyCard,
  debugTakeOverPlayer,
  debugTriggerEndGame,
  debugUpdateMatchSeats,
} from './debug';
import {
  applyAction,
  createGame,
  setGameAiAssistanceMode,
  setGameUndoMode,
  setManualEndTurn,
} from './engine';
import { cloneGameState } from './keywords';
import type { GameState, MatchReplayStep, UndoMode } from './types';
import { shouldInvalidateFairUndo } from './undo';

/**
 * Applies a single recorded MatchReplayStep to a replay GameState, normalizing
 * synthetic prompt IDs if a preceding step shifted prompt sequence numbers.
 */
export function applyMatchHistoryStep(state: GameState, step: MatchReplayStep): GameState {
  if (step.kind === 'action') {
    let act = step.action;
    if (act.type === 'answer_prompt' && state.pendingPrompts[0]) {
      const top = state.pendingPrompts[0];
      if (
        top.playerId === act.playerId &&
        top.id !== act.promptId &&
        top.id.replace(/_\d+$/, '') === act.promptId.replace(/_\d+$/, '')
      ) {
        act = { ...act, promptId: top.id };
      }
    }
    return applyAction(state, act);
  }
  if (step.kind === 'set_manual_end_turn') {
    return setManualEndTurn(state, step.manual, step.manualForAI);
  }
  if (step.kind === 'debug_take_card') {
    return debugTakeAnyCard(state, step.playerId, step.defId).nextState;
  }
  if (step.kind === 'debug_end_game') {
    return debugTriggerEndGame(state, step.playerId, step.outcome);
  }
  if (step.kind === 'debug_take_over') {
    return debugTakeOverPlayer(state, step.playerId);
  }
  if (step.kind === 'debug_swap_player') {
    return debugSwapHumanAndAI(state, step.humanPlayerId, step.aiPlayerId);
  }
  if (step.kind === 'debug_update_seats') {
    return debugUpdateMatchSeats(state, step.seats);
  }
  return state;
}

function syncReplayModes(
  state: GameState,
  targetMode: UndoMode,
  aiAssistanceMode: NonNullable<GameState['aiAssistanceMode']>
): GameState {
  let next = state;
  if (next.undoMode !== targetMode) {
    next = setGameUndoMode(next, targetMode);
  }
  if ((next.aiAssistanceMode ?? 'off') !== aiAssistanceMode) {
    next = setGameAiAssistanceMode(next, aiAssistanceMode);
  }
  return next;
}

/**
 * Reconstructs historical undo checkpoints by replaying `state.matchHistory`
 * from turn 0 with `targetMode` active. Used when enabling Undo mid-game so
 * players can take back turns played before Undo was unlocked.
 */
export function reconstructUndoHistoryFromMatchHistory(
  state: GameState,
  targetMode: UndoMode,
  maxDepth = 50
): GameState[] {
  if (targetMode === 'off' || !state.matchHistory) {
    return [];
  }

  const history = state.matchHistory;
  const aiAssistanceMode = state.aiAssistanceMode ?? 'off';
  let replayState = syncReplayModes(
    createGame({
      variant: history.variant,
      controlMode: history.controlMode,
      playerNames: history.playerNames,
      playerIsAI: history.playerIsAI,
      playerAIBackends: history.playerAIBackends,
      seed: history.seed,
      manualEndTurn: history.manualEndTurn,
      manualEndTurnForAI: history.manualEndTurnForAI,
      undoMode: targetMode,
      aiAssistanceMode,
    }),
    targetMode,
    aiAssistanceMode
  );

  let stack: GameState[] = [];
  for (const step of history.steps) {
    const prev = replayState;
    const next = syncReplayModes(applyMatchHistoryStep(prev, step), targetMode, aiAssistanceMode);

    if (step.kind === 'action') {
      const act = step.action;
      const actor = prev.players.find((p) => p.id === act.playerId);
      const prevAllAI = prev.players.every((p) => p.isAI);
      const isHumanOrAllAI = prevAllAI || Boolean(actor && !actor.isAI);
      const isPromptResolution =
        act.type !== 'setup_meld' &&
        (act.type === 'answer_prompt' || prev.pendingPrompts.length > 0);

      if (targetMode === 'fair') {
        if (shouldInvalidateFairUndo(prev, next, act) || next.phase === 'gameover') {
          stack = [];
        } else if (isHumanOrAllAI && !isPromptResolution) {
          stack.push(cloneGameState(prev));
        }
      } else if (isHumanOrAllAI && act.type !== 'end_turn' && !isPromptResolution) {
        stack.push(cloneGameState(prev));
      }
    } else if (step.kind !== 'set_manual_end_turn') {
      if (targetMode === 'fair') {
        stack = [];
      } else {
        stack.push(cloneGameState(prev));
      }
    }

    if (stack.length > maxDepth) {
      stack = stack.slice(-maxDepth);
    }
    replayState = next;
  }

  if (targetMode === 'fair' && replayState.phase === 'gameover') {
    return [];
  }

  return stack;
}
