import {
  ALL_COLORS,
  COLOR_LABELS,
  SPECIAL_ACHIEVEMENTS,
} from './constants';
import {
  allocatePopupSeq,
  appendLog,
  claimSpecialAchievement,
  drawCardFromAge,
  getCurrentActionLabel,
  getPlayer,
  getSpecialAchievementStatus,
  junkCardInstance,
  meldCardInstance,
  removeCardFromHand,
  removeCardFromScore,
  returnCardInstance,
  splayPlayerColor,
  transferCard,
  triggerChainRuleIfNested,
  tuckCardInstance,
  type AppendLogExtra,
} from './keywords';
import {
  canSplayStack,
  getStackVisibleIcons,
  normalizeStackSplay,
} from './splay';
import type {
  Age,
  CardAbility,
  CardColor,
  CardInstance,
  DogmaExecutionContext,
  DogmaStep,
  DogmaSubState,
  FunctionalIcon,
  GameState,
  NoticeCardEntry,
  PlayerBoard,
  PlayerState,
  SplayDirection,
  SpecialAchievementId,
  TurnAction,
} from './types';

export function publicNoticeCard(card: CardInstance): NoticeCardEntry {
  return { card: { ...card } };
}

export function privateNoticeCard(
  card: CardInstance,
  visibleToPlayerIds: readonly string[]
): NoticeCardEntry {
  return { card: { ...card }, visibleToPlayerIds: [...visibleToPlayerIds] };
}

export interface RecordActionNoticeOptions {
  viewerMessages?: Record<string, string>;
  cards?: NoticeCardEntry[];
  afterPrompt?: boolean;
  isFreeDraw?: boolean;
}

export type DogmaStepOutcome = 'completed' | 'awaiting_prompt' | 'gameover' | 'dogma_complete';

export function getTagPrefix(ctx: DogmaExecutionContext, execPlayerId: string, isDemand: boolean): string {
  if (isDemand) return 'Demand';
  return execPlayerId !== ctx.activatingPlayerId ? 'Share' : 'Dogma';
}

export function formatCardListFull(cards: readonly CardInstance[]): string {
  return cards.map((c) => `${c.name} [${c.age}]`).join(', ');
}

export function formatAgeListPublic(cards: readonly CardInstance[]): string {
  return cards.map((c) => `[${c.age}]`).join(', ');
}

export function formatCardListPublic(state: GameState, cards: readonly CardInstance[]): string {
  const revealed = new Set(state.revealedCardIds);
  return cards
    .map((c) => (revealed.has(c.instanceId) ? `${c.name} [${c.age}]` : `[${c.age}]`))
    .join(', ');
}

export function formatDrawnLabel(drawRes: { card: CardInstance | null; drawnFromAge: Age | null }): string {
  if (drawRes.card) return `${drawRes.card.name} [${drawRes.card.age}]`;
  return drawRes.drawnFromAge !== null ? `[${drawRes.drawnFromAge}]` : '[?]';
}

export function buildViewerMessagesForParticipants(
  playerIds: readonly string[],
  message: string
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const id of playerIds) {
    map[id] = message;
  }
  return map;
}

export function logStep(
  state: GameState,
  ctx: DogmaExecutionContext,
  execPlayerId: string,
  isDemand: boolean,
  message: string,
  extra?: AppendLogExtra
): void {
  const player = getPlayer(state, execPlayerId);
  const tag = getTagPrefix(ctx, execPlayerId, isDemand);
  const prefixedViewerMessages = extra?.viewerMessages
    ? Object.fromEntries(
        Object.entries(extra.viewerMessages).map(([pid, msg]) => [pid, `${player.name}: ${msg}`])
      )
    : undefined;
  appendLog(state, execPlayerId, `${player.name}: ${message}`, tag, ctx.parentLogId, {
    ...(extra?.fullMessage !== undefined ? { fullMessage: `${player.name}: ${extra.fullMessage}` } : {}),
    ...(extra?.fullOnly ? { fullOnly: true } : {}),
    ...(prefixedViewerMessages ? { viewerMessages: prefixedViewerMessages } : {}),
  });
}

function pushDogmaNoticeRecord(
  state: GameState,
  ctx: DogmaExecutionContext,
  execPlayerId: string,
  isDemand: boolean,
  kind: 'failure' | 'info',
  message: string,
  options?: RecordActionNoticeOptions
): void {
  if (state.fastSimulation) return;
  if (ctx.steps[ctx.currentStepIndex]?.selfExecuteEventId) return;
  if (!state.dogmaFailureEvents) {
    state.dogmaFailureEvents = [];
  }
  const execPlayer = getPlayer(state, execPlayerId);
  const id = `${kind === 'info' ? 'dinfo' : 'dfail'}_${state.turnNumber}_${state.dogmaFailureEvents.length}_${execPlayerId}`;
  const actionLabel = getCurrentActionLabel(state);
  const afterPrompt =
    options?.afterPrompt ??
    Boolean(
      ctx.promptRespondentId &&
        ctx.promptRespondentId === execPlayerId &&
        execPlayerId !== ctx.activatingPlayerId
    );
  state.dogmaFailureEvents.push({
    id,
    seq: allocatePopupSeq(state),
    kind,
    ...(actionLabel ? { actionLabel } : {}),
    parentLogId: ctx.parentLogId ?? '',
    activatingPlayerId: ctx.activatingPlayerId,
    stepActorId: execPlayerId,
    stepActorName: execPlayer.name,
    cardDefId: ctx.sourceCardDefId,
    cardName: ctx.sourceCardName,
    isDemand,
    reason: message,
    ...(options?.viewerMessages ? { viewerMessages: { ...options.viewerMessages } } : {}),
    ...(options?.cards && options.cards.length > 0 ? { cards: options.cards } : {}),
    ...(afterPrompt ? { afterPrompt: true } : {}),
    ...(options?.isFreeDraw ? { isFreeDraw: true } : {}),
  });
}

/**
 * Records an informational Player-Turn / post-prompt Card Action Notice without duplicating log output.
 */
export function recordActionInfo(
  state: GameState,
  ctx: DogmaExecutionContext,
  execPlayerId: string,
  isDemand: boolean,
  message: string,
  options?: RecordActionNoticeOptions
): void {
  pushDogmaNoticeRecord(state, ctx, execPlayerId, isDemand, 'info', message, options);
}

/**
 * Logs a Dogma step AND records an informational Card Action Notice for the same outcome.
 */
export function logStepWithNotice(
  state: GameState,
  ctx: DogmaExecutionContext,
  execPlayerId: string,
  isDemand: boolean,
  message: string,
  options?: AppendLogExtra & {
    cards?: NoticeCardEntry[];
    noticeMessage?: string;
    noticeViewerMessages?: Record<string, string>;
  }
): void {
  logStep(state, ctx, execPlayerId, isDemand, message, options);
  recordActionInfo(state, ctx, execPlayerId, isDemand, options?.noticeMessage ?? message, {
    viewerMessages: options?.noticeViewerMessages ?? options?.viewerMessages,
    cards: options?.cards,
  });
}

/**
 * Logs a failed / no-op Dogma step and records a structured notice whenever
 * the step affects the activating player (`isDemand` or `execPlayerId === activatingPlayerId`)
 * or resolves an interactive prompt answered by `execPlayerId`.
 */
export function recordActionFailure(
  state: GameState,
  ctx: DogmaExecutionContext,
  execPlayerId: string,
  isDemand: boolean,
  reason: string,
  extra?: AppendLogExtra,
  noticeOptions?: RecordActionNoticeOptions
): void {
  logStep(state, ctx, execPlayerId, isDemand, reason, extra);
  if (state.fastSimulation) return;
  const afterPrompt =
    noticeOptions?.afterPrompt ??
    Boolean(
      ctx.promptRespondentId &&
        ctx.promptRespondentId === execPlayerId &&
        execPlayerId !== ctx.activatingPlayerId
    );
  if (!isDemand && execPlayerId !== ctx.activatingPlayerId && !afterPrompt) return;
  pushDogmaNoticeRecord(state, ctx, execPlayerId, isDemand, 'failure', reason, {
    viewerMessages: noticeOptions?.viewerMessages ?? extra?.viewerMessages,
    cards: noticeOptions?.cards,
    afterPrompt,
  });
}

export function flushStepLogsToSelfExecute(
  state: GameState,
  ctx: DogmaExecutionContext,
  step?: DogmaStep
): void {
  if (state.fastSimulation) {
    ctx.stepLogCursor = state.log.length;
    return;
  }
  const start = ctx.stepLogCursor ?? state.log.length;
  const eventId = step?.selfExecuteEventId;
  if (eventId && start < state.log.length) {
    const ev = state.selfExecuteEvents?.find((item) => item.id === eventId);
    for (let i = start; i < state.log.length; i++) {
      const entry = state.log[i];
      if (entry.fullOnly) continue;
      state.log[i] = { ...entry, selfExecuteEventId: eventId };
      if (ev) {
        ev.details.push(entry.message);
      }
    }
  }
  ctx.stepLogCursor = state.log.length;
}

export function recordChange(
  ctx: DogmaExecutionContext,
  execPlayerId: string,
  isDemand: boolean,
  changed: boolean
): void {
  if (!changed) return;
  if (
    !isDemand &&
    execPlayerId !== ctx.activatingPlayerId &&
    !ctx.teammateIds?.includes(execPlayerId)
  ) {
    ctx.anyOpponentSharedCardChange = true;
  }
}

export function makePromptId(
  state: GameState,
  ctx: DogmaExecutionContext,
  tag: string,
  playerId: string
): string {
  const phase = ctx.subState?.phase ?? 'direct';
  return `prompt_${tag}_${state.turnNumber}_${ctx.currentStepIndex}_${ctx.steps.length}_${phase}_${playerId}_${state.log.length}`;
}

export function parseSplayDirectionFromText(text: string): Exclude<SplayDirection, 'none'> | null {
  const match = /\bsplay\b[^.]*?\b(left|right|up|aslant)\b/i.exec(text);
  if (!match) return null;
  return match[1].toLowerCase() as Exclude<SplayDirection, 'none'>;
}

export function transferCardFromHandToZone(
  state: GameState,
  fromPlayerId: string,
  toZone: 'hand' | 'score',
  toPlayerId: string,
  cardInstanceId: string
): CardInstance {
  return transferCard(
    state,
    { zone: 'hand', playerId: fromPlayerId },
    { zone: toZone, playerId: toPlayerId },
    cardInstanceId
  );
}

export function recordDemandTransfer(ctx: DogmaExecutionContext, abilityIndex: number): void {
  if ((ctx.selfExecuteDepth ?? 0) > 0) return;
  if (!ctx.demandTransferredByAbility) {
    ctx.demandTransferredByAbility = {};
  }
  ctx.demandTransferredByAbility[abilityIndex] = true;
}

export function recordDemandReturn(ctx: DogmaExecutionContext, abilityIndex: number): void {
  if ((ctx.selfExecuteDepth ?? 0) > 0) return;
  if (!ctx.demandReturnedByAbility) {
    ctx.demandReturnedByAbility = {};
  }
  ctx.demandReturnedByAbility[abilityIndex] = true;
}

export function wasDemandTransferred(ctx: DogmaExecutionContext, abilityIndex: number): boolean {
  if ((ctx.selfExecuteDepth ?? 0) > 0) return false;
  return Boolean(ctx.demandTransferredByAbility?.[abilityIndex]);
}

export function wasDemandReturned(ctx: DogmaExecutionContext, abilityIndex: number): boolean {
  if ((ctx.selfExecuteDepth ?? 0) > 0) return false;
  return Boolean(ctx.demandReturnedByAbility?.[abilityIndex]);
}

export function recordPlayerReturn(ctx: DogmaExecutionContext, playerId: string, count: number): void {
  if (!ctx.returnedByPlayer) {
    ctx.returnedByPlayer = {};
  }
  ctx.returnedByPlayer[playerId] = (ctx.returnedByPlayer[playerId] ?? 0) + count;
}

export function countColorsWithIcon(board: PlayerBoard, icon: FunctionalIcon): number {
  return ALL_COLORS.filter((col) => getStackVisibleIcons(board[col])[icon] > 0).length;
}

export function findCardOwnerBoard(
  state: GameState,
  instanceId: string
): { player: PlayerState; color: CardColor } | null {
  for (const p of state.players) {
    if (p.eliminated) continue;
    for (const col of ALL_COLORS) {
      const stack = p.board[col];
      if (stack.cards.length > 0 && stack.cards[stack.cards.length - 1].instanceId === instanceId) {
        return { player: p, color: col };
      }
    }
  }
  return null;
}

export function pickTopKWithTieSplit(
  cards: readonly CardInstance[],
  k: number
): { auto: CardInstance[]; tied: CardInstance[]; needFromTied: number } {
  if (cards.length <= k) {
    return { auto: [...cards], tied: [], needFromTied: 0 };
  }
  const sorted = [...cards].sort((a, b) => b.age - a.age);
  const cutoffAge = sorted[k - 1].age;
  const auto = sorted.filter((c) => c.age > cutoffAge);
  const tied = sorted.filter((c) => c.age === cutoffAge);
  const remaining = k - auto.length;
  if (tied.length === remaining) {
    return { auto: [...auto, ...tied], tied: [], needFromTied: 0 };
  }
  return { auto, tied, needFromTied: remaining };
}

export function getSingleExtremePlayer(
  state: GameState,
  metricFn: (p: PlayerState) => number,
  mode: 'max' | 'min'
): PlayerState | null {
  const active = state.players.filter((p) => !p.eliminated);
  if (active.length === 0) return null;
  const values = active.map((p) => ({ p, val: metricFn(p) }));
  const targetVal =
    mode === 'max'
      ? Math.max(...values.map((v) => v.val))
      : Math.min(...values.map((v) => v.val));
  const winners = values.filter((v) => v.val === targetVal);
  return winners.length === 1 ? winners[0].p : null;
}

export function junkAllNonAchievementCards(state: GameState): number {
  let count = 0;
  for (const p of state.players) {
    for (const c of p.hand) {
      junkCardInstance(state, c);
      count += 1;
    }
    p.hand = [];
    for (const c of p.scorePile) {
      junkCardInstance(state, c);
      count += 1;
    }
    p.scorePile = [];
    for (const col of ALL_COLORS) {
      for (const c of p.board[col].cards) {
        junkCardInstance(state, c);
        count += 1;
      }
      p.board[col] = { color: col, cards: [], splay: 'none' };
    }
  }
  return count;
}

export function promptSplayColor(
  state: GameState,
  ctx: DogmaExecutionContext,
  execPlayer: PlayerState,
  isDemand: boolean,
  ability: CardAbility,
  splayDir: Exclude<SplayDirection, 'none'>,
  cardName?: string,
  allowedColors: readonly CardColor[] = ALL_COLORS,
  requiredCurrentSplay?: SplayDirection,
  subState?: DogmaSubState
): DogmaStepOutcome {
  const dirLabel = splayDir;
  const eligibleColors = allowedColors.filter((color) => {
    const stack = execPlayer.board[color];
    if (!canSplayStack(stack, splayDir)) return false;
    if (requiredCurrentSplay !== undefined && stack.splay !== requiredCurrentSplay) return false;
    return true;
  });
  if (eligibleColors.length === 0) {
    recordActionFailure(state, ctx, execPlayer.id, isDemand, `No eligible stack to splay ${dirLabel}.`);
    return 'completed';
  }
  const isOptional = /\bmay\b/i.test(ability.text);
  const isSharing = execPlayer.id !== ctx.activatingPlayerId && !isDemand;
  if (!isOptional && eligibleColors.length === 1 && !subState) {
    const changed = splayPlayerColor(
      state,
      execPlayer.id,
      eligibleColors[0],
      splayDir,
      isSharing ? 'Share' : 'Dogma',
      ctx.parentLogId
    );
    recordChange(ctx, execPlayer.id, isDemand, changed);
    return 'completed';
  }
  if (subState) {
    ctx.subState = subState;
  }
  const displayCard = cardName ?? ctx.sourceCardName;
  const splayWord = splayDir === 'aslant' ? 'Aslant' : splayDir[0].toUpperCase() + splayDir.slice(1);
  const colorHint = allowedColors.length === 1 ? `${COLOR_LABELS[allowedColors[0]]} ` : '';
  state.pendingPrompts.push({
    id: makePromptId(state, ctx, 'splay', execPlayer.id),
    kind: 'choose_color',
    playerId: execPlayer.id,
    title: `${isSharing ? `Share (${displayCard})` : `Dogma (${displayCard})`}: Splay ${colorHint}${splayWord}`,
    subtitle: ability.text,
    options: eligibleColors,
    allowSkip: isOptional,
    skipLabel: isOptional ? "Don't Splay" : undefined,
    splayDirection: splayDir,
  });
  return 'awaiting_prompt';
}

/**
 * Self-executes `targetCard` by checking the Chain Rule if already inside a self-execute,
 * then splicing `targetCard`'s non-demand abilities into `ctx.steps` immediately after the
 * current step so all interactive prompts resolve cleanly.
 */
export function enqueueSelfExecute(
  state: GameState,
  ctx: DogmaExecutionContext,
  execPlayer: PlayerState,
  targetCard: CardInstance,
  triggerSummary?: string
): boolean {
  const currentStep = ctx.steps[ctx.currentStepIndex];
  const currentDepth = currentStep?.selfExecuteDepth ?? ctx.selfExecuteDepth ?? 0;
  ctx.selfExecuteDepth = currentDepth;
  flushStepLogsToSelfExecute(state, ctx, currentStep);

  const chainLogStart = state.log.length;
  const ended = triggerChainRuleIfNested(state, execPlayer.id, ctx);
  if (ended || state.phase === 'gameover') {
    return true;
  }
  if (!state.fastSimulation && currentStep?.selfExecuteEventId && chainLogStart < state.log.length) {
    for (let i = chainLogStart; i < state.log.length; i++) {
      state.log[i] = { ...state.log[i], selfExecuteEventId: currentStep.selfExecuteEventId };
    }
  }
  ctx.stepLogCursor = state.log.length;

  const nonDemands = targetCard.abilities.filter((a) => !a.isDemand);
  if (nonDemands.length === 0) {
    logStep(
      state,
      ctx,
      execPlayer.id,
      false,
      `Self-executed ${targetCard.name} [${targetCard.age}] (no non-demand abilities).`
    );
    flushStepLogsToSelfExecute(state, ctx, currentStep);
    if (!state.fastSimulation) {
      if (!state.selfExecuteEvents) {
        state.selfExecuteEvents = [];
      }
      const idx = state.selfExecuteEvents.length;
      const actionLabel = getCurrentActionLabel(state);
      state.selfExecuteEvents.push({
        id: `se_${state.turnNumber}_${idx}_${targetCard.instanceId}`,
        seq: allocatePopupSeq(state),
        turn: state.turnNumber,
        ...(actionLabel ? { actionLabel } : {}),
        actorId: execPlayer.id,
        actorName: execPlayer.name,
        isSharing: execPlayer.id !== ctx.activatingPlayerId,
        sourceCardDefId: currentStep?.sourceCardDefId ?? ctx.sourceCardDefId,
        sourceCardName: currentStep?.sourceCardName ?? ctx.sourceCardName,
        ...(triggerSummary ? { triggerSummary } : {}),
        card: { ...targetCard },
        depth: currentDepth + 1,
        chainTriggered: currentDepth > 0,
        hasNonDemandAbilities: false,
        details: ['No non-demand abilities to execute (Demand effects and sharing are ignored).'],
      });
    }
    return false;
  }

  logStep(
    state,
    ctx,
    execPlayer.id,
    false,
    `Self-executing ${targetCard.name} [${targetCard.age}]...`
  );
  flushStepLogsToSelfExecute(state, ctx, currentStep);

  let selfExecuteEventId: string | undefined;
  if (!state.fastSimulation) {
    if (!state.selfExecuteEvents) {
      state.selfExecuteEvents = [];
    }
    const idx = state.selfExecuteEvents.length;
    const actionLabel = getCurrentActionLabel(state);
    selfExecuteEventId = `se_${state.turnNumber}_${idx}_${targetCard.instanceId}`;
    state.selfExecuteEvents.push({
      id: selfExecuteEventId,
      seq: allocatePopupSeq(state),
      turn: state.turnNumber,
      ...(actionLabel ? { actionLabel } : {}),
      actorId: execPlayer.id,
      actorName: execPlayer.name,
      isSharing: execPlayer.id !== ctx.activatingPlayerId,
      sourceCardDefId: currentStep?.sourceCardDefId ?? ctx.sourceCardDefId,
      sourceCardName: currentStep?.sourceCardName ?? ctx.sourceCardName,
      ...(triggerSummary ? { triggerSummary } : {}),
      card: { ...targetCard },
      depth: currentDepth + 1,
      chainTriggered: currentDepth > 0,
      hasNonDemandAbilities: true,
      details: [],
    });
  }

  const newSteps = nonDemands.map((ab) => ({
    abilityIndex: ab.index,
    executingPlayerId: execPlayer.id,
    isDemand: false,
    sourceCardDefId: targetCard.defId,
    sourceCardName: targetCard.name,
    sourceAbility: { ...ab },
    selfExecuteDepth: currentDepth + 1,
    ...(selfExecuteEventId ? { selfExecuteEventId } : {}),
  }));
  ctx.steps.splice(ctx.currentStepIndex + 1, 0, ...newSteps);
  return false;
}

/**
 * Melds or tucks multiple already-removed cards. If >= 2 share a color, pushes a `choose_order`
 * prompt so the player decides which card ends up on top (or bottom for tuck).
 */
export function applyMultiZoneWithOrderCheck(
  state: GameState,
  ctx: DogmaExecutionContext,
  execPlayer: PlayerState,
  isDemand: boolean,
  cardsToPlace: CardInstance[],
  mode: 'meld' | 'tuck',
  cardLabel: string
): DogmaStepOutcome {
  if (cardsToPlace.length === 0) {
    return 'completed';
  }
  // Group remaining cards by color
  const byColor = new Map<CardColor, CardInstance[]>();
  for (const c of cardsToPlace) {
    const arr = byColor.get(c.color) ?? [];
    arr.push(c);
    byColor.set(c.color, arr);
  }

  const remainingMulti: CardInstance[] = [];
  let firstMultiColor: CardColor | null = null;
  const placedNames: string[] = [];

  for (const [color, group] of byColor.entries()) {
    if (group.length === 1 || firstMultiColor !== null) {
      if (group.length === 1) {
        if (mode === 'meld') meldCardInstance(state, execPlayer.id, group[0]);
        else tuckCardInstance(state, execPlayer.id, group[0]);
        placedNames.push(`${group[0].name} [${group[0].age}]`);
      } else {
        remainingMulti.push(...group);
      }
    } else {
      firstMultiColor = color;
      remainingMulti.push(...group);
    }
  }

  if (placedNames.length > 0) {
    recordChange(ctx, execPlayer.id, isDemand, true);
    logStep(
      state,
      ctx,
      execPlayer.id,
      isDemand,
      `${mode === 'meld' ? 'Melded' : 'Tucked'} ${placedNames.join(', ')}.`
    );
  }

  if (firstMultiColor !== null) {
    const currentBatch = remainingMulti.filter((c) => c.color === firstMultiColor);
    const tailCards = remainingMulti.filter((c) => c.color !== firstMultiColor);
    ctx.subState = {
      phase: mode === 'meld' ? 'multi_meld_order' : 'multi_tuck_order',
      chosenColor: firstMultiColor,
      tempCards: tailCards,
    };
    state.pendingPrompts.push({
      id: makePromptId(state, ctx, `order_${mode}`, execPlayer.id),
      kind: 'choose_order',
      playerId: execPlayer.id,
      title: `${getTagPrefix(ctx, execPlayer.id, isDemand)} (${cardLabel}): Order ${firstMultiColor} Cards to ${
        mode === 'meld' ? 'Meld' : 'Tuck'
      }`,
      subtitle:
        mode === 'meld'
          ? `Melding ${currentBatch.length} ${firstMultiColor} cards onto your pile.`
          : `Tucking ${currentBatch.length} ${firstMultiColor} cards beneath your pile.`,
      cards: currentBatch,
      orderMode: mode,
    });
    return 'awaiting_prompt';
  }

  return 'completed';
}

export function resolveMultiOrderPrompt(
  state: GameState,
  ctx: DogmaExecutionContext,
  prompt: Extract<NonNullable<GameState['pendingPrompts'][number]>, { kind: 'choose_order' }>,
  action: Extract<TurnAction, { type: 'answer_prompt' }>,
  execPlayer: PlayerState,
  isDemand: boolean,
  mode: 'meld' | 'tuck',
  tailCards: CardInstance[],
  cardLabel: string
): DogmaStepOutcome {
  const orderedIds = action.orderedCardIds ?? [];
  const cardMap = new Map(prompt.cards.map((c) => [c.instanceId, c]));
  if (
    orderedIds.length !== prompt.cards.length ||
    new Set(orderedIds).size !== prompt.cards.length ||
    !orderedIds.every((id) => cardMap.has(id))
  ) {
    throw new Error('Invalid card order provided.');
  }
  const names: string[] = [];
  for (const id of orderedIds) {
    const c = cardMap.get(id)!;
    if (mode === 'meld') meldCardInstance(state, execPlayer.id, c);
    else tuckCardInstance(state, execPlayer.id, c);
    names.push(`${c.name} [${c.age}]`);
  }
  recordChange(ctx, execPlayer.id, isDemand, names.length > 0);
  logStep(
    state,
    ctx,
    execPlayer.id,
    isDemand,
    `${mode === 'meld' ? 'Melded' : 'Tucked'} in order: ${names.join(', ')}.`
  );
  if (tailCards.length > 0) {
    return applyMultiZoneWithOrderCheck(state, ctx, execPlayer, isDemand, tailCards, mode, cardLabel);
  }
  return 'completed';
}

export interface MultiReturnOptions {
  summaryPrefix?: string;
  fullSummaryPrefix?: string;
  postReturnAction?: DogmaSubState['postReturnAction'];
  publicHideNames?: boolean;
  notifyAutoReturn?: boolean;
  postReturnCard?: DogmaSubState['postReturnCard'];
  postReturnCards?: DogmaSubState['postReturnCards'];
  postReturnColor?: DogmaSubState['postReturnColor'];
  postReturnNumber?: DogmaSubState['postReturnNumber'];
  postReturnCount?: DogmaSubState['postReturnCount'];
  postReturnText?: DogmaSubState['postReturnText'];
  postReturnTargetId?: DogmaSubState['postReturnTargetId'];
  postReturnLogs?: DogmaSubState['postReturnLogs'];
  postReturnFlag?: DogmaSubState['postReturnFlag'];
  chosenValue?: DogmaSubState['chosenValue'];
}

function buildPostReturnSubStateFields(
  options?: MultiReturnOptions
): Partial<DogmaSubState> {
  if (!options) return {};
  return {
    ...(options.postReturnAction ? { postReturnAction: options.postReturnAction } : {}),
    ...(options.publicHideNames ? { publicHideNames: options.publicHideNames } : {}),
    ...(options.notifyAutoReturn ? { notifyAutoReturn: options.notifyAutoReturn } : {}),
    ...(options.postReturnCard ? { postReturnCard: options.postReturnCard } : {}),
    ...(options.postReturnCards ? { postReturnCards: [...options.postReturnCards] } : {}),
    ...(options.postReturnColor ? { postReturnColor: options.postReturnColor } : {}),
    ...(options.postReturnNumber !== undefined ? { postReturnNumber: options.postReturnNumber } : {}),
    ...(options.postReturnCount !== undefined ? { postReturnCount: options.postReturnCount } : {}),
    ...(options.postReturnText !== undefined ? { postReturnText: options.postReturnText } : {}),
    ...(options.postReturnTargetId !== undefined ? { postReturnTargetId: options.postReturnTargetId } : {}),
    ...(options.postReturnLogs ? { postReturnLogs: [...options.postReturnLogs] } : {}),
    ...(options.postReturnFlag !== undefined ? { postReturnFlag: options.postReturnFlag } : {}),
    ...(options.chosenValue !== undefined ? { chosenValue: options.chosenValue } : {}),
  };
}

/**
 * Returns multiple already-removed cards to their Age decks. If >= 2 share an age,
 * pushes a `choose_order` prompt so the player decides the bottom-of-deck order.
 */
export function applyMultiReturnWithOrderCheck(
  state: GameState,
  ctx: DogmaExecutionContext,
  execPlayer: PlayerState,
  isDemand: boolean,
  cardsToReturn: CardInstance[],
  cardLabel: string,
  options?: MultiReturnOptions
): DogmaStepOutcome {
  if (cardsToReturn.length === 0) {
    if (options?.summaryPrefix) {
      logStep(state, ctx, execPlayer.id, isDemand, `${options.summaryPrefix} Returned 0 cards.`, {
        ...(options.fullSummaryPrefix
          ? { fullMessage: `${options.fullSummaryPrefix} Returned 0 cards.` }
          : {}),
      });
    }
    return 'completed';
  }

  const byAge = new Map<Age, CardInstance[]>();
  for (const c of cardsToReturn) {
    const arr = byAge.get(c.age) ?? [];
    arr.push(c);
    byAge.set(c.age, arr);
  }

  const remainingMulti: CardInstance[] = [];
  let firstMultiAge: Age | null = null;
  const returnedCards: CardInstance[] = [];

  for (const [age, group] of byAge.entries()) {
    if (group.length === 1 || firstMultiAge !== null) {
      if (group.length === 1) {
        returnCardInstance(state, group[0]);
        returnedCards.push(group[0]);
      } else {
        remainingMulti.push(...group);
      }
    } else {
      firstMultiAge = age;
      remainingMulti.push(...group);
    }
  }

  const publicList = options?.publicHideNames
    ? formatAgeListPublic(returnedCards)
    : formatCardListPublic(state, returnedCards);
  const fullList = formatCardListFull(returnedCards);
  const pubPrefix = options?.summaryPrefix;
  const fullPrefix = options?.fullSummaryPrefix ?? pubPrefix;

  if (pubPrefix && firstMultiAge !== null) {
    if (returnedCards.length > 0) recordChange(ctx, execPlayer.id, isDemand, true);
    logStep(
      state,
      ctx,
      execPlayer.id,
      isDemand,
      `${pubPrefix}${returnedCards.length > 0 ? ` Returned ${publicList}.` : ''}`,
      {
        fullMessage: `${fullPrefix}${returnedCards.length > 0 ? ` Returned ${fullList}.` : ''}`,
      }
    );
  } else if (returnedCards.length > 0) {
    recordChange(ctx, execPlayer.id, isDemand, true);
    logStep(
      state,
      ctx,
      execPlayer.id,
      isDemand,
      `${pubPrefix ? `${pubPrefix} ` : ''}Returned ${publicList}.`,
      {
        fullMessage: `${fullPrefix ? `${fullPrefix} ` : ''}Returned ${fullList}.`,
        ...(options?.publicHideNames
          ? {
              viewerMessages: buildViewerMessagesForParticipants(
                [execPlayer.id],
                `Returned ${fullList}.`
              ),
            }
          : {}),
      }
    );
    if (options?.notifyAutoReturn && firstMultiAge === null) {
      recordActionInfo(
        state,
        ctx,
        execPlayer.id,
        isDemand,
        `Returned ${publicList}.`,
        {
          viewerMessages: buildViewerMessagesForParticipants(
            [execPlayer.id],
            `Returned ${fullList}.`
          ),
        }
      );
    }
  }

  if (firstMultiAge !== null) {
    const currentBatch = remainingMulti.filter((c) => c.age === firstMultiAge);
    const tailCards = remainingMulti.filter((c) => c.age !== firstMultiAge);
    ctx.subState = {
      phase: 'multi_return_order',
      chosenValue: firstMultiAge,
      tempCards: tailCards,
      ...buildPostReturnSubStateFields(options),
    };
    state.pendingPrompts.push({
      id: makePromptId(state, ctx, `order_ret_${firstMultiAge}`, execPlayer.id),
      kind: 'choose_order',
      playerId: execPlayer.id,
      title: `${getTagPrefix(ctx, execPlayer.id, isDemand)} (${cardLabel}): Return Age ${firstMultiAge} Cards in Order`,
      subtitle: `${
        pubPrefix ? `${pubPrefix} ` : ''
      }Returning ${currentBatch.length} Age ${firstMultiAge} cards to the bottom of the Age ${firstMultiAge} deck.`,
      cards: currentBatch,
      orderMode: 'return',
    });
    return 'awaiting_prompt';
  }

  return 'completed';
}

export function resolveMultiReturnOrderPrompt(
  state: GameState,
  ctx: DogmaExecutionContext,
  prompt: Extract<NonNullable<GameState['pendingPrompts'][number]>, { kind: 'choose_order' }>,
  action: Extract<TurnAction, { type: 'answer_prompt' }>,
  execPlayer: PlayerState,
  isDemand: boolean,
  tailCards: CardInstance[],
  cardLabel: string,
  prevSubState?: DogmaSubState
): DogmaStepOutcome {
  const orderedIds = action.orderedCardIds ?? [];
  const cardMap = new Map(prompt.cards.map((c) => [c.instanceId, c]));
  if (
    orderedIds.length !== prompt.cards.length ||
    new Set(orderedIds).size !== prompt.cards.length ||
    !orderedIds.every((id) => cardMap.has(id))
  ) {
    throw new Error('Invalid card order provided.');
  }
  const orderedCards: CardInstance[] = [];
  for (const id of orderedIds) {
    const c = cardMap.get(id)!;
    returnCardInstance(state, c);
    orderedCards.push(c);
  }
  recordChange(ctx, execPlayer.id, isDemand, orderedCards.length > 0);
  const publicHideNames = Boolean(prevSubState?.publicHideNames);
  const publicNames = publicHideNames
    ? formatAgeListPublic(orderedCards)
    : formatCardListPublic(state, orderedCards);
  const fullNames = formatCardListFull(orderedCards);
  logStep(state, ctx, execPlayer.id, isDemand, `Returned in order: ${publicNames}.`, {
    fullMessage: `Returned in order: ${fullNames}.`,
  });
  if (tailCards.length > 0) {
    return applyMultiReturnWithOrderCheck(state, ctx, execPlayer, isDemand, tailCards, cardLabel, {
      postReturnAction: prevSubState?.postReturnAction,
      publicHideNames,
      notifyAutoReturn: prevSubState?.notifyAutoReturn,
      postReturnCard: prevSubState?.postReturnCard,
      postReturnCards: prevSubState?.postReturnCards,
      postReturnColor: prevSubState?.postReturnColor,
      postReturnNumber: prevSubState?.postReturnNumber,
      postReturnCount: prevSubState?.postReturnCount,
      postReturnText: prevSubState?.postReturnText,
      postReturnTargetId: prevSubState?.postReturnTargetId,
      postReturnLogs: prevSubState?.postReturnLogs,
      postReturnFlag: prevSubState?.postReturnFlag,
    });
  }
  if (prevSubState?.notifyAutoReturn && !prevSubState?.postReturnAction) {
    recordActionInfo(state, ctx, execPlayer.id, isDemand, `Returned ${publicNames}.`, {
      viewerMessages: buildViewerMessagesForParticipants(
        [execPlayer.id],
        `Returned ${fullNames}.`
      ),
    });
  }
  return 'completed';
}

export function validateChooseCardsSelection(
  prompt: Extract<NonNullable<GameState['pendingPrompts'][number]>, { kind: 'choose_cards' }>,
  selectedIds: string[]
): void {
  const uniqueIds = Array.from(new Set(selectedIds));
  if (uniqueIds.length !== selectedIds.length) {
    throw new Error('Duplicate card IDs selected.');
  }
  for (const cid of uniqueIds) {
    if (!prompt.candidates.some((c) => c.instanceId === cid)) {
      throw new Error(`Invalid card selection: ${cid}`);
    }
  }
  const isSkipZero = prompt.allowSkip && uniqueIds.length === 0;
  if (!isSkipZero && (uniqueIds.length < prompt.min || uniqueIds.length > prompt.max)) {
    throw new Error(`Expected between ${prompt.min} and ${prompt.max} cards, got ${uniqueIds.length}.`);
  }
}

export function clearBoardColor(state: GameState, player: PlayerState, color: CardColor): number {
  const stack = player.board[color];
  const count = stack.cards.length;
  for (const c of stack.cards) {
    state.decks[c.age].push(c);
  }
  player.board[color] = { color, cards: [], splay: 'none' };
  return count;
}

export function removeScoreCardsByAge(player: PlayerState, age: number): CardInstance[] {
  const matching = player.scorePile.filter((c) => c.age === age);
  const removed: CardInstance[] = [];
  for (const c of matching) {
    removed.push(removeCardFromScore(player, c.instanceId));
  }
  return removed;
}

export function removeHandCardsByAge(player: PlayerState, age: number): CardInstance[] {
  const matching = player.hand.filter((c) => c.age === age);
  const removed: CardInstance[] = [];
  for (const c of matching) {
    removed.push(removeCardFromHand(player, c.instanceId));
  }
  return removed;
}

export function normalizePlayerStack(player: PlayerState, color: CardColor): void {
  player.board[color] = normalizeStackSplay(player.board[color]);
}

export function drawMultiple(
  state: GameState,
  playerId: string,
  count: number,
  age: number,
  destination: 'hand' | 'meld' | 'tuck' | 'score' | 'reveal_hand'
): { drawn: CardInstance[]; gameEnded: boolean } {
  const drawn: CardInstance[] = [];
  for (let i = 0; i < count; i++) {
    const res = drawCardFromAge(state, playerId, age, destination);
    if (res.gameEnded) {
      return { drawn, gameEnded: true };
    }
    if (res.card) drawn.push(res.card);
  }
  return { drawn, gameEnded: false };
}

/**
 * Evaluates a Dogma special-achievement claim, logging either the claim or
 * the exact unavailability reason (junked vs already claimed by another player).
 */
export function tryClaimSpecialAchievementFromDogma(
  state: GameState,
  ctx: DogmaExecutionContext,
  execPlayer: PlayerState,
  isDemand: boolean,
  specialId: SpecialAchievementId,
  cardName: string,
  conditionMet: boolean,
  metReason: string,
  unmetMessage: string
): boolean {
  if (!conditionMet) {
    // Decision 4: Unmet Special Achievement board conditions stay silent across all 5 cards (Monument, Empire, World, Wonder, Universe).
    logStep(state, ctx, execPlayer.id, isDemand, unmetMessage);
    return false;
  }

  const achName = SPECIAL_ACHIEVEMENTS[specialId].name;
  const status = getSpecialAchievementStatus(state, specialId);

  if (status.status === 'available') {
    const claimed = claimSpecialAchievement(state, execPlayer.id, specialId, {
      viaCardName: cardName,
    });
    recordChange(ctx, execPlayer.id, isDemand, claimed);
    if ((state.phase as string) !== 'gameover') {
      logStep(
        state,
        ctx,
        execPlayer.id,
        isDemand,
        `${metReason} — claimed Special Achievement: ${achName}!`
      );
    }
    return claimed;
  }

  if (status.status === 'junked') {
    recordActionFailure(
      state,
      ctx,
      execPlayer.id,
      isDemand,
      `${metReason} — Unavailable as ${achName} has been junked.`
    );
    return false;
  }

  recordActionFailure(
    state,
    ctx,
    execPlayer.id,
    isDemand,
    `${metReason} — ${achName} unavailable: Already claimed by ${status.playerName}.`
  );
  return false;
}
