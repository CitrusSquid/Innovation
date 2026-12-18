import { ALL_AGES, ALL_COLORS } from './constants';
import { getAllSpecialAchievementStatuses } from './keywords';
import { getHighestTopCardAge, getVisibleIconCounts } from './splay';
import type {
  ActionLogEntry,
  Age,
  CardBack,
  CardInstance,
  GameState,
  PlayerState,
  PlayerView,
  PublicPlayerView,
} from './types';

function projectActionLog(
  log: ReadonlyArray<ActionLogEntry>,
  viewerId: string,
  showFullChronicle: boolean,
  showAiDecisions: boolean
): ActionLogEntry[] {
  if (showFullChronicle) {
    return log.map(({ fullMessage, viewerMessages: _vm, fullOnly: _fo, tdEval, ...rest }) => ({
      ...rest,
      message: fullMessage ?? rest.message,
      ...(showAiDecisions && tdEval ? { tdEval } : {}),
    }));
  }
  return log
    .filter((entry) => !entry.fullOnly)
    .map(({ fullMessage: _fm, viewerMessages, fullOnly: _fo, tdEval, ...rest }) => ({
      ...rest,
      message: viewerMessages?.[viewerId] ?? rest.message,
      ...(showAiDecisions && tdEval ? { tdEval } : {}),
    }));
}

function toBack(
  card: CardInstance,
  revealHidden: boolean,
  anonymizedId: string
): CardBack {
  return {
    instanceId: revealHidden ? card.instanceId : anonymizedId,
    age: card.age,
    set: card.set,
  };
}

function redactHiddenCard(card: CardInstance, idx: number): CardInstance {
  return {
    instanceId: `hidden_card_${idx}`,
    defId: `HIDDEN_${card.age}`,
    age: card.age,
    set: card.set,
    name: `Card [${card.age}]`,
    color: 'red',
    icons: {
      tl: 'hexagon',
      bl: 'hexagon',
      bc: 'hexagon',
      br: 'hexagon',
    },
    featuredIcon: 'tower',
    abilities: [],
    isPlaceholder: true,
  };
}

function toPublicPlayerView(player: PlayerState, revealHidden: boolean): PublicPlayerView {
  return {
    id: player.id,
    name: player.name,
    isAI: player.isAI,
    aiBackend: player.aiBackend,
    teamId: player.teamId,
    eliminated: player.eliminated,
    handCount: player.hand.length,
    handBacks: player.hand.map((c, idx) =>
      toBack(c, revealHidden, `back_hand_${player.id}_${idx}`)
    ),
    board: {
      red: { ...player.board.red, cards: [...player.board.red.cards] },
      yellow: { ...player.board.yellow, cards: [...player.board.yellow.cards] },
      green: { ...player.board.green, cards: [...player.board.green.cards] },
      blue: { ...player.board.blue, cards: [...player.board.blue.cards] },
      purple: { ...player.board.purple, cards: [...player.board.purple.cards] },
    },
    visibleIcons: getVisibleIconCounts(player.board),
    highestTopAge: getHighestTopCardAge(player.board),
    scoreCount: player.scorePile.length,
    scoreTotal: player.scorePile.reduce((sum, c) => sum + c.age, 0),
    scoreBacks: player.scorePile.map((c, idx) =>
      toBack(c, revealHidden, `back_score_${player.id}_${idx}`)
    ),
    achievementCount: player.achievements.length,
    achievementBacks: player.achievements.map((ach, idx) => ({
      id:
        revealHidden || ach.kind === 'special'
          ? ach.id
          : `ach_back_${player.id}_${ach.kind}_${idx}`,
      kind: ach.kind,
      age: ach.age,
      specialId: ach.specialId,
      ...(ach.viaCardName ? { viaCardName: ach.viaCardName } : {}),
    })),
    ...(revealHidden
      ? {
          revealedHandCards: player.hand.map((c) => ({ ...c })),
          revealedScoreCards: player.scorePile.map((c) => ({ ...c })),
        }
      : {}),
  };
}

/**
 * Projects full authoritative GameState down to a viewer-specific PlayerView.
 * Guarantees ZERO hidden-information leakage by default:
 * - Other players' hands & score piles expose only backs (age + set), never card identities
 *   unless explicitly requested via `{ revealHidden: true }` for the UI Debug toggle.
 * - Decks, Standard Achievements, and Junk expose only backs/counts.
 */
export function projectPlayerView(
  state: GameState,
  viewerId: string,
  options?: {
    revealHidden?: boolean;
    showFullChronicle?: boolean;
    maskViewerSecrets?: boolean;
    showAiDecisions?: boolean;
  }
): PlayerView {
  const viewer = state.players.find((p) => p.id === viewerId);
  if (!viewer) {
    throw new Error(`Unknown viewerId: ${viewerId}`);
  }

  const revealHidden = Boolean(options?.revealHidden);
  const showFullChronicle = Boolean(options?.showFullChronicle);
  const showAiDecisions = Boolean(options?.showAiDecisions);
  const maskViewerSecrets = Boolean(options?.maskViewerSecrets) && !revealHidden;

  const deckCounts = {} as Record<Age, number>;
  for (const age of ALL_AGES) {
    deckCounts[age] = state.decks[age].length;
  }

  const topPrompt = state.pendingPrompts[0] ?? null;
  const pendingPromptForViewer =
    !maskViewerSecrets && topPrompt && topPrompt.playerId === viewerId ? topPrompt : null;

  let activeDogmaForViewer: PlayerView['activeDogmaForViewer'] = null;
  if (pendingPromptForViewer && state.activeDogma) {
    const d = state.activeDogma;
    const visibleIds = new Set<string>(state.revealedCardIds);
    for (const c of viewer.hand) visibleIds.add(c.instanceId);
    for (const c of viewer.scorePile) visibleIds.add(c.instanceId);
    for (const p of state.players) {
      for (const col of ALL_COLORS) {
        for (const c of p.board[col].cards) {
          visibleIds.add(c.instanceId);
        }
      }
    }
    if (pendingPromptForViewer.kind === 'choose_cards') {
      for (const c of pendingPromptForViewer.candidates) visibleIds.add(c.instanceId);
    } else if (pendingPromptForViewer.kind === 'choose_order') {
      for (const c of pendingPromptForViewer.cards) visibleIds.add(c.instanceId);
    } else if (pendingPromptForViewer.kind === 'setup_meld') {
      for (const c of pendingPromptForViewer.options) visibleIds.add(c.instanceId);
    }

    const hasRedactedTemp = Boolean(
      !revealHidden &&
        d.subState?.tempCards?.some((c) => !visibleIds.has(c.instanceId))
    );

    activeDogmaForViewer = {
      activatingPlayerId: d.activatingPlayerId,
      sourceCardDefId: d.sourceCardDefId,
      sourceCardName: d.sourceCardName,
      featuredIcon: d.featuredIcon,
      lockedAbilities: d.lockedAbilities.map((a) => ({ ...a })),
      eligibleToShareIds: [...d.eligibleToShareIds],
      vulnerableToDemandIds: [...d.vulnerableToDemandIds],
      ...(d.teammateIds ? { teammateIds: [...d.teammateIds] } : {}),
      steps: d.steps.map((s) => ({
        ...s,
        ...(s.sourceAbility ? { sourceAbility: { ...s.sourceAbility } } : {}),
      })),
      currentStepIndex: d.currentStepIndex,
      anyOpponentSharedCardChange: d.anyOpponentSharedCardChange,
      ...(d.demandTransferredByAbility
        ? { demandTransferredByAbility: { ...d.demandTransferredByAbility } }
        : {}),
      ...(d.demandReturnedByAbility
        ? { demandReturnedByAbility: { ...d.demandReturnedByAbility } }
        : {}),
      ...(d.returnedByPlayer ? { returnedByPlayer: { ...d.returnedByPlayer } } : {}),
      ...(d.subState
        ? {
            subState: {
              ...d.subState,
              ...(hasRedactedTemp ? { drawnCardLabel: undefined } : {}),
              ...(d.subState.chosenColors ? { chosenColors: [...d.subState.chosenColors] } : {}),
              ...(d.subState.tempCards
                ? {
                    tempCards: d.subState.tempCards.map((c, idx) =>
                      revealHidden || visibleIds.has(c.instanceId)
                        ? { ...c }
                        : redactHiddenCard(c, idx)
                    ),
                  }
                : {}),
              ...(d.subState.postReturnCard
                ? {
                    postReturnCard:
                      revealHidden || visibleIds.has(d.subState.postReturnCard.instanceId)
                        ? { ...d.subState.postReturnCard }
                        : redactHiddenCard(d.subState.postReturnCard, 900),
                  }
                : {}),
              ...(d.subState.postReturnCards
                ? {
                    postReturnCards: d.subState.postReturnCards.map((c, idx) =>
                      revealHidden || visibleIds.has(c.instanceId)
                        ? { ...c }
                        : redactHiddenCard(c, 1000 + idx)
                    ),
                  }
                : {}),
              ...(d.subState.postReturnLogs
                ? { postReturnLogs: [...d.subState.postReturnLogs] }
                : {}),
            },
          }
        : {}),
      selfExecuteDepth: d.selfExecuteDepth,
    };
  }

  const currentPlayer = state.players[state.currentPlayerIndex];

  const lastTurnActionsByPlayer: PlayerView['lastTurnActionsByPlayer'] = {};
  if (!state.fastSimulation && state.lastTurnActionsByPlayer) {
    for (const [pid, items] of Object.entries(state.lastTurnActionsByPlayer)) {
      lastTurnActionsByPlayer[pid] = items.map((x) => ({ ...x }));
    }
  }

  return {
    viewerId,
    ...(maskViewerSecrets ? { viewerMasked: true } : {}),
    variant: state.variant,
    controlMode: state.controlMode,
    undoMode: state.undoMode ?? 'off',
    aiAssistanceMode: state.aiAssistanceMode ?? 'off',
    phase: state.phase,
    turnNumber: state.turnNumber,
    currentPlayerId: currentPlayer.id,
    actionsRemaining: state.actionsRemaining,
    manualEndTurn: Boolean(state.manualEndTurn),
    achievementTarget: state.achievementTarget,
    viewer: {
      id: viewer.id,
      name: viewer.name,
      teamId: viewer.teamId,
      hand: maskViewerSecrets ? [] : viewer.hand.map((c) => ({ ...c })),
      board: {
        red: { ...viewer.board.red, cards: [...viewer.board.red.cards] },
        yellow: { ...viewer.board.yellow, cards: [...viewer.board.yellow.cards] },
        green: { ...viewer.board.green, cards: [...viewer.board.green.cards] },
        blue: { ...viewer.board.blue, cards: [...viewer.board.blue.cards] },
        purple: { ...viewer.board.purple, cards: [...viewer.board.purple.cards] },
      },
      visibleIcons: getVisibleIconCounts(viewer.board),
      highestTopAge: getHighestTopCardAge(viewer.board),
      scorePile: maskViewerSecrets ? [] : viewer.scorePile.map((c) => ({ ...c })),
      scoreTotal: viewer.scorePile.reduce((sum, c) => sum + c.age, 0),
      achievements: viewer.achievements.map((a, idx) =>
        revealHidden
          ? { ...a }
          : {
              id: a.kind === 'special' ? a.id : `ach_back_${viewer.id}_${a.kind}_${idx}`,
              kind: a.kind,
              ...(a.age !== undefined ? { age: a.age } : {}),
              ...(a.specialId ? { specialId: a.specialId } : {}),
              ...(a.viaCardName ? { viaCardName: a.viaCardName } : {}),
            }
      ),
    },
    players: state.players.map((p) => toPublicPlayerView(p, revealHidden)),
    deckCounts,
    standardAchievementBacks: state.standardAchievements.map((c, idx) => ({
      ...toBack(c, revealHidden, `back_std_${idx}`),
      source: 'standard',
    })),
    availableSpecialAchievements: [...state.availableSpecialAchievements],
    specialAchievementStatus: getAllSpecialAchievementStatuses(state),
    junkCount: state.junk.length,
    junkBacks: state.junk.map((c, idx) => toBack(c, revealHidden, `back_junk_${idx}`)),
    junkedStandardAges: state.junkedStandardAges ? [...state.junkedStandardAges] : [],
    pendingPromptForViewer,
    activeDogmaForViewer,
    waitingOnPlayerId: topPrompt ? topPrompt.playerId : null,
    lastTurnActionsByPlayer,
    log: state.fastSimulation
      ? []
      : projectActionLog(
          state.log,
          maskViewerSecrets ? '__public_observer__' : viewerId,
          showFullChronicle,
          showAiDecisions
        ),
    victory: state.victory,
  };
}
