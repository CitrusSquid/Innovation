import {
  ALL_AGES,
  ALL_COLORS,
  formatAgeBadgesSummary,
  formatAgeNoticeSummary,
  SPECIAL_ACHIEVEMENTS,
} from './constants';
import {
  applyMultiReturnWithOrderCheck,
  applyMultiZoneWithOrderCheck,
  buildViewerMessagesForParticipants,
  clearBoardColor,
  countColorsWithIcon,
  drawMultiple,
  formatAgeListPublic,
  formatCardListFull,
  formatDrawnLabel,
  getSingleExtremePlayer,
  getTagPrefix,
  logStep,
  logStepWithNotice,
  makePromptId,
  pickTopKWithTieSplit,
  privateNoticeCard,
  promptSplayColor,
  publicNoticeCard,
  recordActionFailure,
  recordChange,
  recordDemandReturn,
  recordPlayerReturn,
  removeScoreCardsByAge,
  type DogmaStepOutcome,
} from './dogmaHelpers';
import {
  computeScoreTotal,
  drawCardFromAge,
  exchangeCards,
  getJunkedSpecialAchievements,
  getOpponents,
  getPlayer,
  junkDeck,
  junkSpecialAchievement,
  junkStandardAchievementByAge,
  markCardRevealed,
  meldCardInstance,
  removeBottomCardFromBoard,
  removeCardFromHand,
  removeCardFromScore,
  removeTopCardFromBoard,
  resolveCardEffectVictory,
  restoreSpecialAchievementFromJunk,
  returnCardInstance,
  scoreCardInstance,
  splayPlayerColor,
  transferCard,
  tuckCardInstance,
  unsplayPlayerColor,
} from './keywords';
import {
  cardHasIcon,
  getTopCard,
  getTopCards,
  getVisibleIconCounts,
} from './splay';
import type {
  Age,
  CardAbility,
  CardColor,
  CardInstance,
  DogmaExecutionContext,
  GameState,
  NoticeCardEntry,
  PlayerState,
  SpecialAchievementId,
  TurnAction,
} from './types';

function executeClassificationColor(
  state: GameState,
  ctx: DogmaExecutionContext,
  execPlayer: PlayerState,
  isDemand: boolean,
  chosenColor: CardColor,
  revealedCard?: CardInstance
): DogmaStepOutcome {
  const stolenCards: CardInstance[] = [];
  const stolenParticipants = new Set<string>([execPlayer.id]);
  for (const opp of getOpponents(state, execPlayer.id)) {
    const matching = opp.hand.filter((c) => c.color === chosenColor);
    for (const c of matching) {
      transferCard(
        state,
        { zone: 'hand', playerId: opp.id },
        { zone: 'hand', playerId: execPlayer.id },
        c.instanceId
      );
      stolenCards.push(c);
      stolenParticipants.add(opp.id);
    }
  }
  const toMeld = execPlayer.hand.filter((c) => c.color === chosenColor);
  for (const c of toMeld) {
    removeCardFromHand(execPlayer, c.instanceId);
  }
  const revealedLabel = revealedCard ? `${revealedCard.name} (${chosenColor})` : chosenColor;
  const fullStolen = stolenCards.length > 0 ? ` (${formatCardListFull(stolenCards)})` : '';
  const privateMsg = `Revealed ${revealedLabel}; transferred ${stolenCards.length} ${chosenColor} card(s)${fullStolen} from opponents' hands.`;
  const participants = Array.from(stolenParticipants);
  logStepWithNotice(
    state,
    ctx,
    execPlayer.id,
    isDemand,
    `Revealed ${revealedLabel}; transferred ${stolenCards.length} ${chosenColor} card(s) from opponents' hands.`,
    {
      fullMessage: privateMsg,
      viewerMessages: stolenCards.length > 0
        ? buildViewerMessagesForParticipants(participants, privateMsg)
        : undefined,
      cards: [
        ...(revealedCard ? [publicNoticeCard(revealedCard)] : []),
        ...stolenCards.map((c) => privateNoticeCard(c, participants)),
      ],
    }
  );
  return applyMultiZoneWithOrderCheck(state, ctx, execPlayer, isDemand, toMeld, 'meld', 'CLASSIFICATION');
}

function finishSanitationExchange(
  state: GameState,
  ctx: DogmaExecutionContext,
  victim: PlayerState,
  victimCardIds: string[],
  attackerCardId: string | null
): DogmaStepOutcome {
  const actPlayer = getPlayer(state, ctx.activatingPlayerId);
  const aIds = attackerCardId ? [attackerCardId] : [];
  if (victimCardIds.length === 0 && aIds.length === 0) {
    recordActionFailure(state, ctx, victim.id, true, 'Both hands empty (0 cards exchanged).');
    return 'completed';
  }
  const victimCards = victimCardIds
    .map((id) => victim.hand.find((c) => c.instanceId === id))
    .filter((c): c is CardInstance => Boolean(c));
  const attackerCards = aIds
    .map((id) => actPlayer.hand.find((c) => c.instanceId === id))
    .filter((c): c is CardInstance => Boolean(c));
  exchangeCards(
    state,
    { zone: 'hand', playerId: victim.id },
    victimCardIds,
    { zone: 'hand', playerId: actPlayer.id },
    aIds
  );
  const fullMsg = `Exchanged highest hand (${victimCards.length > 0 ? formatCardListFull(victimCards) : 'none'}) with ${actPlayer.name}'s lowest hand (${attackerCards.length > 0 ? formatCardListFull(attackerCards) : 'none'}).`;
  logStepWithNotice(
    state,
    ctx,
    victim.id,
    true,
    `Exchanged ${victimCardIds.length} highest hand card(s) with ${actPlayer.name}'s ${aIds.length} lowest hand card.`,
    {
      fullMessage: fullMsg,
      viewerMessages: buildViewerMessagesForParticipants([victim.id, actPlayer.id], fullMsg),
      cards: [
        ...victimCards.map((c) => privateNoticeCard(c, [victim.id, actPlayer.id])),
        ...attackerCards.map((c) => privateNoticeCard(c, [victim.id, actPlayer.id])),
      ],
    }
  );
  return 'completed';
}

function resolveSanitationAttackerSide(
  state: GameState,
  ctx: DogmaExecutionContext,
  victim: PlayerState,
  victimCardIds: string[],
  ability: CardAbility
): DogmaStepOutcome {
  const actPlayer = getPlayer(state, ctx.activatingPlayerId);
  if (actPlayer.hand.length === 0) {
    return finishSanitationExchange(state, ctx, victim, victimCardIds, null);
  }
  const minAct = Math.min(...actPlayer.hand.map((c) => c.age));
  const lowAct = actPlayer.hand.filter((c) => c.age === minAct);
  if (lowAct.length === 1) {
    return finishSanitationExchange(state, ctx, victim, victimCardIds, lowAct[0].instanceId);
  }
  const tempCards = victimCardIds
    .map((id) => victim.hand.find((c) => c.instanceId === id))
    .filter((c): c is CardInstance => Boolean(c));
  ctx.subState = { phase: 'sanitation_attacker_pick', tempCards };
  state.pendingPrompts.push({
    id: makePromptId(state, ctx, 'sanit_a', actPlayer.id),
    kind: 'choose_cards',
    playerId: actPlayer.id,
    title: `SANITATION: Choose Lowest Hand Card for ${victim.name}`,
    subtitle: ability.text,
    min: 1,
    max: 1,
    candidates: lowAct,
    sourceLabel: 'Lowest cards in your hand',
    allowSkip: false,
  });
  return 'awaiting_prompt';
}

function executeSkyscrapersOnTarget(
  state: GameState,
  ctx: DogmaExecutionContext,
  victim: PlayerState,
  target: CardInstance
): DogmaStepOutcome {
  const actPlayer = getPlayer(state, ctx.activatingPlayerId);
  transferCard(
    state,
    { zone: 'board', playerId: victim.id, color: target.color },
    { zone: 'board', playerId: actPlayer.id },
    target.instanceId
  );
  let scoredName = 'none';
  let scoredCard: CardInstance | null = null;
  if (victim.board[target.color].cards.length > 0) {
    const sc = removeTopCardFromBoard(victim, target.color);
    scoreCardInstance(state, victim.id, sc);
    scoredName = `${sc.name} [${sc.age}]`;
    scoredCard = sc;
  }
  const returnedCount = clearBoardColor(state, victim, target.color);
  let tookSkyscrapers = false;
  let skyCard: CardInstance | null = null;
  for (const p of state.players) {
    if (p.eliminated) continue;
    const topYellow = getTopCard(p.board.yellow);
    if (topYellow && topYellow.defId === 'B079') {
      transferCard(
        state,
        { zone: 'board', playerId: p.id, color: 'yellow' },
        { zone: 'hand', playerId: actPlayer.id },
        topYellow.instanceId
      );
      tookSkyscrapers = true;
      skyCard = topYellow;
      break;
    }
  }
  logStepWithNotice(
    state,
    ctx,
    victim.id,
    true,
    `Transferred ${target.name} to ${actPlayer.name}'s board; scored ${scoredName}; returned ${returnedCount} ${target.color} card(s)${
      tookSkyscrapers ? `; transferred Skyscrapers to ${actPlayer.name}'s hand` : ''
    }.`,
    {
      noticeMessage: `Transferred ${target.name} to ${actPlayer.name}'s board; scored ${
        scoredCard ? `[${scoredCard.age}]` : 'none'
      }; returned ${returnedCount} ${target.color} card(s)${
        tookSkyscrapers ? `; transferred Skyscrapers to ${actPlayer.name}'s hand` : ''
      }.`,
      cards: [
        publicNoticeCard(target),
        ...(skyCard ? [publicNoticeCard(skyCard)] : []),
      ],
    }
  );
  return 'completed';
}

function advanceRocketryStep(
  state: GameState,
  ctx: DogmaExecutionContext,
  execPlayer: PlayerState,
  isDemand: boolean,
  remainingCount: number,
  ability: CardAbility,
  hadReturned = false
): DogmaStepOutcome {
  while (remainingCount > 0) {
    const opps = getOpponents(state, execPlayer.id);
    const pairOptions: Array<{ id: string; label: string; oppId: string; age: Age }> = [];
    for (const opp of opps) {
      const countsByAge = new Map<Age, number>();
      for (const c of opp.scorePile) {
        countsByAge.set(c.age, (countsByAge.get(c.age) ?? 0) + 1);
      }
      const ages = Array.from(countsByAge.keys()).sort((a, b) => a - b);
      for (const age of ages) {
        const cnt = countsByAge.get(age)!;
        pairOptions.push({
          id: `${opp.id}::${age}`,
          label: `${opp.name}: Score card [${age}] (×${cnt})`,
          oppId: opp.id,
          age,
        });
      }
    }
    if (pairOptions.length === 0) {
      if (!hadReturned) {
        recordActionFailure(state, ctx, execPlayer.id, isDemand, 'All opponents score piles empty.');
      }
      return 'completed';
    }
    if (pairOptions.length === 1) {
      const only = pairOptions[0];
      const opp = getPlayer(state, only.oppId);
      const card = opp.scorePile.find((c) => c.age === only.age)!;
      const removed = removeCardFromScore(opp, card.instanceId);
      returnCardInstance(state, removed);
      recordChange(ctx, execPlayer.id, isDemand, true);
      const fullMsg = `Returned ${removed.name} [${removed.age}] from ${opp.name}'s score pile.`;
      logStepWithNotice(state, ctx, execPlayer.id, isDemand, `Returned a [${only.age}] from ${opp.name}'s score pile.`, {
        fullMessage: fullMsg,
        viewerMessages: buildViewerMessagesForParticipants([opp.id], fullMsg),
        noticeMessage: `Returned a [${only.age}] from ${opp.name}'s score pile.`,
      });
      remainingCount -= 1;
      hadReturned = true;
      continue;
    }
    ctx.subState = { phase: 'rocketry_pick', remainingCount };
    state.pendingPrompts.push({
      id: makePromptId(state, ctx, `rock_${remainingCount}`, execPlayer.id),
      kind: 'choose_option',
      playerId: execPlayer.id,
      title: `${getTagPrefix(ctx, execPlayer.id, isDemand)} (ROCKETRY) (${remainingCount} left)`,
      subtitle: ability.text,
      options: pairOptions.map(({ id, label }) => ({ id, label })),
    });
    return 'awaiting_prompt';
  }
  return 'completed';
}

function drawAndMeldAgeWithNotice(
  state: GameState,
  ctx: DogmaExecutionContext,
  execPlayer: PlayerState,
  isDemand: boolean,
  age: Age
): DogmaStepOutcome {
  const drawRes = drawCardFromAge(state, execPlayer.id, age, 'meld');
  if (drawRes.gameEnded) return 'gameover';
  if (drawRes.card) {
    recordChange(ctx, execPlayer.id, isDemand, true);
    logStepWithNotice(state, ctx, execPlayer.id, isDemand, `Drew & melded ${drawRes.card.name} [${drawRes.card.age}].`, {
      cards: [publicNoticeCard(drawRes.card)],
    });
  } else {
    recordActionFailure(state, ctx, execPlayer.id, isDemand, 'No cards left to draw and meld.');
  }
  return 'completed';
}

function finishVaccinationReturn(
  state: GameState,
  ctx: DogmaExecutionContext,
  victim: PlayerState,
  val: Age,
  abilityIndex: number
): DogmaStepOutcome {
  const removed = removeScoreCardsByAge(victim, val);
  for (const c of removed) returnCardInstance(state, c);
  recordDemandReturn(ctx, abilityIndex);
  const drawRes = drawCardFromAge(state, victim.id, 6, 'meld');
  if (drawRes.gameEnded) return 'gameover';
  logStepWithNotice(
    state,
    ctx,
    victim.id,
    true,
    `Returned ${removed.length} score card(s) of value [${val}] and drew & melded ${
      drawRes.card ? `${drawRes.card.name} [${drawRes.card.age}]` : '[6]'
    }.`,
    {
      cards: drawRes.card ? [publicNoticeCard(drawRes.card)] : undefined,
    }
  );
  return 'completed';
}

function finishEmancipationTransfer(
  state: GameState,
  ctx: DogmaExecutionContext,
  victim: PlayerState,
  cardId: string
): DogmaStepOutcome {
  const moved = transferCard(
    state,
    { zone: 'hand', playerId: victim.id },
    { zone: 'score', playerId: ctx.activatingPlayerId },
    cardId
  );
  const drawRes = drawCardFromAge(state, victim.id, 6, 'hand');
  if (drawRes.gameEnded) return 'gameover';
  const actName = getPlayer(state, ctx.activatingPlayerId).name;
  const victimMsg = `Transferred ${moved.name} [${moved.age}] to ${actName}'s score pile and drew ${formatDrawnLabel(drawRes)}.`;
  const attackerMsg = `Transferred ${moved.name} [${moved.age}] to ${actName}'s score pile and drew [${drawRes.drawnFromAge}].`;
  logStepWithNotice(
    state,
    ctx,
    victim.id,
    true,
    `Transferred [${moved.age}] to ${actName}'s score pile and drew [${drawRes.drawnFromAge}].`,
    {
      fullMessage: victimMsg,
      viewerMessages: {
        [victim.id]: victimMsg,
        ...(ctx.activatingPlayerId !== victim.id ? { [ctx.activatingPlayerId]: attackerMsg } : {}),
      },
      cards: [
        privateNoticeCard(moved, [victim.id, ctx.activatingPlayerId]),
        ...(drawRes.card ? [privateNoticeCard(drawRes.card, [victim.id])] : []),
      ],
    }
  );
  return 'completed';
}

function finishCombustionTransfer(
  state: GameState,
  ctx: DogmaExecutionContext,
  victim: PlayerState,
  cardIds: string[]
): DogmaStepOutcome {
  const actPlayer = getPlayer(state, ctx.activatingPlayerId);
  const ages: string[] = [];
  const movedCards: CardInstance[] = [];
  for (const cid of cardIds) {
    const moved = transferCard(
      state,
      { zone: 'score', playerId: victim.id },
      { zone: 'score', playerId: actPlayer.id },
      cid
    );
    ages.push(`[${moved.age}]`);
    movedCards.push(moved);
  }
  const fullMsg = `Transferred ${formatCardListFull(movedCards)} to ${actPlayer.name}'s score pile.`;
  logStepWithNotice(
    state,
    ctx,
    victim.id,
    true,
    `Transferred ${ages.join(', ')} to ${actPlayer.name}'s score pile.`,
    {
      fullMessage: fullMsg,
      viewerMessages: buildViewerMessagesForParticipants([victim.id, actPlayer.id], fullMsg),
      cards: movedCards.map((c) => privateNoticeCard(c, [victim.id, actPlayer.id])),
    }
  );
  return 'completed';
}

function finishExplosivesTransfer(
  state: GameState,
  ctx: DogmaExecutionContext,
  victim: PlayerState,
  cardIds: string[]
): DogmaStepOutcome {
  const movedCards: CardInstance[] = [];
  for (const cid of cardIds) {
    movedCards.push(
      transferCard(
        state,
        { zone: 'hand', playerId: victim.id },
        { zone: 'hand', playerId: ctx.activatingPlayerId },
        cid
      )
    );
  }
  let drewMsg = '';
  let fullDrewMsg = '';
  let drawnCard: CardInstance | null = null;
  if (cardIds.length > 0 && victim.hand.length === 0) {
    const drawRes = drawCardFromAge(state, victim.id, 7, 'hand');
    if (drawRes.gameEnded) return 'gameover';
    drawnCard = drawRes.card;
    drewMsg = ` and drew [${drawRes.drawnFromAge}]`;
    fullDrewMsg = ` and drew ${formatDrawnLabel(drawRes)}`;
  }
  const actName = getPlayer(state, ctx.activatingPlayerId).name;
  const movedFull = movedCards.length > 0 ? ` (${formatCardListFull(movedCards)})` : '';
  const victimMsg = `Transferred ${cardIds.length} highest hand card(s)${movedFull} to ${actName}${fullDrewMsg}.`;
  const attackerMsg = `Transferred ${cardIds.length} highest hand card(s)${movedFull} to ${actName}${drewMsg}.`;
  logStepWithNotice(
    state,
    ctx,
    victim.id,
    true,
    `Transferred ${cardIds.length} highest hand card(s) to ${actName}${drewMsg}.`,
    {
      fullMessage: victimMsg,
      viewerMessages: {
        [victim.id]: victimMsg,
        ...(ctx.activatingPlayerId !== victim.id ? { [ctx.activatingPlayerId]: attackerMsg } : {}),
      },
      cards: [
        ...movedCards.map((c) => privateNoticeCard(c, [victim.id, ctx.activatingPlayerId])),
        ...(drawnCard ? [privateNoticeCard(drawnCard, [victim.id])] : []),
      ],
    }
  );
  return 'completed';
}

function finishMobilityTransfer(
  state: GameState,
  ctx: DogmaExecutionContext,
  victim: PlayerState,
  targets: CardInstance[]
): DogmaStepOutcome {
  for (const c of targets) {
    transferCard(
      state,
      { zone: 'board', playerId: victim.id, color: c.color },
      { zone: 'score', playerId: ctx.activatingPlayerId },
      c.instanceId
    );
  }
  const drawRes = drawCardFromAge(state, victim.id, 8, 'hand');
  if (drawRes.gameEnded) return 'gameover';
  const actName = getPlayer(state, ctx.activatingPlayerId).name;
  const targetNames = targets.map((c) => c.name).join(', ');
  const fullMsg = `Transferred ${targetNames} to ${actName}'s score pile and drew ${formatDrawnLabel(drawRes)}.`;
  logStepWithNotice(
    state,
    ctx,
    victim.id,
    true,
    `Transferred ${targetNames} to ${actName}'s score pile and drew [${drawRes.drawnFromAge}].`,
    {
      fullMessage: fullMsg,
      viewerMessages: buildViewerMessagesForParticipants([victim.id], fullMsg),
      cards: [
        ...targets.map(publicNoticeCard),
        ...(drawRes.card ? [privateNoticeCard(drawRes.card, [victim.id])] : []),
      ],
    }
  );
  return 'completed';
}

function finishCorporationsTransfer(
  state: GameState,
  ctx: DogmaExecutionContext,
  victim: PlayerState,
  target: CardInstance
): DogmaStepOutcome {
  const moved = transferCard(
    state,
    { zone: 'board', playerId: victim.id, color: target.color },
    { zone: 'score', playerId: ctx.activatingPlayerId },
    target.instanceId
  );
  const drawRes = drawCardFromAge(state, victim.id, 8, 'meld');
  if (drawRes.gameEnded) return 'gameover';
  logStepWithNotice(
    state,
    ctx,
    victim.id,
    true,
    `Transferred ${moved.name} to ${getPlayer(state, ctx.activatingPlayerId).name}'s score pile and melded ${
      drawRes.card ? `${drawRes.card.name} [${drawRes.card.age}]` : '[8]'
    }.`,
    {
      cards: [
        publicNoticeCard(moved),
        ...(drawRes.card ? [publicNoticeCard(drawRes.card)] : []),
      ],
    }
  );
  return 'completed';
}

export function startDogmaStepAges6to8(
  state: GameState,
  ctx: DogmaExecutionContext,
  defId: string,
  cardName: string,
  ability: CardAbility,
  execPlayer: PlayerState,
  isDemand: boolean
): DogmaStepOutcome | null {
  const tagPrefix = getTagPrefix(ctx, execPlayer.id, isDemand);

  switch (defId) {
    // (6) INDUSTRIALIZATION [Red] B056
    case 'B056': {
      if (ability.index === 1) {
        const res = drawMultiple(state, execPlayer.id, 3, 6, 'tuck');
        if (res.gameEnded) return 'gameover';
        if (res.drawn.length > 0) recordChange(ctx, execPlayer.id, isDemand, true);
        const mostClock = getSingleExtremePlayer(
          state,
          (p) => getVisibleIconCounts(p.board).clock,
          'max'
        );
        let returnedRed: string | null = null;
        let returnedRedCard: CardInstance | null = null;
        if (mostClock?.id === execPlayer.id && execPlayer.board.red.cards.length > 0) {
          const r = removeTopCardFromBoard(execPlayer, 'red');
          returnCardInstance(state, r);
          returnedRed = `${r.name} [${r.age}]`;
          returnedRedCard = r;
        }
        if (res.drawn.length === 0 && !returnedRedCard) {
          recordActionFailure(state, ctx, execPlayer.id, isDemand, 'No cards left to draw and tuck.');
        } else {
          logStepWithNotice(
            state,
            ctx,
            execPlayer.id,
            isDemand,
            `Tucked ${res.drawn.map((c) => `${c.name} [${c.age}]`).join(', ')}${
              returnedRed ? ` and returned top Red (${returnedRed}; single most {{clock}})` : ''
            }.`,
            {
              noticeMessage: `Tucked ${res.drawn.map((c) => `${c.name} [${c.age}]`).join(', ')}${
                returnedRedCard ? ` and returned top Red ([${returnedRedCard.age}]; single most {{clock}})` : ''
              }.`,
              cards: res.drawn.map(publicNoticeCard),
            }
          );
        }
        return 'completed';
      }
      return promptSplayColor(state, ctx, execPlayer, isDemand, ability, 'right', cardName, ['red', 'purple']);
    }

    // (6) MACHINE TOOLS [Red] B057
    case 'B057': {
      const maxS = execPlayer.scorePile.length > 0 ? Math.max(...execPlayer.scorePile.map((c) => c.age)) : 0;
      const drawRes = drawCardFromAge(state, execPlayer.id, Math.max(1, maxS), 'score');
      if (drawRes.gameEnded) return 'gameover';
      if (drawRes.card) {
        recordChange(ctx, execPlayer.id, isDemand, true);
        const fullMsg = `Drew & scored ${formatDrawnLabel(drawRes)}.`;
        logStepWithNotice(state, ctx, execPlayer.id, isDemand, `Drew & scored [${drawRes.drawnFromAge}].`, {
          fullMessage: fullMsg,
          viewerMessages: buildViewerMessagesForParticipants([execPlayer.id], fullMsg),
          noticeMessage: `Drew & scored [${drawRes.drawnFromAge}].`,
        });
      } else {
        recordActionFailure(state, ctx, execPlayer.id, isDemand, 'No cards left to draw and score.');
      }
      return 'completed';
    }

    // (6) CANNING [Yellow] B058
    case 'B058': {
      if (ability.index === 1) {
        ctx.subState = { phase: 'canning_confirm' };
        state.pendingPrompts.push({
          id: makePromptId(state, ctx, 'can', execPlayer.id),
          kind: 'choose_yes_no',
          playerId: execPlayer.id,
          title: `${tagPrefix} (CANNING): Draw & Tuck [6]`,
          subtitle: ability.text,
          confirmLabel: 'Draw & Tuck [6]',
          declineLabel: 'Decline',
        });
        return 'awaiting_prompt';
      }
      return promptSplayColor(state, ctx, execPlayer, isDemand, ability, 'right', cardName, ['yellow']);
    }

    // (6) VACCINATION [Yellow] B059
    case 'B059': {
      if (ability.index === 1) {
        if (execPlayer.scorePile.length === 0) {
          recordActionFailure(state, ctx, execPlayer.id, true, 'Score pile empty.');
          return 'completed';
        }
        const ages = new Set(execPlayer.scorePile.map((c) => c.age));
        if (ages.size === 1) {
          const val = Array.from(ages)[0];
          return finishVaccinationReturn(state, ctx, execPlayer, val, 1);
        }
        ctx.subState = { phase: 'vaccination_pick' };
        state.pendingPrompts.push({
          id: makePromptId(state, ctx, 'vacc', execPlayer.id),
          kind: 'choose_cards',
          playerId: execPlayer.id,
          title: `Demand (VACCINATION): Choose Score Value to Return`,
          subtitle: ability.text,
          min: 1,
          max: 1,
          candidates: execPlayer.scorePile,
          sourceLabel: 'Your Score Pile',
          allowSkip: false,
        });
        return 'awaiting_prompt';
      }
      if (!ctx.demandReturnedByAbility?.[1]) {
        logStep(state, ctx, execPlayer.id, isDemand, 'Skipped [7] draw & meld (nothing returned on demand).');
        return 'completed';
      }
      return drawAndMeldAgeWithNotice(state, ctx, execPlayer, isDemand, 7);
    }

    // (6) CLASSIFICATION [Green] B060
    case 'B060': {
      if (execPlayer.hand.length === 0) {
        recordActionFailure(state, ctx, execPlayer.id, isDemand, 'Hand empty (nothing to reveal).');
        return 'completed';
      }
      if (execPlayer.hand.length === 1) {
        markCardRevealed(state, execPlayer.hand[0].instanceId);
        return executeClassificationColor(state, ctx, execPlayer, isDemand, execPlayer.hand[0].color, execPlayer.hand[0]);
      }
      ctx.subState = { phase: 'classification_pick' };
      state.pendingPrompts.push({
        id: makePromptId(state, ctx, 'class', execPlayer.id),
        kind: 'choose_cards',
        playerId: execPlayer.id,
        title: `${tagPrefix} (CLASSIFICATION): Reveal Card Color to Meld`,
        subtitle: ability.text,
        min: 1,
        max: 1,
        candidates: execPlayer.hand,
        sourceLabel: 'Your Hand (choose color to take & meld)',
        allowSkip: false,
      });
      return 'awaiting_prompt';
    }

    // (6) METRIC SYSTEM [Green] B061
    case 'B061': {
      if (ability.index === 1) {
        if (execPlayer.board.green.splay !== 'right') {
          recordActionFailure(state, ctx, execPlayer.id, isDemand, 'Green is not splayed right.');
          return 'completed';
        }
        return promptSplayColor(state, ctx, execPlayer, isDemand, ability, 'right', cardName);
      }
      return promptSplayColor(state, ctx, execPlayer, isDemand, ability, 'right', cardName, ['green']);
    }

    // (6) ATOMIC THEORY [Blue] B062
    case 'B062': {
      if (ability.index === 1) {
        return promptSplayColor(state, ctx, execPlayer, isDemand, ability, 'right', cardName, ['blue']);
      }
      return drawAndMeldAgeWithNotice(state, ctx, execPlayer, isDemand, 7);
    }

    // (6) ENCYCLOPEDIA [Blue] B063
    case 'B063': {
      if (ability.index === 1) {
        if (execPlayer.scorePile.length === 0) {
          recordActionFailure(state, ctx, execPlayer.id, isDemand, 'Score pile empty.');
          return 'completed';
        }
        const distinctAges = Array.from(new Set(execPlayer.scorePile.map((c) => c.age))).sort(
          (a, b) => a - b
        );
        ctx.subState = { phase: 'encyclopedia_meld_val' };
        state.pendingPrompts.push({
          id: makePromptId(state, ctx, 'encyc_m', execPlayer.id),
          kind: 'choose_option',
          playerId: execPlayer.id,
          title: `${tagPrefix} (ENCYCLOPEDIA): Meld Score Cards by Value`,
          subtitle: ability.text,
          options: [
            ...distinctAges.map((age) => {
              const count = execPlayer.scorePile.filter((c) => c.age === age).length;
              return {
                id: `age_${age}`,
                label: `Meld all [${age}] (${count} card${count > 1 ? 's' : ''})`,
              };
            }),
            { id: 'decline', label: 'Meld Nothing' },
          ],
        });
        return 'awaiting_prompt';
      }
      const availAges = ([5, 6, 7] as Age[]).filter((age) =>
        state.standardAchievements.some((c) => c.age === age)
      );
      if (availAges.length === 0) {
        recordActionFailure(state, ctx, execPlayer.id, isDemand, 'No available achievement of value 5, 6, or 7 to junk.');
        return 'completed';
      }
      ctx.subState = { phase: 'encyclopedia_junk' };
      state.pendingPrompts.push({
        id: makePromptId(state, ctx, 'encyc_j', execPlayer.id),
        kind: 'choose_option',
        playerId: execPlayer.id,
        title: `${tagPrefix} (ENCYCLOPEDIA): Junk an Achievement`,
        subtitle: ability.text,
        options: [
          ...availAges.map((age) => ({ id: `junk_${age}`, label: `Junk [${age}] Achievement` })),
          { id: 'decline', label: 'Junk Nothing' },
        ],
      });
      return 'awaiting_prompt';
    }

    // (6) DEMOCRACY [Purple] B064
    case 'B064': {
      if (execPlayer.hand.length === 0) {
        recordActionFailure(state, ctx, execPlayer.id, isDemand, 'Hand empty (returned 0 cards).');
        return 'completed';
      }
      ctx.subState = { phase: 'democracy_return' };
      state.pendingPrompts.push({
        id: makePromptId(state, ctx, 'democ', execPlayer.id),
        kind: 'choose_cards',
        playerId: execPlayer.id,
        title: `${tagPrefix} (DEMOCRACY)`,
        subtitle: ability.text,
        min: 0,
        max: execPlayer.hand.length,
        candidates: execPlayer.hand,
        sourceLabel: 'Your Hand (scores [8] if strictly more than any opponent returned)',
        allowSkip: true,
        skipLabel: 'Return None',
        orderMode: 'return',
      });
      return 'awaiting_prompt';
    }

    // (6) EMANCIPATION [Purple] B065
    case 'B065': {
      if (ability.index === 1) {
        if (execPlayer.hand.length === 0) {
          recordActionFailure(state, ctx, execPlayer.id, true, 'Hand empty.');
          return 'completed';
        }
        if (execPlayer.hand.length === 1) {
          return finishEmancipationTransfer(state, ctx, execPlayer, execPlayer.hand[0].instanceId);
        }
        ctx.subState = { phase: 'emancipation_pick' };
        state.pendingPrompts.push({
          id: makePromptId(state, ctx, 'eman', execPlayer.id),
          kind: 'choose_cards',
          playerId: execPlayer.id,
          title: `${tagPrefix} (EMANCIPATION): Transfer Hand Card to Score`,
          subtitle: ability.text,
          min: 1,
          max: 1,
          candidates: execPlayer.hand,
          sourceLabel: 'Your Hand',
          allowSkip: false,
        });
        return 'awaiting_prompt';
      }
      return promptSplayColor(state, ctx, execPlayer, isDemand, ability, 'right', cardName, ['red', 'purple']);
    }

    // (7) COMBUSTION [Red] B066
    case 'B066': {
      if (ability.index === 1) {
        const actPlayer = getPlayer(state, ctx.activatingPlayerId);
        const crownColors = countColorsWithIcon(actPlayer.board, 'crown');
        const count = Math.min(crownColors, execPlayer.scorePile.length);
        if (count === 0) {
          recordActionFailure(state, ctx, execPlayer.id, true, 'Transferred 0 cards.');
          return 'completed';
        }
        if (execPlayer.scorePile.length <= count) {
          return finishCombustionTransfer(
            state,
            ctx,
            execPlayer,
            execPlayer.scorePile.map((c) => c.instanceId)
          );
        }
        ctx.subState = { phase: 'combustion_pick' };
        state.pendingPrompts.push({
          id: makePromptId(state, ctx, 'comb', execPlayer.id),
          kind: 'choose_cards',
          playerId: execPlayer.id,
          title: `Demand (COMBUSTION): Transfer ${count} Score Card(s)`,
          subtitle: ability.text,
          min: count,
          max: count,
          candidates: execPlayer.scorePile,
          sourceLabel: `Your Score Pile (choose ${count})`,
          allowSkip: false,
          orderMode: 'none',
        });
        return 'awaiting_prompt';
      }
      if (execPlayer.board.red.cards.length === 0) {
        recordActionFailure(state, ctx, execPlayer.id, isDemand, 'No Red card on board to return.');
        return 'completed';
      }
      const bottom = removeBottomCardFromBoard(execPlayer, 'red');
      returnCardInstance(state, bottom);
      recordChange(ctx, execPlayer.id, isDemand, true);
      logStepWithNotice(state, ctx, execPlayer.id, isDemand, `Returned bottom Red card (${bottom.name} [${bottom.age}]).`, {
        noticeMessage: `Returned bottom Red card ([${bottom.age}]).`,
      });
      return 'completed';
    }

    // (7) EXPLOSIVES [Red] B067
    case 'B067': {
      if (execPlayer.hand.length === 0) {
        recordActionFailure(state, ctx, execPlayer.id, true, 'Hand empty.');
        return 'completed';
      }
      const { auto, tied, needFromTied } = pickTopKWithTieSplit(execPlayer.hand, 3);
      if (needFromTied === 0) {
        return finishExplosivesTransfer(
          state,
          ctx,
          execPlayer,
          auto.map((c) => c.instanceId)
        );
      }
      ctx.subState = { phase: 'explosives_pick', tempCards: auto };
      state.pendingPrompts.push({
        id: makePromptId(state, ctx, 'expl', execPlayer.id),
        kind: 'choose_cards',
        playerId: execPlayer.id,
        title: `Demand (EXPLOSIVES)`,
        subtitle: ability.text,
        min: needFromTied,
        max: needFromTied,
        candidates: tied,
        sourceLabel: `Tied highest cards (${auto.length} higher already selected)`,
        allowSkip: false,
        orderMode: 'none',
      });
      return 'awaiting_prompt';
    }

    // (7) REFRIGERATION [Yellow] B068
    case 'B068': {
      if (ability.index === 1) {
        if (execPlayer.hand.length <= 1) {
          recordActionFailure(state, ctx, execPlayer.id, true, `Has ${execPlayer.hand.length} card in hand (kept all).`);
          return 'completed';
        }
        ctx.subState = { phase: 'refrigeration_keep' };
        state.pendingPrompts.push({
          id: makePromptId(state, ctx, 'refrig_k', execPlayer.id),
          kind: 'choose_cards',
          playerId: execPlayer.id,
          title: `Demand (REFRIGERATION): Choose 1 card to KEEP`,
          subtitle: ability.text,
          min: 1,
          max: 1,
          candidates: execPlayer.hand,
          sourceLabel: 'Choose 1 card to keep in hand',
          allowSkip: false,
        });
        return 'awaiting_prompt';
      }
      if (execPlayer.hand.length === 0) {
        recordActionFailure(state, ctx, execPlayer.id, isDemand, 'Hand empty (no card to score).');
        return 'completed';
      }
      ctx.subState = { phase: 'refrigeration_score' };
      state.pendingPrompts.push({
        id: makePromptId(state, ctx, 'refrig_s', execPlayer.id),
        kind: 'choose_cards',
        playerId: execPlayer.id,
        title: `${tagPrefix} (REFRIGERATION): Score a Card`,
        subtitle: ability.text,
        min: 0,
        max: 1,
        candidates: execPlayer.hand,
        sourceLabel: 'Your Hand',
        allowSkip: true,
        skipLabel: 'Score Nothing',
      });
      return 'awaiting_prompt';
    }

    // (7) SANITATION [Yellow] B069
    case 'B069': {
      if (ability.index === 1) {
        const { auto, tied, needFromTied } = pickTopKWithTieSplit(execPlayer.hand, 2);
        if (needFromTied === 0) {
          return resolveSanitationAttackerSide(
            state,
            ctx,
            execPlayer,
            auto.map((c) => c.instanceId),
            ability
          );
        }
        ctx.subState = { phase: 'sanitation_victim_pick', tempCards: auto };
        state.pendingPrompts.push({
          id: makePromptId(state, ctx, 'sanit_v', execPlayer.id),
          kind: 'choose_cards',
          playerId: execPlayer.id,
          title: `Demand (SANITATION): Choose Highest Hand Card(s)`,
          subtitle: ability.text,
          min: needFromTied,
          max: needFromTied,
          candidates: tied,
          sourceLabel: 'Tied highest cards in Hand',
          allowSkip: false,
          orderMode: 'none',
        });
        return 'awaiting_prompt';
      }
      if (state.decks[7].length === 0 && state.decks[8].length === 0) {
        recordActionFailure(state, ctx, execPlayer.id, isDemand, 'Both [7] and [8] decks already empty (junked 0 card(s)).');
        return 'completed';
      }
      ctx.subState = { phase: 'sanitation_junk' };
      state.pendingPrompts.push({
        id: makePromptId(state, ctx, 'sanit_j', execPlayer.id),
        kind: 'choose_value',
        playerId: execPlayer.id,
        title: `${tagPrefix} (SANITATION): Junk an Achievement`,
        subtitle: ability.text,
        options: [7, 8],
      });
      return 'awaiting_prompt';
    }

    // (7) BICYCLE [Green] B070
    case 'B070': {
      if (execPlayer.hand.length === 0 && execPlayer.scorePile.length === 0) {
        recordActionFailure(state, ctx, execPlayer.id, isDemand, 'Hand and score pile both empty.');
        return 'completed';
      }
      ctx.subState = { phase: 'bicycle_confirm' };
      state.pendingPrompts.push({
        id: makePromptId(state, ctx, 'bike', execPlayer.id),
        kind: 'choose_yes_no',
        playerId: execPlayer.id,
        title: `${tagPrefix} (BICYCLE)`,
        subtitle: ability.text,
        confirmLabel: 'Exchange Hand & Score Pile',
        declineLabel: 'Decline',
      });
      return 'awaiting_prompt';
    }

    // (7) ELECTRICITY [Green] B071
    case 'B071': {
      const noFactoryTops = getTopCards(execPlayer.board).filter((c) => !cardHasIcon(c, 'factory'));
      if (noFactoryTops.length === 0) {
        recordActionFailure(state, ctx, execPlayer.id, isDemand, 'No top card without {{factory}} to return.');
        return 'completed';
      }
      const names: string[] = [];
      const returnedCards: CardInstance[] = [];
      for (const c of noFactoryTops) {
        const rem = removeTopCardFromBoard(execPlayer, c.color);
        returnCardInstance(state, rem);
        names.push(`${rem.name} [${rem.age}]`);
        returnedCards.push(rem);
      }
      recordChange(ctx, execPlayer.id, isDemand, true);
      const res = drawMultiple(state, execPlayer.id, noFactoryTops.length, 8, 'hand');
      if (res.gameEnded) return 'gameover';
      const fullMsg = `Returned ${names.join(', ')} and drew ${
        res.drawn.length > 0 ? `${res.drawn.length} (${formatCardListFull(res.drawn)})` : '0 [8]'
      }.`;
      const returnedNoticeSummary = formatAgeNoticeSummary(returnedCards);
      logStepWithNotice(
        state,
        ctx,
        execPlayer.id,
        isDemand,
        `Returned ${names.join(', ')} and drew ${res.drawn.length} [8].`,
        {
          fullMessage: fullMsg,
          viewerMessages: buildViewerMessagesForParticipants([execPlayer.id], fullMsg),
          noticeMessage: `Returned ${returnedNoticeSummary} and drew ${res.drawn.length} [8].`,
          noticeViewerMessages: buildViewerMessagesForParticipants(
            [execPlayer.id],
            `Returned ${returnedNoticeSummary} and drew ${
              res.drawn.length > 0 ? `${res.drawn.length} (${formatCardListFull(res.drawn)})` : '0 [8]'
            }.`
          ),
          cards: res.drawn.map((c) => privateNoticeCard(c, [execPlayer.id])),
        }
      );
      return 'completed';
    }

    // (7) EVOLUTION [Blue] B072
    case 'B072': {
      const maxS = execPlayer.scorePile.length > 0 ? Math.max(...execPlayer.scorePile.map((c) => c.age)) : 0;
      ctx.subState = { phase: 'evolution_choice' };
      state.pendingPrompts.push({
        id: makePromptId(state, ctx, 'evol', execPlayer.id),
        kind: 'choose_option',
        playerId: execPlayer.id,
        title: `${tagPrefix} (EVOLUTION): Choose Effect`,
        subtitle: ability.text,
        options: [
          {
            id: 'score_8_return',
            label: 'Draw & score [8], then return 1 score card',
          },
          {
            id: 'draw_plus_1',
            label: `Draw a [${Math.min(11, maxS + 1)}]`,
          },
          { id: 'decline', label: 'Do nothing' },
        ],
      });
      return 'awaiting_prompt';
    }

    // (7) PUBLICATIONS [Blue] B073
    case 'B073': {
      if (ability.index === 1) {
        return promptSplayColor(state, ctx, execPlayer, isDemand, ability, 'up', cardName, ['yellow', 'blue']);
      }
      const avail = [...state.availableSpecialAchievements];
      const junked = getJunkedSpecialAchievements(state);
      if (avail.length === 0 && junked.length === 0) {
        recordActionFailure(state, ctx, execPlayer.id, isDemand, 'No available or junked special achievements to move.');
        return 'completed';
      }
      ctx.subState = { phase: 'publications_special' };
      state.pendingPrompts.push({
        id: makePromptId(state, ctx, 'pubs', execPlayer.id),
        kind: 'choose_option',
        playerId: execPlayer.id,
        title: `${tagPrefix} (PUBLICATIONS): Move Special Achievement`,
        subtitle: ability.text,
        options: [
          ...avail.map((id) => ({
            id: `junk_${id}`,
            label: `Junk ${SPECIAL_ACHIEVEMENTS[id].name}`,
          })),
          ...junked.map((id) => ({
            id: `restore_${id}`,
            label: `Restore ${SPECIAL_ACHIEVEMENTS[id].name} from Junk`,
          })),
          { id: 'decline', label: 'Do nothing' },
        ],
      });
      return 'awaiting_prompt';
    }

    // (7) LIGHTING [Purple] B074
    case 'B074': {
      if (execPlayer.hand.length === 0) {
        recordActionFailure(state, ctx, execPlayer.id, isDemand, 'Hand empty (no cards to tuck).');
        return 'completed';
      }
      const maxPick = Math.min(3, execPlayer.hand.length);
      ctx.subState = { phase: 'lighting_tuck' };
      state.pendingPrompts.push({
        id: makePromptId(state, ctx, 'light', execPlayer.id),
        kind: 'choose_cards',
        playerId: execPlayer.id,
        title: `${tagPrefix} (LIGHTING)`,
        subtitle: ability.text,
        min: 0,
        max: maxPick,
        candidates: execPlayer.hand,
        sourceLabel: 'Your Hand (scores [7] per distinct value tucked)',
        allowSkip: true,
        skipLabel: 'Tuck Nothing',
        orderMode: 'tuck',
      });
      return 'awaiting_prompt';
    }

    // (7) RAILROAD [Purple] B075
    case 'B075': {
      if (ability.index === 1) {
        if (execPlayer.hand.length === 0) {
          recordActionFailure(state, ctx, execPlayer.id, isDemand, 'Returned all 0 card(s) from hand.');
          return 'completed';
        }
        const toReturn = [...execPlayer.hand].map((c) =>
          removeCardFromHand(execPlayer, c.instanceId)
        );
        return applyMultiReturnWithOrderCheck(state, ctx, execPlayer, isDemand, toReturn, 'RAILROAD', {
          publicHideNames: true,
          notifyAutoReturn: true,
        });
      }
      if (ability.index === 2) {
        const res = drawMultiple(state, execPlayer.id, 3, 6, 'hand');
        if (res.gameEnded) return 'gameover';
        recordChange(ctx, execPlayer.id, isDemand, res.drawn.length > 0);
        if (res.drawn.length === 0) {
          recordActionFailure(state, ctx, execPlayer.id, isDemand, 'No cards left to draw.');
        } else {
          const fullMsg = `Drew ${formatCardListFull(res.drawn)}.`;
          logStepWithNotice(state, ctx, execPlayer.id, isDemand, `Drew ${res.drawn.map((c) => `[${c.age}]`).join(', ')}.`, {
            fullMessage: fullMsg,
            viewerMessages: buildViewerMessagesForParticipants([execPlayer.id], fullMsg),
            cards: res.drawn.map((c) => privateNoticeCard(c, [execPlayer.id])),
          });
        }
        return 'completed';
      }
      return promptSplayColor(state, ctx, execPlayer, isDemand, ability, 'up', cardName, ALL_COLORS, 'right');
    }

    // (8) FLIGHT [Red] B076
    case 'B076': {
      if (ability.index === 1) {
        if (execPlayer.board.red.splay !== 'up') {
          recordActionFailure(state, ctx, execPlayer.id, isDemand, 'Red is not splayed up.');
          return 'completed';
        }
        return promptSplayColor(state, ctx, execPlayer, isDemand, ability, 'up', cardName);
      }
      return promptSplayColor(state, ctx, execPlayer, isDemand, ability, 'up', cardName, ['red']);
    }

    // (8) MOBILITY [Red] B077
    case 'B077': {
      const eligible = getTopCards(execPlayer.board).filter(
        (c) => c.color !== 'red' && !cardHasIcon(c, 'factory')
      );
      if (eligible.length === 0) {
        recordActionFailure(state, ctx, execPlayer.id, true, 'No qualifying non-red top card without {{factory}}.');
        return 'completed';
      }
      const { auto, tied, needFromTied } = pickTopKWithTieSplit(eligible, 2);
      if (needFromTied === 0) {
        return finishMobilityTransfer(state, ctx, execPlayer, auto);
      }
      ctx.subState = { phase: 'mobility_pick', tempCards: auto };
      state.pendingPrompts.push({
        id: makePromptId(state, ctx, 'mob', execPlayer.id),
        kind: 'choose_cards',
        playerId: execPlayer.id,
        title: `Demand (MOBILITY)`,
        subtitle: ability.text,
        min: needFromTied,
        max: needFromTied,
        candidates: tied,
        sourceLabel: 'Tied highest non-red top cards without {{factory}}',
        allowSkip: false,
        orderMode: 'none',
      });
      return 'awaiting_prompt';
    }

    // (8) ANTIBIOTICS [Yellow] B078
    case 'B078': {
      if (execPlayer.hand.length === 0) {
        recordActionFailure(state, ctx, execPlayer.id, isDemand, 'Hand empty.');
        return 'completed';
      }
      const maxPick = Math.min(3, execPlayer.hand.length);
      ctx.subState = { phase: 'antibiotics_return' };
      state.pendingPrompts.push({
        id: makePromptId(state, ctx, 'anti', execPlayer.id),
        kind: 'choose_cards',
        playerId: execPlayer.id,
        title: `${tagPrefix} (ANTIBIOTICS)`,
        subtitle: ability.text,
        min: 0,
        max: maxPick,
        candidates: execPlayer.hand,
        sourceLabel: 'Your Hand (draws two [8] per distinct value)',
        allowSkip: true,
        skipLabel: 'Return Nothing',
        orderMode: 'return',
      });
      return 'awaiting_prompt';
    }

    // (8) SKYSCRAPERS [Yellow] B079
    case 'B079': {
      const eligible = getTopCards(execPlayer.board).filter(
        (c) => c.color !== 'yellow' && cardHasIcon(c, 'clock')
      );
      if (eligible.length === 0) {
        recordActionFailure(state, ctx, execPlayer.id, true, 'No top non-yellow card with {{clock}} on board.');
        return 'completed';
      }
      if (eligible.length === 1) {
        return executeSkyscrapersOnTarget(state, ctx, execPlayer, eligible[0]);
      }
      ctx.subState = { phase: 'skyscrapers_pick' };
      state.pendingPrompts.push({
        id: makePromptId(state, ctx, 'sky', execPlayer.id),
        kind: 'choose_cards',
        playerId: execPlayer.id,
        title: `Demand (SKYSCRAPERS)`,
        subtitle: ability.text,
        min: 1,
        max: 1,
        candidates: eligible,
        sourceLabel: 'Top non-yellow cards with {{clock}}',
        allowSkip: false,
      });
      return 'awaiting_prompt';
    }

    // (8) CORPORATIONS [Green] B080
    case 'B080': {
      if (ability.index === 1) {
        const eligible = getTopCards(execPlayer.board).filter(
          (c) => c.color !== 'green' && cardHasIcon(c, 'factory')
        );
        if (eligible.length === 0) {
          recordActionFailure(state, ctx, execPlayer.id, true, 'No top non-green card with {{factory}} on board.');
          return 'completed';
        }
        if (eligible.length === 1) {
          return finishCorporationsTransfer(state, ctx, execPlayer, eligible[0]);
        }
        ctx.subState = { phase: 'corporations_pick' };
        state.pendingPrompts.push({
          id: makePromptId(state, ctx, 'corp', execPlayer.id),
          kind: 'choose_cards',
          playerId: execPlayer.id,
          title: `Demand (CORPORATIONS): Transfer {{factory}} Card`,
          subtitle: ability.text,
          min: 1,
          max: 1,
          candidates: eligible,
          sourceLabel: 'Top non-green cards with {{factory}}',
          allowSkip: false,
        });
        return 'awaiting_prompt';
      }
      return drawAndMeldAgeWithNotice(state, ctx, execPlayer, isDemand, 8);
    }

    // (8) MASS MEDIA [Green] B081
    case 'B081': {
      if (ability.index === 1) {
        if (execPlayer.hand.length === 0) {
          recordActionFailure(state, ctx, execPlayer.id, isDemand, 'Hand empty (no card to return).');
          return 'completed';
        }
        ctx.subState = { phase: 'mass_media_return' };
        state.pendingPrompts.push({
          id: makePromptId(state, ctx, 'mass_r', execPlayer.id),
          kind: 'choose_cards',
          playerId: execPlayer.id,
          title: `${tagPrefix} (MASS MEDIA): Return a Card`,
          subtitle: ability.text,
          min: 0,
          max: 1,
          candidates: execPlayer.hand,
          sourceLabel: 'Your Hand',
          allowSkip: true,
          skipLabel: 'Return Nothing',
        });
        return 'awaiting_prompt';
      }
      return promptSplayColor(state, ctx, execPlayer, isDemand, ability, 'up', cardName, ['purple']);
    }

    // (8) QUANTUM THEORY [Blue] B082
    case 'B082': {
      if (execPlayer.hand.length === 0) {
        recordActionFailure(state, ctx, execPlayer.id, isDemand, 'Hand empty.');
        return 'completed';
      }
      const maxPick = Math.min(2, execPlayer.hand.length);
      ctx.subState = { phase: 'quantum_return' };
      state.pendingPrompts.push({
        id: makePromptId(state, ctx, 'quant', execPlayer.id),
        kind: 'choose_cards',
        playerId: execPlayer.id,
        title: `${tagPrefix} (QUANTUM THEORY)`,
        subtitle: ability.text,
        min: 0,
        max: maxPick,
        candidates: execPlayer.hand,
        sourceLabel: 'Your Hand (return 2 to draw [10] + draw & score [10])',
        allowSkip: true,
        skipLabel: 'Return Nothing',
        orderMode: 'return',
      });
      return 'awaiting_prompt';
    }

    // (8) ROCKETRY [Blue] B083
    case 'B083': {
      const clockColors = countColorsWithIcon(execPlayer.board, 'clock');
      if (clockColors === 0) {
        recordActionFailure(state, ctx, execPlayer.id, isDemand, 'No board color has {{clock}}.');
        return 'completed';
      }
      return advanceRocketryStep(state, ctx, execPlayer, isDemand, clockColors, ability);
    }

    // (8) EMPIRICISM [Purple] B084
    case 'B084': {
      if (ability.index === 1) {
        ctx.subState = { phase: 'empiricism_c1' };
        state.pendingPrompts.push({
          id: makePromptId(state, ctx, 'emp_c1', execPlayer.id),
          kind: 'choose_color',
          playerId: execPlayer.id,
          title: `${tagPrefix} (EMPIRICISM): First color`,
          subtitle: ability.text,
          options: [...ALL_COLORS],
          allowSkip: false,
        });
        return 'awaiting_prompt';
      }
      const bulbCount = getVisibleIconCounts(execPlayer.board).lightbulb;
      if (bulbCount >= 20) {
        resolveCardEffectVictory(
          state,
          [execPlayer.id],
          `${execPlayer.name} wins via Empiricism (${bulbCount} {{lightbulb}} icons)!`
        );
        return 'gameover';
      }
      logStep(state, ctx, execPlayer.id, isDemand, `Has ${bulbCount}/20 {{lightbulb}} icons.`);
      return 'completed';
    }

    // (8) SOCIALISM [Purple] B085
    case 'B085': {
      if (ability.index === 1) {
        const tops = getTopCards(execPlayer.board);
        if (tops.length === 0) {
          recordActionFailure(state, ctx, execPlayer.id, isDemand, 'No top cards on board to tuck.');
          return 'completed';
        }
        ctx.subState = { phase: 'socialism_tuck' };
        state.pendingPrompts.push({
          id: makePromptId(state, ctx, 'soc_t', execPlayer.id),
          kind: 'choose_cards',
          playerId: execPlayer.id,
          title: `${tagPrefix} (SOCIALISM): Tuck a Top Card`,
          subtitle: ability.text,
          min: 0,
          max: 1,
          candidates: tops,
          sourceLabel: 'Your top cards on board',
          allowSkip: true,
          skipLabel: 'Tuck Nothing',
        });
        return 'awaiting_prompt';
      }
      const availAges = ([8, 9, 10] as Age[]).filter((age) =>
        state.standardAchievements.some((c) => c.age === age)
      );
      if (availAges.length === 0) {
        recordActionFailure(state, ctx, execPlayer.id, isDemand, 'No available achievement of value 8, 9, or 10 to junk.');
        return 'completed';
      }
      ctx.subState = { phase: 'socialism_junk' };
      state.pendingPrompts.push({
        id: makePromptId(state, ctx, 'soc_j', execPlayer.id),
        kind: 'choose_option',
        playerId: execPlayer.id,
        title: `${tagPrefix} (SOCIALISM): Junk an Achievement`,
        subtitle: ability.text,
        options: [
          ...availAges.map((age) => ({ id: `junk_${age}`, label: `Junk [${age}] Achievement` })),
          { id: 'decline', label: 'Junk Nothing' },
        ],
      });
      return 'awaiting_prompt';
    }

    default:
      return null;
  }
}

export function resolvePromptAges6to8(
  state: GameState,
  ctx: DogmaExecutionContext,
  prompt: NonNullable<GameState['pendingPrompts'][number]>,
  action: Extract<TurnAction, { type: 'answer_prompt' }>,
  phase: string,
  prevSubState: NonNullable<DogmaExecutionContext['subState']> | null | undefined,
  stepExecPlayer: PlayerState,
  ability: CardAbility,
  isDemand: boolean
): DogmaStepOutcome | null {
  const selectedIds = action.selectedCardIds ?? [];
  const isSharing = stepExecPlayer.id !== ctx.activatingPlayerId && !isDemand;

  switch (phase) {
    case 'canning_confirm': {
      if (!action.confirmed) {
        logStep(state, ctx, stepExecPlayer.id, isDemand, 'Declined to draw and tuck a [6].');
        return 'completed';
      }
      const drawRes = drawCardFromAge(state, stepExecPlayer.id, 6, 'tuck');
      if (drawRes.gameEnded) return 'gameover';
      if (!drawRes.card) {
        recordActionFailure(state, ctx, stepExecPlayer.id, isDemand, 'No cards left to draw and tuck.');
        return 'completed';
      }
      recordChange(ctx, stepExecPlayer.id, isDemand, true);
      const noFactory = getTopCards(stepExecPlayer.board).filter((c) => !cardHasIcon(c, 'factory'));
      const scoredNames: string[] = [];
      const scoredCards: CardInstance[] = [];
      for (const c of noFactory) {
        const removed = removeTopCardFromBoard(stepExecPlayer, c.color);
        scoreCardInstance(state, stepExecPlayer.id, removed);
        scoredNames.push(`${removed.name} [${removed.age}]`);
        scoredCards.push(removed);
      }
      logStepWithNotice(
        state,
        ctx,
        stepExecPlayer.id,
        isDemand,
        `Tucked ${drawRes.card.name} [${drawRes.card.age}] and scored top card(s) without {{factory}}: ${
          scoredNames.join(', ') || 'none'
        }.`,
        {
          noticeMessage: `Tucked ${drawRes.card.name} [${drawRes.card.age}] and scored ${
            scoredCards.length > 0 ? formatAgeNoticeSummary(scoredCards) : 'none'
          } without {{factory}}.`,
          cards: [publicNoticeCard(drawRes.card)],
        }
      );
      return 'completed';
    }

    case 'vaccination_pick': {
      const picked = stepExecPlayer.scorePile.find((c) => c.instanceId === selectedIds[0])!;
      return finishVaccinationReturn(state, ctx, stepExecPlayer, picked.age, ability.index);
    }

    case 'classification_pick': {
      const picked = stepExecPlayer.hand.find((c) => c.instanceId === selectedIds[0])!;
      markCardRevealed(state, picked.instanceId);
      return executeClassificationColor(state, ctx, stepExecPlayer, isDemand, picked.color, picked);
    }

    case 'encyclopedia_meld_val': {
      if (prompt.kind !== 'choose_option' || !action.selectedOptionId) throw new Error('Must choose an option.');
      if (action.selectedOptionId === 'decline') {
        logStep(state, ctx, stepExecPlayer.id, isDemand, 'Declined to meld cards from score pile.');
        return 'completed';
      }
      const val = Number(action.selectedOptionId.slice('age_'.length)) as Age;
      const toMeld = removeScoreCardsByAge(stepExecPlayer, val);
      return applyMultiZoneWithOrderCheck(state, ctx, stepExecPlayer, isDemand, toMeld, 'meld', 'ENCYCLOPEDIA');
    }

    case 'encyclopedia_junk':
    case 'socialism_junk': {
      if (prompt.kind !== 'choose_option' || !action.selectedOptionId) throw new Error('Must choose an option.');
      if (action.selectedOptionId === 'decline') {
        logStep(state, ctx, stepExecPlayer.id, isDemand, 'Declined to junk an achievement.');
        return 'completed';
      }
      const val = Number(action.selectedOptionId.slice('junk_'.length)) as Age;
      const junked = junkStandardAchievementByAge(state, val);
      if (junked) {
        recordChange(ctx, stepExecPlayer.id, isDemand, true);
        logStep(state, ctx, stepExecPlayer.id, isDemand, `Junked Standard Achievement [${val}].`);
      }
      return 'completed';
    }

    case 'democracy_return': {
      const retCards: CardInstance[] = [];
      for (const cid of selectedIds) {
        const c = removeCardFromHand(stepExecPlayer, cid);
        returnCardInstance(state, c);
        retCards.push(c);
      }
      if (retCards.length > 0) recordChange(ctx, stepExecPlayer.id, isDemand, true);
      recordPlayerReturn(ctx, stepExecPlayer.id, retCards.length);
      const myCount = ctx.returnedByPlayer?.[stepExecPlayer.id] ?? 0;
      const opps = getOpponents(state, stepExecPlayer.id);
      const maxOpp = opps.reduce((m, o) => Math.max(m, ctx.returnedByPlayer?.[o.id] ?? 0), 0);
      let scoredMsg = '';
      let scoredFullMsg = '';
      let scoredCard: CardInstance | null = null;
      if (myCount > maxOpp) {
        const drawRes = drawCardFromAge(state, stepExecPlayer.id, 8, 'score');
        if (drawRes.gameEnded) return 'gameover';
        if (drawRes.card) {
          recordChange(ctx, stepExecPlayer.id, isDemand, true);
          scoredCard = drawRes.card;
          scoredMsg = ` and drew & scored [${drawRes.drawnFromAge}] (${myCount} > ${maxOpp})`;
          scoredFullMsg = ` and drew & scored ${formatDrawnLabel(drawRes)} (${myCount} > ${maxOpp})`;
        }
      }
      const retFullText = retCards.length > 0 ? formatCardListFull(retCards) : '0 card(s)';
      const publicMsg = `Returned ${retCards.length} card(s)${retCards.length > 0 ? ` (${formatAgeListPublic(retCards)})` : ''}${scoredMsg}.`;
      const viewerMsg = `Returned ${retFullText}${scoredFullMsg}.`;
      if (retCards.length > 0 || scoredCard) {
        const noticeRet =
          retCards.length > 0
            ? formatAgeNoticeSummary(retCards)
            : '0 card(s)';
        logStepWithNotice(state, ctx, stepExecPlayer.id, isDemand, publicMsg, {
          fullMessage: viewerMsg,
          viewerMessages: buildViewerMessagesForParticipants([stepExecPlayer.id], viewerMsg),
          noticeMessage: `Returned ${noticeRet}${scoredMsg}.`,
        });
      } else {
        logStep(state, ctx, stepExecPlayer.id, isDemand, publicMsg);
      }
      return 'completed';
    }

    case 'emancipation_pick': {
      return finishEmancipationTransfer(state, ctx, stepExecPlayer, selectedIds[0]);
    }

    case 'combustion_pick': {
      return finishCombustionTransfer(state, ctx, stepExecPlayer, selectedIds);
    }

    case 'explosives_pick': {
      const autoIds = (prevSubState?.tempCards ?? []).map((c) => c.instanceId);
      return finishExplosivesTransfer(state, ctx, stepExecPlayer, [...autoIds, ...selectedIds]);
    }

    case 'refrigeration_keep': {
      const keepId = selectedIds[0];
      const keptCard = stepExecPlayer.hand.find((c) => c.instanceId === keepId);
      const toReturn = stepExecPlayer.hand.filter((c) => c.instanceId !== keepId);
      for (const c of toReturn) {
        removeCardFromHand(stepExecPlayer, c.instanceId);
        returnCardInstance(state, c);
      }
      const fullMsg = `Kept ${keptCard ? `${keptCard.name} [${keptCard.age}]` : '1 card'} in hand and returned ${
        toReturn.length > 0 ? formatCardListFull(toReturn) : '0 card(s)'
      }.`;
      logStepWithNotice(
        state,
        ctx,
        stepExecPlayer.id,
        true,
        `Kept 1 card in hand and returned ${toReturn.length} card(s)${
          toReturn.length > 0 ? ` (${formatAgeListPublic(toReturn)})` : ''
        }.`,
        {
          fullMessage: fullMsg,
          viewerMessages: buildViewerMessagesForParticipants([stepExecPlayer.id], fullMsg),
          noticeMessage: `Kept 1 card in hand and returned ${
            toReturn.length > 0 ? formatAgeNoticeSummary(toReturn) : '0 card(s)'
          }.`,
        }
      );
      return 'completed';
    }

    case 'refrigeration_score': {
      if (selectedIds.length === 0) {
        logStep(state, ctx, stepExecPlayer.id, isDemand, 'Declined to score a card.');
        return 'completed';
      }
      const card = removeCardFromHand(stepExecPlayer, selectedIds[0]);
      scoreCardInstance(state, stepExecPlayer.id, card);
      recordChange(ctx, stepExecPlayer.id, isDemand, true);
      const fullMsg = `Scored ${card.name} [${card.age}] from hand.`;
      logStep(state, ctx, stepExecPlayer.id, isDemand, `Scored [${card.age}] from hand.`, {
        fullMessage: fullMsg,
        viewerMessages: buildViewerMessagesForParticipants([stepExecPlayer.id], fullMsg),
      });
      return 'completed';
    }

    case 'sanitation_victim_pick': {
      const autoIds = (prevSubState?.tempCards ?? []).map((c) => c.instanceId);
      return resolveSanitationAttackerSide(state, ctx, stepExecPlayer, [...autoIds, ...selectedIds], ability);
    }

    case 'sanitation_attacker_pick': {
      const vicIds = (prevSubState?.tempCards ?? []).map((c) => c.instanceId);
      return finishSanitationExchange(state, ctx, stepExecPlayer, vicIds, selectedIds[0]);
    }

    case 'sanitation_junk': {
      if (prompt.kind !== 'choose_value' || !action.selectedValue || !prompt.options.includes(action.selectedValue)) {
        throw new Error('Must choose [7] or [8].');
      }
      const cnt = junkDeck(state, action.selectedValue);
      recordChange(ctx, stepExecPlayer.id, isDemand, cnt > 0);
      if (cnt === 0) {
        recordActionFailure(
          state,
          ctx,
          stepExecPlayer.id,
          isDemand,
          `[${action.selectedValue}] deck already empty (junked 0 card(s)).`
        );
      } else {
        logStepWithNotice(
          state,
          ctx,
          stepExecPlayer.id,
          isDemand,
          `Junked ${cnt} card(s) from [${action.selectedValue}] deck.`
        );
      }
      return 'completed';
    }

    case 'bicycle_confirm': {
      if (!action.confirmed) {
        logStep(state, ctx, stepExecPlayer.id, isDemand, 'Declined to exchange hand and score pile.');
        return 'completed';
      }
      const handCards = [...stepExecPlayer.hand];
      const scoreCards = [...stepExecPlayer.scorePile];
      const hIds = handCards.map((c) => c.instanceId);
      const sIds = scoreCards.map((c) => c.instanceId);
      if (hIds.length + sIds.length === 0) {
        recordActionFailure(state, ctx, stepExecPlayer.id, isDemand, 'Hand and score pile both empty.');
        return 'completed';
      }
      exchangeCards(
        state,
        { zone: 'hand', playerId: stepExecPlayer.id },
        hIds,
        { zone: 'score', playerId: stepExecPlayer.id },
        sIds
      );
      recordChange(ctx, stepExecPlayer.id, isDemand, true);
      const fullMsg = `Exchanged hand (${handCards.length > 0 ? formatCardListFull(handCards) : 'empty'}) with score pile (${scoreCards.length > 0 ? formatCardListFull(scoreCards) : 'empty'}).`;
      logStepWithNotice(
        state,
        ctx,
        stepExecPlayer.id,
        isDemand,
        `Exchanged all ${hIds.length} hand card(s) with all ${sIds.length} score card(s).`,
        {
          fullMessage: fullMsg,
          viewerMessages: buildViewerMessagesForParticipants([stepExecPlayer.id], fullMsg),
          noticeMessage: `Exchanged hand (${
            handCards.length > 0 ? formatAgeNoticeSummary(handCards) : 'empty'
          }) with score pile (${
            scoreCards.length > 0 ? formatAgeNoticeSummary(scoreCards) : 'empty'
          }).`,
        }
      );
      return 'completed';
    }

    case 'evolution_choice': {
      if (prompt.kind !== 'choose_option' || !action.selectedOptionId) throw new Error('Must choose an option.');
      if (action.selectedOptionId === 'decline') {
        logStep(state, ctx, stepExecPlayer.id, isDemand, 'Declined Evolution.');
        return 'completed';
      }
      if (action.selectedOptionId === 'draw_plus_1') {
        const maxS =
          stepExecPlayer.scorePile.length > 0 ? Math.max(...stepExecPlayer.scorePile.map((c) => c.age)) : 0;
        const drawRes = drawCardFromAge(state, stepExecPlayer.id, Math.max(1, maxS + 1), 'hand');
        if (drawRes.gameEnded) return 'gameover';
        recordChange(ctx, stepExecPlayer.id, isDemand, Boolean(drawRes.card));
        if (drawRes.card) {
          const fullMsg = `Drew ${formatDrawnLabel(drawRes)}.`;
          logStepWithNotice(state, ctx, stepExecPlayer.id, isDemand, `Drew [${drawRes.drawnFromAge}].`, {
            fullMessage: fullMsg,
            viewerMessages: buildViewerMessagesForParticipants([stepExecPlayer.id], fullMsg),
            cards: [privateNoticeCard(drawRes.card, [stepExecPlayer.id])],
          });
        } else {
          recordActionFailure(state, ctx, stepExecPlayer.id, isDemand, 'No cards left to draw.');
        }
        return 'completed';
      }
      if (action.selectedOptionId === 'score_8_return') {
        const drawRes = drawCardFromAge(state, stepExecPlayer.id, 8, 'score');
        if (drawRes.gameEnded) return 'gameover';
        recordChange(ctx, stepExecPlayer.id, isDemand, Boolean(drawRes.card));
        if (stepExecPlayer.scorePile.length === 0) {
          recordActionFailure(state, ctx, stepExecPlayer.id, isDemand, 'No cards left to draw and score.');
          return 'completed';
        }
        if (stepExecPlayer.scorePile.length === 1) {
          const ret = removeCardFromScore(stepExecPlayer, stepExecPlayer.scorePile[0].instanceId);
          returnCardInstance(state, ret);
          const fullMsg = `Drew & scored ${drawRes.card ? formatDrawnLabel(drawRes) : '0 [8]'} and returned ${ret.name} [${ret.age}].`;
          logStepWithNotice(
            state,
            ctx,
            stepExecPlayer.id,
            isDemand,
            `Drew & scored [${drawRes.drawnFromAge}] and returned [${ret.age}].`,
            {
              fullMessage: fullMsg,
              viewerMessages: buildViewerMessagesForParticipants([stepExecPlayer.id], fullMsg),
              noticeMessage: `Drew & scored [${drawRes.drawnFromAge}] and returned [${ret.age}].`,
            }
          );
          return 'completed';
        }
        ctx.subState = {
          phase: 'evolution_return',
          chosenValue: drawRes.drawnFromAge ?? 8,
          drawnCardLabel: formatDrawnLabel(drawRes),
          tempCards: drawRes.card ? [drawRes.card] : [],
        };
        state.pendingPrompts.push({
          id: makePromptId(state, ctx, 'evol_r', stepExecPlayer.id),
          kind: 'choose_cards',
          playerId: stepExecPlayer.id,
          title: `${getTagPrefix(ctx, stepExecPlayer.id, isDemand)} (EVOLUTION): Score pile return`,
          subtitle: ability.text,
          min: 1,
          max: 1,
          candidates: stepExecPlayer.scorePile,
          sourceLabel: 'Your Score Pile',
          allowSkip: false,
        });
        return 'awaiting_prompt';
      }
      throw new Error(`Invalid option: ${action.selectedOptionId}`);
    }

    case 'evolution_return': {
      const card = removeCardFromScore(stepExecPlayer, selectedIds[0]);
      returnCardInstance(state, card);
      recordChange(ctx, stepExecPlayer.id, isDemand, true);
      const scoredAge = prevSubState?.chosenValue ?? 8;
      const scoredLabel = prevSubState?.drawnCardLabel ?? `[${scoredAge}]`;
      const scoredCard = prevSubState?.tempCards?.[0];
      const fullMsg = `Drew & scored ${scoredLabel} and returned ${card.name} [${card.age}].`;
      logStepWithNotice(
        state,
        ctx,
        stepExecPlayer.id,
        isDemand,
        `Drew & scored [${scoredAge}] and returned [${card.age}].`,
        {
          fullMessage: fullMsg,
          viewerMessages: buildViewerMessagesForParticipants([stepExecPlayer.id], fullMsg),
          noticeMessage: `Drew & scored [${scoredAge}] and returned [${card.age}].`,
        }
      );
      return 'completed';
    }

    case 'publications_special': {
      if (prompt.kind !== 'choose_option' || !action.selectedOptionId) throw new Error('Must choose an option.');
      if (action.selectedOptionId === 'decline') {
        logStep(state, ctx, stepExecPlayer.id, isDemand, 'Declined to alter special achievements.');
        return 'completed';
      }
      if (action.selectedOptionId.startsWith('junk_')) {
        const id = action.selectedOptionId.slice('junk_'.length) as SpecialAchievementId;
        if (!junkSpecialAchievement(state, id)) {
          throw new Error(`Invalid Publications option: ${action.selectedOptionId}`);
        }
        recordChange(ctx, stepExecPlayer.id, isDemand, true);
        logStep(state, ctx, stepExecPlayer.id, isDemand, `Junked special achievement ${SPECIAL_ACHIEVEMENTS[id].name}.`);
        return 'completed';
      }
      if (action.selectedOptionId.startsWith('restore_')) {
        const id = action.selectedOptionId.slice('restore_'.length) as SpecialAchievementId;
        if (!restoreSpecialAchievementFromJunk(state, id)) {
          throw new Error(`Invalid Publications option: ${action.selectedOptionId}`);
        }
        recordChange(ctx, stepExecPlayer.id, isDemand, true);
        logStep(state, ctx, stepExecPlayer.id, isDemand, `Made ${SPECIAL_ACHIEVEMENTS[id].name} available again from Junk.`);
        return 'completed';
      }
      throw new Error(`Invalid Publications option: ${action.selectedOptionId}`);
    }

    case 'lighting_tuck': {
      if (selectedIds.length === 0) {
        logStep(state, ctx, stepExecPlayer.id, isDemand, 'Declined to tuck cards.');
        return 'completed';
      }
      const ages = new Set<number>();
      const tucked: CardInstance[] = [];
      for (const cid of selectedIds) {
        const c = removeCardFromHand(stepExecPlayer, cid);
        ages.add(c.age);
        tuckCardInstance(state, stepExecPlayer.id, c);
        tucked.push(c);
      }
      recordChange(ctx, stepExecPlayer.id, isDemand, true);
      const res = drawMultiple(state, stepExecPlayer.id, ages.size, 7, 'score');
      if (res.gameEnded) return 'gameover';
      const fullMsg = `Tucked ${formatCardListFull(tucked)} (${ages.size} distinct value(s)) and scored ${
        res.drawn.length > 0 ? formatCardListFull(res.drawn) : '0 [7]'
      }.`;
      logStepWithNotice(
        state,
        ctx,
        stepExecPlayer.id,
        isDemand,
        `Tucked ${selectedIds.length} card(s) (${ages.size} distinct value(s)) and scored ${res.drawn.length} [7].`,
        {
          fullMessage: fullMsg,
          viewerMessages: buildViewerMessagesForParticipants([stepExecPlayer.id], fullMsg),
          noticeMessage: `Tucked ${formatAgeNoticeSummary(tucked)} (${ages.size} distinct value(s)) and scored ${res.drawn.length} [7].`,
        }
      );
      return 'completed';
    }

    case 'mobility_pick': {
      const auto = prevSubState?.tempCards ?? [];
      const extra = (prompt.kind === 'choose_cards'
        ? selectedIds.map((id) => prompt.candidates.find((c) => c.instanceId === id)!)
        : []);
      return finishMobilityTransfer(state, ctx, stepExecPlayer, [...auto, ...extra]);
    }

    case 'antibiotics_return': {
      if (selectedIds.length === 0) {
        logStep(state, ctx, stepExecPlayer.id, isDemand, 'Declined to return cards.');
        return 'completed';
      }
      const ages = new Set<number>();
      const retCards: CardInstance[] = [];
      for (const cid of selectedIds) {
        const c = removeCardFromHand(stepExecPlayer, cid);
        ages.add(c.age);
        returnCardInstance(state, c);
        retCards.push(c);
      }
      recordChange(ctx, stepExecPlayer.id, isDemand, true);
      const res = drawMultiple(state, stepExecPlayer.id, ages.size * 2, 8, 'hand');
      if (res.gameEnded) return 'gameover';
      const retFull = formatCardListFull(retCards);
      const fullMsg = `Returned ${retFull} (${ages.size} distinct value(s)) and drew ${
        res.drawn.length > 0 ? formatCardListFull(res.drawn) : '0 [8]'
      }.`;
      const retBadges = formatAgeBadgesSummary(retCards);
      logStepWithNotice(
        state,
        ctx,
        stepExecPlayer.id,
        isDemand,
        `Returned ${retCards.length} card(s) (${formatAgeListPublic(retCards)}; ${ages.size} distinct value(s)) and drew ${res.drawn.length} [8].`,
        {
          fullMessage: fullMsg,
          viewerMessages: buildViewerMessagesForParticipants([stepExecPlayer.id], fullMsg),
          noticeMessage: `Returned ${retCards.length} card(s) (${retBadges}; ${ages.size} distinct value(s)) and drew ${res.drawn.length} [8].`,
          noticeViewerMessages: buildViewerMessagesForParticipants(
            [stepExecPlayer.id],
            `Returned ${retCards.length} card(s) (${retBadges}; ${ages.size} distinct value(s)) and drew ${
              res.drawn.length > 0 ? formatCardListFull(res.drawn) : '0 [8]'
            }.`
          ),
          cards: res.drawn.map((c) => privateNoticeCard(c, [stepExecPlayer.id])),
        }
      );
      return 'completed';
    }

    case 'skyscrapers_pick': {
      const target = (prompt.kind === 'choose_cards'
        ? prompt.candidates.find((c) => c.instanceId === selectedIds[0])
        : undefined)!;
      return executeSkyscrapersOnTarget(state, ctx, stepExecPlayer, target);
    }

    case 'corporations_pick': {
      const target = (prompt.kind === 'choose_cards'
        ? prompt.candidates.find((c) => c.instanceId === selectedIds[0])
        : undefined)!;
      return finishCorporationsTransfer(state, ctx, stepExecPlayer, target);
    }

    case 'mass_media_return': {
      if (selectedIds.length === 0) {
        logStep(state, ctx, stepExecPlayer.id, isDemand, 'Declined to return a card.');
        return 'completed';
      }
      const card = removeCardFromHand(stepExecPlayer, selectedIds[0]);
      returnCardInstance(state, card);
      recordChange(ctx, stepExecPlayer.id, isDemand, true);
      ctx.subState = { phase: 'mass_media_value', tempCards: [card] };
      state.pendingPrompts.push({
        id: makePromptId(state, ctx, 'mass_v', stepExecPlayer.id),
        kind: 'choose_value',
        playerId: stepExecPlayer.id,
        title: `${getTagPrefix(ctx, stepExecPlayer.id, isDemand)} (MASS MEDIA): Choose value`,
        subtitle: ability.text,
        options: [...ALL_AGES],
      });
      return 'awaiting_prompt';
    }

    case 'mass_media_value': {
      if (prompt.kind !== 'choose_value' || !action.selectedValue || !ALL_AGES.includes(action.selectedValue)) {
        throw new Error('Must choose a valid value.');
      }
      const val = action.selectedValue;
      const removedCards: CardInstance[] = [];
      for (const p of state.players) {
        if (p.eliminated) continue;
        const removed = removeScoreCardsByAge(p, val);
        for (const c of removed) {
          returnCardInstance(state, c);
          removedCards.push(c);
        }
      }
      recordChange(ctx, stepExecPlayer.id, isDemand, removedCards.length > 0);
      const retHandCard = prevSubState?.tempCards?.[0];
      const publicMsg = `${retHandCard ? `Returned [${retHandCard.age}], c` : 'C'}hose [${val}] and returned ${removedCards.length} card(s) of that value from all score piles.`;
      const fullMsg = `${retHandCard ? `Returned ${retHandCard.name} [${retHandCard.age}], c` : 'C'}hose [${val}] and returned ${removedCards.length} card(s)${
        removedCards.length > 0 ? ` (${formatCardListFull(removedCards)})` : ''
      } from all score piles.`;
      logStepWithNotice(state, ctx, stepExecPlayer.id, isDemand, publicMsg, {
        fullMessage: fullMsg,
        viewerMessages: retHandCard
          ? buildViewerMessagesForParticipants(
              [stepExecPlayer.id],
              `Returned ${retHandCard.name} [${retHandCard.age}], chose [${val}] and returned ${removedCards.length} card(s) of that value from all score piles.`
            )
          : undefined,
        noticeMessage: publicMsg,
      });
      return 'completed';
    }

    case 'quantum_return': {
      if (selectedIds.length === 0) {
        logStep(state, ctx, stepExecPlayer.id, isDemand, 'Declined to return cards.');
        return 'completed';
      }
      const retCards: CardInstance[] = [];
      for (const cid of selectedIds) {
        const c = removeCardFromHand(stepExecPlayer, cid);
        returnCardInstance(state, c);
        retCards.push(c);
      }
      recordChange(ctx, stepExecPlayer.id, isDemand, true);
      if (retCards.length === 2) {
        const d1 = drawCardFromAge(state, stepExecPlayer.id, 10, 'hand');
        if (d1.gameEnded) return 'gameover';
        const d2 = drawCardFromAge(state, stepExecPlayer.id, 10, 'score');
        if (d2.gameEnded) return 'gameover';
        const fullMsg = `Returned 2 cards (${formatCardListFull(retCards)}); drew ${formatDrawnLabel(d1)} and drew & scored ${formatDrawnLabel(d2)}.`;
        const retSummary = formatAgeNoticeSummary(retCards);
        logStepWithNotice(
          state,
          ctx,
          stepExecPlayer.id,
          isDemand,
          `Returned 2 cards (${formatAgeListPublic(retCards)}); drew [${d1.drawnFromAge}] and drew & scored [${d2.drawnFromAge}].`,
          {
            fullMessage: fullMsg,
            viewerMessages: buildViewerMessagesForParticipants([stepExecPlayer.id], fullMsg),
            noticeMessage: `Returned ${retSummary}; drew [${d1.drawnFromAge}] and drew & scored [${d2.drawnFromAge}].`,
            noticeViewerMessages: buildViewerMessagesForParticipants(
              [stepExecPlayer.id],
              `Returned ${retSummary}; drew ${formatDrawnLabel(d1)} and drew & scored [${d2.drawnFromAge}].`
            ),
            cards: d1.card ? [privateNoticeCard(d1.card, [stepExecPlayer.id])] : undefined,
          }
        );
      } else {
        const fullMsg = `Returned 1 card (${formatCardListFull(retCards)}).`;
        logStep(state, ctx, stepExecPlayer.id, isDemand, `Returned 1 card (${formatAgeListPublic(retCards)}).`, {
          fullMessage: fullMsg,
          viewerMessages: buildViewerMessagesForParticipants([stepExecPlayer.id], fullMsg),
        });
      }
      return 'completed';
    }

    case 'rocketry_pick': {
      if (prompt.kind !== 'choose_option' || !action.selectedOptionId) throw new Error('Must choose an option.');
      const [oppId, ageStr] = action.selectedOptionId.split('::');
      const age = Number(ageStr) as Age;
      const opp = getPlayer(state, oppId);
      const card = opp.scorePile.find((c) => c.age === age);
      if (!card) throw new Error('Selected score card no longer available.');
      const removed = removeCardFromScore(opp, card.instanceId);
      returnCardInstance(state, removed);
      recordChange(ctx, stepExecPlayer.id, isDemand, true);
      const fullMsg = `Returned ${removed.name} [${age}] from ${opp.name}'s score pile.`;
      logStepWithNotice(state, ctx, stepExecPlayer.id, isDemand, `Returned a [${age}] from ${opp.name}'s score pile.`, {
        fullMessage: fullMsg,
        viewerMessages: buildViewerMessagesForParticipants([opp.id], fullMsg),
        noticeMessage: `Returned a [${age}] from ${opp.name}'s score pile.`,
      });
      const rem = Math.max(0, (prevSubState?.remainingCount ?? 1) - 1);
      return advanceRocketryStep(state, ctx, stepExecPlayer, isDemand, rem, ability, true);
    }

    case 'empiricism_c1': {
      if (!action.selectedColor) throw new Error('Must choose a color.');
      const remaining = ALL_COLORS.filter((c) => c !== action.selectedColor);
      ctx.subState = { phase: 'empiricism_c2', chosenColors: [action.selectedColor] };
      state.pendingPrompts.push({
        id: makePromptId(state, ctx, 'emp_c2', stepExecPlayer.id),
        kind: 'choose_color',
        playerId: stepExecPlayer.id,
        title: `${getTagPrefix(ctx, stepExecPlayer.id, isDemand)} (EMPIRICISM): Second color`,
        subtitle: ability.text,
        options: remaining,
        allowSkip: false,
      });
      return 'awaiting_prompt';
    }

    case 'empiricism_c2': {
      if (!action.selectedColor) throw new Error('Must choose a second color.');
      const chosenColors = [...(prevSubState?.chosenColors ?? []), action.selectedColor];
      const drawRes = drawCardFromAge(state, stepExecPlayer.id, 9, 'reveal_hand');
      if (drawRes.gameEnded) return 'gameover';
      if (!drawRes.card) {
        recordActionFailure(state, ctx, stepExecPlayer.id, isDemand, 'No cards left to draw and reveal.');
        return 'completed';
      }
      recordChange(ctx, stepExecPlayer.id, isDemand, true);
      const c = drawRes.card;
      if (chosenColors.includes(c.color)) {
        removeCardFromHand(stepExecPlayer, c.instanceId);
        meldCardInstance(state, stepExecPlayer.id, c);
        splayPlayerColor(
          state,
          stepExecPlayer.id,
          c.color,
          'up',
          isSharing ? 'Share' : 'Dogma',
          ctx.parentLogId
        );
        logStepWithNotice(
          state,
          ctx,
          stepExecPlayer.id,
          isDemand,
          `Chose ${chosenColors.join(' & ')}; drew & revealed ${c.name} (${c.color}) — matched! Melded & splayed ${c.color} up.`,
          { cards: [publicNoticeCard(c)] }
        );
      } else {
        unsplayPlayerColor(state, stepExecPlayer.id, c.color);
        logStepWithNotice(
          state,
          ctx,
          stepExecPlayer.id,
          isDemand,
          `Chose ${chosenColors.join(' & ')}; drew & revealed ${c.name} (${c.color}) — missed! Unsplayed ${c.color}.`,
          { cards: [publicNoticeCard(c)] }
        );
      }
      return 'completed';
    }

    case 'socialism_tuck': {
      if (selectedIds.length === 0) {
        logStep(state, ctx, stepExecPlayer.id, isDemand, 'Declined to tuck a top card.');
        return 'completed';
      }
      const target = (prompt.kind === 'choose_cards'
        ? prompt.candidates.find((c) => c.instanceId === selectedIds[0])
        : undefined)!;
      const topCard = removeTopCardFromBoard(stepExecPlayer, target.color);
      tuckCardInstance(state, stepExecPlayer.id, topCard);
      recordChange(ctx, stepExecPlayer.id, isDemand, true);
      logStep(state, ctx, stepExecPlayer.id, isDemand, `Tucked top ${topCard.name} [${topCard.age}].`);
      const handCards = [...stepExecPlayer.hand].map((c) =>
        removeCardFromHand(stepExecPlayer, c.instanceId)
      );
      return applyMultiZoneWithOrderCheck(state, ctx, stepExecPlayer, isDemand, handCards, 'tuck', 'SOCIALISM');
    }

    default:
      return null;
  }
}
