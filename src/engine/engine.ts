import { BASE_CARD_DATABASE, instantiateCard } from '../data/cards/catalog';
import { ALL_AGES, ALL_COLORS } from './constants';
import { resolveDogmaPromptAnswer, startDogmaStep } from './dogmaEffects';
import {
  flushStepLogsToSelfExecute,
  privateNoticeCard,
  recordActionFailure,
  recordActionInfo,
} from './dogmaHelpers';
import {
  appendLog,
  checkAchievementVictoryAtActionEnd,
  checkSpecialAchievementsAtActionEnd,
  cloneGameState,
  computeScoreTotal,
  createDogmaContext,
  createInitialSpecialAchievementStatus,
  drawCardFromAge,
  getPlayer,
  meldCardInstance,
  recordAchievementPopupSeq,
  recordChronologyAchievement,
  recordMatchReplayStep,
  recordTurnSnapshot,
  removeCardFromHand,
  syncLastLoggedScores,
} from './keywords';
import { generateRandomSeed, shuffleWithSeed } from './rng';
import { createEmptyBoard, getHighestTopCardAge, getTopCard } from './splay';
import { resolveUndoMode } from './undo';
import type {
  AIAssistanceMode,
  Age,
  CardColor,
  CardDefinition,
  CardInstance,
  GameConfig,
  GameState,
  OpponentMoveHighlight,
  PlayerState,
  TurnAction,
  UndoMode,
} from './types';

export interface LegalTurnOptions {
  canDraw: boolean;
  drawTargetAge: Age | null;
  meldableCardIds: string[];
  dogmaColors: CardColor[];
  achievableAges: Age[];
}

export function getAchievementTarget(variant: GameConfig['variant']): number {
  if (variant === '1v1v1') return 5;
  return 6; // 1v1 and 2v2 both require 6
}

export function getPlayerCountForVariant(variant: GameConfig['variant']): number {
  if (variant === '1v1') return 2;
  if (variant === '1v1v1') return 3;
  return 4;
}

export function buildActiveCatalog(): CardDefinition[] {
  return BASE_CARD_DATABASE;
}

export function createGame(
  config: GameConfig,
  customCatalog?: CardDefinition[]
): GameState {
  const expectedPlayers = getPlayerCountForVariant(config.variant);
  const names = [...config.playerNames];
  while (names.length < expectedPlayers) {
    names.push(`Player ${names.length + 1}`);
  }

  const seed = config.seed !== undefined ? (config.seed >>> 0) : generateRandomSeed();
  let rngState = seed || 1;

  const catalog = customCatalog ?? BASE_CARD_DATABASE;

  // Build and shuffle the 11 Age decks
  const decks = {} as Record<Age, CardInstance[]>;
  for (const age of ALL_AGES) {
    const ageDefs = catalog.filter((c) => c.age === age);
    const instances = ageDefs.map((def, idx) => instantiateCard(def, `g${idx + 1}`));
    const shuffled = shuffleWithSeed(instances, rngState);
    decks[age] = shuffled.value;
    rngState = shuffled.nextState;
  }

  // Standard Achievements: 1 random card from Ages 1 through 10 (NOT Age 11)
  const standardAchievements: CardInstance[] = [];
  for (const age of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as Age[]) {
    if (decks[age].length > 0) {
      standardAchievements.push(decks[age].shift()!);
    }
  }

  const fallbackControlMode = config.controlMode ?? 'vs_ai';
  const players: PlayerState[] = names.slice(0, expectedPlayers).map((name, idx) => {
    const isAI =
      config.playerIsAI !== undefined
        ? Boolean(config.playerIsAI[idx])
        : fallbackControlMode === 'vs_ai' && idx > 0;
    const aiBackend = isAI ? config.playerAIBackends?.[idx] ?? 'heuristic' : undefined;
    const teamId =
      config.variant === '2v2' ? (idx % 2 === 0 ? 'A' : 'B') : `T${idx + 1}`;
    return {
      id: `p${idx + 1}`,
      name,
      isAI,
      ...(aiBackend ? { aiBackend } : {}),
      teamId,
      eliminated: false,
      hand: [],
      board: createEmptyBoard(),
      scorePile: [],
      achievements: [],
    };
  });

  const humanCount = players.filter((p) => !p.isAI).length;
  const resolvedControlMode =
    config.controlMode ?? (humanCount > 1 ? 'pass_and_play' : 'vs_ai');
  const resolvedUndoMode = resolveUndoMode(
    config.undoMode,
    config.variant,
    players.map((p) => p.isAI)
  );

  // Each player draws 2 cards from Age 1
  for (const player of players) {
    for (let i = 0; i < 2; i++) {
      if (decks[1].length > 0) {
        player.hand.push(decks[1].shift()!);
      }
    }
  }

  // Simultaneous setup meld prompts
  const pendingPrompts = players.map((player) => ({
    id: `prompt_setup_${player.id}`,
    kind: 'setup_meld' as const,
    playerId: player.id,
    title: 'Choose 1 starting card to meld onto your board',
    options: [...player.hand],
  }));

  const modeSummary =
    humanCount === 0
      ? 'AI vs AI'
      : humanCount === players.length
      ? 'Pass & Play'
      : humanCount === 1
      ? 'vs. AI'
      : 'Mixed Human & AI';

  const seatSummary = players
    .map((p) => {
      const role = p.isAI ? p.aiBackend ?? 'heuristic' : 'Human';
      const teamTag = config.variant === '2v2' ? ` Team ${p.teamId}` : '';
      return `${p.name} (${role}${teamTag})`;
    })
    .join(', ');

  const stdAchSummary = standardAchievements
    .map((c) => `[${c.age}] ${c.name}`)
    .join(', ');

  const initialLog = config.fastSimulation
    ? []
    : [
        {
          id: 'log_0',
          turn: 0,
          actorId: 'system',
          actorName: 'System',
          message: `New ${config.variant} match started (${modeSummary}).\n${getAchievementTarget(config.variant)} achievements for victory.`,
          fullMessage: `New ${config.variant} match started (${modeSummary}).\nSeed: ${seed} · Undo: ${resolvedUndoMode} · ${getAchievementTarget(config.variant)} achievements for victory.`,
        },
        {
          id: 'log_0_seats',
          turn: 0,
          actorId: 'system',
          actorName: 'System',
          actionTag: 'Setup',
          message: `Seats: ${seatSummary}.`,
          fullMessage: `Seats: ${seatSummary}.\nStandard Achievements: ${stdAchSummary}.`,
          fullOnly: true,
        },
        ...players.map((p, idx) => ({
          id: `log_0_deal_${idx + 1}`,
          turn: 0,
          actorId: p.id,
          actorName: p.name,
          actionTag: 'Setup',
          message: `Drew ${p.hand.length} starting card(s) from Age 1.`,
          fullMessage: `Drew starting hand: ${p.hand.map((c) => `${c.name} [${c.age}]`).join(', ')}.`,
          fullOnly: true,
        })),
      ];

  const state: GameState = {
    version: 1,
    seed,
    rngState,
    variant: config.variant,
    controlMode: resolvedControlMode,
    undoMode: resolvedUndoMode,
    aiAssistanceMode: config.aiAssistanceMode ?? 'off',
    ...(config.fastSimulation ? { fastSimulation: true } : {}),
    phase: 'setup',
    turnNumber: 0,
    currentPlayerIndex: 0,
    actionsRemaining: 1,
    actionsTotalThisTurn: 1,
    manualEndTurn: Boolean(config.manualEndTurn),
    manualEndTurnForAI: Boolean(config.manualEndTurnForAI),
    openingSingleActionTurnsRemaining: config.variant === '2v2' ? 2 : 1,
    achievementTarget: getAchievementTarget(config.variant),
    players,
    decks,
    standardAchievements,
    availableSpecialAchievements: ['monument', 'empire', 'world', 'wonder', 'universe'],
    specialAchievementStatus: createInitialSpecialAchievementStatus(),
    junk: [],
    revealedCardIds: [],
    drawSeq: 0,
    revealSeq: 0,
    opponentStepSeq: 0,
    setupSelections: {},
    pendingPrompts,
    activeDogma: null,
    lastTurnActionsByPlayer: config.fastSimulation ? undefined : {},
    junkedStandardAges: [],
    highestAgeReachedByPlayer: config.fastSimulation
      ? undefined
      : Object.fromEntries(players.map((p) => [p.id, 1])),
    chronologyEvents: config.fastSimulation ? undefined : [],
    turnSnapshots: config.fastSimulation ? undefined : [],
    matchHistory: config.fastSimulation
      ? undefined
      : {
          seed,
          variant: config.variant,
          controlMode: resolvedControlMode,
          playerNames: players.map((p) => p.name),
          playerIsAI: players.map((p) => p.isAI),
          playerAIBackends: players.map((p) => p.aiBackend ?? 'heuristic'),
          manualEndTurn: Boolean(config.manualEndTurn),
          manualEndTurnForAI: Boolean(config.manualEndTurnForAI),
          steps: [],
        },
    log: initialLog,
    victory: null,
  };

  return state;
}

export function getEligibleAchievementAges(state: GameState, playerId: string): Age[] {
  const player = getPlayer(state, playerId);
  const score = computeScoreTotal(player);
  const highestTop = getHighestTopCardAge(player.board);

  return state.standardAchievements
    .map((c) => c.age)
    .filter((age) => score >= age * 5 && highestTop >= age)
    .sort((a, b) => a - b);
}

export function getLegalTurnOptions(state: GameState, playerId: string): LegalTurnOptions {
  if (state.phase !== 'playing' || state.pendingPrompts.length > 0) {
    return {
      canDraw: false,
      drawTargetAge: null,
      meldableCardIds: [],
      dogmaColors: [],
      achievableAges: [],
    };
  }
  const current = state.players[state.currentPlayerIndex];
  if (current.id !== playerId || current.eliminated || state.actionsRemaining <= 0) {
    return {
      canDraw: false,
      drawTargetAge: null,
      meldableCardIds: [],
      dogmaColors: [],
      achievableAges: [],
    };
  }

  const highest = getHighestTopCardAge(current.board);
  let drawTargetAge: Age | null = null;
  for (const age of ALL_AGES) {
    if (age >= Math.max(1, highest) && state.decks[age].length > 0) {
      drawTargetAge = age;
      break;
    }
  }

  const dogmaColors = ALL_COLORS.filter((color) => {
    const top = getTopCard(current.board[color]);
    return top !== null && top.abilities.length > 0;
  });

  return {
    canDraw: true, // Always legal; triggers Age 12+ game end if no higher deck exists
    drawTargetAge,
    meldableCardIds: current.hand.map((c) => c.instanceId),
    dogmaColors,
    achievableAges: getEligibleAchievementAges(state, playerId),
  };
}

function recordLastTurnHighlight(
  state: GameState,
  playerId: string,
  highlight: OpponentMoveHighlight
): void {
  if (state.fastSimulation) return;
  if (!state.lastTurnActionsByPlayer) {
    state.lastTurnActionsByPlayer = {};
  }
  const existing = state.lastTurnActionsByPlayer[playerId] ?? [];
  state.lastTurnActionsByPlayer[playerId] = [...existing.slice(-1), highlight];
}

function advanceToNextTurn(state: GameState): void {
  if (state.phase === 'gameover') return;
  recordTurnSnapshot(state);
  let nextIdx = (state.currentPlayerIndex + 1) % state.players.length;
  let checked = 0;
  while (state.players[nextIdx].eliminated && checked < state.players.length) {
    nextIdx = (nextIdx + 1) % state.players.length;
    checked += 1;
  }
  if (state.players[nextIdx].eliminated) {
    return;
  }
  state.currentPlayerIndex = nextIdx;
  state.turnNumber += 1;

  if (!state.fastSimulation) {
    const nextPlayer = state.players[nextIdx];
    if (!state.lastTurnActionsByPlayer) {
      state.lastTurnActionsByPlayer = {};
    }
    state.lastTurnActionsByPlayer[nextPlayer.id] = [];
  }

  if (state.openingSingleActionTurnsRemaining > 0) {
    state.actionsRemaining = 1;
    state.actionsTotalThisTurn = 1;
    state.openingSingleActionTurnsRemaining -= 1;
  } else {
    state.actionsRemaining = 2;
    state.actionsTotalThisTurn = 2;
  }
}

export function setManualEndTurn(
  rawState: GameState,
  manual: boolean,
  manualForAI?: boolean
): GameState {
  const prevManual = Boolean(rawState.manualEndTurn);
  const prevManualForAI = rawState.manualEndTurnForAI;
  const activeRaw = rawState.players[rawState.currentPlayerIndex];
  const nextManualForAI = manualForAI !== undefined ? manualForAI : prevManualForAI;
  const shouldHoldTurn = manual && (!activeRaw?.isAI || Boolean(nextManualForAI));
  const needsAdvance =
    !shouldHoldTurn &&
    rawState.phase === 'playing' &&
    rawState.pendingPrompts.length === 0 &&
    rawState.actionsRemaining <= 0;
  if (prevManual === manual && prevManualForAI === nextManualForAI && !needsAdvance) {
    return rawState;
  }
  const state = cloneGameState(rawState);
  state.manualEndTurn = manual;
  if (manualForAI !== undefined) {
    state.manualEndTurnForAI = manualForAI;
  }
  if (needsAdvance) {
    advanceToNextTurn(state);
  }
  recordMatchReplayStep(state, {
    kind: 'set_manual_end_turn',
    manual,
    ...(manualForAI !== undefined ? { manualForAI } : {}),
  });
  return state;
}

/**
 * Updates the active match's Undo mode mid-game (used by Debug Tools).
 */
export function setGameUndoMode(rawState: GameState, undoMode: UndoMode): GameState {
  const state = cloneGameState(rawState);
  state.undoMode = undoMode;
  return state;
}

/**
 * Updates the active match's AI Engine Assistance mode mid-game (used by Debug Tools).
 */
export function setGameAiAssistanceMode(
  rawState: GameState,
  aiAssistanceMode: AIAssistanceMode
): GameState {
  const state = cloneGameState(rawState);
  state.aiAssistanceMode = aiAssistanceMode;
  return state;
}

function advanceTurnOrAction(state: GameState): void {
  if (state.phase === 'gameover') return;

  checkSpecialAchievementsAtActionEnd(state);
  if (checkAchievementVictoryAtActionEnd(state)) return;

  const activePlayer = state.players[state.currentPlayerIndex];
  if (activePlayer?.eliminated) {
    state.actionsRemaining = 0;
    state.revealedCardIds = [];
    advanceToNextTurn(state);
    return;
  }

  state.actionsRemaining = Math.max(0, state.actionsRemaining - 1);
  state.revealedCardIds = [];

  if (state.actionsRemaining <= 0) {
    if (state.manualEndTurn && (!activePlayer.isAI || state.manualEndTurnForAI)) {
      return;
    }
    advanceToNextTurn(state);
  }
}

function finalizeSetupIfReady(state: GameState): void {
  if (state.pendingPrompts.length > 0) return;

  // Simultaneously meld each player's chosen card (recorded under turn 0 / Setup)
  const meldedByPlayer: Array<{ playerIndex: number; playerId: string; cardName: string }> = [];
  for (let i = 0; i < state.players.length; i++) {
    const player = state.players[i];
    const chosenId = state.setupSelections[player.id];
    const card = removeCardFromHand(player, chosenId);
    meldCardInstance(state, player.id, card);
    meldedByPlayer.push({ playerIndex: i, playerId: player.id, cardName: card.name });
    appendLog(state, player.id, `Melded starting card ${card.name} [${card.age}].`);
  }

  // First player: card title first in deterministic ASCII order
  meldedByPlayer.sort(
    (a, b) => (a.cardName < b.cardName ? -1 : a.cardName > b.cardName ? 1 : 0) || a.playerIndex - b.playerIndex
  );
  const first = meldedByPlayer[0];
  state.currentPlayerIndex = first.playerIndex;
  appendLog(
    state,
    first.playerId,
    `${state.players[first.playerIndex].name} goes first (alphabetical title "${first.cardName}") with 1 opening action.`,
    'Setup'
  );

  state.phase = 'playing';
  state.turnNumber = 1;
  state.actionsRemaining = 1;
  state.actionsTotalThisTurn = 1;
  state.openingSingleActionTurnsRemaining = Math.max(0, state.openingSingleActionTurnsRemaining - 1);
  if (!state.fastSimulation) {
    if (!state.highestAgeReachedByPlayer) state.highestAgeReachedByPlayer = {};
    for (const p of state.players) {
      state.highestAgeReachedByPlayer[p.id] = getHighestTopCardAge(p.board);
    }
    recordTurnSnapshot(state, 0);
  }
}

function advanceActiveDogma(state: GameState, initiatingPlayerId?: string): void {
  while (
    state.activeDogma &&
    state.activeDogma.currentStepIndex < state.activeDogma.steps.length &&
    state.phase !== 'gameover'
  ) {
    const ctx = state.activeDogma;
    const step = ctx.steps[ctx.currentStepIndex];
    ctx.selfExecuteDepth = step.selfExecuteDepth ?? 0;
    const stepDefId = step.sourceCardDefId ?? ctx.sourceCardDefId;
    const stepCardName = step.sourceCardName ?? ctx.sourceCardName;
    const ability =
      step.sourceAbility ?? ctx.lockedAbilities.find((a) => a.index === step.abilityIndex);
    if (!ability) {
      ctx.currentStepIndex += 1;
      continue;
    }

    const execPlayer = getPlayer(state, step.executingPlayerId);
    if (execPlayer.eliminated) {
      ctx.currentStepIndex += 1;
      continue;
    }

    if (step.executingPlayerId !== (initiatingPlayerId ?? ctx.activatingPlayerId)) {
      state.opponentStepSeq = (state.opponentStepSeq ?? 0) + 1;
    }

    ctx.stepLogCursor = state.log.length;
    const outcome = startDogmaStep(
      state,
      ctx,
      ability,
      execPlayer,
      step.isDemand,
      stepDefId,
      stepCardName
    );
    flushStepLogsToSelfExecute(state, ctx, step);
    if (outcome === 'gameover' || (state.phase as string) === 'gameover') {
      state.activeDogma = null;
      return;
    }
    if (outcome === 'dogma_complete') {
      ctx.currentStepIndex = ctx.steps.length;
      break;
    }
    if (outcome === 'awaiting_prompt') {
      return;
    }
    ctx.currentStepIndex += 1;
  }

  // All Dogma steps completed: evaluate Sharing Free Draw
  if (state.activeDogma && state.phase !== 'gameover') {
    const ctx = state.activeDogma;
    if (ctx.anyOpponentSharedCardChange) {
      const actor = getPlayer(state, ctx.activatingPlayerId);
      if (!actor.eliminated) {
        const highest = getHighestTopCardAge(actor.board);
        const drawRes = drawCardFromAge(state, ctx.activatingPlayerId, highest, 'hand');
        if (drawRes.gameEnded) {
          state.activeDogma = null;
          return;
        }
        if (drawRes.card) {
          const viewerFreeDrawMsg = `${actor.name}: Free Draw from Age ${drawRes.drawnFromAge} (sharing bonus): Drew ${drawRes.card.name} [${drawRes.card.age}].`;
          appendLog(
            state,
            ctx.activatingPlayerId,
            `${actor.name}: Free Draw from Age ${drawRes.drawnFromAge} (sharing bonus).`,
            'Free Draw',
            ctx.parentLogId,
            {
              fullMessage: `${actor.name}: Free Draw ${drawRes.card.name} [${drawRes.card.age}] from Age ${drawRes.drawnFromAge} (sharing bonus).`,
              viewerMessages: {
                [ctx.activatingPlayerId]: viewerFreeDrawMsg,
              },
            }
          );
          recordActionInfo(
            state,
            ctx,
            ctx.activatingPlayerId,
            false,
            `Free Draw from Age ${drawRes.drawnFromAge} (sharing bonus).`,
            {
              isFreeDraw: true,
              viewerMessages: {
                [ctx.activatingPlayerId]: `Free Draw from Age ${drawRes.drawnFromAge} (sharing bonus): Drew ${drawRes.card.name} [${drawRes.card.age}].`,
              },
              cards: [privateNoticeCard(drawRes.card, [ctx.activatingPlayerId])],
            }
          );
        }
      }
    }
    state.activeDogma = null;
    advanceTurnOrAction(state);
  }
}

export function applyAction(
  rawState: GameState,
  action: TurnAction,
  options?: { mutateInPlace?: boolean }
): GameState {
  const state = options?.mutateInPlace ? rawState : cloneGameState(rawState);
  const res = applyActionCore(state, action);
  const clonedAction: TurnAction =
    action.type === 'answer_prompt'
      ? {
          ...action,
          ...(action.selectedCardIds ? { selectedCardIds: [...action.selectedCardIds] } : {}),
          ...(action.orderedCardIds ? { orderedCardIds: [...action.orderedCardIds] } : {}),
        }
      : { ...action };
  recordMatchReplayStep(res, { kind: 'action', action: clonedAction });
  if (res.phase === 'gameover') {
    recordTurnSnapshot(res);
  }
  return res;
}

function applyActionCore(state: GameState, action: TurnAction): GameState {
  syncLastLoggedScores(state);

  if (state.phase === 'gameover') {
    throw new Error('Game is already over.');
  }

  if (action.type === 'setup_meld') {
    if (state.phase !== 'setup') throw new Error('Not in setup phase.');
    const promptIdx = state.pendingPrompts.findIndex(
      (p) => p.kind === 'setup_meld' && p.playerId === action.playerId
    );
    if (promptIdx === -1) throw new Error(`No setup prompt for ${action.playerId}`);
    const player = getPlayer(state, action.playerId);
    if (!player.hand.some((c) => c.instanceId === action.cardInstanceId)) {
      throw new Error('Selected starting card is not in hand.');
    }
    state.setupSelections[action.playerId] = action.cardInstanceId;
    state.pendingPrompts.splice(promptIdx, 1);
    finalizeSetupIfReady(state);
    return state;
  }

  if (state.phase !== 'playing') {
    throw new Error(`Cannot perform ${action.type} during phase ${state.phase}`);
  }

  if (state.pendingPrompts.length > 0) {
    if (action.type !== 'answer_prompt') {
      throw new Error('Must resolve pending prompt before taking a turn action.');
    }
    const top = state.pendingPrompts[0];
    if (top.id !== action.promptId || top.playerId !== action.playerId) {
      throw new Error('Prompt mismatch.');
    }
    state.pendingPrompts.shift();

    if (state.activeDogma) {
      const step = state.activeDogma.steps[state.activeDogma.currentStepIndex];
      state.activeDogma.selfExecuteDepth = step?.selfExecuteDepth ?? 0;
      state.activeDogma.stepLogCursor = state.log.length;
      state.activeDogma.promptRespondentId = top.playerId;
      const outcome = resolveDogmaPromptAnswer(state, state.activeDogma, top, action);
      if (state.activeDogma) {
        delete state.activeDogma.promptRespondentId;
      }
      flushStepLogsToSelfExecute(state, state.activeDogma, step);
      if (outcome === 'gameover' || (state.phase as string) === 'gameover') {
        state.activeDogma = null;
        return state;
      }
      if (outcome === 'dogma_complete') {
        state.activeDogma.currentStepIndex = state.activeDogma.steps.length;
        advanceActiveDogma(state, action.playerId);
        return state;
      }
      if (outcome === 'awaiting_prompt') {
        return state;
      }
      state.activeDogma.currentStepIndex += 1;
      advanceActiveDogma(state, action.playerId);
      return state;
    }

    if (state.pendingPrompts.length === 0) {
      advanceTurnOrAction(state);
    }
    return state;
  }

  const currentPlayer = state.players[state.currentPlayerIndex];
  if (action.playerId !== currentPlayer.id) {
    throw new Error(`Not ${action.playerId}'s turn (current: ${currentPlayer.id}).`);
  }

  if (action.type === 'end_turn') {
    if (state.actionsRemaining > 0) {
      throw new Error('Cannot end turn while actions remain.');
    }
    appendLog(state, currentPlayer.id, 'Ended turn.', 'End Turn', undefined, {
      fullOnly: true,
    });
    advanceToNextTurn(state);
    return state;
  }

  if (state.actionsRemaining <= 0) {
    throw new Error('No actions remaining this turn; press End Turn.');
  }

  if (action.type === 'draw') {
    const highest = getHighestTopCardAge(currentPlayer.board);
    const res = drawCardFromAge(state, currentPlayer.id, highest, 'hand');
    if (res.gameEnded) {
      return state;
    }
    recordLastTurnHighlight(state, currentPlayer.id, { kind: 'draw' });
    const emptyNote =
      highest > 0 && res.drawnFromAge !== highest ? ` (Age ${highest} empty)` : '';
    appendLog(
      state,
      currentPlayer.id,
      `Drew 1 card from Age ${res.drawnFromAge}${emptyNote}.`,
      undefined,
      undefined,
      {
        fullMessage: res.card
          ? `Drew ${res.card.name} [${res.card.age}] from Age ${res.drawnFromAge}${emptyNote}.`
          : undefined,
        ...(res.card
          ? {
              viewerMessages: {
                [currentPlayer.id]: `Drew ${res.card.name} [${res.card.age}] from Age ${res.drawnFromAge}${emptyNote}.`,
              },
            }
          : {}),
      }
    );
    advanceTurnOrAction(state);
    return state;
  }

  if (action.type === 'meld') {
    const card = removeCardFromHand(currentPlayer, action.cardInstanceId);
    meldCardInstance(state, currentPlayer.id, card);
    recordLastTurnHighlight(state, currentPlayer.id, { kind: 'meld', color: card.color });
    appendLog(state, currentPlayer.id, `Melded ${card.name} [${card.age}].`);
    advanceTurnOrAction(state);
    return state;
  }

  if (action.type === 'achieve') {
    const eligible = getEligibleAchievementAges(state, currentPlayer.id);
    if (!eligible.includes(action.age)) {
      throw new Error(`Player ${currentPlayer.id} is not eligible for Age ${action.age} achievement.`);
    }
    const idx = state.standardAchievements.findIndex((c) => c.age === action.age);
    const achCard = state.standardAchievements.splice(idx, 1)[0];
    const achId = `ach_std_${achCard.instanceId}`;
    currentPlayer.achievements.push({
      id: achId,
      kind: 'standard',
      age: achCard.age,
      card: achCard,
    });
    recordAchievementPopupSeq(state, achId);
    recordChronologyAchievement(
      state,
      currentPlayer.id,
      `Standard Achievement [${achCard.age}]`,
      achCard.age
    );
    recordLastTurnHighlight(state, currentPlayer.id, { kind: 'achieve' });
    appendLog(
      state,
      currentPlayer.id,
      `Claimed Standard Achievement (Age ${achCard.age}).`,
      undefined,
      undefined,
      {
        fullMessage: `Claimed Standard Achievement (Age ${achCard.age}: ${achCard.name}).`,
      }
    );
    advanceTurnOrAction(state);
    return state;
  }

  if (action.type === 'dogma') {
    const top = getTopCard(currentPlayer.board[action.color]);
    if (!top) {
      throw new Error(`No top ${action.color} card to dogma.`);
    }
    if (top.abilities.length === 0) {
      throw new Error(`${top.name} has no dogma abilities.`);
    }
    recordLastTurnHighlight(state, currentPlayer.id, { kind: 'dogma', color: action.color });
    const parentEntry = appendLog(state, currentPlayer.id, `Activated Dogma on ${top.name}.`);
    state.activeDogma = createDogmaContext(state, currentPlayer.id, top);
    state.activeDogma.parentLogId = parentEntry.id;
    if (
      top.abilities.some((ab) => ab.isDemand) &&
      state.activeDogma.vulnerableToDemandIds.length === 0
    ) {
      recordActionFailure(
        state,
        state.activeDogma,
        currentPlayer.id,
        true,
        `No opponent has fewer {{${top.featuredIcon}}} icons (Demand had no effect).`
      );
    }
    advanceActiveDogma(state, action.playerId);
    return state;
  }

  throw new Error(`Unhandled action type.`);
}
