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
import { ALL_AGES, ALL_COLORS } from './constants';

function toBack(card: CardInstance): CardBack {
  return {
    instanceId: card.instanceId,
    age: card.age,
    set: card.set,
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
    handBacks: player.hand.map(toBack),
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
    scoreBacks: player.scorePile.map(toBack),
    achievementCount: player.achievements.length,
    achievementBacks: player.achievements.map((ach) => ({
      id: ach.id,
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
              ...(d.subState.chosenColors ? { chosenColors: [...d.subState.chosenColors] } : {}),
              ...(d.subState.tempCards
                ? {
                    tempCards: d.subState.tempCards.map((c) =>
                      visibleIds.has(c.instanceId)
                        ? { ...c }
                        : {
                            instanceId: c.instanceId,
                            defId: `HIDDEN_${c.age}`,
                            age: c.age,
                            set: c.set,
                            name: `Card [${c.age}]`,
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
                          }
                    ),
                  }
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
      achievements: viewer.achievements.map((a) => ({ ...a })),
    },
    players: state.players.map((p) => toPublicPlayerView(p, revealHidden)),
    deckCounts,
    standardAchievementBacks: state.standardAchievements.map((c) => ({
      ...toBack(c),
      source: 'standard',
    })),
    availableSpecialAchievements: [...state.availableSpecialAchievements],
    specialAchievementStatus: getAllSpecialAchievementStatuses(state),
    junkCount: state.junk.length,
    junkBacks: state.junk.map(toBack),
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
