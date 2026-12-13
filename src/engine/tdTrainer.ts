import { ALL_COLORS } from './constants';
import { assessSituation, chooseAIAction, evaluateGameStateForPlayer, SPLAY_RANK } from './ai';
import { applyAction, createGame } from './engine';
import { computeScoreTotal, computeTeamAchievements } from './keywords';
import { projectPlayerView } from './playerView';
import { extractTDFeaturesFromState, getTDInputSize, TD_FEATURE_VERSION } from './tdFeatures';
import {
  cloneTDModel,
  computeTDLambdaTargets,
  createForwardWorkspace,
  createRandomFunnelModel,
  createTrainWorkspace,
  hydrateTDModel,
  serializeTDModel,
  TD_DEFAULT_BATCH_SIZE,
  TD_HIDDEN_2,
  trainTDPairsMiniBatch,
  updateEMATargetModel,
  type TDActivation,
  type TDFunnelModel,
  type TDModelBundle,
  type TDTrainWorkspace,
} from './tdNetwork';
import { chooseTDActionWithModel } from './tdPlanner';
import type { GameState, GameVariant, PlayerState, TurnAction } from './types';

export const TD_DEFAULT_DISTILL_WEIGHT = 0.55;
export const TD_DEFAULT_DISTILL_TEMPERATURE = 40;
export const TD_DEFAULT_GAMMA = 0.985;
export const TD_DEFAULT_GAMMA_INTRA = 0.998;
export const TD_DEFAULT_REPLAY_CAPACITY = 24000;
export const TD_DEFAULT_EMA_TAU = 0.05;
export const TD_DEFAULT_MAX_CHECKPOINTS = 8;

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Cosine learning-rate schedule with linear warmup from `0.15 * peakLR` to `peakLR`
 * over `warmupRatio` of progress, then cosine annealing down to `minRatio * peakLR`.
 */
export function computeCosineWarmupLR(
  peakLR: number,
  progress: number,
  opts?: { minRatio?: number; warmupRatio?: number }
): number {
  const p = progress < 0 ? 0 : progress > 1 ? 1 : progress;
  const minRatio = opts?.minRatio ?? 0.05;
  const warmupRatio = opts?.warmupRatio ?? 0.05;
  if (warmupRatio > 0 && p < warmupRatio) {
    const t = p / warmupRatio;
    return peakLR * (0.15 + 0.85 * t);
  }
  const cosProg = warmupRatio < 1 ? (p - warmupRatio) / (1 - warmupRatio) : 1;
  const cosFactor = 0.5 * (1 + Math.cos(Math.PI * cosProg));
  return peakLR * (minRatio + (1 - minRatio) * cosFactor);
}

/**
 * Intra-game exploration scale: higher variance in early opening turns (turns 1–8),
 * crisp near-greedy play in endgames (turns 19+).
 */
export function computeTurnExplorationScale(turnNumber: number): number {
  if (turnNumber <= 8) return 1.4;
  if (turnNumber <= 18) return 1.0;
  return 0.35;
}

export class TDReplayBuffer {
  private readonly capacity: number;
  private readonly xs: Float32Array[] = [];
  private readonly ys: Float32Array[] = [];
  private writeIdx = 0;

  constructor(capacity = TD_DEFAULT_REPLAY_CAPACITY) {
    this.capacity = Math.max(64, capacity);
  }

  get size(): number {
    return this.xs.length;
  }

  add(x: Float32Array, y: Float32Array): void {
    if (this.xs.length < this.capacity) {
      this.xs.push(x);
      this.ys.push(y);
    } else {
      this.xs[this.writeIdx] = x;
      this.ys[this.writeIdx] = y;
      this.writeIdx = (this.writeIdx + 1) % this.capacity;
    }
  }

  addBatch(xs: ReadonlyArray<Float32Array>, ys: ReadonlyArray<Float32Array>): void {
    const n = Math.min(xs.length, ys.length);
    for (let i = 0; i < n; i++) {
      this.add(xs[i], ys[i]);
    }
  }

  sampleBatchPairs(count: number, seed: number): { xs: Float32Array[]; ys: Float32Array[] } {
    const n = this.xs.length;
    if (n === 0 || count <= 0) return { xs: [], ys: [] };
    const take = Math.min(count, n);
    const outX: Float32Array[] = new Array(take);
    const outY: Float32Array[] = new Array(take);
    let rng = seed >>> 0 || 1;
    for (let i = 0; i < take; i++) {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      const idx = rng % n;
      outX[i] = this.xs[idx];
      outY[i] = this.ys[idx];
    }
    return { xs: outX, ys: outY };
  }
}

export interface TDTrajectoryReplayItem {
  traj: Float32Array[];
  terminalTarget: Float32Array;
  turnNumbers?: number[];
}

export class TDTrajectoryReplayBuffer {
  private readonly capacity: number;
  private readonly items: TDTrajectoryReplayItem[] = [];
  private writeIdx = 0;

  constructor(capacity = 1000) {
    this.capacity = Math.max(16, capacity);
  }

  get size(): number {
    return this.items.length;
  }

  add(traj: Float32Array[], terminalTarget: Float32Array, turnNumbers?: number[]): void {
    if (traj.length === 0) return;
    const entry: TDTrajectoryReplayItem = turnNumbers
      ? { traj, terminalTarget, turnNumbers }
      : { traj, terminalTarget };
    if (this.items.length < this.capacity) {
      this.items.push(entry);
    } else {
      this.items[this.writeIdx] = entry;
      this.writeIdx = (this.writeIdx + 1) % this.capacity;
    }
  }

  sample(count: number, seed: number): TDTrajectoryReplayItem[] {
    const n = this.items.length;
    if (n === 0 || count <= 0) return [];
    const take = Math.min(count, n);
    const out = new Array<TDTrajectoryReplayItem>(take);
    let rng = seed >>> 0 || 1;
    for (let i = 0; i < take; i++) {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      out[i] = this.items[rng % n];
    }
    return out;
  }
}

/**
 * Returns the set of seat IDs controlled by full-strength Heuristic AI for legacy
 * fixed 30% mixed-league evaluation/compatibility.
 */
export function getMixedHeuristicSeatSet(variant: GameVariant, gameIndex: number): Set<string> {
  const mod10 = ((gameIndex % 10) + 10) % 10;
  if (mod10 !== 2 && mod10 !== 5 && mod10 !== 8) {
    return new Set();
  }
  return pickAlternatingOpponentSeats(variant, gameIndex);
}

function pickAlternatingOpponentSeats(variant: GameVariant, gameIndex: number): Set<string> {
  if (variant === '1v1') {
    return new Set([gameIndex % 2 === 1 ? 'p1' : 'p2']);
  }
  if (variant === '1v1v1') {
    const rot = ((gameIndex % 3) + 3) % 3;
    if (rot === 0) return new Set(['p2', 'p3']);
    if (rot === 1) return new Set(['p1', 'p3']);
    return new Set(['p1', 'p2']);
  }
  return gameIndex % 2 === 1 ? new Set(['p1', 'p3']) : new Set(['p2', 'p4']);
}

export interface LeagueOpponentConfig {
  mode: 'self' | 'heuristic' | 'checkpoint';
  opponentSeats: Set<string>;
}

/**
 * Mixed-checkpoint self-play league schedule:
 * - 20% (`mod 10 in {2, 8}`): vs Heuristic AI
 * - 30% (`mod 10 in {3, 5, 7}`): vs frozen historical TD checkpoint (when available; else self-play)
 * - 50%: pure current-policy self-play
 */
export function getLeagueOpponentConfig(
  variant: GameVariant,
  gameIndex: number,
  hasCheckpoints: boolean
): LeagueOpponentConfig {
  const mod10 = ((gameIndex % 10) + 10) % 10;
  if (mod10 === 2 || mod10 === 8) {
    return { mode: 'heuristic', opponentSeats: pickAlternatingOpponentSeats(variant, gameIndex) };
  }
  if (hasCheckpoints && (mod10 === 3 || mod10 === 5 || mod10 === 7)) {
    return { mode: 'checkpoint', opponentSeats: pickAlternatingOpponentSeats(variant, gameIndex) };
  }
  return { mode: 'self', opponentSeats: new Set() };
}

function getTurnFallbackWinners(state: GameState): Set<string> {
  if (state.victory) {
    return new Set(state.victory.winnerPlayerIds);
  }
  const active = state.players.filter((p) => !p.eliminated);
  if (active.length === 0) return new Set();

  if (state.variant === '2v2') {
    const teamA = active.filter((p) => p.teamId === 'A');
    const teamB = active.filter((p) => p.teamId === 'B');
    const achA = computeTeamAchievements(state, 'A');
    const achB = computeTeamAchievements(state, 'B');
    const scoreA = teamA.reduce((s, p) => s + computeScoreTotal(p), 0);
    const scoreB = teamB.reduce((s, p) => s + computeScoreTotal(p), 0);
    if (achA > achB || (achA === achB && scoreA > scoreB)) {
      return new Set(teamA.map((p) => p.id));
    }
    if (achB > achA || (achA === achB && scoreB > scoreA)) {
      return new Set(teamB.map((p) => p.id));
    }
    return new Set();
  }

  const ranked = [...active].sort(
    (a, b) =>
      b.achievements.length - a.achievements.length ||
      computeScoreTotal(b) - computeScoreTotal(a)
  );
  const top = ranked[0];
  const topAch = top.achievements.length;
  const topScore = computeScoreTotal(top);
  const tied = ranked.filter(
    (p) => p.achievements.length === topAch && computeScoreTotal(p) === topScore
  );
  if (tied.length > 1) return new Set();
  return new Set([top.id]);
}

function buildRotatedTargetForPlayer(
  state: GameState,
  playerIndex: number,
  winnerIds: Set<string>
): Float32Array {
  const outSize = state.variant === '1v1v1' ? 3 : 2;
  const target = new Float32Array(outSize);
  const n = state.players.length;
  const self = state.players[playerIndex];

  if (state.variant === '2v2') {
    if (winnerIds.size === 0) {
      target[0] = 0.5;
      target[1] = 0.5;
      return target;
    }
    const selfTeamWon = state.players.some(
      (p) => p.teamId === self.teamId && winnerIds.has(p.id)
    );
    target[0] = selfTeamWon ? 1 : 0;
    target[1] = selfTeamWon ? 0 : 1;
    return target;
  }

  if (winnerIds.size === 0) {
    target.fill(1 / outSize);
    return target;
  }

  let sum = 0;
  for (let offset = 0; offset < outSize; offset++) {
    const slotPlayer = state.players[(playerIndex + offset) % n];
    const w = winnerIds.has(slotPlayer.id) ? 1 : 0;
    target[offset] = w;
    sum += w;
  }
  if (sum > 0) {
    for (let k = 0; k < outSize; k++) target[k] /= sum;
  } else {
    target.fill(1 / outSize);
  }
  return target;
}

export function computeHeuristicDistillTarget(
  state: GameState,
  playerIndex: number,
  temperature = TD_DEFAULT_DISTILL_TEMPERATURE
): Float32Array {
  const outSize = state.variant === '1v1v1' ? 3 : 2;
  const logits = new Float32Array(outSize);
  const probs = new Float32Array(outSize);

  const evalPlayer = (p: PlayerState): number => {
    if (p.eliminated) return -100000;
    const pv = projectPlayerView(state, p.id);
    return evaluateGameStateForPlayer(state, p.id, assessSituation(pv));
  };

  if (state.variant === '2v2') {
    const self = state.players[playerIndex];
    const ally = state.players.find((p) => p.id !== self.id && p.teamId === self.teamId);
    const opps = state.players.filter((p) => p.teamId !== self.teamId);
    const selfTeamScore = ally ? 0.5 * (evalPlayer(self) + evalPlayer(ally)) : evalPlayer(self);
    const oppTeamScore =
      opps.length >= 2
        ? 0.5 * (evalPlayer(opps[0]) + evalPlayer(opps[1]))
        : opps[0]
        ? evalPlayer(opps[0])
        : 0;
    logits[0] = selfTeamScore / temperature;
    logits[1] = oppTeamScore / temperature;
  } else {
    const n = state.players.length;
    for (let offset = 0; offset < outSize; offset++) {
      const slotPlayer = state.players[(playerIndex + offset) % n];
      logits[offset] = evalPlayer(slotPlayer) / temperature;
    }
  }

  let maxLogit = -Infinity;
  for (let k = 0; k < outSize; k++) {
    if (logits[k] > maxLogit) maxLogit = logits[k];
  }

  let expSum = 0;
  for (let k = 0; k < outSize; k++) {
    const diff = Math.max(-30, logits[k] - maxLogit);
    const e = Math.exp(diff);
    probs[k] = e;
    expSum += e;
  }
  const inv = expSum > 0 ? 1 / expSum : 1 / outSize;
  for (let k = 0; k < outSize; k++) {
    probs[k] *= inv;
  }
  return probs;
}

interface ProgressSnapshot {
  actorId: string;
  actionType: TurnAction['type'];
  stdCount: number;
  specialCount: number;
  junkCount: number;
  selfHandLen: number;
  selfHandIds: string[];
  selfScoreLen: number;
  selfAchLen: number;
  selfBoardLengths: number[];
  selfBoardSplays: number[];
  selfBoardTopIds: Array<string | undefined>;
  oppStats: Array<{
    handLen: number;
    scoreLen: number;
    achLen: number;
    eliminated: boolean;
    boardLengths: number[];
    boardSplays: number[];
  }>;
}

function captureActionSnapshot(
  state: GameState,
  actorId: string,
  actionType: TurnAction['type']
): ProgressSnapshot | null {
  const self = state.players.find((p) => p.id === actorId);
  if (!self) return null;
  const is2v2 = state.variant === '2v2';
  const oppStats: ProgressSnapshot['oppStats'] = [];
  for (const p of state.players) {
    if (p.id === actorId) continue;
    if (is2v2 && p.teamId === self.teamId) {
      // Include teammate in diff tracking cleanly via same fields
    }
    oppStats.push({
      handLen: p.hand.length,
      scoreLen: p.scorePile.length,
      achLen: p.achievements.length,
      eliminated: p.eliminated,
      boardLengths: ALL_COLORS.map((c) => p.board[c].cards.length),
      boardSplays: ALL_COLORS.map((c) => SPLAY_RANK[p.board[c].splay]),
    });
  }
  return {
    actorId,
    actionType,
    stdCount: state.standardAchievements.length,
    specialCount: state.availableSpecialAchievements.length,
    junkCount: state.junk.length,
    selfHandLen: self.hand.length,
    selfHandIds: self.hand.map((c) => c.instanceId),
    selfScoreLen: self.scorePile.length,
    selfAchLen: self.achievements.length,
    selfBoardLengths: ALL_COLORS.map((c) => self.board[c].cards.length),
    selfBoardSplays: ALL_COLORS.map((c) => SPLAY_RANK[self.board[c].splay]),
    selfBoardTopIds: ALL_COLORS.map((c) => {
      const cards = self.board[c].cards;
      return cards.length > 0 ? cards[cards.length - 1].instanceId : undefined;
    }),
    oppStats,
  };
}

function hasSnapshotProgress(snap: ProgressSnapshot, after: GameState): boolean {
  if (after.phase === 'gameover') return true;
  if (
    after.standardAchievements.length !== snap.stdCount ||
    after.availableSpecialAchievements.length !== snap.specialCount ||
    after.junk.length !== snap.junkCount
  ) {
    return true;
  }
  const self = after.players.find((p) => p.id === snap.actorId);
  if (!self) return true;
  if (
    self.hand.length !== snap.selfHandLen ||
    self.scorePile.length !== snap.selfScoreLen ||
    self.achievements.length !== snap.selfAchLen
  ) {
    return true;
  }
  for (let i = 0; i < self.hand.length; i++) {
    if (self.hand[i].instanceId !== snap.selfHandIds[i]) return true;
  }
  for (let cIdx = 0; cIdx < ALL_COLORS.length; cIdx++) {
    const st = self.board[ALL_COLORS[cIdx]];
    if (
      st.cards.length !== snap.selfBoardLengths[cIdx] ||
      SPLAY_RANK[st.splay] !== snap.selfBoardSplays[cIdx]
    ) {
      return true;
    }
    const topId = st.cards.length > 0 ? st.cards[st.cards.length - 1].instanceId : undefined;
    if (topId !== snap.selfBoardTopIds[cIdx]) return true;
  }

  let oppIdx = 0;
  for (const p of after.players) {
    if (p.id === snap.actorId) continue;
    const prev = snap.oppStats[oppIdx++];
    if (!prev) continue;
    if (after.variant === '2v2' && p.teamId === self.teamId) {
      if (
        p.hand.length !== prev.handLen ||
        p.scorePile.length !== prev.scoreLen ||
        p.achievements.length !== prev.achLen
      ) {
        return true;
      }
      for (let cIdx = 0; cIdx < ALL_COLORS.length; cIdx++) {
        const st = p.board[ALL_COLORS[cIdx]];
        if (st.cards.length !== prev.boardLengths[cIdx] || SPLAY_RANK[st.splay] !== prev.boardSplays[cIdx]) {
          return true;
        }
      }
      continue;
    }
    if (
      p.eliminated !== prev.eliminated ||
      p.hand.length < prev.handLen ||
      p.scorePile.length < prev.scoreLen ||
      p.achievements.length < prev.achLen
    ) {
      return true;
    }
    for (let cIdx = 0; cIdx < ALL_COLORS.length; cIdx++) {
      const st = p.board[ALL_COLORS[cIdx]];
      if (st.cards.length < prev.boardLengths[cIdx] || SPLAY_RANK[st.splay] < prev.boardSplays[cIdx]) {
        return true;
      }
    }
  }
  return false;
}

export interface EpisodeResult {
  variant: GameVariant;
  winnerIds: string[];
  turns: number;
  trajectories: Float32Array[][];
  trajectoryTurns?: number[][];
  targets: Float32Array[];
  distillTargets?: Float32Array[][];
  filteredNoOps: number;
}

export function playFastTrainingEpisode(
  variant: GameVariant,
  seed: number,
  choosePolicy: (state: GameState, actorId: string) => TurnAction,
  recordTrajectories = true,
  maxActions = 450,
  recordHeuristicDistill = false,
  filterNoOpDogmas = true
): EpisodeResult {
  const seatCount = variant === '1v1' ? 2 : variant === '1v1v1' ? 3 : 4;
  const state = createGame({
    variant,
    controlMode: 'vs_ai',
    playerNames: Array.from({ length: seatCount }, (_, i) => `Bot ${i + 1}`),
    playerIsAI: Array.from({ length: seatCount }, () => true),
    seed,
    fastSimulation: true,
  });

  const trajectories: Float32Array[][] = Array.from({ length: seatCount }, () => []);
  const trajectoryTurns: number[][] | undefined = recordTrajectories
    ? Array.from({ length: seatCount }, () => [])
    : undefined;
  const distillTargets: Float32Array[][] | undefined =
    recordTrajectories && recordHeuristicDistill
      ? Array.from({ length: seatCount }, () => [])
      : undefined;
  const featureBuf = new Float32Array(getTDInputSize(variant));

  let steps = 0;
  let filteredNoOps = 0;
  let pendingTurnActionSnap: ProgressSnapshot | null = null;

  while (state.phase !== 'gameover' && steps < maxActions) {
    steps += 1;
    const actorId =
      state.pendingPrompts[0]?.playerId ?? state.players[state.currentPlayerIndex]?.id;
    if (!actorId) break;

    const prevPhase = state.phase;
    const prevPlayerId = state.players[state.currentPlayerIndex]?.id;
    const prevTurnNumber = state.turnNumber;
    const wasPromptFree = state.pendingPrompts.length === 0;
    const action = choosePolicy(state, actorId);

    if (
      filterNoOpDogmas &&
      prevPhase === 'playing' &&
      wasPromptFree &&
      action.type === 'dogma'
    ) {
      pendingTurnActionSnap = captureActionSnapshot(state, actorId, action.type);
    } else if (wasPromptFree) {
      pendingTurnActionSnap = null;
    }

    applyAction(state, action, { mutateInPlace: true });

    // Record clean state snapshots once pending prompts resolve
    if (
      recordTrajectories &&
      prevPhase === 'playing' &&
      state.phase === 'playing' &&
      state.pendingPrompts.length === 0
    ) {
      let skipNoOp = false;
      if (pendingTurnActionSnap) {
        if (!hasSnapshotProgress(pendingTurnActionSnap, state)) {
          skipNoOp = true;
          filteredNoOps += 1;
        }
        pendingTurnActionSnap = null;
      }

      const turnOwnerId = prevPlayerId ?? actorId;
      const idx = state.players.findIndex((p) => p.id === turnOwnerId);
      if (!skipNoOp && idx !== -1 && !state.players[idx].eliminated) {
        const vec = extractTDFeaturesFromState(state, turnOwnerId, featureBuf);
        trajectories[idx].push(Float32Array.from(vec));
        if (trajectoryTurns) {
          trajectoryTurns[idx].push(prevTurnNumber);
        }
        if (distillTargets) {
          distillTargets[idx].push(computeHeuristicDistillTarget(state, idx));
        }
      }

      // On turn hand-off, also record the newly active player's turn-start perspective
      const nextActive = state.players[state.currentPlayerIndex];
      if (
        nextActive &&
        nextActive.id !== turnOwnerId &&
        !nextActive.eliminated
      ) {
        const nextIdx = state.currentPlayerIndex;
        const vecNext = extractTDFeaturesFromState(state, nextActive.id, featureBuf);
        trajectories[nextIdx].push(Float32Array.from(vecNext));
        if (trajectoryTurns) {
          trajectoryTurns[nextIdx].push(state.turnNumber);
        }
        if (distillTargets) {
          distillTargets[nextIdx].push(computeHeuristicDistillTarget(state, nextIdx));
        }
      }
    }
  }

  const winnerSet = getTurnFallbackWinners(state);
  const targets = state.players.map((_, idx) =>
    buildRotatedTargetForPlayer(state, idx, winnerSet)
  );

  return {
    variant,
    winnerIds: Array.from(winnerSet),
    turns: state.turnNumber,
    trajectories,
    ...(trajectoryTurns ? { trajectoryTurns } : {}),
    targets,
    ...(distillTargets ? { distillTargets } : {}),
    filteredNoOps,
  };
}

export interface WindowProgressStats {
  windowGames: number;
  windowLoss: number;
  avgTurns: number;
  p1Wins: number;
  p2Wins: number;
  p3Wins: number;
  draws: number;
  vsHeurGames: number;
  vsHeurWins: number;
  vsHeurLosses: number;
  vsHeurDraws: number;
  vsCkptGames?: number;
  vsCkptWins?: number;
  vsCkptLosses?: number;
  vsCkptDraws?: number;
  filteredNoOps?: number;
}

export interface WarmstartOptions {
  games: number;
  learningRate: number;
  batchSize?: number;
  distillWeight?: number;
  gamma?: number;
  seed?: number;
  logEvery?: number;
  logProgress?: (done: number, total: number, avgLoss: number, stats?: WindowProgressStats) => void;
}

function shufflePairedArrays(
  xs: Float32Array[],
  ys: Float32Array[],
  seed: number
): void {
  let rng = seed >>> 0 || 1;
  for (let i = xs.length - 1; i > 0; i--) {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    const j = rng % (i + 1);
    const tmpX = xs[i];
    xs[i] = xs[j];
    xs[j] = tmpX;
    const tmpY = ys[i];
    ys[i] = ys[j];
    ys[j] = tmpY;
  }
}

export function blendDistillationTarget(
  tdTarget: Float32Array,
  distillTarget: Float32Array | undefined,
  distillWeight: number
): Float32Array {
  if (!distillTarget || distillWeight <= 0) return tdTarget;
  const w = Math.min(1, distillWeight);
  const out = new Float32Array(tdTarget.length);
  const invW = 1 - w;
  for (let k = 0; k < tdTarget.length; k++) {
    out[k] = invW * tdTarget[k] + w * distillTarget[k];
  }
  return out;
}

export function runWarmstartPretraining(
  model: TDFunnelModel,
  opts: WarmstartOptions
): { avgLoss: number } {
  if (opts.games <= 0) return { avgLoss: 0 };
  const ws: TDTrainWorkspace = createTrainWorkspace(model);
  const baseSeed = opts.seed ?? 10000;
  const batchSize = Math.max(1, opts.batchSize ?? TD_DEFAULT_BATCH_SIZE);
  const distillWeight = Math.max(0, Math.min(1, opts.distillWeight ?? TD_DEFAULT_DISTILL_WEIGHT));
  const gamma = opts.gamma ?? TD_DEFAULT_GAMMA;
  const reportEvery = Math.max(1, opts.logEvery ?? Math.min(100, Math.max(1, Math.floor(opts.games / 10))));
  const flushThreshold = Math.max(batchSize * 8, 256);

  let lossAccum = 0;
  let lossCount = 0;
  let winGames = 0;
  let winTurns = 0;
  let winLossSum = 0;
  let winLossCnt = 0;
  let p1Wins = 0;
  let p2Wins = 0;
  let p3Wins = 0;
  let draws = 0;
  let winNoOps = 0;

  let pairXs: Float32Array[] = [];
  let pairYs: Float32Array[] = [];

  for (let g = 0; g < opts.games; g++) {
    const ep = playFastTrainingEpisode(
      model.variant,
      baseSeed + g * 17,
      (state, actorId) => chooseAIAction(projectPlayerView(state, actorId)),
      true,
      450,
      distillWeight > 0,
      true
    );

    const progress = (g + 1) / opts.games;
    const lr = computeCosineWarmupLR(opts.learningRate, progress, { minRatio: 0.1, warmupRatio: 0.04 });
    const lambda = progress < 0.5 ? 1.0 : 0.85;

    winGames += 1;
    winTurns += ep.turns;
    winNoOps += ep.filteredNoOps;
    if (ep.winnerIds.length === 0) {
      draws += 1;
    } else if (model.variant === '2v2') {
      if (ep.winnerIds.some((id) => id === 'p1' || id === 'p3')) p1Wins += 1;
      else p2Wins += 1;
    } else {
      if (ep.winnerIds.includes('p1')) p1Wins += 1;
      else if (ep.winnerIds.includes('p2')) p2Wins += 1;
      else p3Wins += 1;
    }

    for (let idx = 0; idx < ep.trajectories.length; idx++) {
      const traj = ep.trajectories[idx];
      if (traj.length === 0) continue;
      const tdTargets = computeTDLambdaTargets(
        model,
        traj,
        ep.targets[idx],
        lambda,
        ws,
        gamma,
        ep.trajectoryTurns?.[idx],
        TD_DEFAULT_GAMMA_INTRA
      );
      const dTargets = ep.distillTargets?.[idx];
      for (let t = 0; t < traj.length; t++) {
        pairXs.push(traj[t]);
        pairYs.push(blendDistillationTarget(tdTargets[t], dTargets?.[t], distillWeight));
      }
    }
    model.warmstartGames += 1;

    const shouldFlush =
      pairXs.length >= flushThreshold ||
      g + 1 === opts.games ||
      (opts.logProgress !== undefined && (g + 1) % reportEvery === 0);

    if (shouldFlush && pairXs.length > 0) {
      shufflePairedArrays(pairXs, pairYs, baseSeed + g * 997);
      const res = trainTDPairsMiniBatch(model, pairXs, pairYs, batchSize, lr, ws, 3e-5);
      lossAccum += res.lossSum;
      lossCount += res.sampleCount;
      winLossSum += res.lossSum;
      winLossCnt += res.sampleCount;
      pairXs = [];
      pairYs = [];
    }

    if (opts.logProgress && ((g + 1) % reportEvery === 0 || g + 1 === opts.games)) {
      opts.logProgress(g + 1, opts.games, lossCount > 0 ? lossAccum / lossCount : 0, {
        windowGames: winGames,
        windowLoss: winLossCnt > 0 ? winLossSum / winLossCnt : 0,
        avgTurns: winGames > 0 ? winTurns / winGames : 0,
        p1Wins,
        p2Wins,
        p3Wins,
        draws,
        vsHeurGames: 0,
        vsHeurWins: 0,
        vsHeurLosses: 0,
        vsHeurDraws: 0,
        filteredNoOps: winNoOps,
      });
      winGames = 0;
      winTurns = 0;
      winLossSum = 0;
      winLossCnt = 0;
      p1Wins = 0;
      p2Wins = 0;
      p3Wins = 0;
      draws = 0;
      winNoOps = 0;
    }
  }

  model.trainedAt = new Date().toISOString();
  return { avgLoss: lossCount > 0 ? lossAccum / lossCount : 0 };
}

export interface TDLambdaTrainOptions {
  games: number;
  lambda: number;
  gamma?: number;
  learningRate: number;
  batchSize?: number;
  seed?: number;
  drawSamples?: number;
  dogmaSamples?: number;
  replayCapacity?: number;
  emaTau?: number;
  checkpointEvery?: number;
  maxCheckpoints?: number;
  bestEvalEvery?: number;
  bestEvalStart?: number;
  bestEvalGames?: number;
  bestEvalSeed?: number;
  bestAnchorModel?: TDFunnelModel;
  logEvery?: number;
  logMessage?: (msg: string) => void;
  logProgress?: (done: number, total: number, avgLoss: number, stats?: WindowProgressStats) => void;
}

export function runTDLambdaSelfPlay(
  model: TDFunnelModel,
  opts: TDLambdaTrainOptions
): { avgLoss: number; finalModel?: TDFunnelModel; bestAtGame?: number } {
  if (opts.games <= 0) return { avgLoss: 0 };
  const ws: TDTrainWorkspace = createTrainWorkspace(model);
  const featBuf = new Float32Array(getTDInputSize(model.variant));
  const baseSeed = opts.seed ?? 900000;
  const batchSize = Math.max(1, opts.batchSize ?? TD_DEFAULT_BATCH_SIZE);
  const gamma = opts.gamma ?? TD_DEFAULT_GAMMA;
  const emaTau = opts.emaTau ?? TD_DEFAULT_EMA_TAU;
  const maxCheckpoints = Math.max(1, opts.maxCheckpoints ?? TD_DEFAULT_MAX_CHECKPOINTS);
  const checkpointEvery = Math.max(
    1,
    opts.checkpointEvery ?? Math.max(25, Math.floor(opts.games / 12))
  );
  const bestEvalEvery = opts.bestEvalEvery ?? 0;
  const bestEvalStart = opts.bestEvalStart ?? Math.floor(opts.games * 0.5);
  const bestEvalGames = Math.max(2, opts.bestEvalGames ?? 180);
  const bestEvalSeed = opts.bestEvalSeed ?? baseSeed + 277000;
  const reportEvery = Math.max(1, opts.logEvery ?? Math.min(100, Math.max(1, Math.floor(opts.games / 10))));
  const flushThreshold = Math.max(batchSize * 4, 128);

  const targetModel = cloneTDModel(model);
  const checkpointPool: TDFunnelModel[] = [cloneTDModel(model)];
  const trajReplay = new TDTrajectoryReplayBuffer(
    Math.max(64, Math.floor((opts.replayCapacity ?? TD_DEFAULT_REPLAY_CAPACITY) / 25))
  );

  let bestModel: TDFunnelModel | null = null;
  let bestValRate = -Infinity;
  let bestAtGame = 0;
  let nextBestEval = bestEvalEvery > 0 ? Math.max(bestEvalStart, bestEvalEvery) : Infinity;

  let lossAccum = 0;
  let lossCount = 0;
  let winGames = 0;
  let winTurns = 0;
  let winLossSum = 0;
  let winLossCnt = 0;
  let p1Wins = 0;
  let p2Wins = 0;
  let p3Wins = 0;
  let draws = 0;
  let vsHeurGames = 0;
  let vsHeurWins = 0;
  let vsHeurLosses = 0;
  let vsHeurDraws = 0;
  let vsCkptGames = 0;
  let vsCkptWins = 0;
  let vsCkptLosses = 0;
  let vsCkptDraws = 0;
  let winNoOps = 0;

  let freshTrajs: TDTrajectoryReplayItem[] = [];
  let freshPairCount = 0;

  for (let g = 0; g < opts.games; g++) {
    const progress = (g + 1) / opts.games;
    const lr = computeCosineWarmupLR(opts.learningRate, progress, { minRatio: 0.05, warmupRatio: 0.05 });
    const baseEpsilon = Math.max(0.005, 0.05 * (1 - progress));
    const baseTemp = Math.max(0.03, 0.22 * (1 - progress));
    const rng = makeSeededRng(baseSeed + g * 31 + 7);

    const league = getLeagueOpponentConfig(model.variant, g, checkpointPool.length > 0);
    const ckptOpponent =
      league.mode === 'checkpoint'
        ? checkpointPool[Math.floor(rng() * checkpointPool.length)]
        : undefined;

    const ep = playFastTrainingEpisode(
      model.variant,
      baseSeed + g * 29,
      (state, actorId) => {
        const pv = projectPlayerView(state, actorId);
        if (league.mode === 'heuristic' && league.opponentSeats.has(actorId)) {
          return chooseAIAction(pv);
        }
        if (league.mode === 'checkpoint' && ckptOpponent && league.opponentSeats.has(actorId)) {
          return chooseTDActionWithModel(pv, ckptOpponent, undefined, {
            drawSamples: opts.drawSamples ?? 4,
            dogmaSamples: opts.dogmaSamples ?? 2,
            enableOpponentReply: true,
            action2BeamWidth: 0,
            enableOppTwoAction: false,
            temperature: 0.05,
            achieveTemperature: 0.02,
            promptTemperature: 0,
            preserveImmediateWin: true,
            rng,
            featureBuf: featBuf,
            workspace: ws,
          });
        }
        const turnScale = computeTurnExplorationScale(state.turnNumber);
        const effTemp = baseTemp * turnScale;
        return chooseTDActionWithModel(pv, model, undefined, {
          drawSamples: opts.drawSamples ?? 4,
          dogmaSamples: opts.dogmaSamples ?? 2,
          enableOpponentReply: true,
          action2BeamWidth: 0,
          enableOppTwoAction: false,
          epsilon: baseEpsilon * turnScale,
          temperature: effTemp,
          achieveTemperature: 0.03,
          promptTemperature: effTemp * 0.35,
          preserveImmediateWin: true,
          rng,
          featureBuf: featBuf,
          workspace: ws,
        });
      },
      true,
      450,
      false,
      true
    );

    winGames += 1;
    winTurns += ep.turns;
    winNoOps += ep.filteredNoOps;
    if (league.mode === 'heuristic') {
      vsHeurGames += 1;
      if (ep.winnerIds.length === 0) vsHeurDraws += 1;
      else if (ep.winnerIds.some((id) => !league.opponentSeats.has(id))) vsHeurWins += 1;
      else vsHeurLosses += 1;
    } else if (league.mode === 'checkpoint') {
      vsCkptGames += 1;
      if (ep.winnerIds.length === 0) vsCkptDraws += 1;
      else if (ep.winnerIds.some((id) => !league.opponentSeats.has(id))) vsCkptWins += 1;
      else vsCkptLosses += 1;
    } else {
      if (ep.winnerIds.length === 0) {
        draws += 1;
      } else if (model.variant === '2v2') {
        if (ep.winnerIds.some((id) => id === 'p1' || id === 'p3')) p1Wins += 1;
        else p2Wins += 1;
      } else {
        if (ep.winnerIds.includes('p1')) p1Wins += 1;
        else if (ep.winnerIds.includes('p2')) p2Wins += 1;
        else p3Wins += 1;
      }
    }

    // Collect all seats' trajectories for fresh-target TD(lambda) bootstrapping
    for (let idx = 0; idx < ep.trajectories.length; idx++) {
      const traj = ep.trajectories[idx];
      if (traj.length === 0) continue;
      freshTrajs.push({
        traj,
        terminalTarget: ep.targets[idx],
        ...(ep.trajectoryTurns?.[idx] ? { turnNumbers: ep.trajectoryTurns[idx] } : {}),
      });
      freshPairCount += traj.length;
    }

    model.trainedGames += 1;

    const shouldFlush =
      freshPairCount >= flushThreshold ||
      g + 1 === opts.games ||
      (opts.logProgress !== undefined && (g + 1) % reportEvery === 0);

    if (shouldFlush && freshTrajs.length > 0) {
      const trainXs: Float32Array[] = [];
      const trainYs: Float32Array[] = [];
      for (const item of freshTrajs) {
        const targets = computeTDLambdaTargets(
          targetModel,
          item.traj,
          item.terminalTarget,
          opts.lambda,
          ws,
          gamma,
          item.turnNumbers,
          TD_DEFAULT_GAMMA_INTRA
        );
        for (let t = 0; t < item.traj.length; t++) {
          trainXs.push(item.traj[t]);
          trainYs.push(targets[t]);
        }
        trajReplay.add(item.traj, item.terminalTarget, item.turnNumbers);
      }

      const replayTrajCount = Math.min(trajReplay.size, freshTrajs.length);
      const sampledTrajs = trajReplay.sample(replayTrajCount, baseSeed + g * 1237);
      for (const item of sampledTrajs) {
        const targets = computeTDLambdaTargets(
          targetModel,
          item.traj,
          item.terminalTarget,
          opts.lambda,
          ws,
          gamma,
          item.turnNumbers,
          TD_DEFAULT_GAMMA_INTRA
        );
        for (let t = 0; t < item.traj.length; t++) {
          trainXs.push(item.traj[t]);
          trainYs.push(targets[t]);
        }
      }

      shufflePairedArrays(trainXs, trainYs, baseSeed + g * 997);
      const res = trainTDPairsMiniBatch(model, trainXs, trainYs, batchSize, lr, ws, 3e-5);
      updateEMATargetModel(targetModel, model, emaTau);
      lossAccum += res.lossSum;
      lossCount += res.sampleCount;
      winLossSum += res.lossSum;
      winLossCnt += res.sampleCount;
      freshTrajs = [];
      freshPairCount = 0;
    }

    if ((g + 1) % checkpointEvery === 0) {
      checkpointPool.push(cloneTDModel(model));
      if (checkpointPool.length > maxCheckpoints) {
        checkpointPool.shift();
      }
    }

    if (bestEvalEvery > 0 && (g + 1 >= nextBestEval || g + 1 === opts.games)) {
      const snap = hydrateTDModel(serializeTDModel(model));
      if (opts.bestAnchorModel) {
        const checkStats = evaluateTDVsTDArena(snap, opts.bestAnchorModel, bestEvalGames, bestEvalSeed);
        if (checkStats.winRate >= bestValRate) {
          bestValRate = checkStats.winRate;
          bestAtGame = g + 1;
          bestModel = cloneTDModel(model);
        }
        opts.logMessage?.(
          `  [${model.variant}] Anchor-gate @ ${g + 1}/${opts.games}: ${checkStats.challengerWins}W-${checkStats.opponentWins}L-${checkStats.draws}D (${(checkStats.winRate * 100).toFixed(1)}%) | best=${(bestValRate * 100).toFixed(1)}% @ ${bestAtGame}`
        );
      } else if (!bestModel) {
        bestAtGame = g + 1;
        bestModel = cloneTDModel(model);
        opts.logMessage?.(`  [${model.variant}] Champion initialized @ ${g + 1}/${opts.games}`);
      } else {
        const champ = hydrateTDModel(serializeTDModel(bestModel));
        const checkStats = evaluateTDVsTDArena(snap, champ, bestEvalGames, bestEvalSeed);
        const prevChampAt = bestAtGame;
        const promoted = checkStats.winRate >= 0.5;
        if (promoted) {
          bestAtGame = g + 1;
          bestModel = cloneTDModel(model);
        }
        opts.logMessage?.(
          `  [${model.variant}] Champion-gate @ ${g + 1}/${opts.games} vs ckpt@${prevChampAt}: ${checkStats.challengerWins}W-${checkStats.opponentWins}L-${checkStats.draws}D (${(checkStats.winRate * 100).toFixed(1)}%) -> ${promoted ? 'NEW CHAMPION!' : `keeping champion@${bestAtGame}`}`
        );
      }
      while (nextBestEval <= g + 1) nextBestEval += bestEvalEvery;
    }

    if (opts.logProgress && ((g + 1) % reportEvery === 0 || g + 1 === opts.games)) {
      opts.logProgress(g + 1, opts.games, lossCount > 0 ? lossAccum / lossCount : 0, {
        windowGames: winGames,
        windowLoss: winLossCnt > 0 ? winLossSum / winLossCnt : 0,
        avgTurns: winGames > 0 ? winTurns / winGames : 0,
        p1Wins,
        p2Wins,
        p3Wins,
        draws,
        vsHeurGames,
        vsHeurWins,
        vsHeurLosses,
        vsHeurDraws,
        vsCkptGames,
        vsCkptWins,
        vsCkptLosses,
        vsCkptDraws,
        filteredNoOps: winNoOps,
      });
      winGames = 0;
      winTurns = 0;
      winLossSum = 0;
      winLossCnt = 0;
      p1Wins = 0;
      p2Wins = 0;
      p3Wins = 0;
      draws = 0;
      vsHeurGames = 0;
      vsHeurWins = 0;
      vsHeurLosses = 0;
      vsHeurDraws = 0;
      vsCkptGames = 0;
      vsCkptWins = 0;
      vsCkptLosses = 0;
      vsCkptDraws = 0;
      winNoOps = 0;
    }
  }

  let finalModel: TDFunnelModel | undefined;
  if (bestModel) {
    if (bestAtGame > 0 && bestAtGame < opts.games) {
      finalModel = cloneTDModel(model);
      finalModel.trainedAt = new Date().toISOString();
    }
    model.w1.set(bestModel.w1);
    model.b1.set(bestModel.b1);
    model.w2.set(bestModel.w2);
    model.b2.set(bestModel.b2);
    model.w3.set(bestModel.w3);
    model.b3.set(bestModel.b3);
    model.trainedGames = bestModel.trainedGames;
    opts.logMessage?.(
      opts.bestAnchorModel
        ? `  [${model.variant}] Selected best checkpoint from game ${bestAtGame}/${opts.games} (${(bestValRate * 100).toFixed(1)}% vs anchor)`
        : `  [${model.variant}] Selected champion checkpoint from game ${bestAtGame}/${opts.games}`
    );
  }

  model.trainedAt = new Date().toISOString();
  return {
    avgLoss: lossCount > 0 ? lossAccum / lossCount : 0,
    ...(finalModel ? { finalModel } : {}),
    ...(bestModel ? { bestAtGame } : {}),
  };
}

export interface ArenaStats {
  games: number;
  tdWins: number;
  heuristicWins: number;
  draws: number;
  tdWinRate: number;
  ci95: number;
  avgTurns: number;
}

export interface TDMatchupStats {
  games: number;
  challengerWins: number;
  opponentWins: number;
  draws: number;
  winRate: number;
  ci95: number;
  avgTurns: number;
}

/**
 * Returns deterministic, parity-50% symmetric challenger seats and mirror seed for TD-vs-TD gating.
 * - `1v1` & `2v2`: 2-game paired seat swap
 * - `1v1v1`: 6-game full seat-subset mirror block (3x 1-vs-2 + 3x 2-vs-1 -> exact 50.0% parity)
 */
export function getSymmetricChallengerSeats(
  variant: GameVariant,
  gameIndex: number,
  seedBase: number
): { seed: number; challengerIds: Set<string> } {
  if (variant === '1v1v1') {
    const block = Math.floor(gameIndex / 6);
    const slot = ((gameIndex % 6) + 6) % 6;
    const seed = seedBase + block * 101;
    const sets: readonly string[][] = [
      ['p1'],
      ['p2'],
      ['p3'],
      ['p2', 'p3'],
      ['p1', 'p3'],
      ['p1', 'p2'],
    ];
    return { seed, challengerIds: new Set(sets[slot]) };
  }

  const pairSeed = seedBase + Math.floor(gameIndex / 2) * 101;
  const swap = gameIndex % 2 === 1;
  if (variant === '2v2') {
    return {
      seed: pairSeed,
      challengerIds: swap ? new Set(['p2', 'p4']) : new Set(['p1', 'p3']),
    };
  }
  return {
    seed: pairSeed,
    challengerIds: new Set([swap ? 'p2' : 'p1']),
  };
}

/**
 * Benchmarks a challenger TD model head-to-head against another TD model using full `td_full` search
 * and symmetric mirror seeds across all variants (50.0% exact parity).
 */
export function evaluateTDVsTDArena(
  challenger: TDFunnelModel,
  opponent: TDFunnelModel,
  numGames = 60,
  seed = 777000,
  maxActions = 450
): TDMatchupStats {
  const maxH1 = Math.max(challenger.hidden1Size, opponent.hidden1Size);
  const maxH2 = Math.max(challenger.hidden2Size, opponent.hidden2Size, TD_HIDDEN_2);
  const ws = createForwardWorkspace(challenger.outputSize, challenger.inputSize, maxH1, maxH2);
  const featBuf = new Float32Array(getTDInputSize(challenger.variant));

  let challengerWins = 0;
  let opponentWins = 0;
  let draws = 0;
  let totalTurns = 0;

  for (let g = 0; g < numGames; g++) {
    const { seed: gameSeed, challengerIds } = getSymmetricChallengerSeats(
      challenger.variant,
      g,
      seed
    );
    const ep = playFastTrainingEpisode(
      challenger.variant,
      gameSeed,
      (state, actorId) => {
        const pv = projectPlayerView(state, actorId);
        const activeModel = challengerIds.has(actorId) ? challenger : opponent;
        return chooseTDActionWithModel(pv, activeModel, undefined, {
          drawSamples: 6,
          dogmaSamples: 3,
          enableOpponentReply: true,
          action2BeamWidth: 4,
          oppReplySamples: 2,
          enableOppTwoAction: true,
          preserveImmediateWin: true,
          featureBuf: featBuf,
          workspace: ws,
        });
      },
      false,
      maxActions
    );

    totalTurns += ep.turns;
    if (ep.winnerIds.length === 0) {
      draws += 1;
    } else if (ep.winnerIds.some((id) => challengerIds.has(id))) {
      challengerWins += 1;
    } else {
      opponentWins += 1;
    }
  }

  const p = numGames > 0 ? (challengerWins + 0.5 * draws) / numGames : 0.5;
  const ci95 = numGames > 0 ? 1.96 * Math.sqrt((p * (1 - p)) / numGames) : 0;

  return {
    games: numGames,
    challengerWins,
    opponentWins,
    draws,
    winRate: p,
    ci95,
    avgTurns: numGames > 0 ? totalTurns / numGames : 0,
  };
}

/**
 * Benchmarks TD model vs Heuristic AI using paired mirror seeds for low-variance comparison.
 */
export function evaluateTDVsHeuristicArena(
  model: TDFunnelModel,
  numGames = 40,
  seed = 555000
): ArenaStats {
  const ws = createTrainWorkspace(model);
  const featBuf = new Float32Array(getTDInputSize(model.variant));

  let tdWins = 0;
  let heuristicWins = 0;
  let draws = 0;
  let totalTurns = 0;

  for (let g = 0; g < numGames; g++) {
    const pairSeed = seed + Math.floor(g / 2) * 101;
    const swap = g % 2 === 1;

    const tdIds = new Set<string>();
    if (model.variant === '1v1') {
      tdIds.add(swap ? 'p2' : 'p1');
    } else if (model.variant === '1v1v1') {
      tdIds.add(swap ? 'p2' : 'p1');
    } else {
      if (swap) {
        tdIds.add('p2');
        tdIds.add('p4');
      } else {
        tdIds.add('p1');
        tdIds.add('p3');
      }
    }

    const ep = playFastTrainingEpisode(
      model.variant,
      pairSeed,
      (state, actorId) => {
        const pv = projectPlayerView(state, actorId);
        if (tdIds.has(actorId)) {
          return chooseTDActionWithModel(pv, model, undefined, {
            drawSamples: 6,
            dogmaSamples: 3,
            enableOpponentReply: true,
            action2BeamWidth: 4,
            oppReplySamples: 2,
            enableOppTwoAction: true,
            preserveImmediateWin: true,
            featureBuf: featBuf,
            workspace: ws,
          });
        }
        return chooseAIAction(pv);
      },
      false
    );

    totalTurns += ep.turns;
    if (ep.winnerIds.length === 0) {
      draws += 1;
    } else if (ep.winnerIds.some((id) => tdIds.has(id))) {
      tdWins += 1;
    } else {
      heuristicWins += 1;
    }
  }

  const p = numGames > 0 ? (tdWins + 0.5 * draws) / numGames : 0.5;
  const ci95 = numGames > 0 ? 1.96 * Math.sqrt((p * (1 - p)) / numGames) : 0;
  model.benchmarkWinRate = Math.round(p * 1000) / 1000;

  return {
    games: numGames,
    tdWins,
    heuristicWins,
    draws,
    tdWinRate: p,
    ci95,
    avgTurns: numGames > 0 ? totalTurns / numGames : 0,
  };
}

export function trainVariantModel(args: {
  variant: GameVariant;
  activation?: TDActivation;
  warmstartGames: number;
  tdGames: number;
  lambda: number;
  gamma?: number;
  warmstartAlpha: number;
  alpha: number;
  batchSize?: number;
  distillWeight?: number;
  replayCapacity?: number;
  emaTau?: number;
  checkpointEvery?: number;
  bestEvalEvery?: number;
  bestEvalStart?: number;
  bestEvalGames?: number;
  bestAnchorModel?: TDFunnelModel;
  evalGames: number;
  logEvery?: number;
  seed: number;
  existingModel?: TDFunnelModel;
  onLog?: (msg: string) => void;
}): { model: TDFunnelModel; arena?: ArenaStats; finalModel?: TDFunnelModel; bestAtGame?: number } {
  const model =
    args.existingModel ??
    createRandomFunnelModel(args.variant, args.activation ?? 'tanh', args.seed);
  const batchSize = args.batchSize ?? TD_DEFAULT_BATCH_SIZE;
  const distillWeight = args.distillWeight ?? TD_DEFAULT_DISTILL_WEIGHT;
  const gamma = args.gamma ?? TD_DEFAULT_GAMMA;

  if (args.warmstartGames > 0) {
    args.onLog?.(
      `[${args.variant}] Warm-starting on ${args.warmstartGames} full Heuristic games (batchSize=${batchSize}, distill=${distillWeight.toFixed(2)}, gamma=${gamma})...`
    );
    runWarmstartPretraining(model, {
      games: args.warmstartGames,
      learningRate: args.warmstartAlpha,
      batchSize,
      distillWeight,
      gamma,
      seed: args.seed,
      logEvery: args.logEvery,
      logProgress: (done, total, avgLoss, stats) => {
        const extra = stats
          ? ` | avgTurns=${stats.avgTurns.toFixed(1)} | P1=${stats.p1Wins} P2=${stats.p2Wins}${args.variant === '1v1v1' ? ` P3=${stats.p3Wins}` : ''} D=${stats.draws} | noOps=${stats.filteredNoOps ?? 0}`
          : '';
        args.onLog?.(`  [${args.variant}] warmstart ${done}/${total} | loss=${avgLoss.toFixed(4)}${extra}`);
      },
    });
  }

  let tdResult: { avgLoss: number; finalModel?: TDFunnelModel; bestAtGame?: number } | undefined;
  if (args.tdGames > 0) {
    args.onLog?.(
      `[${args.variant}] Running ${args.tdGames} TD(lambda=${args.lambda}, gamma=${gamma}) self-play games (batchSize=${batchSize})...`
    );
    tdResult = runTDLambdaSelfPlay(model, {
      games: args.tdGames,
      lambda: args.lambda,
      gamma,
      learningRate: args.alpha,
      batchSize,
      replayCapacity: args.replayCapacity,
      emaTau: args.emaTau,
      checkpointEvery: args.checkpointEvery,
      bestEvalEvery: args.bestEvalEvery,
      bestEvalStart: args.bestEvalStart,
      bestEvalGames: args.bestEvalGames,
      bestAnchorModel: args.bestAnchorModel,
      seed: args.seed + 500000,
      logEvery: args.logEvery,
      logMessage: args.onLog,
      logProgress: (done, total, avgLoss, stats) => {
        let extra = '';
        if (stats) {
          extra = ` | avgTurns=${stats.avgTurns.toFixed(1)}`;
          if (stats.vsHeurGames > 0) {
            const pct = (((stats.vsHeurWins + 0.5 * stats.vsHeurDraws) / stats.vsHeurGames) * 100).toFixed(1);
            extra += ` | vsHeur ${stats.vsHeurWins}W-${stats.vsHeurLosses}L-${stats.vsHeurDraws}D (${pct}%)`;
          }
          if ((stats.vsCkptGames ?? 0) > 0) {
            const pct = ((((stats.vsCkptWins ?? 0) + 0.5 * (stats.vsCkptDraws ?? 0)) / stats.vsCkptGames!) * 100).toFixed(1);
            extra += ` | vsCkpt ${stats.vsCkptWins}W-${stats.vsCkptLosses}L-${stats.vsCkptDraws}D (${pct}%)`;
          }
          if ((stats.filteredNoOps ?? 0) > 0) {
            extra += ` | noOps=${stats.filteredNoOps}`;
          }
        }
        args.onLog?.(`  [${args.variant}] td-selfplay ${done}/${total} | loss=${avgLoss.toFixed(4)}${extra}`);
      },
    });
  }

  let arena: ArenaStats | undefined;
  if (args.evalGames > 0) {
    args.onLog?.(`[${args.variant}] Benchmarking ${args.evalGames} paired games vs Heuristic AI (post-serialization)...`);
    const serializedEvalModel = hydrateTDModel(serializeTDModel(model));
    arena = evaluateTDVsHeuristicArena(serializedEvalModel, args.evalGames, args.seed + 900000);
    model.benchmarkWinRate = serializedEvalModel.benchmarkWinRate;
    args.onLog?.(
      `[${args.variant}] Arena: TD ${arena.tdWins}W - ${arena.heuristicWins}L - ${arena.draws}D (${(arena.tdWinRate * 100).toFixed(1)}% ± ${(arena.ci95 * 100).toFixed(1)}%, avg ${arena.avgTurns.toFixed(1)} turns)`
    );
  }

  return {
    model,
    arena,
    ...(tdResult?.finalModel ? { finalModel: tdResult.finalModel } : {}),
    ...(tdResult?.bestAtGame !== undefined ? { bestAtGame: tdResult.bestAtGame } : {}),
  };
}

export function buildModelBundleFromMap(models: Partial<Record<GameVariant, TDFunnelModel>>): TDModelBundle {
  const variants: TDModelBundle['variants'] = {};
  for (const key of ['1v1', '1v1v1', '2v2'] as const) {
    const m = models[key];
    if (m) variants[key] = serializeTDModel(m);
  }
  return {
    schemaVersion: 1,
    featureVersion: TD_FEATURE_VERSION,
    variants,
  };
}
