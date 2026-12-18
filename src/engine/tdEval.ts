import { buildFairPlaySimState, resolveStateThroughPrompts, assessSituation } from './ai';
import {
  debugSwapHumanAndAI,
  debugTakeAnyCard,
  debugTakeOverPlayer,
  debugTriggerEndGame,
  debugUpdateMatchSeats,
} from './debug';
import { applyAction, createGame, setManualEndTurn } from './engine';
import { cloneGameState } from './keywords';
import { projectPlayerView } from './playerView';
import { extractTDFeatures, extractTDFeaturesFromState, getTDInputSize } from './tdFeatures';
import {
  createForwardWorkspace,
  evaluateTDWinProbability,
  forwardTDFunnel,
  type TDFunnelModel,
  type TDForwardWorkspace,
} from './tdNetwork';
import {
  advanceAllyThenEvalOpponent,
  blendWithOpponentReply,
  evaluateGameStateWithTD,
  evaluateTDTurnWithModel,
} from './tdPlanner';
import { getAIDifficultyProfile } from './tdProfiles';
import type {
  GameState,
  MatchHistory,
  PlayerView,
  TurnAction,
} from './types';

export interface LiveAssistHintMove {
  action: TurnAction;
  label: string;
  winProb: number;
  delta: number;
}

export interface LiveAssistResult {
  viewerId: string;
  playerWinProb: number;
  baselineWinProb: number;
  trueWinProb?: number;
  topMoves: LiveAssistHintMove[];
}

export interface MatchEvalPoint {
  turn: number;
  activePlayerId: string;
  truePrimaryProb: number;
  trueProbsByPlayer: Record<string, number>;
  perspectiveProbsByPlayer?: Record<string, number>;
}

export interface ReplayedTurnSnapshot {
  turn: number;
  activePlayerId: string;
  state: GameState;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0.5;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function getTerminalWinProb(state: GameState, playerId: string): number {
  const victory = state.victory;
  if (!victory) return 0;
  if (victory.winnerPlayerIds.includes(playerId)) return 1.0;
  if (victory.winnerPlayerIds.length === 0) {
    return state.variant === '1v1v1' ? 1 / 3 : 0.5;
  }
  return 0.0;
}

function getActiveActorIdForState(state: GameState): string {
  if (state.pendingPrompts.length > 0) {
    return state.pendingPrompts[0].playerId;
  }
  return state.players[state.currentPlayerIndex]?.id ?? state.players[0].id;
}

function evaluateInactiveViewerFairPlay(
  view: PlayerView,
  model: TDFunnelModel,
  featureBuf: Float32Array,
  ws: TDForwardWorkspace,
  oppReplyBlendWeight = 0.35
): { winProb: number; baselineWinProb: number } {
  const expertOpts = getAIDifficultyProfile('td_expert').plannerOptions!;
  const baselineWinProb = evaluateTDWinProbability(
    model,
    extractTDFeatures(view, featureBuf),
    ws
  );

  if (view.phase !== 'playing') {
    return { winProb: clamp01(baselineWinProb), baselineWinProb: clamp01(baselineWinProb) };
  }

  const oppSamples = Math.max(1, expertOpts.oppReplySamples ?? 4);
  const enableTwoAction = Boolean(expertOpts.enableOppTwoAction);
  const beamW = expertOpts.oppStep2BeamWidth ?? 2;
  const maxMelds1 = expertOpts.oppMaxMeldsStep1 ?? 2;
  const maxMelds2 = expertOpts.oppMaxMeldsStep2 ?? 1;
  const evalLeaf = (s: GameState, pid: string) =>
    evaluateGameStateWithTD(s, pid, model, featureBuf, ws);

  let oppWinSum = 0;
  let oppWinCount = 0;
  for (let r = 0; r < oppSamples; r++) {
    let world = buildFairPlaySimState(view, r);
    if (world.pendingPrompts.length > 0) {
      const promptActorId = world.pendingPrompts[0].playerId;
      const promptSitu = assessSituation(projectPlayerView(world, promptActorId));
      world = resolveStateThroughPrompts(
        world,
        promptActorId,
        promptSitu,
        1,
        { remaining: 8 },
        undefined,
        undefined,
        evalLeaf
      );
    }
    const rep = advanceAllyThenEvalOpponent(
      world,
      view.viewerId,
      model,
      featureBuf,
      ws,
      enableTwoAction,
      beamW,
      maxMelds1,
      maxMelds2
    );
    if (rep !== null) {
      oppWinSum += rep;
      oppWinCount += 1;
    }
  }

  const oppRef = oppWinCount > 0 ? oppWinSum / oppWinCount : null;
  const blended = blendWithOpponentReply(baselineWinProb, oppRef, oppReplyBlendWeight);
  return {
    winProb: clamp01(blended),
    baselineWinProb: clamp01(baselineWinProb),
  };
}

/**
 * Evaluates a position strictly from `view` (zero hidden information) using Expert TD logic.
 */
export function evaluateFairPlayAssist(
  view: PlayerView,
  model: TDFunnelModel,
  featureBufArg?: Float32Array,
  wsArg?: TDForwardWorkspace
): LiveAssistResult {
  const featureBuf = featureBufArg ?? new Float32Array(getTDInputSize(view.variant));
  const ws = wsArg ?? createForwardWorkspace(model.outputSize, model.inputSize);
  const expertOpts = getAIDifficultyProfile('td_expert').plannerOptions!;

  if (view.phase === 'gameover' && view.victory) {
    const won = view.victory.winnerPlayerIds.includes(view.viewerId);
    const prob = won
      ? 1.0
      : view.victory.winnerPlayerIds.length === 0
      ? view.variant === '1v1v1'
        ? 1 / 3
        : 0.5
      : 0.0;
    return {
      viewerId: view.viewerId,
      playerWinProb: prob,
      baselineWinProb: prob,
      topMoves: [],
    };
  }

  const viewerPub = view.players.find((p) => p.id === view.viewerId);
  if (viewerPub?.eliminated) {
    return {
      viewerId: view.viewerId,
      playerWinProb: 0,
      baselineWinProb: 0,
      topMoves: [],
    };
  }

  const viewerCanAct =
    view.pendingPromptForViewer !== null ||
    (view.phase === 'playing' &&
      view.currentPlayerId === view.viewerId &&
      view.actionsRemaining > 0 &&
      view.waitingOnPlayerId === null);

  if (viewerCanAct) {
    const res = evaluateTDTurnWithModel(view, model, undefined, {
      ...expertOpts,
      featureBuf,
      workspace: ws,
    });
    return {
      viewerId: view.viewerId,
      playerWinProb: clamp01(res.bestWinProb),
      baselineWinProb: clamp01(res.baselineWinProb),
      topMoves: res.topMoves.slice(0, 3).map((m) => ({
        action: m.action,
        label: m.label,
        winProb: clamp01(m.expectedWinProb),
        delta: m.delta,
      })),
    };
  }

  if (view.phase === 'setup') {
    const uniform = view.variant === '1v1v1' ? 1 / 3 : 0.5;
    return {
      viewerId: view.viewerId,
      playerWinProb: uniform,
      baselineWinProb: uniform,
      topMoves: [],
    };
  }

  const inactive = evaluateInactiveViewerFairPlay(view, model, featureBuf, ws, 0.5);
  return {
    viewerId: view.viewerId,
    playerWinProb: inactive.winProb,
    baselineWinProb: inactive.baselineWinProb,
    topMoves: [],
  };
}

/**
 * Evaluates true omniscient win probabilities for all players on `state`
 * (using all real card locations, never hidden-info sampling).
 */
export function evaluateTrueAllPlayers(
  state: GameState,
  model: TDFunnelModel,
  featureBufArg?: Float32Array,
  wsArg?: TDForwardWorkspace
): { truePrimaryProb: number; trueProbsByPlayer: Record<string, number> } {
  const featureBuf = featureBufArg ?? new Float32Array(getTDInputSize(state.variant));
  const ws = wsArg ?? createForwardWorkspace(model.outputSize, model.inputSize);
  const expertOpts = getAIDifficultyProfile('td_expert').plannerOptions!;

  const trueProbsByPlayer: Record<string, number> = {};
  if (state.phase === 'gameover' && state.victory) {
    for (const p of state.players) {
      trueProbsByPlayer[p.id] = getTerminalWinProb(state, p.id);
    }
    return {
      truePrimaryProb: trueProbsByPlayer[state.players[0].id] ?? 0,
      trueProbsByPlayer,
    };
  }

  if (state.phase === 'setup') {
    const uniform = state.variant === '1v1v1' ? 1 / 3 : 0.5;
    for (const p of state.players) {
      trueProbsByPlayer[p.id] = uniform;
    }
    return {
      truePrimaryProb: uniform,
      trueProbsByPlayer,
    };
  }

  const exactSim = { ...cloneGameState(state), fastSimulation: true };
  const activeId = getActiveActorIdForState(exactSim);
  const activeIdx = Math.max(
    0,
    exactSim.players.findIndex((p) => p.id === activeId)
  );
  const activePlayer = exactSim.players[activeIdx];
  const canActiveSearch =
    exactSim.pendingPrompts.length > 0 ||
    (exactSim.currentPlayerIndex === activeIdx && exactSim.actionsRemaining > 0);

  let activeProb = 0.5;
  let evalRefState: GameState = exactSim;

  if (activePlayer && !activePlayer.eliminated && canActiveSearch) {
    const activeView = projectPlayerView(exactSim, activePlayer.id, { revealHidden: false });
    const res = evaluateTDTurnWithModel(activeView, model, undefined, {
      ...expertOpts,
      exactState: exactSim,
      oppReplyBlendWeight: 0.5,
      featureBuf,
      workspace: ws,
    });
    activeProb = clamp01(res.bestWinProb);
    if (res.bestEndState) {
      evalRefState = res.bestEndState;
    }
  } else if (activePlayer && !activePlayer.eliminated) {
    const raw = evaluateGameStateWithTD(exactSim, activePlayer.id, model, featureBuf, ws);
    const rep = advanceAllyThenEvalOpponent(
      exactSim,
      activePlayer.id,
      model,
      featureBuf,
      ws,
      Boolean(expertOpts.enableOppTwoAction),
      expertOpts.oppStep2BeamWidth ?? 2,
      expertOpts.oppMaxMeldsStep1 ?? 2,
      expertOpts.oppMaxMeldsStep2 ?? 1
    );
    activeProb = clamp01(blendWithOpponentReply(raw, rep, 0.5));
  } else {
    activeProb = 0;
  }

  if (state.variant !== '1v1v1') {
    const teamA = state.players[0].teamId;
    const pTeamA = activePlayer?.teamId === teamA ? activeProb : 1 - activeProb;
    for (const p of state.players) {
      trueProbsByPlayer[p.id] = p.teamId === teamA ? pTeamA : 1 - pTeamA;
    }
    return {
      truePrimaryProb: clamp01(pTeamA),
      trueProbsByPlayer,
    };
  }

  // 1v1v1: anchor active player's omniscient Expert prob & distribute remaining mass
  // across non-eliminated opponents using the 3-output softmax on the optimal state.
  if (evalRefState.phase === 'gameover' && evalRefState.victory) {
    for (const p of state.players) {
      trueProbsByPlayer[p.id] = getTerminalWinProb(evalRefState, p.id);
    }
    return {
      truePrimaryProb: trueProbsByPlayer[state.players[0].id] ?? 0,
      trueProbsByPlayer,
    };
  }

  const n = state.players.length;
  const feats = extractTDFeaturesFromState(evalRefState, activePlayer.id, featureBuf);
  const rawProbs = forwardTDFunnel(model, feats, ws);
  const aliveIndices = state.players
    .map((p, idx) => (!p.eliminated ? idx : -1))
    .filter((idx) => idx >= 0);

  if (aliveIndices.length <= 1) {
    for (const p of state.players) {
      trueProbsByPlayer[p.id] = p.eliminated ? 0 : 1;
    }
    return {
      truePrimaryProb: trueProbsByPlayer[state.players[0].id] ?? 0,
      trueProbsByPlayer,
    };
  }

  const otherIndices = aliveIndices.filter((idx) => idx !== activeIdx);
  let otherWeightSum = 0;
  const otherWeights: Record<number, number> = {};
  for (const idx of otherIndices) {
    const slot = (idx - activeIdx + n) % n;
    const w = Math.max(1e-5, rawProbs[slot] ?? 0);
    otherWeights[idx] = w;
    otherWeightSum += w;
  }

  const clampedActive = clamp01(activeProb);
  const remainingMass = Math.max(0, 1 - clampedActive);

  for (let i = 0; i < n; i++) {
    const p = state.players[i];
    if (p.eliminated) {
      trueProbsByPlayer[p.id] = 0;
    } else if (i === activeIdx) {
      trueProbsByPlayer[p.id] = clampedActive;
    } else {
      trueProbsByPlayer[p.id] =
        otherWeightSum > 0
          ? remainingMass * (otherWeights[i] / otherWeightSum)
          : remainingMass / otherIndices.length;
    }
  }

  // Final normalization guard
  let total = 0;
  for (const p of state.players) total += trueProbsByPlayer[p.id];
  if (total > 0) {
    for (const p of state.players) trueProbsByPlayer[p.id] /= total;
  }

  return {
    truePrimaryProb: trueProbsByPlayer[state.players[0].id] ?? 0,
    trueProbsByPlayer,
  };
}

/**
 * Evaluates true omniscient win probability for a single viewer (used in Full Assistance mode).
 */
export function evaluateTrueWinProb(
  state: GameState,
  viewerId: string,
  model: TDFunnelModel,
  featureBufArg?: Float32Array,
  wsArg?: TDForwardWorkspace
): number {
  const { trueProbsByPlayer } = evaluateTrueAllPlayers(state, model, featureBufArg, wsArg);
  return clamp01(trueProbsByPlayer[viewerId] ?? 0);
}

/**
 * Evaluates strict fair-play perspective win probabilities for every player on `state`
 * (used for the Eval Graph Eye toggle).
 * - In 1v1v1, normalizes the 3 players' probabilities to sum to 1.
 * - In 1v1 / 2v2, stores each player's raw fair-play P(self/team wins).
 */
export function evaluatePerspectiveAllPlayers(
  state: GameState,
  model: TDFunnelModel,
  featureBufArg?: Float32Array,
  wsArg?: TDForwardWorkspace
): Record<string, number> {
  const featureBuf = featureBufArg ?? new Float32Array(getTDInputSize(state.variant));
  const ws = wsArg ?? createForwardWorkspace(model.outputSize, model.inputSize);
  const out: Record<string, number> = {};

  if (state.phase === 'gameover' && state.victory) {
    for (const p of state.players) {
      out[p.id] = getTerminalWinProb(state, p.id);
    }
    return out;
  }

  const activeId = getActiveActorIdForState(state);
  for (const p of state.players) {
    if (p.eliminated) {
      out[p.id] = 0;
      continue;
    }
    const safeView = projectPlayerView(state, p.id, { revealHidden: false });
    if (p.id === activeId && state.actionsRemaining > 0) {
      out[p.id] = evaluateFairPlayAssist(safeView, model, featureBuf, ws).playerWinProb;
    } else {
      out[p.id] = evaluateInactiveViewerFairPlay(safeView, model, featureBuf, ws, 0.5).winProb;
    }
  }

  if (state.variant === '1v1v1') {
    let sum = 0;
    for (const p of state.players) sum += out[p.id];
    if (sum > 0) {
      for (const p of state.players) out[p.id] /= sum;
    } else {
      const alive = state.players.filter((p) => !p.eliminated);
      const eq = alive.length > 0 ? 1 / alive.length : 1 / 3;
      for (const p of state.players) out[p.id] = p.eliminated ? 0 : eq;
    }
  }

  return out;
}

/**
 * Deterministically replays a match from `MatchHistory` and extracts one state snapshot
 * at the start of every turn (Turn 1..N) plus the terminal gameover state.
 */
export function replayMatchTurnStates(history: MatchHistory): ReplayedTurnSnapshot[] {
  let state = createGame({
    variant: history.variant,
    controlMode: history.controlMode,
    playerNames: history.playerNames,
    playerIsAI: history.playerIsAI,
    playerAIBackends: history.playerAIBackends,
    seed: history.seed,
    manualEndTurn: history.manualEndTurn,
    manualEndTurnForAI: history.manualEndTurnForAI,
    fastSimulation: true,
  });

  const snapshots: ReplayedTurnSnapshot[] = [];
  let lastTurnRecorded = 0;

  const maybeRecordTurnStart = (s: GameState) => {
    if (
      s.phase === 'playing' &&
      s.pendingPrompts.length === 0 &&
      s.turnNumber > lastTurnRecorded
    ) {
      lastTurnRecorded = s.turnNumber;
      snapshots.push({
        turn: s.turnNumber,
        activePlayerId: s.players[s.currentPlayerIndex]?.id ?? '',
        state: cloneGameState(s),
      });
    }
  };

  for (const step of history.steps) {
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
      state = applyAction(state, act);
    } else if (step.kind === 'set_manual_end_turn') {
      state = setManualEndTurn(state, step.manual, step.manualForAI);
    } else if (step.kind === 'debug_take_card') {
      state = debugTakeAnyCard(state, step.playerId, step.defId).nextState;
    } else if (step.kind === 'debug_end_game') {
      state = debugTriggerEndGame(state, step.playerId, step.outcome);
    } else if (step.kind === 'debug_take_over') {
      state = debugTakeOverPlayer(state, step.playerId);
    } else if (step.kind === 'debug_swap_player') {
      state = debugSwapHumanAndAI(state, step.humanPlayerId, step.aiPlayerId);
    } else if (step.kind === 'debug_update_seats') {
      state = debugUpdateMatchSeats(state, step.seats);
    }

    maybeRecordTurnStart(state);
    if (state.phase === 'gameover') {
      snapshots.push({
        turn: state.turnNumber,
        activePlayerId: state.players[state.currentPlayerIndex]?.id ?? '',
        state: cloneGameState(state),
      });
    }
  }

  return snapshots;
}
