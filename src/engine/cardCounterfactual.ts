import { BASE_CARD_DATABASE, CARD_DEF_BY_ID } from '../data/cards/catalog';
import { AGE_NAMES, ALL_AGES, ALL_COLORS } from './constants';
import { applyAction, createGame, getPlayerCountForVariant } from './engine';
import { cloneGameState, findNextAvailableDeckAge } from './keywords';
import { projectPlayerView } from './playerView';
import { getHighestTopCardAge, getTopCard } from './splay';
import { getTDInputSize } from './tdFeatures';
import {
  createForwardWorkspace,
  type TDFunnelModel,
  type TDForwardWorkspace,
} from './tdNetwork';
import {
  chooseActionWithOptionalModel,
  normalizeAIBackend,
  type CanonicalAIBackend,
} from './tdProfiles';
import type {
  Age,
  CardDefinition,
  CardInstance,
  GameState,
  GameVariant,
  PlayerBoard,
} from './types';

export type Age1SourceMode = 'setup' | 'draw' | 'both';

export interface CounterfactualSnapshot {
  snapshotId: number;
  age: Age;
  source: 'setup' | 'draw';
  focalPlayerId: string;
  focalTeamId: string;
  turnNumber: number;
  harvestSeed: number;
  eligibleDefIds: string[];
  state: GameState;
}

export interface PairedSwapTask {
  pairId: number;
  age: Age;
  snapshotId: number;
  cardADefId: string;
  cardBDefId: string;
  pairSeed: number;
}

export interface PairedSwapOutcome {
  pairId: number;
  age: Age;
  source: 'setup' | 'draw';
  cardADefId: string;
  cardBDefId: string;
  scoreA: number;
  scoreB: number;
  delta: number;
  meldedA: boolean;
  meldedB: boolean;
  dogmaUsesA: number;
  dogmaUsesB: number;
  turnsA: number;
  turnsB: number;
}

export interface CardHeadToHeadEntry {
  oppDefId: string;
  oppName: string;
  wins: number;
  losses: number;
  ties: number;
  netFlips: number;
  deltaSum: number;
  pairs: number;
}

export interface CardCounterfactualStats {
  def: CardDefinition;
  ageRank: number;
  overallRank: number;
  pairs: number;
  decisiveWins: number;
  decisiveLosses: number;
  ties: number;
  causalDeltaWR: number;
  se: number;
  ci95: number;
  zScore: number;
  btElo: number;
  rawBranchWR: number;
  meldRate: number;
  avgDogmaUses: number;
  topBeat: CardHeadToHeadEntry[];
  topLostTo: CardHeadToHeadEntry[];
  headToHead: CardHeadToHeadEntry[];
}

export interface AgeSummaryStats {
  age: Age;
  ageName: string;
  cardCount: number;
  snapshotCount: number;
  setupSnapshotCount: number;
  drawSnapshotCount: number;
  totalPairs: number;
  decisiveRate: number;
  meanTurnNumber: number;
  cards: CardCounterfactualStats[];
}

export interface CardRankingReportData {
  generatedAt: string;
  variant: GameVariant;
  aiBackend: CanonicalAIBackend;
  harvestAIBackend: CanonicalAIBackend;
  temperature?: number;
  harvestTemperature?: number;
  age1Source: Age1SourceMode;
  ages: Age[];
  pairsPerCardTarget: number;
  snapshotsPerAgeTarget: number;
  baseSeed: number;
  harvestGamesPlayed: number;
  totalPairs: number;
  totalRollouts: number;
  elapsedMs: number;
  warnings: string[];
  ageSummaries: AgeSummaryStats[];
  allCards: CardCounterfactualStats[];
}

export interface HarvestMatchOptions {
  variant: GameVariant;
  aiBackend: CanonicalAIBackend;
  seed: number;
  targetAges: readonly Age[];
  maxCapturesPerMatchByAge: Partial<Record<Age, number>>;
  maxTurns?: number;
  temperature?: number;
  modelOverride?: TDFunnelModel;
  featureBuf?: Float32Array;
  workspace?: TDForwardWorkspace;
}

export interface RolloutOptions {
  aiBackend: CanonicalAIBackend;
  maxTurns?: number;
  temperature?: number;
  modelOverride?: TDFunnelModel;
  featureBuf?: Float32Array;
  workspace?: TDForwardWorkspace;
}

export function buildTemperatureOverrides(temperature?: number): {
  temperature?: number;
  achieveTemperature?: number;
  promptTemperature?: number;
  epsilon?: number;
} {
  if (temperature === undefined) return {};
  if (temperature === 0) {
    return {
      temperature: 0,
      achieveTemperature: 0,
      promptTemperature: 0,
      epsilon: 0,
    };
  }
  return { temperature };
}

export function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function buildSeatPlayerNames(variant: GameVariant): string[] {
  const count = getPlayerCountForVariant(variant);
  return Array.from({ length: count }, (_, idx) => `Seat ${idx + 1}`);
}

/**
 * Creates a deterministic Age-1 opening setup snapshot where the focal player's
 * first hand card and the remaining Age-1 deck form an untouched hidden pool.
 */
export function createSetupSnapshot(opts: {
  snapshotId: number;
  variant: GameVariant;
  aiBackend: CanonicalAIBackend;
  seed: number;
}): CounterfactualSnapshot {
  const seatCount = getPlayerCountForVariant(opts.variant);
  const normalizedBackend = normalizeAIBackend(opts.aiBackend);
  const state = createGame({
    variant: opts.variant,
    controlMode: 'vs_ai',
    playerNames: buildSeatPlayerNames(opts.variant),
    playerIsAI: Array.from({ length: seatCount }, () => true),
    playerAIBackends: Array.from({ length: seatCount }, () => normalizedBackend),
    seed: opts.seed,
    fastSimulation: true,
  });

  const focalSeatIdx = ((opts.snapshotId % seatCount) + seatCount) % seatCount;
  const focalPlayer = state.players[focalSeatIdx];
  if (!focalPlayer || focalPlayer.hand.length === 0) {
    throw new Error(`Setup snapshot ${opts.snapshotId} missing focal hand cards.`);
  }

  const eligibleDefIds = [
    focalPlayer.hand[0].defId,
    ...state.decks[1].map((c) => c.defId),
  ];

  return {
    snapshotId: opts.snapshotId,
    age: 1,
    source: 'setup',
    focalPlayerId: focalPlayer.id,
    focalTeamId: focalPlayer.teamId,
    turnNumber: 0,
    harvestSeed: opts.seed,
    eligibleDefIds,
    state,
  };
}

function pruneUntouchedDecks(
  state: GameState,
  untouchedIdsByAge: Map<Age, Set<string>>
): void {
  for (const [age, untouched] of untouchedIdsByAge.entries()) {
    if (untouched.size === 0) continue;
    const deckIds = new Set(state.decks[age].map((c) => c.instanceId));
    for (const id of Array.from(untouched)) {
      if (!deckIds.has(id)) {
        untouched.delete(id);
      }
    }
  }
}

/**
 * Plays a single self-play match and captures pre-draw snapshots for target ages
 * right before a player draws from an untouched top-of-deck slot.
 */
export function harvestDrawSnapshotsFromMatch(
  opts: HarvestMatchOptions
): CounterfactualSnapshot[] {
  const seatCount = getPlayerCountForVariant(opts.variant);
  const normalizedBackend = normalizeAIBackend(opts.aiBackend);
  const maxTurns = opts.maxTurns ?? 450;
  const inputSize = getTDInputSize(opts.variant);
  const featBuf = opts.featureBuf ?? new Float32Array(inputSize);
  const ws =
    opts.workspace ??
    createForwardWorkspace(opts.variant === '1v1v1' ? 3 : 2, inputSize);

  let state = createGame({
    variant: opts.variant,
    controlMode: 'vs_ai',
    playerNames: buildSeatPlayerNames(opts.variant),
    playerIsAI: Array.from({ length: seatCount }, () => true),
    playerAIBackends: Array.from({ length: seatCount }, () => normalizedBackend),
    seed: opts.seed,
    fastSimulation: true,
  });

  const targetAgesSet = new Set<Age>(opts.targetAges);
  const untouchedIdsByAge = new Map<Age, Set<string>>();
  for (const age of targetAgesSet) {
    untouchedIdsByAge.set(
      age,
      new Set(state.decks[age].map((c) => c.instanceId))
    );
  }

  const capturedCountByAge = new Map<Age, number>();
  const snapshots: CounterfactualSnapshot[] = [];
  const rng = makeSeededRng((opts.seed >>> 0) + 7919);

  let steps = 0;
  while (state.phase !== 'gameover' && state.turnNumber <= maxTurns && steps < 4000) {
    steps += 1;
    const actorId =
      state.pendingPrompts[0]?.playerId ??
      state.players[state.currentPlayerIndex]?.id;
    const actor = state.players.find((p) => p.id === actorId);
    if (!actor) break;

    const view = projectPlayerView(state, actor.id);
    const action = chooseActionWithOptionalModel(
      view,
      actor.aiBackend,
      opts.modelOverride,
      undefined,
      {
        rng,
        featureBuf: featBuf,
        workspace: ws,
        ...buildTemperatureOverrides(opts.temperature),
      }
    );

    if (
      state.phase === 'playing' &&
      state.pendingPrompts.length === 0 &&
      action.type === 'draw'
    ) {
      const currentActor = state.players[state.currentPlayerIndex];
      const highestAge = getHighestTopCardAge(currentActor.board);
      const targetAge = findNextAvailableDeckAge(state, highestAge);
      if (targetAge !== null && targetAgesSet.has(targetAge)) {
        const cap = opts.maxCapturesPerMatchByAge[targetAge] ?? 2;
        const alreadyCaptured = capturedCountByAge.get(targetAge) ?? 0;
        if (alreadyCaptured < cap) {
          const untouched = untouchedIdsByAge.get(targetAge)!;
          const deck = state.decks[targetAge];
          if (deck.length >= 2 && untouched.has(deck[0].instanceId)) {
            const eligible = deck.filter((c) => untouched.has(c.instanceId));
            if (eligible.length >= 2) {
              snapshots.push({
                snapshotId: -1,
                age: targetAge,
                source: 'draw',
                focalPlayerId: currentActor.id,
                focalTeamId: currentActor.teamId,
                turnNumber: state.turnNumber,
                harvestSeed: opts.seed,
                eligibleDefIds: eligible.map((c) => c.defId),
                state: cloneGameState(state),
              });
              capturedCountByAge.set(targetAge, alreadyCaptured + 1);
            }
          }
        }
      }
    }

    state = applyAction(state, action, { mutateInPlace: true });
    pruneUntouchedDecks(state, untouchedIdsByAge);
  }

  return snapshots;
}

function applySymmetricSwapOnPool(
  poolA: CardInstance[],
  poolB: CardInstance[],
  cardADefId: string,
  cardBDefId: string
): { targetInstanceIdA: string; targetInstanceIdB: string } {
  const idxA = poolA.findIndex((c) => c.defId === cardADefId);
  const idxB = poolA.findIndex((c) => c.defId === cardBDefId);
  if (idxA === -1 || idxB === -1) {
    throw new Error(
      `Swap cards (${cardADefId}, ${cardBDefId}) not found in snapshot swap pool.`
    );
  }
  if (poolB[idxA]?.defId !== cardADefId || poolB[idxB]?.defId !== cardBDefId) {
    throw new Error('Clone mismatch in paired swap pool.');
  }

  if (idxA === 0) {
    // State A already has A at slot 0; State B swaps slot 0 and slot idxB
    const tmp = poolB[0];
    poolB[0] = poolB[idxB];
    poolB[idxB] = tmp;
  } else if (idxB === 0) {
    // State A swaps slot 0 and slot idxA; State B already has B at slot 0
    const tmp = poolA[0];
    poolA[0] = poolA[idxA];
    poolA[idxA] = tmp;
  } else {
    const slotKeep = Math.min(idxA, idxB);
    const slotMoveOld0 = Math.max(idxA, idxB);

    const old0A = poolA[0];
    const cardAA = poolA[idxA];
    const cardBA = poolA[idxB];
    poolA[0] = cardAA;
    poolA[slotKeep] = cardBA;
    poolA[slotMoveOld0] = old0A;

    const old0B = poolB[0];
    const cardAB = poolB[idxA];
    const cardBB = poolB[idxB];
    poolB[0] = cardBB;
    poolB[slotKeep] = cardAB;
    poolB[slotMoveOld0] = old0B;
  }

  return {
    targetInstanceIdA: poolA[0].instanceId,
    targetInstanceIdB: poolB[0].instanceId,
  };
}

/**
 * Clones a snapshot into two counterfactual branches where Card A and Card B
 * are placed in slot 0 of the focal draw/setup pool with exact card conservation
 * and identical non-target card positions across both branches.
 */
export function buildPairedSwapStates(
  snapshot: CounterfactualSnapshot,
  cardADefId: string,
  cardBDefId: string
): {
  stateA: GameState;
  stateB: GameState;
  targetInstanceIdA: string;
  targetInstanceIdB: string;
} {
  if (cardADefId === cardBDefId) {
    throw new Error(`Cannot perform paired swap with identical card ${cardADefId}.`);
  }

  const stateA = cloneGameState(snapshot.state);
  const stateB = cloneGameState(snapshot.state);

  if (snapshot.source === 'draw') {
    const deckA = stateA.decks[snapshot.age];
    const deckB = stateB.decks[snapshot.age];
    const { targetInstanceIdA, targetInstanceIdB } = applySymmetricSwapOnPool(
      deckA,
      deckB,
      cardADefId,
      cardBDefId
    );
    return { stateA, stateB, targetInstanceIdA, targetInstanceIdB };
  }

  const focalA = stateA.players.find((p) => p.id === snapshot.focalPlayerId);
  const focalB = stateB.players.find((p) => p.id === snapshot.focalPlayerId);
  if (!focalA || !focalB || focalA.hand.length === 0 || focalB.hand.length === 0) {
    throw new Error(`Focal player ${snapshot.focalPlayerId} missing hand card for setup swap.`);
  }

  const poolA = [focalA.hand[0], ...stateA.decks[1]];
  const poolB = [focalB.hand[0], ...stateB.decks[1]];
  const { targetInstanceIdA, targetInstanceIdB } = applySymmetricSwapOnPool(
    poolA,
    poolB,
    cardADefId,
    cardBDefId
  );

  focalA.hand[0] = poolA[0];
  stateA.decks[1] = poolA.slice(1);
  focalB.hand[0] = poolB[0];
  stateB.decks[1] = poolB.slice(1);

  for (const prompt of stateA.pendingPrompts) {
    if (prompt.kind === 'setup_meld' && prompt.playerId === snapshot.focalPlayerId) {
      prompt.options = [...focalA.hand];
    }
  }
  for (const prompt of stateB.pendingPrompts) {
    if (prompt.kind === 'setup_meld' && prompt.playerId === snapshot.focalPlayerId) {
      prompt.options = [...focalB.hand];
    }
  }

  return { stateA, stateB, targetInstanceIdA, targetInstanceIdB };
}

function isCardOnBoard(board: PlayerBoard, instanceId: string): boolean {
  for (const color of ALL_COLORS) {
    if (board[color].cards.some((c) => c.instanceId === instanceId)) {
      return true;
    }
  }
  return false;
}

function computeFocalBranchScore(
  state: GameState,
  focalPlayerId: string,
  focalTeamId: string
): number {
  const tieScore = state.variant === '1v1v1' ? 1 / 3 : 0.5;
  const victory = state.victory;
  if (!victory) return tieScore;
  if (victory.winnerPlayerIds.length === 0) return tieScore;
  if (victory.winnerPlayerIds.includes(focalPlayerId)) return 1.0;
  if (state.variant === '2v2' && victory.winnerTeamId === focalTeamId) return 1.0;
  return 0.0;
}

function rolloutSingleBranch(
  initialState: GameState,
  focalPlayerId: string,
  focalTeamId: string,
  targetInstanceId: string,
  isDrawSource: boolean,
  opts: RolloutOptions,
  pairSeed: number,
  featBuf: Float32Array,
  ws: TDForwardWorkspace
): { score: number; melded: boolean; dogmaUses: number; turns: number } {
  const normalizedBackend = normalizeAIBackend(opts.aiBackend);
  let state = initialState;
  for (const p of state.players) {
    p.aiBackend = normalizedBackend;
  }

  if (isDrawSource) {
    state = applyAction(
      state,
      { type: 'draw', playerId: focalPlayerId },
      { mutateInPlace: true }
    );
  }

  const maxTurns = opts.maxTurns ?? 450;
  const rng = makeSeededRng(pairSeed);
  let melded = false;
  let dogmaUses = 0;
  let steps = 0;

  while (state.phase !== 'gameover' && state.turnNumber <= maxTurns && steps < 4000) {
    steps += 1;
    const actorId =
      state.pendingPrompts[0]?.playerId ??
      state.players[state.currentPlayerIndex]?.id;
    const actor = state.players.find((p) => p.id === actorId);
    if (!actor) break;

    const view = projectPlayerView(state, actor.id);
    const action = chooseActionWithOptionalModel(
      view,
      actor.aiBackend,
      opts.modelOverride,
      undefined,
      {
        rng,
        featureBuf: featBuf,
        workspace: ws,
        ...buildTemperatureOverrides(opts.temperature),
      }
    );

    if (action.playerId === focalPlayerId) {
      if (
        (action.type === 'meld' || action.type === 'setup_meld') &&
        action.cardInstanceId === targetInstanceId
      ) {
        melded = true;
      } else if (action.type === 'dogma') {
        const focal = state.players.find((p) => p.id === focalPlayerId);
        if (focal && getTopCard(focal.board[action.color])?.instanceId === targetInstanceId) {
          dogmaUses += 1;
        }
      }
    }

    state = applyAction(state, action, { mutateInPlace: true });

    if (!melded) {
      const focal = state.players.find((p) => p.id === focalPlayerId);
      if (focal && isCardOnBoard(focal.board, targetInstanceId)) {
        melded = true;
      }
    }
  }

  return {
    score: computeFocalBranchScore(state, focalPlayerId, focalTeamId),
    melded,
    dogmaUses,
    turns: state.turnNumber,
  };
}

/**
 * Executes a paired-seed counterfactual rollout on a single snapshot, playing
 * Branch A (Card A) and Branch B (Card B) with the exact same RNG stream.
 */
export function runPairedCounterfactualRollout(
  snapshot: CounterfactualSnapshot,
  task: PairedSwapTask,
  opts: RolloutOptions
): PairedSwapOutcome {
  const inputSize = getTDInputSize(snapshot.state.variant);
  const featBuf = opts.featureBuf ?? new Float32Array(inputSize);
  const ws =
    opts.workspace ??
    createForwardWorkspace(snapshot.state.variant === '1v1v1' ? 3 : 2, inputSize);

  const { stateA, stateB, targetInstanceIdA, targetInstanceIdB } =
    buildPairedSwapStates(snapshot, task.cardADefId, task.cardBDefId);

  const isDrawSource = snapshot.source === 'draw';
  const branchA = rolloutSingleBranch(
    stateA,
    snapshot.focalPlayerId,
    snapshot.focalTeamId,
    targetInstanceIdA,
    isDrawSource,
    opts,
    task.pairSeed,
    featBuf,
    ws
  );
  const branchB = rolloutSingleBranch(
    stateB,
    snapshot.focalPlayerId,
    snapshot.focalTeamId,
    targetInstanceIdB,
    isDrawSource,
    opts,
    task.pairSeed,
    featBuf,
    ws
  );

  return {
    pairId: task.pairId,
    age: snapshot.age,
    source: snapshot.source,
    cardADefId: task.cardADefId,
    cardBDefId: task.cardBDefId,
    scoreA: branchA.score,
    scoreB: branchB.score,
    delta: branchA.score - branchB.score,
    meldedA: branchA.melded,
    meldedB: branchB.melded,
    dogmaUsesA: branchA.dogmaUses,
    dogmaUsesB: branchB.dogmaUses,
    turnsA: branchA.turns,
    turnsB: branchB.turns,
  };
}

function shuffleIndices(length: number, rng: () => number): number[] {
  const arr = Array.from({ length }, (_, i) => i);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * Schedules balanced within-Age counterfactual pairs across snapshots so every
 * card and card-pair receives uniform coverage without self-pairing.
 * When `existingTasks` is supplied, pre-seeds usage counts and returns only the
 * additional pairs needed to reach `pairsPerCard`.
 */
export function scheduleBalancedPairsForAge(opts: {
  age: Age;
  snapshots: CounterfactualSnapshot[];
  pairsPerCard: number;
  seed: number;
  startingPairId?: number;
  existingTasks?: ReadonlyArray<PairedSwapTask>;
}): PairedSwapTask[] {
  const { age, snapshots, pairsPerCard, seed } = opts;
  if (snapshots.length === 0) return [];

  const ageCards = BASE_CARD_DATABASE.filter((c) => c.age === age);
  const existingTasks = opts.existingTasks ?? [];
  const existingAgeTasks = existingTasks.filter((t) => t.age === age);
  const targetTotalPairs = Math.ceil((ageCards.length * pairsPerCard) / 2);
  const additionalPairs = Math.max(0, targetTotalPairs - existingAgeTasks.length);
  if (additionalPairs === 0) return [];

  const rng = makeSeededRng(seed);

  const cardUseCount = new Map<string, number>();
  for (const c of ageCards) {
    cardUseCount.set(c.id, 0);
  }
  const pairUseCount = new Map<string, number>();

  for (const t of existingAgeTasks) {
    cardUseCount.set(t.cardADefId, (cardUseCount.get(t.cardADefId) ?? 0) + 1);
    cardUseCount.set(t.cardBDefId, (cardUseCount.get(t.cardBDefId) ?? 0) + 1);
    const pairKey =
      t.cardADefId < t.cardBDefId
        ? `${t.cardADefId}|${t.cardBDefId}`
        : `${t.cardBDefId}|${t.cardADefId}`;
    pairUseCount.set(pairKey, (pairUseCount.get(pairKey) ?? 0) + 1);
  }

  let maxExistingPairId = -1;
  for (const t of existingTasks) {
    if (t.pairId > maxExistingPairId) {
      maxExistingPairId = t.pairId;
    }
  }

  let snapOrder = shuffleIndices(snapshots.length, rng);
  let snapCursor = 0;
  let nextPairId = opts.startingPairId ?? maxExistingPairId + 1;
  const tasks: PairedSwapTask[] = [];

  for (let p = 0; p < additionalPairs; p++) {
    if (snapCursor >= snapOrder.length) {
      snapOrder = shuffleIndices(snapshots.length, rng);
      snapCursor = 0;
    }
    const snap = snapshots[snapOrder[snapCursor++]];
    const eligible = Array.from(new Set(snap.eligibleDefIds)).sort();
    if (eligible.length < 2) {
      continue;
    }

    let bestA = eligible[0];
    let bestB = eligible[1];
    let bestScore: [number, number, number, number] = [
      Infinity,
      Infinity,
      Infinity,
      Infinity,
    ];

    for (let i = 0; i < eligible.length; i++) {
      const a = eligible[i];
      const countA = cardUseCount.get(a) ?? 0;
      for (let j = i + 1; j < eligible.length; j++) {
        const b = eligible[j];
        const countB = cardUseCount.get(b) ?? 0;
        const pairKey = a < b ? `${a}|${b}` : `${b}|${a}`;
        const pCount = pairUseCount.get(pairKey) ?? 0;
        const sumCount = countA + countB;
        const maxCount = Math.max(countA, countB);
        const tieBreak = rng();

        if (
          sumCount < bestScore[0] ||
          (sumCount === bestScore[0] &&
            (maxCount < bestScore[1] ||
              (maxCount === bestScore[1] &&
                (pCount < bestScore[2] ||
                  (pCount === bestScore[2] && tieBreak < bestScore[3])))))
        ) {
          bestScore = [sumCount, maxCount, pCount, tieBreak];
          bestA = a;
          bestB = b;
        }
      }
    }

    const pairKey = bestA < bestB ? `${bestA}|${bestB}` : `${bestB}|${bestA}`;
    cardUseCount.set(bestA, (cardUseCount.get(bestA) ?? 0) + 1);
    cardUseCount.set(bestB, (cardUseCount.get(bestB) ?? 0) + 1);
    pairUseCount.set(pairKey, (pairUseCount.get(pairKey) ?? 0) + 1);

    const flipOrder = rng() < 0.5;
    const cardADefId = flipOrder ? bestA : bestB;
    const cardBDefId = flipOrder ? bestB : bestA;
    const pairSeed =
      ((Math.imul(seed ^ (nextPairId + 1), 2654435761) ^
        Math.imul(age, 1597334677)) >>>
        0) ||
      1;

    tasks.push({
      pairId: nextPairId++,
      age,
      snapshotId: snap.snapshotId,
      cardADefId,
      cardBDefId,
      pairSeed,
    });
  }

  return tasks;
}

function fitWithinAgeBradleyTerryElo(
  cardIds: string[],
  outcomes: PairedSwapOutcome[]
): Map<string, number> {
  const n = cardIds.length;
  const idxById = new Map<string, number>();
  cardIds.forEach((id, i) => idxById.set(id, i));

  const wins = Array.from({ length: n }, () => new Float64Array(n));
  const games = Array.from({ length: n }, () => new Float64Array(n));

  for (const out of outcomes) {
    const i = idxById.get(out.cardADefId);
    const j = idxById.get(out.cardBDefId);
    if (i === undefined || j === undefined || i === j) continue;
    const sAB = Math.max(0, Math.min(1, 0.5 + 0.5 * (out.scoreA - out.scoreB)));
    wins[i][j] += sAB;
    wins[j][i] += 1 - sAB;
    games[i][j] += 1;
    games[j][i] += 1;
  }

  // Tiny symmetric prior against a virtual unit-strength reference keeps strengths positive & finite
  const prior = 0.5;
  const strengths = new Float64Array(n).fill(1.0);
  const nextStrengths = new Float64Array(n);

  for (let iter = 0; iter < 80; iter++) {
    for (let i = 0; i < n; i++) {
      let num = prior * 0.5;
      let den = prior / (strengths[i] + 1.0);
      for (let j = 0; j < n; j++) {
        if (i === j || games[i][j] === 0) continue;
        num += wins[i][j];
        den += games[i][j] / (strengths[i] + strengths[j]);
      }
      nextStrengths[i] = den > 0 ? Math.max(1e-6, num / den) : strengths[i];
    }

    let logSum = 0;
    for (let i = 0; i < n; i++) {
      logSum += Math.log(nextStrengths[i]);
    }
    const geoMean = Math.exp(logSum / Math.max(1, n));
    for (let i = 0; i < n; i++) {
      strengths[i] = nextStrengths[i] / geoMean;
    }
  }

  const eloMap = new Map<string, number>();
  const scale = 400 / Math.LN10;
  for (let i = 0; i < n; i++) {
    eloMap.set(cardIds[i], 1500 + scale * Math.log(strengths[i]));
  }
  return eloMap;
}

interface MutableCardAccum {
  def: CardDefinition;
  deltas: number[];
  decisiveWins: number;
  decisiveLosses: number;
  ties: number;
  rawBranchScoreSum: number;
  meldedCount: number;
  dogmaUsesSum: number;
  h2h: Map<
    string,
    { wins: number; losses: number; ties: number; deltaSum: number; pairs: number }
  >;
}

function recordCardBranchSide(
  acc: MutableCardAccum,
  oppDefId: string,
  scoreSelf: number,
  scoreOpp: number,
  melded: boolean,
  dogmaUses: number
): void {
  const delta = scoreSelf - scoreOpp;
  acc.deltas.push(delta);
  acc.rawBranchScoreSum += scoreSelf;
  if (melded) acc.meldedCount += 1;
  acc.dogmaUsesSum += dogmaUses;

  let h2h = acc.h2h.get(oppDefId);
  if (!h2h) {
    h2h = { wins: 0, losses: 0, ties: 0, deltaSum: 0, pairs: 0 };
    acc.h2h.set(oppDefId, h2h);
  }
  h2h.pairs += 1;
  h2h.deltaSum += delta;

  if (delta > 1e-9) {
    acc.decisiveWins += 1;
    h2h.wins += 1;
  } else if (delta < -1e-9) {
    acc.decisiveLosses += 1;
    h2h.losses += 1;
  } else {
    acc.ties += 1;
    h2h.ties += 1;
  }
}

export function aggregateCounterfactualStats(opts: {
  variant: GameVariant;
  aiBackend: CanonicalAIBackend;
  harvestAIBackend: CanonicalAIBackend;
  temperature?: number;
  harvestTemperature?: number;
  age1Source: Age1SourceMode;
  ages: Age[];
  pairsPerCardTarget: number;
  snapshotsPerAgeTarget: number;
  baseSeed: number;
  harvestGamesPlayed: number;
  elapsedMs: number;
  warnings: string[];
  snapshotsByAge: Map<Age, CounterfactualSnapshot[]>;
  outcomes: PairedSwapOutcome[];
}): CardRankingReportData {
  const outcomesByAge = new Map<Age, PairedSwapOutcome[]>();
  for (const age of opts.ages) {
    outcomesByAge.set(age, []);
  }
  for (const out of opts.outcomes) {
    const list = outcomesByAge.get(out.age);
    if (list) list.push(out);
  }

  const ageSummaries: AgeSummaryStats[] = [];
  const allCards: CardCounterfactualStats[] = [];

  for (const age of ALL_AGES) {
    if (!opts.ages.includes(age)) continue;
    const ageSnapshots = opts.snapshotsByAge.get(age) ?? [];
    const ageOutcomes = outcomesByAge.get(age) ?? [];
    if (ageOutcomes.length === 0) continue;

    const ageCardDefs = BASE_CARD_DATABASE.filter((c) => c.age === age);
    const accMap = new Map<string, MutableCardAccum>();
    for (const def of ageCardDefs) {
      accMap.set(def.id, {
        def,
        deltas: [],
        decisiveWins: 0,
        decisiveLosses: 0,
        ties: 0,
        rawBranchScoreSum: 0,
        meldedCount: 0,
        dogmaUsesSum: 0,
        h2h: new Map(),
      });
    }

    let decisiveTotal = 0;
    for (const out of ageOutcomes) {
      if (Math.abs(out.delta) > 1e-9) {
        decisiveTotal += 1;
      }
      const accA = accMap.get(out.cardADefId);
      const accB = accMap.get(out.cardBDefId);
      if (accA) {
        recordCardBranchSide(
          accA,
          out.cardBDefId,
          out.scoreA,
          out.scoreB,
          out.meldedA,
          out.dogmaUsesA
        );
      }
      if (accB) {
        recordCardBranchSide(
          accB,
          out.cardADefId,
          out.scoreB,
          out.scoreA,
          out.meldedB,
          out.dogmaUsesB
        );
      }
    }

    const eloMap = fitWithinAgeBradleyTerryElo(
      ageCardDefs.map((c) => c.id),
      ageOutcomes
    );

    const cardStatsList: CardCounterfactualStats[] = ageCardDefs.map((def) => {
      const acc = accMap.get(def.id)!;
      const pairs = acc.deltas.length;
      const meanDelta =
        pairs > 0 ? acc.deltas.reduce((s, d) => s + d, 0) / pairs : 0;

      let se = 0;
      if (pairs > 1) {
        let sq = 0;
        for (const d of acc.deltas) {
          const diff = d - meanDelta;
          sq += diff * diff;
        }
        se = Math.sqrt(sq / (pairs - 1)) / Math.sqrt(pairs);
      }
      const ci95 = 1.96 * se;
      const zScore = se > 0 ? meanDelta / se : 0;

      const headToHead: CardHeadToHeadEntry[] = Array.from(acc.h2h.entries())
        .map(([oppDefId, entry]) => ({
          oppDefId,
          oppName: CARD_DEF_BY_ID.get(oppDefId)?.name ?? oppDefId,
          wins: entry.wins,
          losses: entry.losses,
          ties: entry.ties,
          netFlips: entry.wins - entry.losses,
          deltaSum: entry.deltaSum,
          pairs: entry.pairs,
        }))
        .sort(
          (a, b) =>
            b.netFlips - a.netFlips ||
            b.deltaSum - a.deltaSum ||
            a.oppName.localeCompare(b.oppName)
        );

      const topBeat = headToHead
        .filter((e) => e.netFlips > 0 || (e.netFlips === 0 && e.deltaSum > 0))
        .slice(0, 5);
      const topLostTo = [...headToHead]
        .filter((e) => e.netFlips < 0 || (e.netFlips === 0 && e.deltaSum < 0))
        .sort(
          (a, b) =>
            a.netFlips - b.netFlips ||
            a.deltaSum - b.deltaSum ||
            a.oppName.localeCompare(b.oppName)
        )
        .slice(0, 5);

      return {
        def,
        ageRank: 0,
        overallRank: 0,
        pairs,
        decisiveWins: acc.decisiveWins,
        decisiveLosses: acc.decisiveLosses,
        ties: acc.ties,
        causalDeltaWR: meanDelta,
        se,
        ci95,
        zScore,
        btElo: eloMap.get(def.id) ?? 1500,
        rawBranchWR: pairs > 0 ? acc.rawBranchScoreSum / pairs : 0,
        meldRate: pairs > 0 ? acc.meldedCount / pairs : 0,
        avgDogmaUses: pairs > 0 ? acc.dogmaUsesSum / pairs : 0,
        topBeat,
        topLostTo,
        headToHead,
      };
    });

    cardStatsList.sort(
      (a, b) =>
        b.causalDeltaWR - a.causalDeltaWR ||
        b.btElo - a.btElo ||
        a.def.name.localeCompare(b.def.name)
    );
    cardStatsList.forEach((c, idx) => {
      c.ageRank = idx + 1;
      allCards.push(c);
    });

    const setupSnapshotCount = ageSnapshots.filter((s) => s.source === 'setup').length;
    const drawSnapshotCount = ageSnapshots.length - setupSnapshotCount;
    const meanTurnNumber =
      ageSnapshots.length > 0
        ? ageSnapshots.reduce((s, sn) => s + sn.turnNumber, 0) / ageSnapshots.length
        : 0;

    ageSummaries.push({
      age,
      ageName: AGE_NAMES[age],
      cardCount: cardStatsList.length,
      snapshotCount: ageSnapshots.length,
      setupSnapshotCount,
      drawSnapshotCount,
      totalPairs: ageOutcomes.length,
      decisiveRate: ageOutcomes.length > 0 ? decisiveTotal / ageOutcomes.length : 0,
      meanTurnNumber,
      cards: cardStatsList,
    });
  }

  allCards.sort(
    (a, b) =>
      b.causalDeltaWR - a.causalDeltaWR ||
      b.btElo - a.btElo ||
      a.def.age - b.def.age ||
      a.def.name.localeCompare(b.def.name)
  );
  allCards.forEach((c, idx) => {
    c.overallRank = idx + 1;
  });

  return {
    generatedAt: new Date().toISOString(),
    variant: opts.variant,
    aiBackend: opts.aiBackend,
    harvestAIBackend: opts.harvestAIBackend,
    ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
    ...(opts.harvestTemperature !== undefined
      ? { harvestTemperature: opts.harvestTemperature }
      : {}),
    age1Source: opts.age1Source,
    ages: opts.ages,
    pairsPerCardTarget: opts.pairsPerCardTarget,
    snapshotsPerAgeTarget: opts.snapshotsPerAgeTarget,
    baseSeed: opts.baseSeed,
    harvestGamesPlayed: opts.harvestGamesPlayed,
    totalPairs: opts.outcomes.length,
    totalRollouts: opts.outcomes.length * 2,
    elapsedMs: opts.elapsedMs,
    warnings: opts.warnings,
    ageSummaries,
    allCards,
  };
}
