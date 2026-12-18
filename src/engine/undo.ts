import { ALL_COLORS } from './constants';
import type { GameState, GameVariant, TurnAction, UndoMode } from './types';

export function getSeatTeamId(variant: GameVariant, seatIndex: number): string {
  return variant === '2v2' ? (seatIndex % 2 === 0 ? 'A' : 'B') : `T${seatIndex + 1}`;
}

/**
 * Returns true when at least two active human seats belong to opposing teams
 * (e.g. Human vs Human, or Human+AI vs Human+AI), and false when all humans
 * share the same team (e.g. Human vs AI, or Human+Human vs AI+AI).
 */
export function hasHumanOpponents(
  variant: GameVariant,
  playerIsAI: ReadonlyArray<boolean>
): boolean {
  const seatCount = variant === '1v1' ? 2 : variant === '1v1v1' ? 3 : 4;
  const humanTeams = new Set<string>();
  for (let i = 0; i < seatCount; i++) {
    if (!playerIsAI[i]) {
      humanTeams.add(getSeatTeamId(variant, i));
    }
  }
  return humanTeams.size >= 2;
}

export function resolveUndoMode(
  mode: UndoMode | undefined,
  variant: GameVariant,
  playerIsAI: ReadonlyArray<boolean>
): UndoMode {
  const requested: UndoMode = mode === 'fair' || mode === 'full' ? mode : 'off';
  if (requested === 'full' && hasHumanOpponents(variant, playerIsAI)) {
    return 'fair';
  }
  return requested;
}

function sameCardInstanceList(
  a: ReadonlyArray<{ instanceId: string }>,
  b: ReadonlyArray<{ instanceId: string }>
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].instanceId !== b[i].instanceId) return false;
  }
  return true;
}

/**
 * Checks whether applying `action` from `prevState` to `nextState` revealed new
 * hidden information or required an opponent decision, disallowing Fair Undo.
 */
export function shouldInvalidateFairUndo(
  prevState: GameState,
  nextState: GameState,
  action: TurnAction
): boolean {
  const actor = prevState.players.find((p) => p.id === action.playerId);
  if (!actor || actor.isAI) return true;

  if (action.type === 'end_turn' || action.type === 'setup_meld') {
    return true;
  }

  if (nextState.phase !== prevState.phase) {
    return true;
  }

  if (prevState.players[prevState.currentPlayerIndex]?.id !== action.playerId) {
    return true;
  }

  if (nextState.currentPlayerIndex !== prevState.currentPlayerIndex) {
    return true;
  }

  if ((nextState.drawSeq ?? 0) !== (prevState.drawSeq ?? 0)) {
    return true;
  }

  if (
    (nextState.revealSeq ?? 0) !== (prevState.revealSeq ?? 0) ||
    nextState.revealedCardIds.length > prevState.revealedCardIds.length
  ) {
    return true;
  }

  if ((nextState.opponentStepSeq ?? 0) !== (prevState.opponentStepSeq ?? 0)) {
    return true;
  }

  if (nextState.pendingPrompts.some((p) => p.playerId !== action.playerId)) {
    return true;
  }

  for (let i = 0; i < prevState.players.length; i++) {
    const prevP = prevState.players[i];
    if (prevP.id === action.playerId) continue;
    const nextP = nextState.players[i];
    if (!nextP) return true;
    if (
      !sameCardInstanceList(prevP.hand, nextP.hand) ||
      !sameCardInstanceList(prevP.scorePile, nextP.scorePile) ||
      prevP.achievements.length !== nextP.achievements.length ||
      prevP.eliminated !== nextP.eliminated
    ) {
      return true;
    }
    for (const color of ALL_COLORS) {
      if (
        !sameCardInstanceList(prevP.board[color].cards, nextP.board[color].cards) ||
        prevP.board[color].splay !== nextP.board[color].splay
      ) {
        return true;
      }
    }
  }

  return false;
}
