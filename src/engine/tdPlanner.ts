import { instantiateCard } from '../data/cards/catalog';
import { applyAction, getLegalTurnOptions } from './engine';
import { cloneGameState } from './keywords';
import { projectPlayerView } from './playerView';
import { canSplayStack, getTopCard } from './splay';
import { extractTDFeatures, extractTDFeaturesFromState, getTDInputSize } from './tdFeatures';
import {
  createForwardWorkspace,
  evaluateTDWinProbability,
  forwardTDFunnel,
  type TDFunnelModel,
  type TDForwardWorkspace,
} from './tdNetwork';
import {
  ACTIVE_BY_AGE,
  assessSituation,
  buildCandidatePromptAnswers,
  buildFairPlaySimState,
  collectVisiblySeenDefIds,
  formatCandidateLabel,
  hasSelfMaterialProgress,
  resolveStateThroughPrompts,
  sanitizePromptAction,
  simulateDirectPromptState,
  type SituationAssessment,
} from './ai';
import type {
  AIDecisionCandidateTrace,
  AIDecisionTrace,
  Age,
  CardDefinition,
  GameState,
  PlayerState,
  PlayerView,
  TurnAction,
} from './types';

export interface TDPlannerOptions {
  /** Number of stratified unseen draw samples evaluated for `draw` chance nodes */
  drawSamples?: number;
  /** Number of determinized worlds evaluated for `dogma` chance branches */
  dogmaSamples?: number;
  /** Enable opponent reply minimization at turn end */
  enableOpponentReply?: boolean;
  /** Enable Action-2 follow-up lookahead */
  enableLookahead?: boolean;
  /** Exploration epsilon (0..1) for self-play / difficulty variance */
  epsilon?: number;
  /** Softmax temperature (> 0) for Boltzmann turn-action sampling */
  temperature?: number;
  /** Softmax temperature (> 0) for 2-way Achieve vs non-Achieve class sampling at actionsRemaining === 1 */
  achieveTemperature?: number;
  /** Softmax temperature (> 0) for Dogma prompt choices (defaults to `temperature`) */
  promptTemperature?: number;
  /** Greedily force immediate winning plays (`winProb >= 0.999`) regardless of temperature */
  preserveImmediateWin?: boolean;
  /** Number of top Action-1 candidates expanded over all legal Action-2 moves (0 = legacy combo check) */
  action2BeamWidth?: number;
  /** Max distinct meld candidates expanded inside Action-2 lookahead (default 4) */
  action2MeldLimit?: number;
  /** Number of stratified unseen draw samples evaluated for `Action 2 = draw` (default 2) */
  action2DrawSamples?: number;
  /** Number of stratified Action-1 `draw` outcomes forwarded into Action-2 beam (default 1 = median draw) */
  action2DrawExpandCount?: number;
  /** Number of determinized worlds used when probing opponent counter-play (when available) */
  oppReplySamples?: number;
  /** Allow opponent counter-play to look ahead through 2 consecutive opponent actions */
  enableOppTwoAction?: boolean;
  /** Number of opponent Step-1 replies expanded into opponent Step-2 counter-play (default 2) */
  oppStep2BeamWidth?: number;
  /** Max distinct opponent meld candidates considered on Step 1 of opponent counter-play (default 2) */
  oppMaxMeldsStep1?: number;
  /** Max distinct opponent meld candidates considered on Step 2 of opponent counter-play (default 1) */
  oppMaxMeldsStep2?: number;
  /** Deterministic RNG [0, 1) when sampling exploratory actions */
  rng?: () => number;
  /** Reusable scratch buffers to minimize GC pressure during training */
  featureBuf?: Float32Array;
  workspace?: TDForwardWorkspace;
  /** Optional full authoritative GameState for omniscient (all-cards-known) evaluation */
  exactState?: GameState;
  /** Blend weight for opponent reply (default 0.35; 0.50 for symmetric Eval Graph) */
  oppReplyBlendWeight?: number;
}

export interface TDEvalMoveCandidate {
  action: TurnAction;
  label: string;
  expectedWinProb: number;
  delta: number;
  utility: number;
}

export interface TDTurnEvalResult {
  chosenAction: TurnAction;
  baselineWinProb: number;
  bestWinProb: number;
  bestEndState: GameState | null;
  topMoves: TDEvalMoveCandidate[];
}

function quickCardImpactHeuristic(def: CardDefinition, view: PlayerView): number {
  let score = def.age * 1.5;
  if (view.viewer.board[def.color].cards.length === 0) score += 2.5;
  let iconCount = 0;
  for (const s of ['tl', 'bl', 'bc', 'br'] as const) {
    if (def.icons[s] !== 'hexagon') iconCount += 1;
  }
  score += iconCount * 0.7;
  if (def.abilities.some((a) => a.isDemand)) score += 1.2;
  return score;
}

function selectStratifiedDrawDefinitions(
  view: PlayerView,
  age: Age,
  k: number
): CardDefinition[] {
  const seen = collectVisiblySeenDefIds(view);
  const allAge = ACTIVE_BY_AGE[age];
  const unseen = allAge.filter((c) => !seen.has(c.id));
  const pool = (unseen.length > 0 ? unseen : allAge).slice();
  if (pool.length === 0) return [];
  pool.sort((a, b) => quickCardImpactHeuristic(a, view) - quickCardImpactHeuristic(b, view));
  if (pool.length <= k) return pool;

  const picked: CardDefinition[] = [];
  for (let i = 0; i < k; i++) {
    const idx = Math.min(pool.length - 1, Math.floor(((i + 0.5) * pool.length) / k));
    picked.push(pool[idx]);
  }
  return picked;
}

function evaluateGameStateWithTD(
  state: GameState,
  viewerId: string,
  model: TDFunnelModel,
  featureBuf: Float32Array,
  ws: TDForwardWorkspace
): number {
  if (state.phase === 'gameover' && state.victory) {
    if (state.victory.winnerPlayerIds.includes(viewerId)) return 1.0;
    if (state.victory.winnerPlayerIds.length === 0) {
      return state.variant === '1v1v1' ? 1 / 3 : 0.5;
    }
    return 0.0;
  }
  const player = state.players.find((p) => p.id === viewerId);
  if (!player || player.eliminated) return 0.0;
  const feats = extractTDFeaturesFromState(state, viewerId, featureBuf);
  return evaluateTDWinProbability(model, feats, ws);
}

type ActorEvalMode = 'max_ai' | 'min_ai' | 'max_actor';

interface ActorEvalResult {
  pAi: number;
  pActor: number;
}

/**
 * Evaluates both the AI's and the acting player's win probabilities using a single
 * AI-perspective forward pass on multi-output networks (`outputSize === players.length`).
 */
function evaluateGameStateAiAndActorProb(
  state: GameState,
  aiId: string,
  actorId: string,
  model: TDFunnelModel,
  featureBuf: Float32Array,
  ws: TDForwardWorkspace
): ActorEvalResult {
  if (state.phase === 'gameover' && state.victory) {
    const winners = state.victory.winnerPlayerIds;
    if (winners.length === 0) {
      const drawProb = state.variant === '1v1v1' ? 1 / 3 : 0.5;
      return { pAi: drawProb, pActor: drawProb };
    }
    return {
      pAi: winners.includes(aiId) ? 1.0 : 0.0,
      pActor: winners.includes(actorId) ? 1.0 : 0.0,
    };
  }

  const n = state.players.length;
  const aiIdx = state.players.findIndex((p) => p.id === aiId);
  const actorIdx = state.players.findIndex((p) => p.id === actorId);
  const aiAlive = aiIdx >= 0 && !state.players[aiIdx].eliminated;
  const actorAlive = actorIdx >= 0 && !state.players[actorIdx].eliminated;

  if (!aiAlive && !actorAlive) {
    return { pAi: 0.0, pActor: 0.0 };
  }
  if (aiAlive && actorAlive && n > 0 && model.outputSize === n) {
    const feats = extractTDFeaturesFromState(state, aiId, featureBuf);
    const probs = forwardTDFunnel(model, feats, ws);
    const actorSlot = (actorIdx - aiIdx + n) % n;
    return {
      pAi: probs[0],
      pActor: probs[actorSlot],
    };
  }
  return {
    pAi: aiAlive ? evaluateGameStateWithTD(state, aiId, model, featureBuf, ws) : 0.0,
    pActor: actorAlive ? evaluateGameStateWithTD(state, actorId, model, featureBuf, ws) : 0.0,
  };
}

function evaluateStateForMode(
  state: GameState,
  aiId: string,
  actorId: string,
  mode: ActorEvalMode,
  model: TDFunnelModel,
  featureBuf: Float32Array,
  ws: TDForwardWorkspace
): ActorEvalResult {
  if (mode === 'max_actor') {
    return evaluateGameStateAiAndActorProb(state, aiId, actorId, model, featureBuf, ws);
  }
  const pAi = evaluateGameStateWithTD(state, aiId, model, featureBuf, ws);
  return { pAi, pActor: 1 - pAi };
}

function isBetterEval(cand: ActorEvalResult, best: ActorEvalResult | null, mode: ActorEvalMode): boolean {
  if (!best) return true;
  if (mode === 'max_ai') return cand.pAi > best.pAi;
  if (mode === 'min_ai') return cand.pAi < best.pAi;
  if (cand.pActor !== best.pActor) return cand.pActor > best.pActor;
  return cand.pAi < best.pAi;
}

function isTerminalEarlyCut(cand: ActorEvalResult, mode: ActorEvalMode): boolean {
  if (mode === 'max_ai') return cand.pAi >= 0.999;
  if (mode === 'min_ai') return cand.pAi <= 0.001;
  return cand.pActor >= 0.999;
}

/**
 * Combines immediate AI-perspective win probability with opponent turn reply.
 * Preserves forced wins (`>= 0.999`) and avoids diluting forced opponent wins (`<= 0.001`).
 */
function isTerminalWin(state: GameState | null | undefined, viewerId: string): boolean {
  return Boolean(
    state &&
      state.phase === 'gameover' &&
      state.victory &&
      state.victory.winnerPlayerIds.includes(viewerId)
  );
}

function withTopDeckCard<T>(
  state: GameState,
  age: Age,
  def: CardDefinition,
  instanceId: string,
  fn: () => T
): T {
  const deck = state.decks[age];
  const card = instantiateCard(def, instanceId);
  const hadCard = deck.length > 0;
  const origTop = hadCard ? deck[0] : undefined;
  const origLen = deck.length;
  if (hadCard) {
    deck[0] = card;
  } else {
    deck.push(card);
  }
  try {
    return fn();
  } finally {
    if (hadCard && origTop) {
      if (deck.length === origLen) {
        deck[0] = origTop;
      } else {
        deck.unshift(origTop);
      }
    } else if (!hadCard && deck.length > origLen) {
      deck.pop();
    }
  }
}

export function blendWithOpponentReply(
  meanWin: number,
  oppWin: number | null,
  oppWeight = 0.35,
  isTerminalImmediateWin = false
): number {
  if (oppWin === null) return meanWin;
  if (isTerminalImmediateWin) return 1.0;
  if (oppWin <= 0.001) return 0.02 * meanWin;
  return meanWin * (1 - oppWeight) + oppWin * oppWeight;
}

export { evaluateGameStateWithTD, advanceAllyThenEvalOpponent };

function buildCompactTurnCandidates(simState: GameState, player: PlayerState, maxMelds = 2): TurnAction[] {
  const opts = getLegalTurnOptions(simState, player.id);
  const cands: TurnAction[] = [];
  if (opts.achievableAges.length > 0) {
    cands.push({
      type: 'achieve',
      playerId: player.id,
      age: opts.achievableAges[opts.achievableAges.length - 1],
    });
  }
  for (const col of opts.dogmaColors) {
    cands.push({ type: 'dogma', playerId: player.id, color: col });
  }
  if (opts.meldableCardIds.length > 0) {
    const rankedMelds = opts.meldableCardIds
      .map((mid) => player.hand.find((h) => h.instanceId === mid))
      .filter((c): c is NonNullable<typeof c> => Boolean(c))
      .sort((a, b) => {
        const scoreA =
          a.age * 2 +
          (player.board[a.color].cards.length === 0 ? 3 : 0) +
          (a.abilities.length > 0 ? 1 : 0);
        const scoreB =
          b.age * 2 +
          (player.board[b.color].cards.length === 0 ? 3 : 0) +
          (b.abilities.length > 0 ? 1 : 0);
        return scoreB - scoreA;
      });
    const seenDef = new Set<string>();
    for (const c of rankedMelds) {
      if (seenDef.has(c.defId)) continue;
      seenDef.add(c.defId);
      cands.push({ type: 'meld', playerId: player.id, cardInstanceId: c.instanceId });
      if (seenDef.size >= maxMelds) break;
    }
  }
  if (opts.canDraw && (cands.length === 0 || player.hand.length < 3)) {
    cands.push({ type: 'draw', playerId: player.id });
  }
  return cands;
}

function findNextOpponentIndex(simAfter: GameState, aiId: string): number {
  const aiPlayer = simAfter.players.find((p) => p.id === aiId);
  if (!aiPlayer) return -1;
  const isOpp = (idx: number) => {
    const p = simAfter.players[idx];
    return !p.eliminated && p.id !== aiId && (simAfter.variant !== '2v2' || p.teamId !== aiPlayer.teamId);
  };
  let oppIdx = simAfter.currentPlayerIndex;
  if (isOpp(oppIdx)) return oppIdx;
  let probe = (oppIdx + 1) % simAfter.players.length;
  while (probe !== oppIdx && !isOpp(probe)) {
    probe = (probe + 1) % simAfter.players.length;
  }
  return isOpp(probe) ? probe : -1;
}

function evaluateSingleActorStepTD(
  simState: GameState,
  actorIdx: number,
  aiId: string,
  model: TDFunnelModel,
  featureBuf: Float32Array,
  ws: TDForwardWorkspace,
  mode: ActorEvalMode,
  maxMelds = 2
): { winProb: number; bestState: GameState | null } | null {
  if (simState.phase !== 'playing') return null;
  const actor = simState.players[actorIdx];
  if (!actor || actor.eliminated) return null;

  const actorSim: GameState = {
    ...simState,
    currentPlayerIndex: actorIdx,
    actionsRemaining: 1,
  };
  const cands = buildCompactTurnCandidates(actorSim, actor, maxMelds);
  if (cands.length === 0) return null;

  let actorSitu: SituationAssessment | undefined;
  const getActorSitu = () => (actorSitu ??= assessSituation(projectPlayerView(actorSim, actor.id)));
  const evalLeaf = (s: GameState, pid: string) =>
    evaluateGameStateWithTD(s, pid, model, featureBuf, ws);

  let bestCand: ActorEvalResult | null = null;
  let bestState: GameState | null = null;

  for (const c of cands) {
    try {
      const mid = applyAction(actorSim, c);
      const after =
        mid.pendingPrompts.length > 0
          ? resolveStateThroughPrompts(
              mid,
              actor.id,
              getActorSitu(),
              2,
              { remaining: 6 },
              undefined,
              undefined,
              evalLeaf
            )
          : mid;
      const cand = evaluateStateForMode(after, aiId, actor.id, mode, model, featureBuf, ws);
      if (isBetterEval(cand, bestCand, mode)) {
        bestCand = cand;
        bestState = after;
      }
      if (isTerminalEarlyCut(cand, mode)) {
        return { winProb: cand.pAi, bestState: after };
      }
    } catch {
      // ignore
    }
  }

  return bestCand ? { winProb: bestCand.pAi, bestState } : null;
}

function advanceAllyThenEvalOpponent(
  simAfter: GameState,
  aiId: string,
  model: TDFunnelModel,
  featureBuf: Float32Array,
  ws: TDForwardWorkspace,
  enableOppTwoAction: boolean,
  oppStep2BeamWidth = 2,
  oppMaxMeldsStep1 = 2,
  oppMaxMeldsStep2 = 1
): number | null {
  if (simAfter.phase !== 'playing') return null;
  const aiIdx = simAfter.players.findIndex((p) => p.id === aiId);
  if (aiIdx === -1) return null;
  const aiPlayer = simAfter.players[aiIdx];
  const n = simAfter.players.length;

  let workingState = simAfter;
  const curIdx = simAfter.currentPlayerIndex;
  const curPlayer = simAfter.players[curIdx];
  if (
    simAfter.variant === '2v2' &&
    curPlayer &&
    !curPlayer.eliminated &&
    curPlayer.id !== aiId &&
    curPlayer.teamId === aiPlayer.teamId
  ) {
    const allyStep = evaluateSingleActorStepTD(simAfter, curIdx, aiId, model, featureBuf, ws, 'max_ai', 2);
    if (allyStep?.bestState) {
      if (allyStep.bestState.phase !== 'playing') {
        return allyStep.winProb;
      }
      workingState = allyStep.bestState;
    }
  }

  const opp1Reply = evaluateOpponentCounterTD(
    workingState,
    aiId,
    model,
    featureBuf,
    ws,
    enableOppTwoAction,
    oppStep2BeamWidth,
    oppMaxMeldsStep1,
    oppMaxMeldsStep2
  );

  // Multiplayer full-strength (1v1v1 & 2v2): parallel 1-action threat probe on opp2
  // so we preserve opp1's 2-action counter without handing opp2 an uncontested win.
  // In 1v1v1, opp2 maximizes its own win probability (Max^n) rather than minimizing aiId.
  if ((simAfter.variant === '1v1v1' || simAfter.variant === '2v2') && enableOppTwoAction) {
    if (opp1Reply !== null && opp1Reply <= 0.001) {
      return opp1Reply;
    }
    const opp1Idx = findNextOpponentIndex(workingState, aiId);
    if (opp1Idx !== -1) {
      let opp2Idx = -1;
      for (let i = 0; i < n; i++) {
        const p = workingState.players[i];
        if (
          i !== aiIdx &&
          i !== opp1Idx &&
          !p.eliminated &&
          (workingState.variant !== '2v2' || p.teamId !== aiPlayer.teamId)
        ) {
          opp2Idx = i;
          break;
        }
      }
      if (opp2Idx !== -1) {
        const opp2Mode: ActorEvalMode = workingState.variant === '1v1v1' ? 'max_actor' : 'min_ai';
        const opp2Step = evaluateSingleActorStepTD(
          workingState,
          opp2Idx,
          aiId,
          model,
          featureBuf,
          ws,
          opp2Mode,
          2
        );
        if (opp2Step) {
          if (opp1Reply === null) return opp2Step.winProb;
          if (opp2Step.winProb <= 0.001) return opp2Step.winProb;
          return 0.7 * Math.min(opp1Reply, opp2Step.winProb) + 0.3 * Math.max(opp1Reply, opp2Step.winProb);
        }
      }
    }
  }

  return opp1Reply;
}

export function evaluateOpponentCounterTD(
  simAfter: GameState,
  aiId: string,
  model: TDFunnelModel,
  featureBuf: Float32Array,
  ws: TDForwardWorkspace,
  enableTwoAction = false,
  oppStep2BeamWidth = 2,
  oppMaxMeldsStep1 = 2,
  oppMaxMeldsStep2 = 1
): number | null {
  if (simAfter.phase !== 'playing') return null;
  const oppIdx = findNextOpponentIndex(simAfter, aiId);
  if (oppIdx === -1) return null;

  const opp = simAfter.players[oppIdx];
  const oppActions =
    simAfter.currentPlayerIndex === oppIdx
      ? Math.max(1, simAfter.actionsRemaining)
      : simAfter.openingSingleActionTurnsRemaining > 0
      ? 1
      : 2;
  const oppSim: GameState = {
    ...simAfter,
    currentPlayerIndex: oppIdx,
    actionsRemaining: oppActions,
  };
  const oppCands = buildCompactTurnCandidates(oppSim, opp, oppMaxMeldsStep1);
  if (oppCands.length === 0) return null;

  let oppSitu: SituationAssessment | undefined;
  const getOppSitu = () => (oppSitu ??= assessSituation(projectPlayerView(oppSim, opp.id)));
  const evalLeaf = (s: GameState, pid: string) =>
    evaluateGameStateWithTD(s, pid, model, featureBuf, ws);

  // In 1v1v1 (3 independent players), use Max^n so opponents maximize their own win prob
  // rather than assuming every opponent will sacrifice its position just to hurt aiId.
  const mode: ActorEvalMode = simAfter.variant === '1v1v1' ? 'max_actor' : 'min_ai';
  const step1Results: Array<{ after: GameState; eval: ActorEvalResult }> = [];
  let bestCompleted: ActorEvalResult | null = null;
  let bestStep1Fallback: ActorEvalResult | null = null;

  for (const c of oppCands) {
    try {
      const oppMid = applyAction(oppSim, c);
      const oppAfter =
        oppMid.pendingPrompts.length > 0
          ? resolveStateThroughPrompts(
              oppMid,
              opp.id,
              getOppSitu(),
              2,
              { remaining: 6 },
              undefined,
              undefined,
              evalLeaf
            )
          : oppMid;
      const cand = evaluateStateForMode(oppAfter, aiId, opp.id, mode, model, featureBuf, ws);
      const oppTurnContinues =
        oppAfter.phase === 'playing' &&
        oppAfter.pendingPrompts.length === 0 &&
        oppAfter.players[oppAfter.currentPlayerIndex]?.id === opp.id &&
        oppAfter.actionsRemaining >= 1;

      if (!oppTurnContinues) {
        if (isBetterEval(cand, bestCompleted, mode)) bestCompleted = cand;
        if (isTerminalEarlyCut(cand, mode)) return cand.pAi;
      } else {
        if (isBetterEval(cand, bestStep1Fallback, mode)) bestStep1Fallback = cand;
        if (enableTwoAction) {
          step1Results.push({ after: oppAfter, eval: cand });
        } else if (isTerminalEarlyCut(cand, mode)) {
          return cand.pAi;
        }
      }
    } catch {
      // Ignore illegal counter branch
    }
  }

  if (enableTwoAction && step1Results.length > 0) {
    step1Results.sort((a, b) =>
      mode === 'max_actor'
        ? b.eval.pActor - a.eval.pActor || a.eval.pAi - b.eval.pAi
        : a.eval.pAi - b.eval.pAi
    );
    const beam = step1Results.slice(0, oppStep2BeamWidth);
    for (const entry of beam) {
      const oppAfter1 = entry.after;
      const opp2Player = oppAfter1.players[oppIdx];
      if (!opp2Player || opp2Player.eliminated) continue;
      const opp2Cands = buildCompactTurnCandidates(oppAfter1, opp2Player, oppMaxMeldsStep2);
      for (const c2 of opp2Cands) {
        try {
          const mid2 = applyAction(oppAfter1, c2);
          const after2 =
            mid2.pendingPrompts.length > 0
              ? resolveStateThroughPrompts(
                  mid2,
                  opp2Player.id,
                  getOppSitu(),
                  2,
                  { remaining: 5 },
                  undefined,
                  undefined,
                  evalLeaf
                )
              : mid2;
          const cand2 = evaluateStateForMode(after2, aiId, opp2Player.id, mode, model, featureBuf, ws);
          if (isBetterEval(cand2, bestCompleted, mode)) {
            bestCompleted = cand2;
          }
          if (isTerminalEarlyCut(cand2, mode)) {
            return cand2.pAi;
          }
        } catch {
          // ignore
        }
      }
    }
  }

  if (bestCompleted) return bestCompleted.pAi;
  return bestStep1Fallback ? bestStep1Fallback.pAi : null;
}

function buildChooseOrderCandidates(
  prompt: Extract<NonNullable<GameState['pendingPrompts'][number]>, { kind: 'choose_order' }>
): TurnAction[] {
  const pid = prompt.playerId;
  const cards = prompt.cards;
  if (cards.length <= 1) {
    return [
      {
        type: 'answer_prompt',
        playerId: pid,
        promptId: prompt.id,
        orderedCardIds: cards.map((c) => c.instanceId),
      },
    ];
  }

  const actions: TurnAction[] = [];
  const seen = new Set<string>();
  const addOrder = (ids: string[]) => {
    const key = ids.join('|');
    if (seen.has(key)) return;
    seen.add(key);
    actions.push({
      type: 'answer_prompt',
      playerId: pid,
      promptId: prompt.id,
      orderedCardIds: ids,
    });
  };

  addOrder(cards.map((c) => c.instanceId));

  // Deduplicate candidate pivots by (defId, color) if prompt has many cards
  const pivots =
    cards.length <= 5
      ? cards
      : cards.filter((c, i, arr) => arr.findIndex((x) => x.defId === c.defId && x.color === c.color) === i);

  for (const pivot of pivots.slice(0, 6)) {
    const rest = cards.filter((c) => c.instanceId !== pivot.instanceId).map((c) => c.instanceId);
    addOrder([...rest, pivot.instanceId]); // pivot last -> top on meld
    addOrder([pivot.instanceId, ...rest]); // pivot first -> bottom/top-when-empty on tuck
  }

  return actions;
}

function pickSoftmaxOrGreedy<T>(
  items: ReadonlyArray<{ item: T; score: number; isTerminalWin?: boolean }>,
  epsilon: number,
  temperature: number,
  rng: () => number,
  preserveImmediateWin = true
): T {
  if (preserveImmediateWin) {
    let winBest: { item: T; score: number; isTerminalWin?: boolean } | null = null;
    for (const s of items) {
      const isWin = s.isTerminalWin !== undefined ? s.isTerminalWin : s.score >= 0.999;
      if (isWin && (!winBest || s.score > winBest.score)) {
        winBest = s;
      }
    }
    if (winBest) return winBest.item;
  }

  if (epsilon > 0 && rng() < epsilon) {
    return items[Math.floor(rng() * items.length)].item;
  }
  if (temperature > 0 && items.length > 1) {
    let maxU = -Infinity;
    for (const s of items) if (s.score > maxU) maxU = s.score;
    const weights = items.map((s) => Math.exp(((s.score - maxU) * 10) / temperature));
    const wSum = weights.reduce((a, b) => a + b, 0);
    if (Number.isFinite(wSum) && wSum > 0) {
      let r = rng() * wSum;
      for (let i = 0; i < items.length; i++) {
        r -= weights[i];
        if (r <= 0) return items[i].item;
      }
    }
  }
  let best = items[0];
  for (let i = 1; i < items.length; i++) {
    if (items[i].score > best.score) best = items[i];
  }
  return best.item;
}

function formatHintMoveLabel(view: PlayerView, cand: TurnAction, drawAgeTarget: number): string {
  switch (cand.type) {
    case 'achieve':
      return `Ach ${cand.age}`;
    case 'dogma': {
      const top = getTopCard(view.viewer.board[cand.color]);
      return `Dogma ${top?.name ?? cand.color.toUpperCase()}`;
    }
    case 'meld': {
      const card = view.viewer.hand.find((c) => c.instanceId === cand.cardInstanceId);
      return `Meld ${card ? `${card.name} [${card.age}]` : 'Card'}`;
    }
    case 'draw':
      return `Draw [${drawAgeTarget}]`;
    default:
      return cand.type;
  }
}

function formatPromptChoiceLabel(
  prompt: NonNullable<PlayerView['pendingPromptForViewer']>,
  action: TurnAction
): string {
  if (action.type === 'setup_meld' && prompt.kind === 'setup_meld') {
    const c = prompt.options.find((o) => o.instanceId === action.cardInstanceId);
    return `Meld ${c ? `${c.name} [${c.age}]` : 'Card'}`;
  }
  if (action.type !== 'answer_prompt') return action.type;
  if (prompt.kind === 'choose_cards') {
    const ids = action.selectedCardIds ?? [];
    if (ids.length === 0) return prompt.skipLabel ?? 'Skip / None';
    const names = ids
      .map((id) => prompt.candidates.find((c) => c.instanceId === id)?.name ?? 'Card')
      .slice(0, 2);
    return ids.length > 2 ? `${names.join(', ')} +${ids.length - 2}` : names.join(', ');
  }
  if (prompt.kind === 'choose_color') {
    return action.selectedColor
      ? `Choose ${action.selectedColor.toUpperCase()}`
      : prompt.skipLabel ?? 'Skip';
  }
  if (prompt.kind === 'choose_yes_no') {
    return action.confirmed ? prompt.confirmLabel : prompt.declineLabel;
  }
  if (prompt.kind === 'choose_value') {
    return `Choose Age ${action.selectedValue ?? ''}`;
  }
  if (prompt.kind === 'choose_option') {
    const opt = prompt.options.find((o) => o.id === action.selectedOptionId);
    return opt?.label ?? action.selectedOptionId ?? 'Option';
  }
  if (prompt.kind === 'choose_order') {
    const firstId = action.orderedCardIds?.[0];
    const first = prompt.cards.find((c) => c.instanceId === firstId);
    return `Order (${first?.name ?? 'cards'} first)`;
  }
  return 'Choice';
}

function choosePromptActionWithTD(
  view: PlayerView,
  model: TDFunnelModel,
  situ: SituationAssessment,
  featureBuf: Float32Array,
  ws: TDForwardWorkspace,
  opts: {
    promptTemperature: number;
    preserveImmediateWin: boolean;
    enableLookahead: boolean;
    dogmaSamples: number;
    enableOppReply: boolean;
    oppReplySamples: number;
    enableOppTwoAction: boolean;
    oppStep2BeamWidth: number;
    oppMaxMeldsStep1: number;
    oppMaxMeldsStep2: number;
    oppReplyBlendWeight: number;
    exactState?: GameState;
    rng: () => number;
  }
): {
  action: TurnAction;
  baselineWinProb: number;
  bestWinProb: number;
  bestEndState: GameState | null;
  topMoves: TDEvalMoveCandidate[];
} {
  const prompt = view.pendingPromptForViewer!;
  const isExact = Boolean(opts.exactState);
  const simBase = isExact
    ? { ...cloneGameState(opts.exactState!), fastSimulation: true }
    : buildFairPlaySimState(view, 0);
  if (!isExact) {
    simBase.pendingPrompts = [prompt];
  }

  const baselineFeats = isExact
    ? extractTDFeaturesFromState(simBase, view.viewerId, featureBuf)
    : extractTDFeatures(view, featureBuf);
  const baselineWinProb = evaluateTDWinProbability(model, baselineFeats, ws);

  const evalLeaf = (s: GameState, pid: string) =>
    evaluateGameStateWithTD(s, pid, model, featureBuf, ws);

  let candidateAnswers: TurnAction[];
  if (prompt.kind === 'choose_order') {
    candidateAnswers = buildChooseOrderCandidates(prompt);
  } else {
    candidateAnswers = buildCandidatePromptAnswers(simBase, prompt, situ, 16, view);
    if (prompt.kind === 'choose_color' && prompt.splayDirection && prompt.splayDirection !== 'none') {
      const targetDir = prompt.splayDirection;
      const validSplay = candidateAnswers.filter(
        (ans) =>
          ans.type === 'answer_prompt' &&
          (!ans.selectedColor || canSplayStack(view.viewer.board[ans.selectedColor], targetDir))
      );
      if (validSplay.length > 0) {
        candidateAnswers = validSplay;
      }
    }
  }

  if (candidateAnswers.length === 0) {
    const fallback =
      prompt.kind === 'setup_meld'
        ? sanitizePromptAction(view, {
            type: 'setup_meld',
            playerId: view.viewerId,
            cardInstanceId: prompt.options[0].instanceId,
          })
        : sanitizePromptAction(view, {
            type: 'answer_prompt',
            playerId: view.viewerId,
            promptId: prompt.id,
          });
    return {
      action: fallback,
      baselineWinProb,
      bestWinProb: baselineWinProb,
      bestEndState: null,
      topMoves: [],
    };
  }

  const scoredPrompts: Array<{
    item: TurnAction;
    score: number;
    winProb: number;
    endState: GameState | null;
    isTerminalWin: boolean;
  }> = [];
  const hasRealActiveDogma = Boolean(view.activeDogmaForViewer && prompt.kind !== 'setup_meld');
  const selfActivatedDogma =
    Boolean(view.activeDogmaForViewer && view.activeDogmaForViewer.activatingPlayerId === view.viewerId);

  if (hasRealActiveDogma) {
    const sampleCount = isExact
      ? 1
      : opts.enableLookahead
      ? Math.max(1, Math.min(Math.max(3, opts.oppReplySamples), Math.max(opts.dogmaSamples, opts.oppReplySamples)))
      : 1;
    const promptSamples: GameState[] = [simBase];
    for (let s = 1; s < sampleCount; s++) {
      const wsSim = buildFairPlaySimState(view, s);
      wsSim.pendingPrompts = [prompt];
      promptSamples.push(wsSim);
    }

    for (const ans of candidateAnswers) {
      let sumWin = 0;
      let valid = 0;
      let terminalWinCount = 0;
      let noOpCount = 0;
      let oppWinSum = 0;
      let oppWinCount = 0;
      let sample0Resolved: GameState | null = null;

      for (let s = 0; s < promptSamples.length; s++) {
        const sampleBefore = promptSamples[s];
        try {
          const next = applyAction(sampleBefore, ans);
          const resolved = resolveStateThroughPrompts(
            next,
            view.viewerId,
            situ,
            1,
            { remaining: 12 },
            isExact ? undefined : view,
            undefined,
            evalLeaf
          );
          if (s === 0) sample0Resolved = resolved;
          if (isTerminalWin(resolved, view.viewerId)) {
            terminalWinCount += 1;
          }
          if (!hasSelfMaterialProgress(sampleBefore, resolved, view.viewerId)) {
            noOpCount += 1;
          }
          const pWin = evalLeaf(resolved, view.viewerId);
          sumWin += pWin;
          valid += 1;
          if (
            opts.enableOppReply &&
            s < (isExact ? 1 : opts.oppReplySamples) &&
            resolved.phase === 'playing' &&
            resolved.players[resolved.currentPlayerIndex]?.id !== view.viewerId
          ) {
            const rep = advanceAllyThenEvalOpponent(
              resolved,
              view.viewerId,
              model,
              featureBuf,
              ws,
              opts.enableOppTwoAction,
              opts.oppStep2BeamWidth,
              opts.oppMaxMeldsStep1,
              opts.oppMaxMeldsStep2
            );
            if (rep !== null) {
              oppWinSum += rep;
              oppWinCount += 1;
            }
          }
        } catch {
          // Ignore invalid branch or fall back below if all fail
        }
      }

      if (valid > 0) {
        const meanWin = sumWin / valid;
        const oppWinRef = oppWinCount > 0 ? oppWinSum / oppWinCount : null;
        const isUnambiguousWin = terminalWinCount === valid;
        const blended = blendWithOpponentReply(meanWin, oppWinRef, opts.oppReplyBlendWeight, isUnambiguousWin);
        const allNoOp = noOpCount === valid;
        const score = allNoOp && selfActivatedDogma ? blended - 0.12 : blended;
        scoredPrompts.push({
          item: ans,
          score,
          winProb: blended,
          endState: sample0Resolved,
          isTerminalWin: isUnambiguousWin,
        });
      }
    }
  }

  // Fallback for setup_meld or synthetic prompts without an activeDogma execution context
  if (scoredPrompts.length === 0) {
    if (prompt.kind === 'setup_meld') {
      const worldCount = isExact ? 1 : Math.max(1, opts.dogmaSamples);
      const setupWorlds: GameState[] = [];
      for (let w = 0; w < worldCount; w++) {
        const world = w === 0 ? cloneGameState(simBase) : buildFairPlaySimState(view, w);
        for (const p of world.players) {
          if (p.id === view.viewerId) continue;
          const alreadyHasCard = Object.values(p.board).some((st) => st.cards.length > 0);
          if (!alreadyHasCard && p.hand.length > 0) {
            const pick = p.hand[w % p.hand.length];
            const hIdx = p.hand.findIndex((h) => h.instanceId === pick.instanceId);
            if (hIdx !== -1) {
              const [c] = p.hand.splice(hIdx, 1);
              p.board[c.color].cards.push(c);
            }
          }
        }
        setupWorlds.push(world);
      }
      for (const ans of candidateAnswers) {
        if (ans.type !== 'setup_meld') continue;
        let sumWin = 0;
        let valid = 0;
        let firstResolved: GameState | null = null;
        for (let w = 0; w < setupWorlds.length; w++) {
          try {
            const sim = cloneGameState(setupWorlds[w]);
            const me = sim.players.find((p) => p.id === view.viewerId);
            if (!me) continue;
            const hIdx = me.hand.findIndex((h) => h.instanceId === ans.cardInstanceId);
            if (hIdx !== -1) {
              const [c] = me.hand.splice(hIdx, 1);
              me.board[c.color].cards.push(c);
            }
            const candidatesTurnOrder = sim.players.map((p, idx) => {
              let topName = 'ZZZZ';
              for (const st of Object.values(p.board)) {
                if (st.cards.length > 0) {
                  topName = st.cards[st.cards.length - 1].name.toUpperCase();
                  break;
                }
              }
              return { playerIndex: idx, cardName: topName };
            });
            candidatesTurnOrder.sort((a, b) =>
              a.cardName < b.cardName ? -1 : a.cardName > b.cardName ? 1 : a.playerIndex - b.playerIndex
            );
            sim.currentPlayerIndex = candidatesTurnOrder[0]?.playerIndex ?? 0;
            sim.phase = 'playing';
            sim.turnNumber = 1;
            sim.actionsRemaining = 1;
            sim.actionsTotalThisTurn = 1;
            sim.openingSingleActionTurnsRemaining = sim.variant === '2v2' ? 1 : 0;
            sim.pendingPrompts = [];
            const pWin = evalLeaf(sim, view.viewerId);
            sumWin += pWin;
            valid += 1;
            if (!firstResolved) firstResolved = sim;
          } catch {
            // Ignore invalid branch
          }
        }
        if (valid > 0) {
          const prob = sumWin / valid;
          scoredPrompts.push({
            item: ans,
            score: prob,
            winProb: prob,
            endState: firstResolved,
            isTerminalWin: false,
          });
        }
      }
    } else {
      for (const ans of candidateAnswers) {
        try {
          const simRes = simulateDirectPromptState(simBase, view, prompt, ans, situ, evalLeaf);
          let resolved = simRes.sim;
          if (!simRes.simulated) {
            const next = applyAction(simBase, ans);
            resolved = resolveStateThroughPrompts(
              next,
              view.viewerId,
              situ,
              1,
              { remaining: 12 },
              isExact ? undefined : view,
              undefined,
              evalLeaf
            );
          }
          const prob = evalLeaf(resolved, view.viewerId);
          scoredPrompts.push({
            item: ans,
            score: prob,
            winProb: prob,
            endState: resolved,
            isTerminalWin: isTerminalWin(resolved, view.viewerId),
          });
        } catch {
          // Ignore invalid candidate branch
        }
      }
    }
  }

  const picked =
    scoredPrompts.length > 0
      ? pickSoftmaxOrGreedy(
          scoredPrompts,
          0,
          opts.promptTemperature,
          opts.rng,
          opts.preserveImmediateWin
        )
      : candidateAnswers[0];

  const sortedPrompts = scoredPrompts.slice().sort((a, b) => b.score - a.score);
  const pickedEntry = sortedPrompts.find((e) => e.item === picked) ?? sortedPrompts[0];
  const sanitized = sanitizePromptAction(view, picked);
  const topMoves: TDEvalMoveCandidate[] = sortedPrompts.map((entry) => ({
    action: sanitizePromptAction(view, entry.item),
    label: formatPromptChoiceLabel(prompt, entry.item),
    expectedWinProb: entry.winProb,
    delta: entry.winProb - baselineWinProb,
    utility: entry.score,
  }));

  return {
    action: sanitized,
    baselineWinProb,
    bestWinProb: pickedEntry ? pickedEntry.winProb : baselineWinProb,
    bestEndState: pickedEntry?.endState ?? null,
    topMoves,
  };
}

/**
 * Selects an action using Keldon Jones-style expectiminimax / Action-2 beam lookahead
 * over chance nodes (unseen Age card draws & fair-play Dogma worlds), scoring each
 * leaf strictly from fair-play `PlayerView` via the variant's 2-layer TD funnel MLP.
 */
export function chooseTDActionWithModel(
  view: PlayerView,
  model: TDFunnelModel,
  traceOut?: AIDecisionTrace,
  options?: TDPlannerOptions
): TurnAction {
  return evaluateTDTurnWithModel(view, model, traceOut, options).chosenAction;
}

/**
 * Evaluates all legal moves at a decision point using the TD planner, returning
 * the chosen action, static pre-move baseline, post-move win probability, and ranked moves.
 */
const plannerScratchCache = new Map<
  string,
  { featureBuf: Float32Array; ws: TDForwardWorkspace }
>();

function getSharedPlannerScratch(model: TDFunnelModel, inputSize: number) {
  const key = `${inputSize}:${model.hidden1Size}:${model.outputSize}`;
  let entry = plannerScratchCache.get(key);
  if (!entry) {
    entry = {
      featureBuf: new Float32Array(inputSize),
      ws: createForwardWorkspace(model.outputSize, inputSize),
    };
    plannerScratchCache.set(key, entry);
  }
  return entry;
}

export function evaluateTDTurnWithModel(
  view: PlayerView,
  model: TDFunnelModel,
  traceOut?: AIDecisionTrace,
  options?: TDPlannerOptions
): TDTurnEvalResult {
  const aiId = view.viewerId;
  const isExact = Boolean(options?.exactState);
  const oppReplyBlendWeight = options?.oppReplyBlendWeight ?? 0.35;
  const sharedScratch =
    !options?.featureBuf || !options?.workspace
      ? getSharedPlannerScratch(model, getTDInputSize(view.variant))
      : null;
  const featureBuf = options?.featureBuf ?? sharedScratch!.featureBuf;
  const ws = options?.workspace ?? sharedScratch!.ws;
  const enableLookahead = options?.enableLookahead ?? true;
  const drawSamples = isExact ? 1 : (options?.drawSamples ?? (enableLookahead ? 6 : 1));
  const dogmaSamples = isExact ? 1 : (options?.dogmaSamples ?? (enableLookahead ? 3 : 1));
  const enableOppReply = enableLookahead ? (options?.enableOpponentReply ?? true) : false;
  const epsilon = options?.epsilon ?? 0;
  const temperature = options?.temperature ?? 0;
  const achieveTemperature = options?.achieveTemperature ?? temperature;
  const promptTemperature = options?.promptTemperature ?? temperature;
  const preserveImmediateWin = options?.preserveImmediateWin ?? true;
  const action2BeamWidth = enableLookahead ? (options?.action2BeamWidth ?? 0) : 0;
  const action2MeldLimit = Math.max(1, options?.action2MeldLimit ?? 4);
  const action2DrawSamples = isExact ? 1 : Math.max(1, options?.action2DrawSamples ?? 2);
  const action2DrawExpandCount = isExact ? 1 : Math.max(1, options?.action2DrawExpandCount ?? 1);
  const oppReplySamples = isExact ? 1 : Math.max(1, options?.oppReplySamples ?? 1);
  const enableOppTwoAction = enableOppReply ? (options?.enableOppTwoAction ?? false) : false;
  const oppStep2BeamWidth = Math.max(1, options?.oppStep2BeamWidth ?? 2);
  const oppMaxMeldsStep1 = Math.max(1, options?.oppMaxMeldsStep1 ?? 2);
  const oppMaxMeldsStep2 = Math.max(1, options?.oppMaxMeldsStep2 ?? 1);
  const rng = options?.rng ?? Math.random;

  const situ = assessSituation(view);

  if (view.pendingPromptForViewer) {
    const promptEval = choosePromptActionWithTD(
      view,
      model,
      situ,
      featureBuf,
      ws,
      {
        promptTemperature,
        preserveImmediateWin,
        enableLookahead,
        dogmaSamples,
        enableOppReply,
        oppReplySamples,
        enableOppTwoAction,
        oppStep2BeamWidth,
        oppMaxMeldsStep1,
        oppMaxMeldsStep2,
        oppReplyBlendWeight,
        exactState: options?.exactState,
        rng,
      }
    );
    if (traceOut) {
      traceOut.id = `td_trace_${view.turnNumber}_${Date.now()}`;
      traceOut.turn = view.turnNumber;
      traceOut.actorId = aiId;
      traceOut.actorName = view.viewer.name;
      traceOut.actionLabel = `[TD] ${view.pendingPromptForViewer.title}`;
      traceOut.situationSummary = `Score ${situ.myScore} · Top [${view.viewer.highestTopAge}] · Hand ${view.viewer.hand.length}`;
      traceOut.chosenLabel =
        promptEval.action.type === 'setup_meld'
          ? `Starting meld (${promptEval.action.cardInstanceId})`
          : 'TD Prompt Choice';
      traceOut.candidates = [];
      traceOut.tdWinProb = promptEval.bestWinProb;
      traceOut.tdWinDelta = promptEval.bestWinProb - promptEval.baselineWinProb;
    }
    return {
      chosenAction: promptEval.action,
      baselineWinProb: promptEval.baselineWinProb,
      bestWinProb: promptEval.bestWinProb,
      bestEndState: promptEval.bestEndState,
      topMoves: promptEval.topMoves,
    };
  }

  const simBase = isExact
    ? { ...cloneGameState(options!.exactState!), fastSimulation: true }
    : buildFairPlaySimState(view, 0);
  const legal = getLegalTurnOptions(simBase, aiId);
  const simWorldCount = isExact
    ? 1
    : Math.max(
        legal.dogmaColors.length > 0 ? dogmaSamples : 1,
        enableOppReply ? oppReplySamples : 1
      );
  const simSamples: GameState[] = [simBase];
  for (let s = 1; s < simWorldCount; s++) {
    simSamples.push(buildFairPlaySimState(view, s));
  }

  const baselineFeats = isExact
    ? extractTDFeaturesFromState(simBase, aiId, featureBuf)
    : extractTDFeatures(view, featureBuf);
  const baselineWinProb = evaluateTDWinProbability(model, baselineFeats, ws);

  const candidates: TurnAction[] = [];
  for (const age of legal.achievableAges) {
    candidates.push({ type: 'achieve', playerId: aiId, age });
  }
  for (const color of legal.dogmaColors) {
    candidates.push({ type: 'dogma', playerId: aiId, color });
  }
  for (const cardInstanceId of legal.meldableCardIds) {
    candidates.push({ type: 'meld', playerId: aiId, cardInstanceId });
  }
  if (legal.canDraw) {
    candidates.push({ type: 'draw', playerId: aiId });
  }

  if (candidates.length === 0 && view.actionsRemaining <= 0 && view.phase === 'playing') {
    const endAction: TurnAction = { type: 'end_turn', playerId: aiId };
    return {
      chosenAction: endAction,
      baselineWinProb,
      bestWinProb: baselineWinProb,
      bestEndState: null,
      topMoves: [],
    };
  }

  interface ScoredCandidate {
    cand: TurnAction;
    expectedWinProb: number;
    utility: number;
    immediateWinProb: number;
    oppAdjustedWinProb: number;
    samplesUsed: number;
    postAction1State: GameState | null;
    postAction1States?: GameState[];
    isPureNoOp: boolean;
    noOpPenalty: number;
    isTerminalWin: boolean;
  }

  const scored: ScoredCandidate[] = [];
  const evalLeaf = (s: GameState, pid: string) =>
    evaluateGameStateWithTD(s, pid, model, featureBuf, ws);

  const evalTurnEndReply = (endState: GameState): number | null => {
    if (!enableOppReply || endState.phase !== 'playing') return null;
    if (endState.players[endState.currentPlayerIndex]?.id === aiId) return null;
    return advanceAllyThenEvalOpponent(
      endState,
      aiId,
      model,
      featureBuf,
      ws,
      enableOppTwoAction,
      oppStep2BeamWidth,
      oppMaxMeldsStep1,
      oppMaxMeldsStep2
    );
  };

  const evalMultiWorldReply = (
    baseEndState: GameState,
    getWorldEndState?: (worldIdx: number) => GameState | null
  ): number | null => {
    if (!enableOppReply || baseEndState.phase !== 'playing') return null;
    if (baseEndState.players[baseEndState.currentPlayerIndex]?.id === aiId) return null;
    let sum = 0;
    let count = 0;
    for (let r = 0; r < oppReplySamples; r++) {
      let worldState: GameState | null = null;
      if (r === 0) {
        worldState = baseEndState;
      } else if (getWorldEndState) {
        worldState = getWorldEndState(r);
      } else {
        worldState = buildFairPlaySimState(projectPlayerView(baseEndState, aiId), r);
      }
      if (!worldState) continue;
      const rep = evalTurnEndReply(worldState);
      if (rep !== null) {
        sum += rep;
        count += 1;
      }
    }
    return count > 0 ? sum / count : null;
  };

  for (const cand of candidates) {
    if (cand.type === 'draw') {
      const targetAge = legal.drawTargetAge;
      if (isExact || targetAge === null) {
        try {
          const simAfter = applyAction(simBase, cand);
          const immWin = evaluateGameStateWithTD(simAfter, aiId, model, featureBuf, ws);
          const isWin = isTerminalWin(simAfter, aiId);
          const oppWinRef = evalMultiWorldReply(simAfter);
          const blended = blendWithOpponentReply(immWin, oppWinRef, oppReplyBlendWeight, isWin);
          scored.push({
            cand,
            expectedWinProb: blended,
            utility: blended,
            immediateWinProb: immWin,
            oppAdjustedWinProb: oppWinRef ?? immWin,
            samplesUsed: 1,
            postAction1State: simAfter,
            isPureNoOp: false,
            noOpPenalty: 0,
            isTerminalWin: isWin,
          });
        } catch {
          // ignore
        }
        continue;
      }

      const drawPool = selectStratifiedDrawDefinitions(view, targetAge, drawSamples);
      if (drawPool.length === 0) {
        try {
          const simAfter = applyAction(simBase, cand);
          const pWin = evaluateGameStateWithTD(simAfter, aiId, model, featureBuf, ws);
          const isWin = isTerminalWin(simAfter, aiId);
          scored.push({
            cand,
            expectedWinProb: pWin,
            utility: pWin,
            immediateWinProb: pWin,
            oppAdjustedWinProb: pWin,
            samplesUsed: 1,
            postAction1State: simAfter,
            isPureNoOp: false,
            noOpPenalty: 0,
            isTerminalWin: isWin,
          });
        } catch {
          // ignore
        }
        continue;
      }

      let sumWin = 0;
      let valid = 0;
      let terminalWinCount = 0;
      let medianPostState: GameState | null = null;
      const medianIdx = Math.floor(drawPool.length / 2);
      const drawPostStates: Array<GameState | null> = new Array(drawPool.length).fill(null);

      for (let i = 0; i < drawPool.length; i++) {
        const def = drawPool[i];
        withTopDeckCard(simBase, targetAge, def, `td_chance_${i}`, () => {
          try {
            const simAfter = applyAction(simBase, cand);
            const pWin = evaluateGameStateWithTD(simAfter, aiId, model, featureBuf, ws);
            if (isTerminalWin(simAfter, aiId)) terminalWinCount += 1;
            sumWin += pWin;
            valid += 1;
            drawPostStates[i] = simAfter;
            if (i === medianIdx || medianPostState === null) {
              medianPostState = simAfter;
            }
          } catch {
            // ignore
          }
        });
      }

      if (valid > 0) {
        const meanWin = sumWin / valid;
        const allTerminalWins = terminalWinCount === valid;
        const medianDef = drawPool[medianIdx] ?? drawPool[0];
        const oppWinRef =
          medianPostState !== null
            ? evalMultiWorldReply(medianPostState, (r) => {
                const w = simSamples[r];
                if (!w) return null;
                return withTopDeckCard(w, targetAge, medianDef, `td_chance_${medianIdx}_${r}`, () => {
                  try {
                    return applyAction(w, cand);
                  } catch {
                    return null;
                  }
                });
              })
            : null;
        const blended = blendWithOpponentReply(meanWin, oppWinRef, oppReplyBlendWeight, allTerminalWins);
        let expandedDrawStates: GameState[] | undefined;
        if (action2DrawExpandCount > 1 && valid > 1) {
          const picked: GameState[] = [];
          const validStates = drawPostStates.filter((s): s is GameState => s !== null);
          const k = Math.min(action2DrawExpandCount, validStates.length);
          for (let j = 0; j < k; j++) {
            const idx = Math.min(validStates.length - 1, Math.floor(((j + 0.5) * validStates.length) / k));
            const st = validStates[idx];
            if (!picked.includes(st)) picked.push(st);
          }
          if (picked.length > 0) expandedDrawStates = picked;
        }
        scored.push({
          cand,
          expectedWinProb: blended,
          utility: blended,
          immediateWinProb: meanWin,
          oppAdjustedWinProb: oppWinRef ?? meanWin,
          samplesUsed: valid,
          postAction1State: medianPostState,
          ...(expandedDrawStates ? { postAction1States: expandedDrawStates } : {}),
          isPureNoOp: false,
          noOpPenalty: 0,
          isTerminalWin: allTerminalWins,
        });
      }
      continue;
    }

    if (cand.type === 'achieve') {
      try {
        const simAfter = applyAction(simBase, cand);
        const immediateWin = evaluateGameStateWithTD(simAfter, aiId, model, featureBuf, ws);
        const isWin = isTerminalWin(simAfter, aiId);
        let oppWin = immediateWin;
        let blended = immediateWin;
        const reply = evalMultiWorldReply(simAfter, (r) => {
          const w = simSamples[r];
          if (!w) return null;
          try {
            return applyAction(w, cand);
          } catch {
            return null;
          }
        });
        if (reply !== null) {
          oppWin = reply;
          blended = blendWithOpponentReply(immediateWin, reply, oppReplyBlendWeight, isWin);
        }
        scored.push({
          cand,
          expectedWinProb: blended,
          utility: blended + cand.age * 0.0005,
          immediateWinProb: immediateWin,
          oppAdjustedWinProb: oppWin,
          samplesUsed: 1,
          postAction1State: simAfter,
          isPureNoOp: false,
          noOpPenalty: 0,
          isTerminalWin: isWin,
        });
      } catch {
        // ignore
      }
      continue;
    }

    if (cand.type === 'meld') {
      try {
        const simAfter = applyAction(simBase, cand);
        const immediateWin = evaluateGameStateWithTD(simAfter, aiId, model, featureBuf, ws);
        let bestCombo = immediateWin;
        let comboEndState: GameState = simAfter;

        // Legacy fast Action-2 combo when beam search is disabled (width = 0)
        if (
          enableLookahead &&
          action2BeamWidth === 0 &&
          view.actionsRemaining >= 2 &&
          simAfter.phase === 'playing' &&
          simAfter.pendingPrompts.length === 0 &&
          simAfter.players[simAfter.currentPlayerIndex]?.id === aiId
        ) {
          const followLegal = getLegalTurnOptions(simAfter, aiId);
          if (followLegal.achievableAges.length > 0) {
            try {
              const achieveAge = followLegal.achievableAges[followLegal.achievableAges.length - 1];
              const afterAchieve = applyAction(simAfter, {
                type: 'achieve',
                playerId: aiId,
                age: achieveAge,
              });
              const achWin = evaluateGameStateWithTD(afterAchieve, aiId, model, featureBuf, ws);
              const blendedAch = isTerminalWin(afterAchieve, aiId) ? 1.0 : immediateWin * 0.3 + achWin * 0.7;
              if (blendedAch > bestCombo) {
                bestCombo = blendedAch;
                comboEndState = afterAchieve;
              }
            } catch {
              // ignore
            }
          }

          const card = view.viewer.hand.find((c) => c.instanceId === cand.cardInstanceId);
          if (
            card &&
            card.abilities.length > 0 &&
            (legal.meldableCardIds.length <= 6 || card.age >= view.viewer.highestTopAge - 1)
          ) {
            try {
              const afterDogmaMid = applyAction(simAfter, {
                type: 'dogma',
                playerId: aiId,
                color: card.color,
              });
              const afterDogma = resolveStateThroughPrompts(
                afterDogmaMid,
                aiId,
                situ,
                1,
                { remaining: 8 },
                undefined,
                undefined,
                evalLeaf
              );
              const comboWin = evaluateGameStateWithTD(afterDogma, aiId, model, featureBuf, ws);
              const blendedDogma = isTerminalWin(afterDogma, aiId) ? 1.0 : immediateWin * 0.3 + comboWin * 0.7;
              if (blendedDogma > bestCombo) {
                bestCombo = blendedDogma;
                comboEndState = afterDogma;
              }
            } catch {
              // ignore
            }
          }
        }

        const isComboWin = isTerminalWin(comboEndState, aiId);
        let blended = bestCombo;
        let oppWin = bestCombo;
        const reply = evalMultiWorldReply(
          comboEndState,
          comboEndState === simAfter
            ? (r) => {
                const w = simSamples[r];
                if (!w) return null;
                try {
                  return applyAction(w, cand);
                } catch {
                  return null;
                }
              }
            : undefined
        );
        if (reply !== null) {
          oppWin = reply;
          blended = blendWithOpponentReply(bestCombo, reply, oppReplyBlendWeight, isComboWin);
        }

        scored.push({
          cand,
          expectedWinProb: blended,
          utility: blended,
          immediateWinProb: immediateWin,
          oppAdjustedWinProb: oppWin,
          samplesUsed: 1,
          postAction1State: simAfter,
          isPureNoOp: false,
          noOpPenalty: 0,
          isTerminalWin: isComboWin,
        });
      } catch {
        // ignore
      }
      continue;
    }

    if (cand.type === 'dogma') {
      let sumWin = 0;
      let valid = 0;
      let terminalWinCount = 0;
      let noOpCount = 0;
      let oppWinSum = 0;
      let oppWinCount = 0;
      let sample0PostState: GameState | null = null;
      const sampleCount = Math.min(dogmaSamples, simSamples.length);

      for (let s = 0; s < sampleCount; s++) {
        const simBefore = simSamples[s];
        try {
          const simMid = applyAction(simBefore, cand);
          const simAfter = resolveStateThroughPrompts(
            simMid,
            aiId,
            situ,
            0,
            { remaining: 14 },
            undefined,
            undefined,
            evalLeaf
          );
          if (!hasSelfMaterialProgress(simBefore, simAfter, aiId)) {
            noOpCount += 1;
          }
          if (s === 0) {
            sample0PostState = simAfter;
          }
          let pWin = evaluateGameStateWithTD(simAfter, aiId, model, featureBuf, ws);
          let endState = simAfter;

          // Legacy Action-2 Achieve check when beam search is disabled
          if (
            enableLookahead &&
            action2BeamWidth === 0 &&
            view.actionsRemaining >= 2 &&
            simAfter.phase === 'playing' &&
            simAfter.pendingPrompts.length === 0 &&
            simAfter.players[simAfter.currentPlayerIndex]?.id === aiId
          ) {
            const followLegal = getLegalTurnOptions(simAfter, aiId);
            if (followLegal.achievableAges.length > 0) {
              try {
                const achAge = followLegal.achievableAges[followLegal.achievableAges.length - 1];
                const afterAch = applyAction(simAfter, {
                  type: 'achieve',
                  playerId: aiId,
                  age: achAge,
                });
                const achWin = evaluateGameStateWithTD(afterAch, aiId, model, featureBuf, ws);
                const combo = isTerminalWin(afterAch, aiId) ? 1.0 : pWin * 0.3 + achWin * 0.7;
                if (combo > pWin) {
                  pWin = combo;
                  endState = afterAch;
                }
              } catch {
                // ignore
              }
            }
          }

          if (isTerminalWin(endState, aiId)) {
            terminalWinCount += 1;
          }
          sumWin += pWin;
          valid += 1;

          if (
            enableOppReply &&
            s < oppReplySamples &&
            endState.phase === 'playing' &&
            endState.players[endState.currentPlayerIndex]?.id !== aiId
          ) {
            const rep = evalTurnEndReply(endState);
            if (rep !== null) {
              oppWinSum += rep;
              oppWinCount += 1;
            }
          }
        } catch {
          // ignore
        }
      }

      if (valid > 0) {
        const meanWin = sumWin / valid;
        const allTerminalWins = terminalWinCount === valid;
        const oppWinRef = oppWinCount > 0 ? oppWinSum / oppWinCount : null;
        const blended = blendWithOpponentReply(meanWin, oppWinRef, oppReplyBlendWeight, allTerminalWins);
        const noOpFrac = noOpCount / valid;
        const noOpPenalty = noOpFrac === 1 ? 0.25 : noOpFrac * 0.12;
        const utility = blended - noOpPenalty;
        scored.push({
          cand,
          expectedWinProb: blended,
          utility,
          immediateWinProb: meanWin,
          oppAdjustedWinProb: oppWinRef ?? meanWin,
          samplesUsed: valid,
          postAction1State: sample0PostState,
          isPureNoOp: noOpFrac === 1,
          noOpPenalty,
          isTerminalWin: allTerminalWins,
        });
      }
    }
  }

  // Batch 2: General Action-1 -> Action-2 Beam Search (with Turn-End Ally + 2-Action Opponent Counter)
  const beamExpanded = new Set<ScoredCandidate>();
  if (
    enableLookahead &&
    action2BeamWidth > 0 &&
    view.actionsRemaining >= 2 &&
    scored.length > 0
  ) {
    const eligibleForBeam = scored
      .filter(
        (entry) =>
          !entry.isPureNoOp &&
          entry.postAction1State !== null &&
          entry.postAction1State.phase === 'playing' &&
          entry.postAction1State.pendingPrompts.length === 0 &&
          entry.postAction1State.players[entry.postAction1State.currentPlayerIndex]?.id === aiId
      )
      .sort((a, b) => b.utility - a.utility);
    const beamCandidates = eligibleForBeam.slice(0, action2BeamWidth);
    if (!beamCandidates.some((e) => e.cand.type === 'achieve')) {
      const bestAchieve = eligibleForBeam.find((e) => e.cand.type === 'achieve');
      if (bestAchieve) {
        beamCandidates.push(bestAchieve);
      }
    }

    for (const entry of beamCandidates) {
      const states1 =
        entry.postAction1States && entry.postAction1States.length > 0
          ? entry.postAction1States.filter(
              (s) =>
                s.phase === 'playing' &&
                s.pendingPrompts.length === 0 &&
                s.players[s.currentPlayerIndex]?.id === aiId
            )
          : [entry.postAction1State!];
      if (states1.length === 0) continue;

      let worldAction2ProbSum = 0;
      let worldAction2OppSum = 0;
      let worldAction2Valid = 0;
      let worldAction2TerminalWins = 0;

      for (const state1 of states1) {
        const aiPlayer1 = state1.players.find((p) => p.id === aiId);
        if (!aiPlayer1) continue;
        const legal2 = getLegalTurnOptions(state1, aiId);
        let situ1: SituationAssessment | undefined;
        const getSitu1 = () => (situ1 ??= assessSituation(projectPlayerView(state1, aiId)));

        const action2Cands: TurnAction[] = [];
        if (legal2.achievableAges.length > 0) {
          action2Cands.push({
            type: 'achieve',
            playerId: aiId,
            age: legal2.achievableAges[legal2.achievableAges.length - 1],
          });
        }
        for (const col of legal2.dogmaColors) {
          action2Cands.push({ type: 'dogma', playerId: aiId, color: col });
        }
        if (legal2.meldableCardIds.length > 0) {
          const topMelds = buildCompactTurnCandidates(state1, aiPlayer1, action2MeldLimit).filter(
            (c) => c.type === 'meld'
          );
          action2Cands.push(...topMelds);
        }
        if (legal2.canDraw) {
          action2Cands.push({ type: 'draw', playerId: aiId });
        }

        let bestAction2Prob = -Infinity;
        let bestAction2Opp = entry.oppAdjustedWinProb;
        let bestAction2TerminalWin = false;

        for (const a2 of action2Cands) {
          if (a2.type === 'draw') {
            const targetAge2 = legal2.drawTargetAge;
            if (isExact || targetAge2 === null) {
              try {
                const s2 = applyAction(state1, a2);
                const w2 = evalLeaf(s2, aiId);
                const isWin2 = isTerminalWin(s2, aiId);
                const rep2 = evalMultiWorldReply(s2);
                const b2 = blendWithOpponentReply(w2, rep2, oppReplyBlendWeight, isWin2);
                if (b2 > bestAction2Prob) {
                  bestAction2Prob = b2;
                  bestAction2Opp = rep2 ?? w2;
                  bestAction2TerminalWin = isWin2;
                }
              } catch {
                // ignore
              }
              continue;
            }
            const view1 = projectPlayerView(state1, aiId);
            const pool2 = selectStratifiedDrawDefinitions(view1, targetAge2, action2DrawSamples);
            if (pool2.length === 0) continue;
            let sum2 = 0;
            let cnt2 = 0;
            let termWins2 = 0;
            let repState2: GameState | null = null;
            const medianIdx2 = Math.floor(pool2.length / 2);
            for (let d = 0; d < pool2.length; d++) {
              withTopDeckCard(state1, targetAge2, pool2[d], `td_a2_${d}`, () => {
                try {
                  const s2 = applyAction(state1, a2);
                  if (isTerminalWin(s2, aiId)) termWins2 += 1;
                  sum2 += evalLeaf(s2, aiId);
                  cnt2 += 1;
                  if (d === medianIdx2 || repState2 === null) repState2 = s2;
                } catch {
                  // ignore
                }
              });
            }
            if (cnt2 > 0) {
              const mean2 = sum2 / cnt2;
              const allTermWins2 = termWins2 === cnt2;
              const rep2Ref = repState2 ? evalMultiWorldReply(repState2) : null;
              const b2 = blendWithOpponentReply(mean2, rep2Ref, oppReplyBlendWeight, allTermWins2);
              if (b2 > bestAction2Prob) {
                bestAction2Prob = b2;
                bestAction2Opp = rep2Ref ?? mean2;
                bestAction2TerminalWin = allTermWins2;
              }
            }
            continue;
          }

          try {
            const mid2 = applyAction(state1, a2);
            const s2 =
              a2.type === 'dogma' && mid2.pendingPrompts.length > 0
                ? resolveStateThroughPrompts(
                    mid2,
                    aiId,
                    getSitu1(),
                    1,
                    { remaining: 8 },
                    undefined,
                    undefined,
                    evalLeaf
                  )
                : mid2;
            if (a2.type === 'dogma' && !hasSelfMaterialProgress(state1, s2, aiId)) {
              continue;
            }
            const w2 = evalLeaf(s2, aiId);
            const isWin2 = isTerminalWin(s2, aiId);
            const rep2 = evalMultiWorldReply(s2);
            const b2 = blendWithOpponentReply(w2, rep2, oppReplyBlendWeight, isWin2);
            if (b2 > bestAction2Prob) {
              bestAction2Prob = b2;
              bestAction2Opp = rep2 ?? w2;
              bestAction2TerminalWin = isWin2;
            }
          } catch {
            // ignore
          }
        }

        if (Number.isFinite(bestAction2Prob) && bestAction2Prob > -Infinity) {
          worldAction2ProbSum += bestAction2Prob;
          worldAction2OppSum += bestAction2Opp;
          worldAction2Valid += 1;
          if (bestAction2TerminalWin) worldAction2TerminalWins += 1;
        }
      }

      if (worldAction2Valid > 0) {
        const meanAction2Prob = worldAction2ProbSum / worldAction2Valid;
        const meanAction2Opp = worldAction2OppSum / worldAction2Valid;
        const allWorldTermWins = worldAction2TerminalWins === worldAction2Valid;
        const updatedExpected =
          allWorldTermWins
            ? 1.0
            : meanAction2Prob <= 0.001
            ? Math.min(entry.expectedWinProb, 0.02 * entry.immediateWinProb)
            : entry.immediateWinProb * 0.25 + meanAction2Prob * 0.75;
        entry.expectedWinProb = updatedExpected;
        entry.oppAdjustedWinProb = meanAction2Opp;
        if (allWorldTermWins) entry.isTerminalWin = true;
        const achTb = entry.cand.type === 'achieve' ? entry.cand.age * 0.0005 : 0;
        entry.utility = updatedExpected - entry.noOpPenalty + achTb;
        beamExpanded.add(entry);
      }
    }
  }

  let chosen: TurnAction =
    candidates[0] ??
    (view.actionsRemaining <= 0 ? { type: 'end_turn', playerId: aiId } : { type: 'draw', playerId: aiId });
  const selectionPoolRaw =
    beamExpanded.size > 0
      ? scored.filter(
          (s) =>
            beamExpanded.has(s) ||
            (!s.isPureNoOp &&
              s.postAction1State !== null &&
              (s.postAction1State.phase !== 'playing' ||
                (s.postAction1State.pendingPrompts.length === 0 &&
                  s.postAction1State.players[s.postAction1State.currentPlayerIndex]?.id !== aiId)))
        )
      : scored;
  const selectionPool = selectionPoolRaw.length > 0 ? selectionPoolRaw : scored;

  if (selectionPool.length > 0) {
    const winNow = preserveImmediateWin
      ? selectionPool.find((s) => !s.isPureNoOp && (s.isTerminalWin || s.expectedWinProb >= 0.999))
      : undefined;
    if (winNow) {
      let bestWin = winNow;
      for (const s of selectionPool) {
        if (!s.isPureNoOp && (s.isTerminalWin || s.expectedWinProb >= 0.999) && s.utility > bestWin.utility) {
          bestWin = s;
        }
      }
      chosen = bestWin.cand;
    } else {
      let activePool = selectionPool;
      let allowEpsilon = true;
      if (view.actionsRemaining === 1) {
        const achieveCands = selectionPool.filter((s) => s.cand.type === 'achieve');
        const nonAchieveCands = selectionPool.filter((s) => s.cand.type !== 'achieve');
        if (achieveCands.length > 0 && nonAchieveCands.length > 0) {
          let bestAch = achieveCands[0];
          for (let i = 1; i < achieveCands.length; i++) {
            if (achieveCands[i].utility > bestAch.utility) bestAch = achieveCands[i];
          }
          const nonAchieveNonNoOp = nonAchieveCands.filter((s) => !s.isPureNoOp);
          const nonAchieveCompare =
            nonAchieveNonNoOp.length > 0 ? nonAchieveNonNoOp : nonAchieveCands;
          let bestNonAch = nonAchieveCompare[0];
          for (let i = 1; i < nonAchieveCompare.length; i++) {
            if (nonAchieveCompare[i].utility > bestNonAch.utility) {
              bestNonAch = nonAchieveCompare[i];
            }
          }
          let takeAchieve = bestAch.utility >= bestNonAch.utility;
          if (achieveTemperature > 0) {
            const maxU = Math.max(bestAch.utility, bestNonAch.utility);
            const wAch = Math.exp(((bestAch.utility - maxU) * 10) / achieveTemperature);
            const wNonAch = Math.exp(((bestNonAch.utility - maxU) * 10) / achieveTemperature);
            takeAchieve = rng() * (wAch + wNonAch) < wAch;
          }
          activePool = takeAchieve ? achieveCands : nonAchieveCands;
          if (takeAchieve) {
            allowEpsilon = false;
          }
        }
      }

      if (allowEpsilon && epsilon > 0 && rng() < epsilon) {
        const explorePool = activePool.filter((s) => !s.isPureNoOp);
        const pool = explorePool.length > 0 ? explorePool : activePool;
        chosen = pool[Math.floor(rng() * pool.length)].cand;
      } else {
        chosen = pickSoftmaxOrGreedy(
          activePool.map((s) => ({ item: s.cand, score: s.utility, isTerminalWin: s.isTerminalWin })),
          0,
          temperature,
          rng,
          false
        );
      }
    }
  }

  const drawTargetForHints = legal.drawTargetAge ?? Math.max(1, view.viewer.highestTopAge);
  const sortedScored = scored.slice().sort((a, b) => b.utility - a.utility);
  const topMoves: TDEvalMoveCandidate[] = sortedScored.map((entry) => ({
    action: entry.cand,
    label: formatHintMoveLabel(view, entry.cand, drawTargetForHints),
    expectedWinProb: entry.expectedWinProb,
    delta: entry.expectedWinProb - baselineWinProb,
    utility: entry.utility,
  }));
  const chosenEntry = sortedScored.find((e) => e.cand === chosen) ?? sortedScored[0];

  if (traceOut) {
    const drawTarget = drawTargetForHints;
    const chosenLabel = formatCandidateLabel(view, chosen, drawTarget);
    const traceCandidates: AIDecisionCandidateTrace[] = sortedScored
      .map((entry) => {
        const winPct = Math.round(entry.expectedWinProb * 1000) / 10;
        const immPct = Math.round(entry.immediateWinProb * 1000) / 10;
        const deltaPct = Math.round((entry.expectedWinProb - baselineWinProb) * 1000) / 10;
        const oppDeltaPct = Math.round((entry.oppAdjustedWinProb - entry.immediateWinProb) * 1000) / 10;
        return {
          label: `${formatCandidateLabel(view, entry.cand, drawTarget)}`,
          actionType: entry.cand.type,
          score: winPct,
          selected: entry.cand === chosen,
          breakdown: [
            { factor: 'Expected Win %', delta: winPct },
            { factor: 'Immediate Win %', delta: immPct },
            { factor: 'Delta vs Current Pos %', delta: deltaPct },
            { factor: 'Opp Reply Adjustment %', delta: oppDeltaPct },
            { factor: 'Chance Branches Evaluated', delta: entry.samplesUsed },
          ],
        };
      });

    traceOut.id = `td_trace_${view.turnNumber}_${view.actionsRemaining}_${Date.now()}`;
    traceOut.turn = view.turnNumber;
    traceOut.actorId = aiId;
    traceOut.actorName = view.viewer.name;
    traceOut.actionLabel = `TD AI (${view.actionsRemaining} left)`;
    traceOut.situationSummary = `Est Win ${(baselineWinProb * 100).toFixed(1)}% · Score ${situ.myScore} · Ach ${view.viewer.achievements.length}/${view.achievementTarget} · Top [${view.viewer.highestTopAge}]`;
    traceOut.chosenLabel = `${chosenLabel}`;
    traceOut.candidates = traceCandidates;
    const chosenWin = chosenEntry ? chosenEntry.expectedWinProb : baselineWinProb;
    traceOut.tdWinProb = chosenWin;
    traceOut.tdWinDelta = chosenWin - baselineWinProb;
  }

  if (scored.length > 0) {
    return {
      chosenAction: chosen,
      baselineWinProb,
      bestWinProb: chosenEntry ? chosenEntry.expectedWinProb : baselineWinProb,
      bestEndState: chosenEntry?.postAction1State ?? null,
      topMoves,
    };
  }

  let fallback: TurnAction =
    view.actionsRemaining <= 0 ? { type: 'end_turn', playerId: aiId } : { type: 'draw', playerId: aiId };
  if (legal.achievableAges.length > 0) {
    fallback = { type: 'achieve', playerId: aiId, age: legal.achievableAges[0] };
  } else if (legal.meldableCardIds.length > 0) {
    fallback = { type: 'meld', playerId: aiId, cardInstanceId: legal.meldableCardIds[0] };
  }
  return {
    chosenAction: fallback,
    baselineWinProb,
    bestWinProb: baselineWinProb,
    bestEndState: null,
    topMoves: [],
  };
}
