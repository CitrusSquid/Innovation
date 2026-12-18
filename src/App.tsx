import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  debugSwapHumanAndAI,
  debugTakeAnyCard,
  debugTakeOverPlayer,
  debugTriggerEndGame,
  debugUpdateMatchSeats,
} from './engine/debug';
import {
  applyAction,
  createGame,
  setGameAiAssistanceMode,
  setGameUndoMode,
  setManualEndTurn,
} from './engine/engine';
import { getCurrentActionLabel } from './engine/keywords';
import { projectPlayerView } from './engine/playerView';
import { reconstructUndoHistoryFromMatchHistory } from './engine/replay';
import { generateRandomSeed } from './engine/rng';
import {
  computeIsHorizontalView,
  loadSettings,
  saveSettings,
  shouldShowPlayerTurnPopups,
  type AppSettings,
  type ShowOpponentMovesMode,
} from './engine/settings';
import { applyColorSchemeToDocument } from './engine/themes';
import { getHighestTopCardAge, getVisibleIconCounts } from './engine/splay';
import { clearAutoMatch, clearUndoHistory, loadAutoMatch, loadUndoHistory, saveAutoMatch, saveUndoHistory } from './engine/storage';
import type { LiveAssistResult } from './engine/tdEval';
import { hasTrainedTDWeights, isTDBackend } from './engine/tdWeights';
import {
  chooseActionForBackendAsync,
  createAssistEvaluator,
  createMatchEvalRunner,
} from './utils/aiWorkerClient';
import { shouldInvalidateFairUndo } from './engine/undo';
import {
  claimCompletedDogmaNoticeGroups,
  collectSequentialPopupEvents,
  computeDogmaParticipantStatuses,
  computePrivacyCurtainContext,
  createSequentialPopupBaseline,
  flushPendingDogmaNotice,
  formatMatchChronicleText,
  projectDogmaNoticeGroupForViewer,
  type CompletedDogmaNoticeGroup,
  type DogmaFailureNoticeSummary,
  type PendingDogmaNoticeTracker,
  type SequentialPopupEvent,
} from './engine/uiHelpers';
import { BackNavigationProvider, useBackHandler } from './contexts/BackNavigationContext';
import { IconNamingProvider } from './contexts/IconNamingContext';
import { downloadTextFile } from './utils/offlineExport';
import type {
  AIAssistanceMode,
  AIBackend,
  AIDecisionTrace,
  ActionLogEntry,
  Age,
  GameConfig,
  GameState,
  SelfExecuteEvent,
  TurnAction,
  UndoMode,
} from './engine/types';
import { useDragScroll } from './hooks/useDragScroll';
import { BenchmarkModal } from './components/BenchmarkModal';
import { type MatchEvalCacheState } from './components/MatchGraphs';
import {
  AboutModal,
  AchievementPopupModal,
  AllAISetupModal,
  CardActionNoticeModal,
  CardBrowserModal,
  OpponentMoveModal,
  RulesModal,
  SaveLoadModal,
  SelfExecuteModal,
  type AchievementPopupNotice,
  type OpponentMoveNotice,
} from './components/Modals';
import { PrivacyCurtain, VictoryModal } from './components/PrivacyCurtain';
import { SettingsModal } from './components/SettingsModal';
import { TabletopView } from './components/TabletopView';
import { TitleScreen } from './components/TitleScreen';
import { UIGuideModal } from './components/UIGuideModal';

type AppPopupItem =
  | { id: string; kind: 'opponent_move'; notice: OpponentMoveNotice }
  | { id: string; kind: 'self_execute'; seq?: number; event: SelfExecuteEvent; isRecap?: boolean }
  | { id: string; kind: 'action_notice'; seq?: number; notice: DogmaFailureNoticeSummary }
  | { id: string; kind: 'achievement'; seq?: number; notice: AchievementPopupNotice };

function markPopupAsRecap(item: AppPopupItem): AppPopupItem {
  if (item.kind === 'opponent_move') {
    return { ...item, notice: { ...item.notice, isRecap: true } };
  }
  if (item.kind === 'self_execute') {
    return { ...item, isRecap: true };
  }
  if (item.kind === 'action_notice') {
    return { ...item, notice: { ...item.notice, isRecap: true } };
  }
  return { ...item, notice: { ...item.notice, isRecap: true } };
}

function toAppPopupItems(events: SequentialPopupEvent[]): AppPopupItem[] {
  return events.map((item) => {
    if (item.kind === 'self_execute') {
      return { id: `se_${item.event.id}`, kind: 'self_execute', seq: item.seq, event: item.event };
    }
    return { id: `ach_${item.notice.id}`, kind: 'achievement', seq: item.seq, notice: item.notice };
  });
}

function collectPopupItemsFromBaseline(
  baseline: ReturnType<typeof createSequentialPopupBaseline>,
  nextState: GameState,
  options: {
    showOpponentMoves: AppSettings['showOpponentMoves'];
    showHumanOpponentMoves?: AppSettings['showOpponentMoves'];
    achievementPopups: boolean;
    showPlayerTurnPopups: boolean;
    viewerId?: string;
    suppressPopups?: boolean;
  }
): AppPopupItem[] {
  return toAppPopupItems(
    collectSequentialPopupEvents(baseline, nextState, {
      showOpponentMoves: options.showOpponentMoves,
      showHumanOpponentMoves: options.showHumanOpponentMoves,
      achievementPopups: options.achievementPopups,
      showPlayerTurnPopups: options.showPlayerTurnPopups,
      viewerId: options.viewerId,
      suppressPopups: options.suppressPopups,
    })
  );
}

function sortSequentialAppPopups(items: AppPopupItem[]): AppPopupItem[] {
  return [...items].sort((a, b) => {
    const seqA = a.kind === 'opponent_move' ? Number.MAX_SAFE_INTEGER : (a.seq ?? Number.MAX_SAFE_INTEGER);
    const seqB = b.kind === 'opponent_move' ? Number.MAX_SAFE_INTEGER : (b.seq ?? Number.MAX_SAFE_INTEGER);
    return seqA - seqB;
  });
}

function buildNoticesForViewer(
  groups: CompletedDogmaNoticeGroup[],
  nextState: GameState,
  viewerId: string,
  settings: Pick<AppSettings, 'showOpponentMoves' | 'showHumanOpponentMoves'>,
  showPlayerTurnPopups: boolean
): AppPopupItem[] {
  if (!showPlayerTurnPopups || groups.length === 0) return [];
  const items: AppPopupItem[] = [];
  for (const group of groups) {
    const activator = nextState.players.find((p) => p.id === group.activatingPlayerId);
    const oppMode = activator?.isAI ? settings.showOpponentMoves : settings.showHumanOpponentMoves;
    const summary = projectDogmaNoticeGroupForViewer(group, viewerId, {
      includeDirectOpponentSteps: oppMode === 'off',
    });
    if (summary) {
      items.push({ id: summary.id, kind: 'action_notice', seq: summary.seq, notice: summary });
    }
  }
  return items;
}

function isPopupForActor(item: AppPopupItem, actorId: string, actorName: string): boolean {
  if (item.kind === 'self_execute') {
    return item.event.actorId === actorId;
  }
  if (item.kind === 'action_notice') {
    return item.notice.activatingPlayerId === actorId;
  }
  if (item.kind === 'opponent_move') {
    return item.notice.actorName === actorName;
  }
  return item.notice.playerName === actorName;
}

function buildDogmaNoticeTracker(
  prevState: GameState,
  nextState: GameState,
  actorId: string,
  color: Extract<TurnAction, { type: 'dogma' }>['color'],
  includeHumanActors = false
): PendingDogmaNoticeTracker | null {
  const actorBefore = prevState.players.find((p) => p.id === actorId);
  if (!actorBefore || (!includeHumanActors && !actorBefore.isAI)) return null;

  const stack = actorBefore.board[color];
  const topCard = stack.cards[stack.cards.length - 1];
  if (!topCard) return null;

  const featuredIcon = topCard.featuredIcon;
  const dogmaParticipants = computeDogmaParticipantStatuses(
    prevState.players.map((p) => ({
      id: p.id,
      name: p.name,
      teamId: p.teamId,
      eliminated: p.eliminated,
      visibleIcons: getVisibleIconCounts(p.board),
    })),
    actorBefore.id,
    topCard,
    prevState.variant
  );

  const parentLogId =
    nextState.activeDogma?.parentLogId ?? nextState.log[prevState.log.length]?.id ?? '';
  const actionLabel = getCurrentActionLabel(prevState);

  return {
    parentLogId,
    ...(actionLabel ? { actionLabel } : {}),
    actorId: actorBefore.id,
    actorName: actorBefore.name,
    title: `Dogma - ${topCard.name}`,
    card: topCard,
    featuredIcon,
    dogmaParticipants,
    shownLogIds: new Set<string>(),
  };
}

function trackerToNotice(
  tracker: PendingDogmaNoticeTracker,
  details: string[],
  nextState: GameState
): OpponentMoveNotice {
  return {
    id: `opp_move_${tracker.actorId}_${nextState.turnNumber}_${nextState.log.length}_${tracker.shownLogIds.size}`,
    actorName: tracker.actorName,
    kind: 'dogma',
    title: tracker.title,
    card: tracker.card,
    featuredIcon: tracker.featuredIcon,
    dogmaParticipants: tracker.dogmaParticipants,
    ...(tracker.actionLabel ? { actionLabel: tracker.actionLabel } : {}),
    details,
  };
}

function buildOpponentMoveNotice(
  prevState: GameState,
  nextState: GameState,
  actorId: string,
  action: TurnAction,
  mode: AppSettings['showOpponentMoves'],
  suppressPopups: boolean,
  viewerId?: string | null,
  includeHumanActors = false
): OpponentMoveNotice | null {
  const actorBefore = prevState.players.find((p) => p.id === actorId);
  const actorAfter = nextState.players.find((p) => p.id === actorId);
  if (
    mode !== 'full' ||
    suppressPopups ||
    !actorBefore ||
    !actorAfter ||
    (!includeHumanActors && !actorBefore.isAI)
  ) {
    return null;
  }

  const newLogs = nextState.log
    .slice(prevState.log.length)
    .filter((e) => !e.fullOnly)
    .map((e) => (viewerId ? e.viewerMessages?.[viewerId] : undefined) ?? e.message);
  const actionLabel = getCurrentActionLabel(prevState);

  if (action.type === 'meld') {
    const card = actorBefore.hand.find((c) => c.instanceId === action.cardInstanceId);
    if (!card) return null;
    return {
      id: `opp_move_${actorBefore.id}_${nextState.turnNumber}_${nextState.log.length}`,
      actorName: actorBefore.name,
      kind: 'meld',
      title: `Meld - ${card.name}`,
      card,
      ...(actionLabel ? { actionLabel } : {}),
      details: newLogs,
    };
  }

  if (action.type === 'draw') {
    const beforeIds = new Set(actorBefore.hand.map((c) => c.instanceId));
    const drawnAges: Age[] = actorAfter.hand
      .filter((c) => !beforeIds.has(c.instanceId))
      .map((c) => c.age);
    return {
      id: `opp_move_${actorBefore.id}_${nextState.turnNumber}_${nextState.log.length}`,
      actorName: actorBefore.name,
      kind: 'draw',
      title: `${actorBefore.name} Drew Card`,
      drawnAges: drawnAges.length > 0 ? drawnAges : undefined,
      ...(actionLabel ? { actionLabel } : {}),
      details: newLogs,
    };
  }

  if (action.type === 'achieve') {
    return {
      id: `opp_move_${actorBefore.id}_${nextState.turnNumber}_${nextState.log.length}`,
      actorName: actorBefore.name,
      kind: 'achieve',
      title: `${actorBefore.name} Achieved`,
      achievedAge: action.age,
      ...(actionLabel ? { actionLabel } : {}),
      details: newLogs,
    };
  }

  return null;
}

function getActiveActorId(state: GameState | null): string | null {
  if (!state || state.phase === 'gameover') return null;
  if (state.pendingPrompts.length > 0) {
    return state.pendingPrompts[0].playerId;
  }
  return state.players[state.currentPlayerIndex]?.id ?? null;
}

function isMultiHumanState(state: GameState | null): boolean {
  return Boolean(state && state.players.filter((p) => !p.isAI).length > 1);
}

const EMPTY_EVAL_CACHE: MatchEvalCacheState = {
  matchKey: '',
  totalPoints: 0,
  truePoints: [],
  perspectivePoints: [],
  trueStatus: 'idle',
  perspectiveStatus: 'idle',
};

function AppContent() {
  useDragScroll();

  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());

  const [gameState, setGameState] = useState<GameState | null>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('autostart') === '1') {
        const s = loadSettings();
        return createGame({
          variant: '1v1',
          controlMode: 'vs_ai',
          playerNames: ['Player 1', 'AI Archivist'],
          manualEndTurn: !s.autoEndTurn,
        });
      }
    }
    return null;
  });

  const [autoSavedGame, setAutoSavedGame] = useState<GameState | null>(() => loadAutoMatch());
  const [lastConfig, setLastConfig] = useState<GameConfig>({
    variant: '1v1',
    controlMode: 'vs_ai',
    undoMode: 'off',
    playerNames: ['Player 1', 'AI Archivist'],
  });

  // Modals & Popups
  const [undoStack, setUndoStack] = useState<GameState[]>([]);
  const [redoStack, setRedoStack] = useState<GameState[]>([]);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [revealedHumanId, setRevealedHumanId] = useState<string | null>(null);
  const [livePreHandoffViewerId, setLivePreHandoffViewerId] = useState<string | null>(null);
  const [lastHumanViewerId, setLastHumanViewerId] = useState<string | null>(null);
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showUIGuideModal, setShowUIGuideModal] = useState(false);
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [showCardBrowser, setShowCardBrowser] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showAboutModal, setShowAboutModal] = useState(false);
  const [aboutInitialSubView, setAboutInitialSubView] = useState<'main' | 'changelog' | 'ai'>('main');
  const [showBenchmarkModal, setShowBenchmarkModal] = useState(false);
  const [weightsVersion, setWeightsVersion] = useState(0);
  const [pendingAllAIConfig, setPendingAllAIConfig] = useState<GameConfig | null>(null);
  const [aiAutoMode, setAiAutoMode] = useState<boolean>(true);
  const [aiPaused, setAiPaused] = useState<boolean>(false);
  const [victoryHiddenForInspect, setVictoryHiddenForInspect] = useState<boolean>(false);
  const [popupQueue, setPopupQueue] = useState<AppPopupItem[]>([]);
  const [isHorizontalView, setIsHorizontalView] = useState<boolean>(() =>
    computeIsHorizontalView(
      settings.layoutMode,
      typeof window !== 'undefined' ? window.innerWidth : 1280,
      typeof window !== 'undefined' ? window.innerHeight : 800
    )
  );
  const [aiTraces, setAiTraces] = useState<AIDecisionTrace[]>([]);
  const [assistResult, setAssistResult] = useState<LiveAssistResult | null>(null);
  const [assistLoading, setAssistLoading] = useState(false);
  const [activeHint, setActiveHint] = useState<{
    stateKey: string;
    entry: ActionLogEntry;
    recommendedAction: TurnAction | null;
  } | null>(null);
  const [hintStage, setHintStage] = useState<'idle' | 'suggested' | 'confirm' | 'executing'>('idle');
  const [matchEvalCache, setMatchEvalCache] = useState<MatchEvalCacheState>(EMPTY_EVAL_CACHE);
  const [debugToast, setDebugToast] = useState<string | null>(null);
  const [chronicleMode, setChronicleMode] = useState<'full' | 'partial'>('full');
  const debugToastTimerRef = useRef<number | null>(null);
  const autoSaveTimerRef = useRef<number | null>(null);
  const pendingAutoSaveRef = useRef<GameState | null>(null);
  const assistEvaluatorRef = useRef<ReturnType<typeof createAssistEvaluator> | null>(null);
  const trueEvalRunnerRef = useRef<ReturnType<typeof createMatchEvalRunner> | null>(null);
  const perspectiveEvalRunnerRef = useRef<ReturnType<typeof createMatchEvalRunner> | null>(null);
  const activeAIDogmaTrackerRef = useRef<PendingDogmaNoticeTracker | null>(null);
  const multiHumanTrackersRef = useRef<Record<string, PendingDogmaNoticeTracker | null>>({});
  const pendingPopupsByHumanRef = useRef<Record<string, AppPopupItem[]>>({});
  const emittedFailureIdsRef = useRef<Set<string>>(new Set());
  const aiTracesByStateRef = useRef<WeakMap<GameState, AIDecisionTrace[]>>(new WeakMap());
  const aiTracesRef = useRef<AIDecisionTrace[]>(aiTraces);
  aiTracesRef.current = aiTraces;
  const gameStateRef = useRef<GameState | null>(gameState);
  gameStateRef.current = gameState;
  const undoStackRef = useRef<GameState[]>(undoStack);
  undoStackRef.current = undoStack;
  const redoStackRef = useRef<GameState[]>(redoStack);
  redoStackRef.current = redoStack;

  const persistUndoHistory = useCallback(
    (stateForMeta: GameState, nextUndo: GameState[], nextRedo: GameState[]) => {
      const sameStacks =
        nextUndo.length === 0 &&
        nextRedo.length === 0 &&
        undoStackRef.current.length === 0 &&
        redoStackRef.current.length === 0;
      undoStackRef.current = nextUndo;
      redoStackRef.current = nextRedo;
      if (!sameStacks) {
        setUndoStack(nextUndo);
        setRedoStack(nextRedo);
      }
      if (
        stateForMeta.undoMode &&
        stateForMeta.undoMode !== 'off' &&
        (stateForMeta.phase !== 'gameover' || stateForMeta.undoMode === 'full')
      ) {
        if (!sameStacks) {
          saveUndoHistory({
            seed: stateForMeta.seed,
            undoMode: stateForMeta.undoMode,
            undoStack: nextUndo,
            redoStack: nextRedo,
          });
        }
      } else {
        clearUndoHistory();
      }
    },
    []
  );

  useEffect(() => {
    applyColorSchemeToDocument(settings.colorScheme);
  }, [settings.colorScheme]);

  useEffect(() => {
    const syncLayout = () => {
      setIsHorizontalView(
        computeIsHorizontalView(settings.layoutMode, window.innerWidth, window.innerHeight)
      );
    };
    syncLayout();
    window.addEventListener('resize', syncLayout);
    return () => window.removeEventListener('resize', syncLayout);
  }, [settings.layoutMode]);

  const cancelPendingAutoSave = useCallback(() => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    pendingAutoSaveRef.current = null;
  }, []);

  const flushPendingAutoSave = useCallback(() => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    const pending = pendingAutoSaveRef.current;
    if (pending) {
      pendingAutoSaveRef.current = null;
      saveAutoMatch(pending);
    }
  }, []);

  const scheduleAutoMatchSave = useCallback((state: GameState) => {
    pendingAutoSaveRef.current = state;
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
    }
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      const latest = pendingAutoSaveRef.current;
      pendingAutoSaveRef.current = null;
      if (latest) {
        saveAutoMatch(latest);
      }
    }, 400);
  }, []);

  const clearAutoMatchAndPending = useCallback(() => {
    cancelPendingAutoSave();
    clearAutoMatch();
  }, [cancelPendingAutoSave]);

  useEffect(() => {
    const onUnload = () => flushPendingAutoSave();
    window.addEventListener('pagehide', onUnload);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('pagehide', onUnload);
      window.removeEventListener('beforeunload', onUnload);
      flushPendingAutoSave();
      if (debugToastTimerRef.current !== null) {
        window.clearTimeout(debugToastTimerRef.current);
      }
      assistEvaluatorRef.current?.terminate();
      trueEvalRunnerRef.current?.cancel();
      perspectiveEvalRunnerRef.current?.cancel();
    };
  }, [flushPendingAutoSave]);

  const resetMatchEvalCache = useCallback(() => {
    trueEvalRunnerRef.current?.cancel();
    perspectiveEvalRunnerRef.current?.cancel();
    setMatchEvalCache(EMPTY_EVAL_CACHE);
  }, []);

  const enqueuePopups = useCallback((items: AppPopupItem[]) => {
    if (items.length === 0) return;
    setPopupQueue((prev) => {
      const seen = new Set(prev.map((item) => item.id));
      const fresh = items.filter((item) => !seen.has(item.id));
      return fresh.length > 0 ? [...prev, ...fresh] : prev;
    });
  }, []);

  const dismissActivePopup = useCallback(() => {
    setPopupQueue((prev) => {
      if (prev.length <= 1) {
        setLivePreHandoffViewerId(null);
      }
      return prev.slice(1);
    });
  }, []);

  const resetPopupTracking = useCallback((seedState?: GameState | null) => {
    setPopupQueue([]);
    setLivePreHandoffViewerId(null);
    activeAIDogmaTrackerRef.current = null;
    multiHumanTrackersRef.current = {};
    pendingPopupsByHumanRef.current = {};
    emittedFailureIdsRef.current = new Set(
      (seedState?.dogmaFailureEvents ?? []).map((ev) => ev.id)
    );
  }, []);

  const queueCatchUpForHuman = useCallback((humanId: string, items: AppPopupItem[]) => {
    if (items.length === 0) return;
    const prev = pendingPopupsByHumanRef.current[humanId] ?? [];
    const seen = new Set(prev.map((item) => item.id));
    const fresh = items.filter((item) => !seen.has(item.id));
    if (fresh.length > 0) {
      pendingPopupsByHumanRef.current[humanId] = [...prev, ...fresh];
    }
  }, []);

  const flushCatchUpForHuman = useCallback(
    (humanId: string) => {
      const queued = pendingPopupsByHumanRef.current[humanId];
      if (!queued || queued.length === 0) return;
      delete pendingPopupsByHumanRef.current[humanId];
      enqueuePopups(queued);
    },
    [enqueuePopups]
  );

  const handleUpdateSettings = useCallback(
    (patch: Partial<AppSettings>) => {
      setSettings((prev) => {
        const next = { ...prev, ...patch };
        saveSettings(next);
        return next;
      });
      if (patch.autoEndTurn !== undefined) {
        const prev = gameStateRef.current;
        if (prev) {
          const manual = isMultiHumanState(prev) || !patch.autoEndTurn;
          const next = setManualEndTurn(prev, manual, !aiAutoMode && manual);
          if (
            (next.undoMode ?? 'off') === 'fair' &&
            (next.currentPlayerIndex !== prev.currentPlayerIndex ||
              next.phase !== 'playing' ||
              Boolean(next.players[next.currentPlayerIndex]?.isAI))
          ) {
            persistUndoHistory(next, [], []);
          }
          saveAutoMatch(next);
          setAutoSavedGame(next);
          setGameState(next);
        }
      }
    },
    [aiAutoMode, persistUndoHistory]
  );

  const showStatusToast = useCallback((message: string) => {
    setDebugToast(message);
    if (debugToastTimerRef.current !== null) {
      window.clearTimeout(debugToastTimerRef.current);
    }
    debugToastTimerRef.current = window.setTimeout(() => {
      debugToastTimerRef.current = null;
      setDebugToast(null);
    }, 3200);
  }, []);

  const handleToggleDebugUnlock = useCallback(() => {
    const nextUnlocked = !settings.debugUnlocked;
    handleUpdateSettings(
      nextUnlocked
        ? { debugUnlocked: true }
        : {
            debugUnlocked: false,
            debugRevealHidden: false,
            debugShowFullChronicle: false,
            debugShowAiDecisions: false,
          }
    );
    showStatusToast(nextUnlocked ? 'Debug options unlocked' : 'Debug options hidden');
  }, [settings.debugUnlocked, handleUpdateSettings, showStatusToast]);

  // Sync document.body.dataset.state for shell parity & verification
  useEffect(() => {
    if (!gameState) {
      document.body.dataset.state = 'title';
    } else if (gameState.phase === 'gameover') {
      document.body.dataset.state = 'gameover';
    } else {
      document.body.dataset.state = 'playing';
    }
  }, [gameState]);

  // Auto-save (debounced) whenever gameState updates
  useEffect(() => {
    if (gameState) {
      scheduleAutoMatchSave(gameState);
      setAutoSavedGame(gameState);
    }
  }, [gameState, scheduleAutoMatchSave]);

  // Determine whose turn / prompt needs resolution
  const activeActorId = useMemo(() => {
    if (!gameState || gameState.phase === 'gameover') return null;
    if (gameState.pendingPrompts.length > 0) {
      return gameState.pendingPrompts[0].playerId;
    }
    return gameState.players[gameState.currentPlayerIndex]?.id ?? null;
  }, [gameState]);

  const activeActor = useMemo(
    () => gameState?.players.find((p) => p.id === activeActorId) ?? null,
    [gameState, activeActorId]
  );

  const humanPlayers = useMemo(
    () => (gameState ? gameState.players.filter((p) => !p.isAI) : []),
    [gameState]
  );
  const isAllAI = gameState !== null && humanPlayers.length === 0;
  const isMultiHuman = humanPlayers.length > 1;

  const deliverActionPopups = useCallback(
    (prevState: GameState, nextState: GameState, actorId: string, action: TurnAction) => {
      const actorBefore = prevState.players.find((p) => p.id === actorId);
      if (!actorBefore) return;

      const humans = nextState.players.filter((p) => !p.isAI);
      const allAI = humans.length === 0;
      const multiHuman = humans.length > 1;
      const suppressAll = allAI && aiAutoMode;
      if (suppressAll) {
        activeAIDogmaTrackerRef.current = null;
        return;
      }

      const showPlayerTurnPopups = shouldShowPlayerTurnPopups(
        settings.playerTurnPopups,
        isHorizontalView
      );
      const completedNoticeGroups = claimCompletedDogmaNoticeGroups(
        nextState,
        emittedFailureIdsRef.current
      );

      if (!multiHuman) {
        const singleHumanViewerId = humans.length === 1 ? humans[0].id : null;
        const effectiveOppMoves: ShowOpponentMovesMode =
          humans.length === 0 ? 'off' : settings.showOpponentMoves;
        const defaultBaseline = createSequentialPopupBaseline(prevState);
        const humanNotices = singleHumanViewerId
          ? buildNoticesForViewer(
              completedNoticeGroups,
              nextState,
              singleHumanViewerId,
              settings,
              showPlayerTurnPopups
            )
          : [];

        if (actorBefore.isAI) {
          const tracker =
            action.type === 'dogma' && effectiveOppMoves !== 'off'
              ? buildDogmaNoticeTracker(prevState, nextState, actorId, action.color)
              : action.type === 'answer_prompt' && effectiveOppMoves !== 'off'
              ? activeAIDogmaTrackerRef.current
              : null;

          if (tracker && !tracker.popupBaseline) {
            tracker.popupBaseline = defaultBaseline;
          }

          const batch: AppPopupItem[] = [];
          if (tracker) {
            const flushed = flushPendingDogmaNotice(tracker, nextState, {
              excludeSelfExecuteSubEntries: true,
              viewerId: singleHumanViewerId ?? undefined,
            });
            if (flushed.details !== null) {
              const notice = trackerToNotice(tracker, flushed.details, nextState);
              batch.push({ id: `opp_${notice.id}`, kind: 'opponent_move', notice });
              const seqEvents = collectPopupItemsFromBaseline(
                tracker.popupBaseline ?? defaultBaseline,
                nextState,
                {
                  showOpponentMoves: effectiveOppMoves,
                  achievementPopups: settings.achievementPopups,
                  showPlayerTurnPopups,
                  viewerId: singleHumanViewerId ?? undefined,
                }
              );
              batch.push(...sortSequentialAppPopups([...seqEvents, ...humanNotices]));
              tracker.popupBaseline = createSequentialPopupBaseline(nextState);
            } else if (humanNotices.length > 0) {
              batch.push(...humanNotices);
            }
            activeAIDogmaTrackerRef.current = flushed.done ? null : tracker;
          } else {
            if (action.type === 'dogma' || effectiveOppMoves === 'off') {
              activeAIDogmaTrackerRef.current = null;
            }
            const seqItems = collectPopupItemsFromBaseline(defaultBaseline, nextState, {
              showOpponentMoves: effectiveOppMoves,
              achievementPopups: settings.achievementPopups,
              showPlayerTurnPopups,
              viewerId: singleHumanViewerId ?? undefined,
            });
            const rawNotice = buildOpponentMoveNotice(
              prevState,
              nextState,
              actorId,
              action,
              effectiveOppMoves,
              false,
              singleHumanViewerId
            );
            const hasAch = seqItems.some((item) => item.kind === 'achievement');
            const notice = rawNotice && rawNotice.kind === 'achieve' && hasAch ? null : rawNotice;
            if (notice) {
              batch.push({ id: `opp_${notice.id}`, kind: 'opponent_move', notice });
            }
            batch.push(...sortSequentialAppPopups([...seqItems, ...humanNotices]));
          }
          if (batch.length > 0) enqueuePopups(batch);
        } else {
          const seqItems = collectPopupItemsFromBaseline(defaultBaseline, nextState, {
            showOpponentMoves: effectiveOppMoves,
            achievementPopups: settings.achievementPopups,
            showPlayerTurnPopups,
            viewerId: singleHumanViewerId ?? undefined,
          });
          const batch: AppPopupItem[] = sortSequentialAppPopups([...seqItems, ...humanNotices]);

          if (action.type === 'answer_prompt' && activeAIDogmaTrackerRef.current) {
            const tracker = activeAIDogmaTrackerRef.current;
            if (effectiveOppMoves !== 'off') {
              const flushed = flushPendingDogmaNotice(tracker, nextState, {
                excludeSelfExecuteSubEntries: true,
                skipEmitIfOnlyActorId: action.playerId,
                viewerId: singleHumanViewerId ?? undefined,
              });
              if (flushed.details !== null && flushed.details.length > 0) {
                const notice = trackerToNotice(tracker, flushed.details, nextState);
                const oppPopup: AppPopupItem = {
                  id: `opp_${notice.id}`,
                  kind: 'opponent_move',
                  notice,
                };
                const oppStartIdx = batch.findIndex((item) =>
                  isPopupForActor(item, tracker.actorId, tracker.actorName)
                );
                if (oppStartIdx === -1) {
                  batch.push(oppPopup);
                } else {
                  batch.splice(oppStartIdx, 0, oppPopup);
                }
              }
              tracker.popupBaseline = createSequentialPopupBaseline(nextState);
              if (flushed.done) {
                activeAIDogmaTrackerRef.current = null;
              }
            } else {
              activeAIDogmaTrackerRef.current = null;
            }
          }
          if (batch.length > 0) enqueuePopups(batch);
        }
        return;
      }

      // Multi-human pass-and-play (including mixed Human + AI teams)
      const defaultBaseline = createSequentialPopupBaseline(prevState);
      const nextActorId = getActiveActorId(nextState);
      const actorOppMode = actorBefore.isAI
        ? settings.showOpponentMoves
        : settings.showHumanOpponentMoves;
      const actorRetainsControl =
        !actorBefore.isAI &&
        (nextState.phase === 'gameover' || nextActorId === actorBefore.id);

      // 1) Acting human's own turn notices (achievements, repeat draws, self-executes, notices, or returning prompt results)
      if (!actorBefore.isAI) {
        const ownBatch: AppPopupItem[] = [];
        const ownTracker = multiHumanTrackersRef.current[actorBefore.id] ?? null;
        if (
          action.type === 'answer_prompt' &&
          ownTracker &&
          actorOppMode !== 'off' &&
          (nextState.activeDogma === null || nextActorId === actorBefore.id)
        ) {
          const flushed = flushPendingDogmaNotice(ownTracker, nextState, {
            excludeSelfExecuteSubEntries: true,
            skipEmitIfOnlyActorId: actorBefore.id,
            viewerId: actorBefore.id,
          });
          if (flushed.details !== null && flushed.details.length > 0) {
            const notice = trackerToNotice(ownTracker, flushed.details, nextState);
            ownBatch.push({ id: `opp_${notice.id}_${actorBefore.id}`, kind: 'opponent_move', notice });
          }
          if (flushed.done) {
            multiHumanTrackersRef.current[actorBefore.id] = null;
          }
        }
        if (action.type === 'dogma' && nextState.activeDogma && nextActorId !== actorBefore.id) {
          const activatorTracker = buildDogmaNoticeTracker(
            prevState,
            nextState,
            actorBefore.id,
            action.color,
            true
          );
          if (activatorTracker) {
            for (const e of nextState.log.slice(prevState.log.length)) {
              activatorTracker.shownLogIds.add(e.id);
            }
            activatorTracker.hasEmittedInitialNotice = true;
            activatorTracker.popupBaseline = createSequentialPopupBaseline(nextState);
            multiHumanTrackersRef.current[actorBefore.id] = activatorTracker;
          }
        }

        const seqForActor = collectPopupItemsFromBaseline(defaultBaseline, nextState, {
          showOpponentMoves: settings.showOpponentMoves,
          showHumanOpponentMoves: settings.showHumanOpponentMoves,
          achievementPopups: settings.achievementPopups,
          showPlayerTurnPopups,
          viewerId: actorBefore.id,
        });
        const ownNotices = buildNoticesForViewer(
          completedNoticeGroups,
          nextState,
          actorBefore.id,
          settings,
          showPlayerTurnPopups
        );
        ownBatch.push(...sortSequentialAppPopups([...seqForActor, ...ownNotices]));

        if (ownBatch.length > 0) {
          enqueuePopups(ownBatch);
          if (!actorRetainsControl && nextState.phase !== 'gameover') {
            setLivePreHandoffViewerId(actorBefore.id);
          }
        }
      }

      if (nextState.phase === 'gameover') {
        const remainingHumans = humans.filter((h) => h.id !== actorBefore.id);
        for (const human of remainingHumans) {
          const endNotices = buildNoticesForViewer(
            completedNoticeGroups,
            nextState,
            human.id,
            settings,
            showPlayerTurnPopups
          );
          if (endNotices.length > 0) enqueuePopups(endNotices);
        }
        multiHumanTrackersRef.current = {};
        return;
      }

      // 2) Queue viewer-safe summaries & sequential notices for every other human player
      for (const human of humans) {
        if (human.id === actorBefore.id) continue;

        const viewerItems: AppPopupItem[] = [];
        let tracker = multiHumanTrackersRef.current[human.id] ?? null;
        if (action.type === 'dogma') {
          if (actorOppMode !== 'off') {
            tracker = buildDogmaNoticeTracker(prevState, nextState, actorBefore.id, action.color, true);
            if (tracker) {
              tracker.popupBaseline = defaultBaseline;
            }
          } else {
            tracker = null;
          }
          multiHumanTrackersRef.current[human.id] = tracker;
        }

        const readyForHuman =
          tracker !== null && (nextState.activeDogma === null || nextActorId === human.id);

        if (tracker && readyForHuman) {
          if (actorOppMode !== 'off') {
            const flushed = flushPendingDogmaNotice(tracker, nextState, {
              excludeSelfExecuteSubEntries: true,
              skipEmitIfOnlyActorId: action.type === 'answer_prompt' ? human.id : undefined,
              viewerId: human.id,
            });
            if (flushed.details !== null) {
              const notice = trackerToNotice(tracker, flushed.details, nextState);
              const isLivePromptIntro =
                nextState.activeDogma !== null && nextActorId === human.id && !flushed.done;
              const oppItem: AppPopupItem = {
                id: `opp_${notice.id}_${human.id}`,
                kind: 'opponent_move',
                notice,
              };
              viewerItems.push(isLivePromptIntro ? oppItem : markPopupAsRecap(oppItem));
              const seqEvents = collectPopupItemsFromBaseline(
                tracker.popupBaseline ?? defaultBaseline,
                nextState,
                {
                  showOpponentMoves: settings.showOpponentMoves,
                  showHumanOpponentMoves: settings.showHumanOpponentMoves,
                  achievementPopups: settings.achievementPopups,
                  showPlayerTurnPopups: false,
                  viewerId: human.id,
                }
              );
              viewerItems.push(...seqEvents.map(markPopupAsRecap));
              tracker.popupBaseline = createSequentialPopupBaseline(nextState);
            }
            if (flushed.done) {
              multiHumanTrackersRef.current[human.id] = null;
            }
          } else {
            multiHumanTrackersRef.current[human.id] = null;
          }
        } else if (!tracker || nextState.activeDogma === null) {
          if (nextState.activeDogma === null) {
            multiHumanTrackersRef.current[human.id] = null;
          }
          const seqItems = collectPopupItemsFromBaseline(defaultBaseline, nextState, {
            showOpponentMoves: settings.showOpponentMoves,
            showHumanOpponentMoves: settings.showHumanOpponentMoves,
            achievementPopups: settings.achievementPopups,
            showPlayerTurnPopups: false,
            viewerId: human.id,
          });

          const rawNotice =
            action.type === 'answer_prompt'
              ? null
              : buildOpponentMoveNotice(
                  prevState,
                  nextState,
                  actorBefore.id,
                  action,
                  actorOppMode,
                  false,
                  human.id,
                  true
                );
          const hasAch = seqItems.some((item) => item.kind === 'achievement');
          const notice = rawNotice && rawNotice.kind === 'achieve' && hasAch ? null : rawNotice;
          if (notice) {
            viewerItems.push(
              markPopupAsRecap({ id: `opp_${notice.id}_${human.id}`, kind: 'opponent_move', notice })
            );
          }
          viewerItems.push(...seqItems.map(markPopupAsRecap));
        }

        const otherNotices = buildNoticesForViewer(
          completedNoticeGroups,
          nextState,
          human.id,
          settings,
          showPlayerTurnPopups
        );
        viewerItems.push(...otherNotices);

        if (viewerItems.length > 0) {
          queueCatchUpForHuman(human.id, viewerItems);
        }
      }
    },
    [
      aiAutoMode,
      isHorizontalView,
      settings,
      enqueuePopups,
      queueCatchUpForHuman,
    ]
  );

  // Fair AI turn loop (strictly reads ONLY sanitized PlayerView, pauses while popups or Pause active)
  useEffect(() => {
    if (
      !gameState ||
      !activeActor ||
      !activeActor.isAI ||
      gameState.phase === 'gameover' ||
      (isAllAI && aiPaused) ||
      (gameState.phase === 'playing' &&
        gameState.actionsRemaining <= 0 &&
        gameState.pendingPrompts.length === 0) ||
      popupQueue.length > 0 ||
      showSettingsModal ||
      showSaveModal
    ) {
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const promptPlayerId = gameState.pendingPrompts[0]?.playerId;
          const actorId = promptPlayerId ?? gameState.players[gameState.currentPlayerIndex]?.id;
          const actor = gameState.players.find((p) => p.id === actorId);
          if (!actor || !actor.isAI) return;

          const safeView = projectPlayerView(gameState, actor.id);
          const debugAiOn = settings.debugUnlocked && settings.debugShowAiDecisions;
          const isTDSeat = isTDBackend(actor.aiBackend);
          const trace: AIDecisionTrace | undefined =
            debugAiOn || isTDSeat
              ? {
                  id: '',
                  turn: gameState.turnNumber,
                  actorId: actor.id,
                  actorName: actor.name,
                  actionLabel: '',
                  situationSummary: '',
                  chosenLabel: '',
                  candidates: [],
                }
              : undefined;

          const aiAction = await chooseActionForBackendAsync(safeView, actor.aiBackend, trace);
          if (cancelled) return;
          let nextState = applyAction(gameState, aiAction);
          if (trace && trace.tdWinProb !== undefined && trace.tdWinDelta !== undefined) {
            const newStartIdx = gameState.log.length;
            const targetOffset = nextState.log
              .slice(newStartIdx)
              .findIndex((e) => e.actorId === actor.id && !e.parentLogId);
            const targetIdx =
              targetOffset >= 0 ? newStartIdx + targetOffset : nextState.log.length - 1;
            if (targetIdx >= newStartIdx && nextState.log[targetIdx]) {
              const patchedLog = nextState.log.slice();
              patchedLog[targetIdx] = {
                ...patchedLog[targetIdx],
                tdEval: { winProb: trace.tdWinProb, delta: trace.tdWinDelta },
              };
              nextState = { ...nextState, log: patchedLog };
            }
          }

          const nextTraces =
            debugAiOn && trace ? [...aiTracesRef.current.slice(-49), trace] : aiTracesRef.current;
          aiTracesByStateRef.current.set(nextState, nextTraces);
          if (debugAiOn && trace) {
            setAiTraces(nextTraces);
          }

          deliverActionPopups(gameState, nextState, actor.id, aiAction);

          const mode = gameState.undoMode ?? 'off';
          if (mode === 'fair') {
            persistUndoHistory(nextState, [], []);
          } else if (mode === 'full') {
            if (isAllAI) {
              persistUndoHistory(nextState, [...undoStackRef.current.slice(-49), gameState], []);
            } else {
              persistUndoHistory(nextState, undoStackRef.current, []);
            }
          }

          setAutoSavedGame(nextState);
          setGameState(nextState);
        } catch (err) {
          console.error('AI turn failed:', err);
          if (!cancelled) {
            setAiPaused(true);
            showStatusToast('AI move failed — AI paused');
          }
        }
      })();
    }, 420);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    gameState,
    activeActor,
    isAllAI,
    aiAutoMode,
    aiPaused,
    popupQueue.length,
    deliverActionPopups,
    persistUndoHistory,
    showSettingsModal,
    showSaveModal,
    settings.debugUnlocked,
    settings.debugShowAiDecisions,
    showStatusToast,
  ]);

  const launchGame = useCallback(
    (config: GameConfig, useAutoMode: boolean) => {
      setLastConfig(config);
      const allAI = Boolean(config.playerIsAI?.length && config.playerIsAI.every(Boolean));
      const humanCount = config.playerIsAI
        ? config.playerIsAI.filter((flag) => !flag).length
        : config.playerNames.length;
      const manual = humanCount > 1 || !settings.autoEndTurn;
      const fresh = createGame({
        ...config,
        manualEndTurn: manual,
        manualEndTurnForAI: allAI && !useAutoMode && manual,
      });
      setRevealedHumanId(null);
      resetPopupTracking(fresh);
      resetMatchEvalCache();
      setActiveHint(null);
      setAssistResult(null);
      aiTracesByStateRef.current = new WeakMap([[fresh, []]]);
      setAiTraces([]);
      setAiPaused(false);
      setVictoryHiddenForInspect(false);
      setChronicleMode('full');
      persistUndoHistory(fresh, [], []);
      setHistoryRevision((r) => r + 1);
      setAutoSavedGame(fresh);
      setGameState(fresh);
    },
    [settings.autoEndTurn, persistUndoHistory, resetPopupTracking]
  );

  const handleStartGame = useCallback(
    (config: GameConfig) => {
      const allAI = Boolean(config.playerIsAI?.length && config.playerIsAI.every(Boolean));
      if (allAI) {
        setLastConfig(config);
        setPendingAllAIConfig(config);
        return;
      }
      launchGame(config, aiAutoMode);
    },
    [aiAutoMode, launchGame]
  );

  const handleConfirmAllAIStart = useCallback(() => {
    if (!pendingAllAIConfig) return;
    const cfg = pendingAllAIConfig;
    setPendingAllAIConfig(null);
    launchGame(cfg, aiAutoMode);
  }, [pendingAllAIConfig, aiAutoMode, launchGame]);

  const handleResumeAutoSave = useCallback(() => {
    const saved = loadAutoMatch();
    if (saved) {
      const savedUndoMode = saved.undoMode ?? 'off';
      setLastConfig({
        variant: saved.variant,
        controlMode: saved.controlMode,
        undoMode: savedUndoMode,
        playerNames: saved.players.map((p) => p.name),
        playerIsAI: saved.players.map((p) => p.isAI),
        playerAIBackends: saved.players.map((p) => p.aiBackend ?? 'heuristic'),
      });
      setRevealedHumanId(null);
      resetPopupTracking(saved);
      resetMatchEvalCache();
      setActiveHint(null);
      setAssistResult(null);
      aiTracesByStateRef.current = new WeakMap();
      setAiTraces([]);
      setVictoryHiddenForInspect(false);
      setAiPaused(false);
      setChronicleMode('full');
      const manual = isMultiHumanState(saved) || !settings.autoEndTurn;
      const savedAllAI = saved.players.every((p) => p.isAI);
      const next = setManualEndTurn(saved, manual, savedAllAI && !aiAutoMode && manual);
      const isFairOnOpponentTurn =
        savedUndoMode === 'fair' &&
        (next.phase !== 'playing' || Boolean(next.players[next.currentPlayerIndex]?.isAI));
      const restored =
        savedUndoMode !== 'off' &&
        (next.phase !== 'gameover' || savedUndoMode === 'full') &&
        !isFairOnOpponentTurn
          ? loadUndoHistory(next.seed, savedUndoMode)
          : null;
      persistUndoHistory(next, restored?.undoStack ?? [], restored?.redoStack ?? []);
      setHistoryRevision((r) => r + 1);
      setAutoSavedGame(next);
      setGameState(next);
    }
  }, [settings.autoEndTurn, aiAutoMode, persistUndoHistory, resetPopupTracking]);

  const handleAction = useCallback(
    (action: TurnAction) => {
      const prev = gameStateRef.current;
      if (!prev) return;
      try {
        const next = applyAction(prev, action);
        aiTracesByStateRef.current.set(next, aiTracesRef.current);
        const mode = prev.undoMode ?? 'off';
        const isPromptResolution =
          action.type !== 'setup_meld' &&
          (action.type === 'answer_prompt' || prev.pendingPrompts.length > 0);
        if (mode === 'fair') {
          if (shouldInvalidateFairUndo(prev, next, action)) {
            persistUndoHistory(next, [], []);
          } else if (isPromptResolution) {
            persistUndoHistory(next, undoStackRef.current, []);
          } else {
            persistUndoHistory(next, [...undoStackRef.current.slice(-49), prev], []);
          }
        } else if (mode === 'full') {
          if (action.type === 'end_turn' || isPromptResolution) {
            persistUndoHistory(next, undoStackRef.current, []);
          } else {
            persistUndoHistory(next, [...undoStackRef.current.slice(-49), prev], []);
          }
        } else if (undoStackRef.current.length > 0 || redoStackRef.current.length > 0) {
          persistUndoHistory(next, [], []);
        }

        if (isMultiHumanState(next)) {
          const nextActorId = getActiveActorId(next);
          const nextActor = next.players.find((p) => p.id === nextActorId) ?? null;
          if (!nextActor || nextActor.isAI) {
            setRevealedHumanId(null);
          }
        }

        saveAutoMatch(next);
        setAutoSavedGame(next);
        setGameState(next);
        deliverActionPopups(prev, next, action.playerId, action);
      } catch (err) {
        console.error('Action rejected:', err);
      }
    },
    [deliverActionPopups, persistUndoHistory]
  );

  const restoreHistorySnapshot = useCallback(
    (
      currentState: GameState,
      targetState: GameState,
      nextUndo: GameState[],
      nextRedo: GameState[]
    ) => {
      const targetAllAI = targetState.players.every((p) => p.isAI);
      const targetMultiHuman = isMultiHumanState(targetState);
      const manual = targetMultiHuman || !settings.autoEndTurn;
      let synced = setManualEndTurn(targetState, manual, targetAllAI && !aiAutoMode && manual);
      if (currentState.undoMode && synced.undoMode !== currentState.undoMode) {
        synced = setGameUndoMode(synced, currentState.undoMode);
      }
      if (
        currentState.aiAssistanceMode &&
        (synced.aiAssistanceMode ?? 'off') !== currentState.aiAssistanceMode
      ) {
        synced = setGameAiAssistanceMode(synced, currentState.aiAssistanceMode);
      }

      const currentActorId = getActiveActorId(currentState);
      const nextActorId = getActiveActorId(synced);
      const nextActor = synced.players.find((p) => p.id === nextActorId) ?? null;

      if (
        targetMultiHuman &&
        nextActor &&
        !nextActor.isAI &&
        nextActor.id === currentActorId &&
        revealedHumanId === nextActor.id
      ) {
        setRevealedHumanId(nextActor.id);
      } else {
        setRevealedHumanId(null);
      }

      resetPopupTracking(synced);
      resetMatchEvalCache();
      setActiveHint(null);
      aiTracesByStateRef.current.set(currentState, aiTracesRef.current);
      const restoredTraces =
        aiTracesByStateRef.current.get(targetState) ??
        aiTracesRef.current.filter((t) => t.turn < synced.turnNumber);
      aiTracesByStateRef.current.set(synced, restoredTraces);
      setAiTraces(restoredTraces);
      setVictoryHiddenForInspect(false);
      if (targetAllAI) {
        setAiPaused(true);
      }
      persistUndoHistory(synced, nextUndo, nextRedo);
      setAutoSavedGame(synced);
      setGameState(synced);
      setHistoryRevision((r) => r + 1);
    },
    [settings.autoEndTurn, aiAutoMode, revealedHumanId, persistUndoHistory, resetPopupTracking]
  );

  const isFairOpponentTurnLocked = useCallback((state: GameState | null): boolean => {
    if (!state || (state.undoMode ?? 'off') !== 'fair') return false;
    const currentP = state.players[state.currentPlayerIndex];
    return state.phase !== 'playing' || Boolean(currentP?.isAI);
  }, []);

  const handleUndo = useCallback(() => {
    const current = gameStateRef.current;
    const stack = undoStackRef.current;
    if (
      !current ||
      (current.undoMode ?? 'off') === 'off' ||
      isFairOpponentTurnLocked(current) ||
      stack.length === 0
    ) {
      return;
    }
    let targetIdx = stack.length - 1;
    while (
      targetIdx > 0 &&
      stack[targetIdx].pendingPrompts.length > 0 &&
      stack[targetIdx].pendingPrompts[0]?.kind !== 'setup_meld'
    ) {
      targetIdx--;
    }
    const target = stack[targetIdx];
    const nextUndo = stack.slice(0, targetIdx);
    const nextRedo = [...redoStackRef.current.slice(-49), current];
    restoreHistorySnapshot(current, target, nextUndo, nextRedo);
  }, [restoreHistorySnapshot, isFairOpponentTurnLocked]);

  const handleRedo = useCallback(() => {
    const current = gameStateRef.current;
    const redo = redoStackRef.current;
    if (
      !current ||
      (current.undoMode ?? 'off') === 'off' ||
      isFairOpponentTurnLocked(current) ||
      redo.length === 0
    ) {
      return;
    }
    const target = redo[redo.length - 1];
    const nextRedo = redo.slice(0, -1);
    const nextUndo = [...undoStackRef.current.slice(-49), current];
    restoreHistorySnapshot(current, target, nextUndo, nextRedo);
  }, [restoreHistorySnapshot, isFairOpponentTurnLocked]);

  // Track active human viewer across pass-and-play turns

  useEffect(() => {
    if (activeActor && !activeActor.isAI) {
      setLastHumanViewerId(activeActor.id);
    } else if (isMultiHuman && activeActor?.isAI && revealedHumanId !== null) {
      setRevealedHumanId(null);
    }
  }, [activeActor, isMultiHuman, revealedHumanId]);

  // Determine which player's PlayerView to render
  const viewerId = useMemo(() => {
    if (!gameState) return null;
    if (livePreHandoffViewerId && popupQueue.length > 0) return livePreHandoffViewerId;
    if (isAllAI) return gameState.players[0].id;
    if (isMultiHuman) {
      if (activeActor && !activeActor.isAI) return activeActor.id;
      if (lastHumanViewerId && humanPlayers.some((p) => p.id === lastHumanViewerId)) {
        return lastHumanViewerId;
      }
      return humanPlayers[0].id;
    }
    return humanPlayers[0]?.id ?? gameState.players[0].id;
  }, [gameState, livePreHandoffViewerId, popupQueue.length, isAllAI, isMultiHuman, activeActor, lastHumanViewerId, humanPlayers]);

  const rawCurtainContext = useMemo(
    () => computePrivacyCurtainContext(gameState, revealedHumanId),
    [gameState, revealedHumanId]
  );
  const deferCurtainForLivePopups = livePreHandoffViewerId !== null && popupQueue.length > 0;
  const curtainContext = useMemo(
    () =>
      deferCurtainForLivePopups
        ? { ...rawCurtainContext, needsCurtain: false }
        : rawCurtainContext,
    [rawCurtainContext, deferCurtainForLivePopups]
  );

  const maskViewerSecrets = Boolean(
    isMultiHuman &&
      gameState &&
      gameState.phase !== 'gameover' &&
      activeActor?.isAI &&
      !deferCurtainForLivePopups
  );

  const canViewFullChronicle = Boolean(
    gameState &&
      (isAllAI ||
        gameState.phase === 'gameover' ||
        (settings.debugUnlocked && settings.debugShowFullChronicle))
  );
  const effectiveShowFullChronicle = canViewFullChronicle && chronicleMode === 'full';

  const playerView = useMemo(() => {
    if (!gameState || !viewerId) return null;
    return projectPlayerView(gameState, viewerId, {
      revealHidden:
        isAllAI ||
        gameState.phase === 'gameover' ||
        (settings.debugUnlocked && settings.debugRevealHidden),
      showFullChronicle: effectiveShowFullChronicle,
      showAiDecisions: settings.debugUnlocked && settings.debugShowAiDecisions,
      maskViewerSecrets,
    });
  }, [
    gameState,
    viewerId,
    isAllAI,
    maskViewerSecrets,
    settings.debugUnlocked,
    settings.debugRevealHidden,
    effectiveShowFullChronicle,
    settings.debugShowAiDecisions,
  ]);

  const victoryPlayers = useMemo(() => {
    if (!gameState?.victory) return [];
    const victory = gameState.victory;
    return gameState.players.map((p) => ({
      id: p.id,
      name: p.name,
      teamId: p.teamId,
      score: victory.finalScores[p.id] ?? 0,
      achievements: victory.finalAchievements[p.id] ?? 0,
      highestTopAge: Math.max(
        gameState.highestAgeReachedByPlayer?.[p.id] ?? 1,
        getHighestTopCardAge(p.board)
      ),
      isWinner: victory.winnerPlayerIds.includes(p.id),
    }));
  }, [gameState]);

  const handleDebugEndGame = useCallback(
    (outcome: 'win' | 'lose') => {
      const prev = gameStateRef.current;
      if (!prev || !viewerId) return;
      const next = debugTriggerEndGame(prev, viewerId, outcome);
      const mode = prev.undoMode ?? 'off';
      if (mode === 'full') {
        persistUndoHistory(next, [...undoStackRef.current.slice(-49), prev], []);
      } else {
        persistUndoHistory(next, [], []);
      }
      setAutoSavedGame(next);
      setGameState(next);
    },
    [viewerId, persistUndoHistory]
  );

  const handleDebugTakeCard = useCallback(
    (defId: string) => {
      const prev = gameStateRef.current;
      if (!prev || !viewerId) return;
      const next = debugTakeAnyCard(prev, viewerId, defId).nextState;
      const mode = prev.undoMode ?? 'off';
      if (mode === 'full') {
        persistUndoHistory(next, [...undoStackRef.current.slice(-49), prev], []);
      } else {
        persistUndoHistory(next, [], []);
      }
      setAutoSavedGame(next);
      setGameState(next);
    },
    [viewerId, persistUndoHistory]
  );

  const handleDebugChangeUndoMode = useCallback(
    (nextMode: UndoMode) => {
      const prev = gameStateRef.current;
      if (!prev) return;
      const next = setGameUndoMode(prev, nextMode);
      setLastConfig((c) => ({ ...c, undoMode: nextMode }));
      if (nextMode === 'off') {
        persistUndoHistory(next, [], []);
      } else if (nextMode === 'fair') {
        const curP = next.players[next.currentPlayerIndex];
        if (next.phase !== 'playing' || curP?.isAI) {
          persistUndoHistory(next, [], []);
        } else {
          const stack =
            undoStackRef.current.length > 0
              ? undoStackRef.current
              : reconstructUndoHistoryFromMatchHistory(next, 'fair');
          persistUndoHistory(next, stack, redoStackRef.current);
        }
      } else {
        const reconstructed = reconstructUndoHistoryFromMatchHistory(next, 'full');
        const stack =
          reconstructed.length >= undoStackRef.current.length
            ? reconstructed
            : undoStackRef.current;
        persistUndoHistory(next, stack, redoStackRef.current);
      }
      setAutoSavedGame(next);
      setGameState(next);
    },
    [persistUndoHistory]
  );

  const handleDebugChangeAiAssistance = useCallback((nextMode: AIAssistanceMode) => {
    const prev = gameStateRef.current;
    if (!prev) return;
    const next = setGameAiAssistanceMode(prev, nextMode);
    if (nextMode === 'off') {
      setActiveHint(null);
      setHintStage('idle');
      setAssistResult(null);
      setAssistLoading(false);
    }
    saveAutoMatch(next);
    setAutoSavedGame(next);
    setGameState(next);
  }, []);

  const handleDebugTakeOverPlayer = useCallback(
    (targetPlayerId: string) => {
      const prev = gameStateRef.current;
      if (!prev) return;
      let next = debugTakeOverPlayer(prev, targetPlayerId);
      const manual = isMultiHumanState(next) || !settings.autoEndTurn;
      next = setManualEndTurn(next, manual, false);
      setLastConfig((c) => ({
        ...c,
        controlMode: next.controlMode,
        playerIsAI: next.players.map((p) => p.isAI),
      }));
      setAiPaused(false);
      setRevealedHumanId(targetPlayerId);
      setLastHumanViewerId(targetPlayerId);
      resetPopupTracking(next);
      setActiveHint(null);
      setHintStage('idle');
      if ((next.undoMode ?? 'off') === 'full') {
        persistUndoHistory(next, [...undoStackRef.current.slice(-49), prev], []);
      } else {
        persistUndoHistory(next, [], []);
      }
      setAutoSavedGame(next);
      setGameState(next);
    },
    [settings.autoEndTurn, persistUndoHistory, resetPopupTracking]
  );

  const handleDebugSwapPlayer = useCallback(
    (aiPlayerId: string) => {
      const prev = gameStateRef.current;
      if (!prev || !viewerId) return;
      const next = debugSwapHumanAndAI(prev, viewerId, aiPlayerId);
      setLastConfig((c) => ({
        ...c,
        playerNames: next.players.map((p) => p.name),
        playerIsAI: next.players.map((p) => p.isAI),
        playerAIBackends: next.players.map((p) => p.aiBackend ?? 'heuristic'),
      }));
      setRevealedHumanId(aiPlayerId);
      setLastHumanViewerId(aiPlayerId);
      resetPopupTracking(next);
      setActiveHint(null);
      setHintStage('idle');
      if ((next.undoMode ?? 'off') === 'full') {
        persistUndoHistory(next, [...undoStackRef.current.slice(-49), prev], []);
      } else {
        persistUndoHistory(next, [], []);
      }
      setAutoSavedGame(next);
      setGameState(next);
    },
    [viewerId, persistUndoHistory, resetPopupTracking]
  );

  const handleDebugUpdateMatchSeats = useCallback(
    (seats: Array<{ id: string; name: string; isAI: boolean; aiBackend?: AIBackend }>) => {
      const prev = gameStateRef.current;
      if (!prev) return;
      let next = debugUpdateMatchSeats(prev, seats);
      const humans = next.players.filter((p) => !p.isAI);
      const allAI = humans.length === 0;
      const manual = humans.length > 1 || !settings.autoEndTurn;
      next = setManualEndTurn(next, manual, allAI && !aiAutoMode && manual);
      setLastConfig((c) => ({
        ...c,
        controlMode: next.controlMode,
        playerNames: next.players.map((p) => p.name),
        playerIsAI: next.players.map((p) => p.isAI),
        playerAIBackends: next.players.map((p) => p.aiBackend ?? 'heuristic'),
      }));
      setAiPaused(false);
      if (humans.length > 0) {
        const stillHuman = humans.find((h) => h.id === viewerId);
        const targetViewer = stillHuman?.id ?? humans[0].id;
        setRevealedHumanId(targetViewer);
        setLastHumanViewerId(targetViewer);
      } else {
        setRevealedHumanId(null);
      }
      resetPopupTracking(next);
      setActiveHint(null);
      setHintStage('idle');
      if ((next.undoMode ?? 'off') === 'full') {
        persistUndoHistory(next, [...undoStackRef.current.slice(-49), prev], []);
      } else {
        persistUndoHistory(next, [], []);
      }
      setAutoSavedGame(next);
      setGameState(next);
    },
    [viewerId, settings.autoEndTurn, aiAutoMode, persistUndoHistory, resetPopupTracking]
  );

  const assistMode: AIAssistanceMode = gameState?.aiAssistanceMode ?? 'off';
  const assistStateKey = useMemo(() => {
    if (!gameState || !viewerId) return '';
    return `${gameState.seed}_${gameState.turnNumber}_${gameState.currentPlayerIndex}_${gameState.actionsRemaining}_${gameState.pendingPrompts[0]?.id ?? 'none'}_${gameState.log.length}_${viewerId}_${assistMode}`;
  }, [gameState, viewerId, assistMode]);
  const assistStateKeyRef = useRef(assistStateKey);
  assistStateKeyRef.current = assistStateKey;

  useEffect(() => {
    setActiveHint(null);
    setHintStage('idle');
  }, [assistStateKey]);

  useEffect(() => {
    if (
      !gameState ||
      !viewerId ||
      gameState.phase === 'gameover' ||
      assistMode === 'off' ||
      curtainContext.needsCurtain ||
      maskViewerSecrets ||
      !hasTrainedTDWeights(gameState.variant)
    ) {
      setAssistLoading(false);
      if (assistMode === 'off') {
        setAssistResult(null);
      }
      return;
    }

    let cancelled = false;
    setAssistLoading(true);
    const timer = window.setTimeout(() => {
      if (!assistEvaluatorRef.current) {
        assistEvaluatorRef.current = createAssistEvaluator();
      }
      const safeView = projectPlayerView(gameState, viewerId, { revealHidden: false });
      const includeTrue = assistMode === 'full';
      void assistEvaluatorRef.current
        .evaluate({
          view: safeView,
          includeTrue,
          trueState: includeTrue ? gameState : undefined,
        })
        .then((res) => {
          if (cancelled || !res) return;
          setAssistResult(res);
          setAssistLoading(false);
        })
        .catch(() => {
          if (!cancelled) setAssistLoading(false);
        });
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    assistStateKey,
    gameState,
    viewerId,
    assistMode,
    curtainContext.needsCurtain,
    maskViewerSecrets,
  ]);

  const canRequestHint = Boolean(
    gameState &&
      viewerId &&
      gameState.phase !== 'gameover' &&
      assistMode !== 'off' &&
      !curtainContext.needsCurtain &&
      !maskViewerSecrets &&
      hasTrainedTDWeights(gameState.variant) &&
      (gameState.pendingPrompts[0]?.playerId === viewerId ||
        (gameState.phase === 'playing' &&
          gameState.players[gameState.currentPlayerIndex]?.id === viewerId &&
          gameState.actionsRemaining > 0 &&
          gameState.pendingPrompts.length === 0))
  );

  const handleRequestHint = useCallback(() => {
    const state = gameStateRef.current;
    if (!state || !viewerId || !canRequestHint) return;
    if (hintStage === 'executing') return;

    if (hintStage === 'suggested' && activeHint && activeHint.stateKey === assistStateKey) {
      if (activeHint.recommendedAction) {
        setHintStage('confirm');
      }
      return;
    }

    if (hintStage === 'confirm' && activeHint && activeHint.stateKey === assistStateKey) {
      if (activeHint.recommendedAction) {
        setHintStage('executing');
        handleAction(activeHint.recommendedAction);
      }
      return;
    }

    const viewerPlayer = state.players.find((p) => p.id === viewerId);
    if (!viewerPlayer) return;

    const reqKey = assistStateKey;
    const applyHintResult = (res: LiveAssistResult) => {
      const liveState = gameStateRef.current;
      if (!liveState || assistStateKeyRef.current !== reqKey) {
        return;
      }
      const moves = res.topMoves.slice(0, 3);
      const lines =
        moves.length > 0
          ? [
              `Base ${res.baselineWinProb.toFixed(2)} · Top ${moves.length}:`,
              ...moves.map((m, idx) => {
                const sign = m.delta >= 0 ? '+' : '';
                return `${idx + 1}. ${m.label}: ${m.winProb.toFixed(2)} (${sign}${m.delta.toFixed(2)})`;
              }),
            ].join('\n')
          : `Win estimate: ${res.playerWinProb.toFixed(2)}`;

      setActiveHint({
        stateKey: reqKey,
        entry: {
          id: `hint_${reqKey}`,
          turn: liveState.turnNumber,
          actorId: viewerId,
          actorName: viewerPlayer.name,
          actionTag: 'Hint',
          message: lines,
        },
        recommendedAction: moves[0]?.action ?? null,
      });
      setHintStage('suggested');
    };

    if (assistResult && assistResult.viewerId === viewerId && !assistLoading) {
      applyHintResult(assistResult);
      return;
    }

    if (!assistEvaluatorRef.current) {
      assistEvaluatorRef.current = createAssistEvaluator();
    }
    setAssistLoading(true);
    const safeView = projectPlayerView(state, viewerId, { revealHidden: false });
    const includeTrue = (state.aiAssistanceMode ?? 'off') === 'full';
    void assistEvaluatorRef.current
      .evaluate({
        view: safeView,
        includeTrue,
        trueState: includeTrue ? state : undefined,
      })
      .then((res) => {
        setAssistLoading(false);
        if (!res) return;
        setAssistResult(res);
        applyHintResult(res);
      })
      .catch(() => {
        setAssistLoading(false);
      });
  }, [
    canRequestHint,
    viewerId,
    hintStage,
    activeHint,
    assistStateKey,
    assistResult,
    assistLoading,
    handleAction,
  ]);

  const startMatchEvalMode = useCallback((mode: 'true' | 'perspective') => {
    const state = gameStateRef.current;
    if (!state?.matchHistory || !hasTrainedTDWeights(state.variant)) return;
    const matchKey = `${state.seed}_${state.matchHistory.steps.length}_${state.turnNumber}`;
    const runnerRef = mode === 'true' ? trueEvalRunnerRef : perspectiveEvalRunnerRef;
    if (!runnerRef.current) {
      runnerRef.current = createMatchEvalRunner();
    }
    setMatchEvalCache((prev) => {
      const base = prev.matchKey === matchKey ? prev : { ...EMPTY_EVAL_CACHE, matchKey };
      return mode === 'true'
        ? { ...base, truePoints: [], trueStatus: 'running', errorMessage: undefined }
        : { ...base, perspectivePoints: [], perspectiveStatus: 'running', errorMessage: undefined };
    });

    runnerRef.current.run(state.matchHistory, mode, {
      onInit(totalPoints) {
        setMatchEvalCache((prev) => (prev.matchKey === matchKey ? { ...prev, totalPoints } : prev));
      },
      onPoint(_index, point) {
        setMatchEvalCache((prev) => {
          if (prev.matchKey !== matchKey) return prev;
          if (mode === 'true') {
            return { ...prev, truePoints: [...prev.truePoints, point] };
          }
          return { ...prev, perspectivePoints: [...prev.perspectivePoints, point] };
        });
      },
      onDone() {
        setMatchEvalCache((prev) => {
          if (prev.matchKey !== matchKey) return prev;
          return mode === 'true'
            ? { ...prev, trueStatus: 'done' }
            : { ...prev, perspectiveStatus: 'done' };
        });
      },
      onError(err) {
        setMatchEvalCache((prev) => {
          if (prev.matchKey !== matchKey) return prev;
          return mode === 'true'
            ? { ...prev, trueStatus: 'error', errorMessage: err.message }
            : { ...prev, perspectiveStatus: 'error', errorMessage: err.message };
        });
      },
    });
  }, []);

  const activePopup = popupQueue[0] ?? null;
  const visiblePopup = curtainContext.needsCurtain ? null : activePopup;

  useBackHandler(visiblePopup !== null, dismissActivePopup, 40);

  return (
    <IconNamingProvider iconNamesMode={settings.iconNamesMode}>
      {!gameState || !playerView ? (
        <TitleScreen
          autoSavedGame={autoSavedGame}
          weightsVersion={weightsVersion}
          onStartGame={handleStartGame}
          onResumeAutoSave={handleResumeAutoSave}
          onDeleteAutoSave={() => {
            clearAutoMatchAndPending();
            clearUndoHistory();
            setUndoStack([]);
            setRedoStack([]);
            setAutoSavedGame(null);
          }}
          onOpenSettings={() => setShowSettingsModal(true)}
          onToggleDebugUnlock={handleToggleDebugUnlock}
          onOpenRules={() => setShowRulesModal(true)}
          onOpenUIGuide={() => setShowUIGuideModal(true)}
          onOpenCardBrowser={() => setShowCardBrowser(true)}
          onOpenAbout={() => {
            setAboutInitialSubView('main');
            setShowAboutModal(true);
          }}
        />
      ) : (
        <>
          <TabletopView
            view={playerView}
            settings={settings}
            aiTraces={aiTraces}
            aiAutoMode={aiAutoMode}
            isAiPaused={aiPaused}
            suppressPrompts={visiblePopup !== null || curtainContext.needsCurtain}
            canUndo={
              (gameState.undoMode ?? 'off') !== 'off' &&
              !isFairOpponentTurnLocked(gameState) &&
              undoStack.length > 0
            }
            canRedo={
              (gameState.undoMode ?? 'off') !== 'off' &&
              !isFairOpponentTurnLocked(gameState) &&
              redoStack.length > 0
            }
            historyRevision={historyRevision}
            onUndo={handleUndo}
            onRedo={handleRedo}
            canToggleChronicleMode={canViewFullChronicle}
            chronicleMode={chronicleMode}
            onToggleChronicleMode={() =>
              setChronicleMode((prev) => (prev === 'full' ? 'partial' : 'full'))
            }
            onToggleAiPause={() => setAiPaused((p) => !p)}
            onReopenVictory={() => setVictoryHiddenForInspect(false)}
            onAction={handleAction}
            onUpdateSettings={handleUpdateSettings}
            onOpenSettings={() => setShowSettingsModal(true)}
            onToggleDebugUnlock={handleToggleDebugUnlock}
            assistResult={assistResult}
            assistLoading={assistLoading}
            activeHintEntry={activeHint?.stateKey === assistStateKey ? activeHint.entry : null}
            canRequestHint={canRequestHint}
            hintStage={activeHint?.stateKey === assistStateKey ? hintStage : 'idle'}
            recommendedAction={
              activeHint?.stateKey === assistStateKey ? activeHint.recommendedAction : null
            }
            onRequestHint={handleRequestHint}
          />

          {curtainContext.needsCurtain && (
            <PrivacyCurtain
              playerName={curtainContext.actorName}
              phaseLabel={curtainContext.phaseLabel}
              teamLabel={curtainContext.teamLabel}
              detailLabel={curtainContext.detailLabel}
              onReveal={() => {
                setRevealedHumanId(curtainContext.actorId);
                if (curtainContext.actorId) {
                  flushCatchUpForHuman(curtainContext.actorId);
                }
              }}
            />
          )}

          {gameState.phase === 'gameover' &&
            gameState.victory &&
            !victoryHiddenForInspect &&
            visiblePopup === null && (
            <VictoryModal
              summary={gameState.victory.summary}
              reason={gameState.victory.reason}
              totalTurns={gameState.turnNumber}
              variant={gameState.variant}
              is2v2={gameState.variant === '2v2'}
              players={victoryPlayers}
              chronology={gameState.chronologyEvents ?? []}
              turnSnapshots={gameState.turnSnapshots}
              hasMatchHistory={Boolean(gameState.matchHistory)}
              hasTDWeights={hasTrainedTDWeights(gameState.variant)}
              evalCache={matchEvalCache}
              onStartTrueEval={() => startMatchEvalMode('true')}
              onRequestPerspectiveEval={() => startMatchEvalMode('perspective')}
              onInspectBoard={() => setVictoryHiddenForInspect(true)}
              onExportChronicle={() => {
                const text = formatMatchChronicleText({
                  summary: gameState.victory!.summary,
                  reason: gameState.victory!.reason,
                  totalTurns: gameState.turnNumber,
                  variant: gameState.variant,
                  seed: gameState.seed,
                  players: victoryPlayers,
                  chronology: gameState.chronologyEvents ?? [],
                  log: gameState.log,
                  iconNamesMode: settings.iconNamesMode,
                  useFullChronicle: effectiveShowFullChronicle,
                });
                const stamp = new Date().toISOString().slice(0, 10);
                downloadTextFile(
                  `innovation-chronicle-${gameState.variant}-turn-${gameState.turnNumber}-${stamp}.txt`,
                  text,
                  'text/plain;charset=utf-8'
                );
              }}
              onPlayAgain={() => {
                clearAutoMatchAndPending();
                clearUndoHistory();
                setUndoStack([]);
                setRedoStack([]);
                resetMatchEvalCache();
                handleStartGame({ ...lastConfig, seed: generateRandomSeed() });
              }}
              onReturnTitle={() => {
                clearAutoMatchAndPending();
                clearUndoHistory();
                setUndoStack([]);
                setRedoStack([]);
                setAutoSavedGame(null);
                setRevealedHumanId(null);
                resetPopupTracking();
                resetMatchEvalCache();
                setActiveHint(null);
                setAssistResult(null);
                setVictoryHiddenForInspect(false);
                setGameState(null);
              }}
            />
          )}
        </>
      )}

      {showRulesModal && <RulesModal onClose={() => setShowRulesModal(false)} />}

      {showUIGuideModal && (
        <UIGuideModal
          layoutMode={settings.layoutMode}
          onClose={() => setShowUIGuideModal(false)}
        />
      )}

      {showCardBrowser && <CardBrowserModal onClose={() => setShowCardBrowser(false)} />}

      {showAboutModal && (
        <AboutModal
          initialSubView={aboutInitialSubView}
          onClose={() => setShowAboutModal(false)}
          onOpenBenchmark={() => {
            setShowAboutModal(false);
            setShowBenchmarkModal(true);
          }}
          onWeightsChanged={() => setWeightsVersion((v) => v + 1)}
        />
      )}

      <BenchmarkModal
        open={showBenchmarkModal}
        weightsVersion={weightsVersion}
        onClose={() => {
          setShowBenchmarkModal(false);
          setAboutInitialSubView('ai');
          setShowAboutModal(true);
        }}
      />

      <AllAISetupModal
        open={pendingAllAIConfig !== null}
        autoMode={aiAutoMode}
        onChangeAutoMode={setAiAutoMode}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        onConfirmStart={handleConfirmAllAIStart}
        onCancel={() => setPendingAllAIConfig(null)}
      />

      <SettingsModal
        open={showSettingsModal}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        onOpenSaves={() => setShowSaveModal(true)}
        onSaveAndExitToMenu={() => {
          if (gameState) {
            cancelPendingAutoSave();
            saveAutoMatch(gameState);
            setAutoSavedGame(gameState);
          }
          setRevealedHumanId(null);
          resetPopupTracking();
          resetMatchEvalCache();
          setActiveHint(null);
          setAssistResult(null);
          setVictoryHiddenForInspect(false);
          setAiPaused(false);
          setGameState(null);
        }}
        currentState={gameState}
        viewerId={viewerId}
        onDebugEndGame={handleDebugEndGame}
        onDebugTakeCard={handleDebugTakeCard}
        onDebugChangeUndoMode={handleDebugChangeUndoMode}
        onDebugChangeAiAssistance={handleDebugChangeAiAssistance}
        onDebugTakeOverPlayer={handleDebugTakeOverPlayer}
        onDebugSwapPlayer={handleDebugSwapPlayer}
        onDebugUpdateMatchSeats={handleDebugUpdateMatchSeats}
        onClose={() => setShowSettingsModal(false)}
      />

      <OpponentMoveModal
        notice={visiblePopup?.kind === 'opponent_move' ? visiblePopup.notice : null}
        onDismiss={dismissActivePopup}
      />

      <SelfExecuteModal
        event={visiblePopup?.kind === 'self_execute' ? visiblePopup.event : null}
        isRecap={visiblePopup?.kind === 'self_execute' ? Boolean(visiblePopup.isRecap) : false}
        onDismiss={dismissActivePopup}
      />

      <CardActionNoticeModal
        notice={visiblePopup?.kind === 'action_notice' ? visiblePopup.notice : null}
        onDismiss={dismissActivePopup}
      />

      <AchievementPopupModal
        notice={visiblePopup?.kind === 'achievement' ? visiblePopup.notice : null}
        onDismiss={dismissActivePopup}
      />

      {showSaveModal && (
        <SaveLoadModal
          currentState={gameState}
          onDeleteAutoSave={() => {
            cancelPendingAutoSave();
            clearUndoHistory();
            setUndoStack([]);
            setRedoStack([]);
            setAutoSavedGame(null);
          }}
          onLoadState={(loaded) => {
            setLastConfig({
              variant: loaded.variant,
              controlMode: loaded.controlMode,
              undoMode: loaded.undoMode ?? 'off',
              playerNames: loaded.players.map((p) => p.name),
              playerIsAI: loaded.players.map((p) => p.isAI),
              playerAIBackends: loaded.players.map((p) => p.aiBackend ?? 'heuristic'),
            });
            setRevealedHumanId(null);
            resetPopupTracking(loaded);
            resetMatchEvalCache();
            setActiveHint(null);
            setAssistResult(null);
            aiTracesByStateRef.current = new WeakMap();
            setAiTraces([]);
            setVictoryHiddenForInspect(false);
            setAiPaused(false);
            setChronicleMode('full');
            const manual = isMultiHumanState(loaded) || !settings.autoEndTurn;
            const loadedAllAI = loaded.players.every((p) => p.isAI);
            const next = setManualEndTurn(loaded, manual, loadedAllAI && !aiAutoMode && manual);
            persistUndoHistory(next, [], []);
            setHistoryRevision((r) => r + 1);
            saveAutoMatch(next);
            setAutoSavedGame(next);
            setGameState(next);
          }}
          onClose={() => setShowSaveModal(false)}
        />
      )}

      {debugToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[80] pointer-events-none px-4 py-2 rounded-full border border-t-accent/60 bg-t-table/95 text-xs sm:text-sm font-medium text-t-text shadow-2xl"
        >
          {debugToast}
        </div>
      )}
    </IconNamingProvider>
  );
}

export function App() {
  return (
    <BackNavigationProvider>
      <AppContent />
    </BackNavigationProvider>
  );
}

export default App;
