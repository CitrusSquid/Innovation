import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Lightbulb,
  Pause,
  Play,
  Redo2,
  Settings as SettingsIcon,
  Trash2,
  Undo2,
} from 'lucide-react';
import { BASE_CARD_DATABASE, instantiateCard } from '../data/cards/catalog';
import { getSpecialAchievementProgressLabel } from '../engine/ai';
import {
  AGE_NAMES,
  ALL_AGES,
  ALL_COLORS,
  ALL_FUNCTIONAL_ICONS,
} from '../engine/constants';
import {
  computeIsHorizontalView,
  type AppSettings,
  type ChronicleDirection,
  type MobileViewMode,
} from '../engine/settings';
import { sortHandCards } from '../engine/tdBenchmark';
import type { LiveAssistResult } from '../engine/tdEval';
import { normalizeAIBackend } from '../engine/tdWeights';
import {
  computeDogmaParticipantStatuses,
  getSortedSpecialAchievements,
  getSwipeModeOtherPlayers,
  groupLogEntries,
} from '../engine/uiHelpers';
import { useBackHandler } from '../contexts/BackNavigationContext';
import { FormattedIconText, useIconNaming } from '../contexts/IconNamingContext';
import type {
  AIDecisionTrace,
  ActionLogEntry,
  Age,
  CardColor,
  CardDefinition,
  CardInstance,
  ColorStack,
  FunctionalIcon,
  PlayerView,
  PublicPlayerView,
  TurnAction,
} from '../engine/types';
import { CardTile, ColorStackView, formatAgeCountsCompact } from './CardView';
import { IconGlyph } from './IconGlyph';
import { useLongPress } from '../hooks/useLongPress';
import {
  AchieveModal,
  AchievementsWonModal,
  CardInspectorModal,
  DogmaPromptModal,
  JunkPileModal,
  PileSummaryModal,
  SpecialAchievementsModal,
  type AchievementsWonTarget,
  type PileSummaryTarget,
} from './Modals';

interface TabletopViewProps {
  view: PlayerView;
  settings: AppSettings;
  aiTraces: AIDecisionTrace[];
  aiAutoMode?: boolean;
  isAiPaused?: boolean;
  suppressPrompts?: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  historyRevision?: number;
  canToggleChronicleMode?: boolean;
  chronicleMode?: 'full' | 'partial';
  onToggleChronicleMode?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onToggleAiPause?: () => void;
  onReopenVictory?: () => void;
  onAction: (action: TurnAction) => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onOpenSettings: () => void;
  onToggleDebugUnlock: () => void;
  assistResult?: LiveAssistResult | null;
  assistLoading?: boolean;
  activeHintEntry?: ActionLogEntry | null;
  canRequestHint?: boolean;
  hintStage?: 'idle' | 'suggested' | 'confirm' | 'executing';
  recommendedAction?: TurnAction | null;
  onRequestHint?: () => void;
}

type MobileSectionTab = 'supply' | 'play' | 'chronicle' | `player:${string}`;
type ActionSelectionMode = 'none' | 'meld' | 'dogma';
type PendingMobileConfirm =
  | { kind: 'draw' }
  | { kind: 'achieve' }
  | { kind: 'meld'; cardInstanceId: string }
  | { kind: 'setup_meld'; cardInstanceId: string }
  | { kind: 'dogma'; color: CardColor };

const MOBILE_VIEW_MODES: Array<{ value: MobileViewMode; label: string; title: string }> = [
  { value: 'large_swipe', label: 'Swipe', title: 'Mobile View: Large Swipe' },
  { value: 'compact', label: 'Compact', title: 'Mobile View: Compact Boards' },
  { value: 'large_vertical', label: 'Vertical', title: 'Mobile View: Large Vertical' },
];

const CARD_BY_UPPER_NAME = new Map<string, CardDefinition>(
  BASE_CARD_DATABASE.map((def) => [def.name, def])
);

const CARD_NAME_PATTERN = Array.from(CARD_BY_UPPER_NAME.keys())
  .sort((a, b) => b.length - a.length)
  .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');

const CARD_NAME_REGEX = new RegExp(
  `((?<![A-Za-z0-9])(?:${CARD_NAME_PATTERN})(?![A-Za-z0-9]))`,
  'g'
);

const ICON_TOKEN_SPLIT_REGEX = /(\{\{[^}]+\}\})/g;
const REC_HIGHLIGHT_CLASS =
  'ring-2 ring-[#38BDF8] border-[#38BDF8] shadow-[0_0_12px_rgba(56,189,248,0.45)]';

const ChronicleTextWithCards: React.FC<{
  text: string;
  onSelectCard: (def: CardDefinition) => void;
}> = ({ text, onSelectCard }) => {
  const tokenParts = text.split(ICON_TOKEN_SPLIT_REGEX);
  return (
    <>
      {tokenParts.map((chunk, chunkIdx) => {
        if (!chunk) return null;
        if (chunk.startsWith('{{') && chunk.endsWith('}}')) {
          return <FormattedIconText key={chunkIdx} text={chunk} />;
        }
        const cardParts = chunk.split(CARD_NAME_REGEX);
        return (
          <React.Fragment key={chunkIdx}>
            {cardParts.map((part, partIdx) => {
              if (!part) return null;
              const def = CARD_BY_UPPER_NAME.get(part);
              if (def) {
                return (
                  <button
                    key={partIdx}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectCard(def);
                    }}
                    className="font-semibold underline decoration-dotted underline-offset-2 text-t-highlight hover:text-t-accent cursor-pointer"
                    title={`Inspect ${def.name}`}
                  >
                    {part}
                  </button>
                );
              }
              return <FormattedIconText key={partIdx} text={part} />;
            })}
          </React.Fragment>
        );
      })}
    </>
  );
};

const GroupedChronicle: React.FC<{
  log: ActionLogEntry[];
  direction: ChronicleDirection;
  hintEntry?: ActionLogEntry | null;
  onSelectCard: (def: CardDefinition) => void;
}> = ({ log, direction, hintEntry, onSelectCard }) => {
  const groupedTurns = useMemo(() => groupLogEntries(log, direction), [log, direction]);

  const renderHintCard = () =>
    hintEntry ? (
      <div
        key={hintEntry.id}
        className="rounded-md border border-t-accent/55 bg-t-accent-surface/85 p-2 space-y-1"
      >
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-t-highlight">
          <Lightbulb className="w-3.5 h-3.5 text-t-accent shrink-0" />
          <span>AI Suggestion</span>
        </div>
        <div className="text-[11.5px] leading-snug text-t-text-soft whitespace-pre-line">
          <ChronicleTextWithCards text={hintEntry.message} onSelectCard={onSelectCard} />
        </div>
      </div>
    ) : null;

  return (
    <div className="space-y-2">
      {direction !== 'chronological' && renderHintCard()}
      {groupedTurns.map((turnGroup) => (
        <div
          key={turnGroup.turn}
          className="rounded-md border border-t-border/12 bg-t-table/75 p-2 space-y-1.5"
        >
          <div className="flex items-center justify-between text-[11px] font-mono-num font-semibold text-t-highlight border-b border-t-border/10 pb-0.5">
            <span>{turnGroup.turn === 0 ? 'Setup' : `Turn ${turnGroup.turn}`}</span>
          </div>

          <div className="space-y-1.5">
            {turnGroup.players.map((pg, idx) => (
              <div key={`${turnGroup.turn}_${pg.actorId}_${idx}`} className="space-y-0.5">
                {pg.actorId !== 'system' && (
                  <div className="text-[11px] font-semibold text-t-text">{pg.actorName}</div>
                )}
                <div className="space-y-1 pl-2 border-l border-t-border/20">
                  {pg.entries.map(({ entry, subEntries }) => (
                    <div key={entry.id} className="space-y-0.5">
                      <div className="text-[11.5px] leading-snug text-t-text-muted">
                        {entry.actionTag && (
                          <span className="font-mono-num text-[10px] font-semibold text-t-accent mr-1">
                            [{entry.actionTag}]
                          </span>
                        )}
                        <span className="whitespace-pre-line">
                          <ChronicleTextWithCards
                            text={entry.message}
                            onSelectCard={onSelectCard}
                          />
                        </span>
                      </div>
                      {entry.tdEval && (
                        <div className="font-mono-num text-[10px] text-t-text-faint">
                          Win {entry.tdEval.winProb.toFixed(2)} (
                          {entry.tdEval.delta >= 0 ? '+' : ''}
                          {entry.tdEval.delta.toFixed(2)})
                        </div>
                      )}
                      {subEntries.length > 0 && (
                        <div className="pl-2.5 space-y-0.5 border-l border-t-border/15">
                          {subEntries.map((sub) => (
                            <div key={sub.id} className="text-[10.5px] leading-snug text-t-text-faint">
                              {sub.actionTag && (
                                <span className="font-mono-num text-[9.5px] font-medium text-t-accent/85 mr-1">
                                  [{sub.actionTag}]
                                </span>
                              )}
                              <span className="whitespace-pre-line">
                                <ChronicleTextWithCards
                                  text={sub.message}
                                  onSelectCard={onSelectCard}
                                />
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
      {direction === 'chronological' && renderHintCard()}
    </div>
  );
};

const AIDecisionTraceList: React.FC<{
  traces: AIDecisionTrace[];
  hasHeuristicAI: boolean;
}> = ({ traces, hasHeuristicAI }) => {
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  if (traces.length === 0) {
    return (
      <div className="py-8 text-center text-xs text-t-text-faint">
        {hasHeuristicAI ? 'No AI decisions recorded yet.' : 'No Heuristic AI detected'}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {[...traces].reverse().map((trace) => (
        <div
          key={trace.id}
          className="rounded-md border border-t-border/15 bg-t-table/85 p-2 space-y-1.5"
        >
          <div className="flex items-center justify-between gap-1 text-[10.5px] font-mono-num">
            <span className="font-bold text-t-highlight">
              Turn {trace.turn} · {trace.actorName}
            </span>
            <span className="text-t-text-sub">{trace.actionLabel}</span>
          </div>
          <div className="text-[10px] text-t-text-faint font-mono-num">{trace.situationSummary}</div>
          <div className="text-[11px] font-semibold text-t-text">
            Chosen: <span className="text-t-highlight">{trace.chosenLabel}</span>
          </div>
          {trace.candidates.length > 0 && (
            <div className="space-y-1 pt-1 border-t border-t-border/10">
              {trace.candidates.map((cand, idx) => {
                const candKey = `${trace.id}_c_${idx}`;
                const hasBreakdown = Boolean(cand.breakdown && cand.breakdown.length > 0);
                const isExpanded = expandedKey === candKey;
                const isTDTrace = trace.actionLabel.startsWith('TD AI');
                return (
                  <div key={candKey} className="space-y-0.5">
                    <button
                      type="button"
                      disabled={!hasBreakdown}
                      onClick={() =>
                        setExpandedKey((prev) => (prev === candKey ? null : candKey))
                      }
                      className={`w-full flex items-center justify-between gap-2 text-left text-[10.5px] font-mono-num px-1.5 py-0.5 rounded transition-colors ${
                        cand.selected
                          ? 'bg-t-accent-surface text-t-highlight font-semibold'
                          : 'text-t-text-sub hover:bg-t-text/5'
                      } ${hasBreakdown ? 'cursor-pointer' : 'cursor-default'}`}
                    >
                      <span className="flex items-center gap-1 min-w-0 truncate">
                        {hasBreakdown &&
                          (isExpanded ? (
                            <ChevronUp className="w-3 h-3 shrink-0 opacity-75" />
                          ) : (
                            <ChevronDown className="w-3 h-3 shrink-0 opacity-75" />
                          ))}
                        <span className="truncate">{cand.label}</span>
                      </span>
                      <span className="shrink-0">
                        {isTDTrace ? `${cand.score.toFixed(1)}%` : cand.score.toFixed(2)}
                      </span>
                    </button>

                    {isExpanded && cand.breakdown && cand.breakdown.length > 0 && (
                      <div className="ml-3 pl-2 border-l border-t-border/20 py-0.5 space-y-0.5">
                        {cand.breakdown.map((item) => {
                          const isPct = item.factor.endsWith('%');
                          const isSigned =
                            !isPct ||
                            item.factor.includes('Delta') ||
                            item.factor.includes('Adjustment');
                          const formatted =
                            item.factor === 'Chance Branches Evaluated'
                              ? `${Math.round(item.delta)}`
                              : isPct
                              ? `${isSigned && item.delta >= 0 ? '+' : ''}${item.delta.toFixed(1)}%`
                              : item.delta >= 0
                              ? `+${item.delta.toFixed(2)}`
                              : item.delta.toFixed(2);
                          return (
                            <div
                              key={item.factor}
                              className="flex items-center justify-between gap-2 text-[10px] font-mono-num text-t-text-faint"
                            >
                              <span className="truncate">{item.factor}</span>
                              <span
                                className={
                                  item.delta >= 0 ? 'text-[#8FD19E]' : 'text-[#E89B90]'
                                }
                              >
                                {formatted}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ))}
    </div>
  );
};

function computeIconLeaderClassesByPlayer(
  players: ReadonlyArray<PublicPlayerView>
): Map<string, Partial<Record<FunctionalIcon, string>>> {
  const activePlayers = players.filter((p) => !p.eliminated);
  const result = new Map<string, Partial<Record<FunctionalIcon, string>>>();
  for (const p of players) {
    result.set(p.id, {});
  }

  for (const icon of ALL_FUNCTIONAL_ICONS) {
    let maxVal = 0;
    let countAtMax = 0;
    for (const p of activePlayers) {
      const val = p.visibleIcons[icon];
      if (val > maxVal) {
        maxVal = val;
        countAtMax = 1;
      } else if (val > 0 && val === maxVal) {
        countAtMax++;
      }
    }
    if (maxVal === 0) continue;
    const leaderClass =
      countAtMax === 1 ? 'text-[#f6c945] font-bold' : 'text-[#c88a1e] font-semibold';
    for (const p of activePlayers) {
      if (p.visibleIcons[icon] === maxVal) {
        result.get(p.id)![icon] = leaderClass;
      }
    }
  }
  return result;
}

export const TabletopView: React.FC<TabletopViewProps> = ({
  view,
  settings,
  aiTraces,
  aiAutoMode = true,
  isAiPaused = false,
  suppressPrompts = false,
  canUndo = false,
  canRedo = false,
  historyRevision = 0,
  canToggleChronicleMode = false,
  chronicleMode = 'full',
  onToggleChronicleMode,
  onUndo,
  onRedo,
  onToggleAiPause,
  onReopenVictory,
  onAction,
  onUpdateSettings,
  onOpenSettings,
  onToggleDebugUnlock,
  assistResult = null,
  assistLoading = false,
  activeHintEntry = null,
  canRequestHint = false,
  hintStage = 'idle',
  recommendedAction = null,
  onRequestHint,
}) => {
  const settingsLongPressHandlers = useLongPress({
    durationMs: 5000,
    onLongPress: onToggleDebugUnlock,
    onClick: onOpenSettings,
  });
  const [inspectCard, setInspectCard] = useState<{
    card: CardInstance;
    isOwnHand: boolean;
  } | null>(null);
  const [inspectStack, setInspectStack] = useState<{
    stack: ColorStack;
    isOwnBoard: boolean;
    ownerId: string;
  } | null>(null);
  const { iconLabels } = useIconNaming();
  const [pileSummary, setPileSummary] = useState<PileSummaryTarget | null>(null);
  const [achievementsWonTarget, setAchievementsWonTarget] =
    useState<AchievementsWonTarget | null>(null);
  const [showJunkModal, setShowJunkModal] = useState(false);
  const [showSpecialModal, setShowSpecialModal] = useState(false);
  const [mobileTab, setMobileTab] = useState<MobileSectionTab>('play');
  const [sidebarTab, setSidebarTab] = useState<'chronicle' | 'ai'>('chronicle');
  const [showAchievePicker, setShowAchievePicker] = useState(false);
  const [actionMode, setActionMode] = useState<ActionSelectionMode>('none');
  const [hoveredDogmaColor, setHoveredDogmaColor] = useState<CardColor | null>(null);
  const [setupMeldMode, setSetupMeldMode] = useState(false);
  const [sortedHandOrder, setSortedHandOrder] = useState<string[] | null>(null);
  const [mobileHandCompact, setMobileHandCompact] = useState(false);
  const [pendingMobileConfirm, setPendingMobileConfirm] =
    useState<PendingMobileConfirm | null>(null);
  const [minimizedPromptId, setMinimizedPromptId] = useState<string | null>(null);
  const mobileCarouselRef = useRef<HTMLDivElement | null>(null);
  const carouselScrollTimerRef = useRef<number | null>(null);
  const desktopChronicleScrollRef = useRef<HTMLDivElement | null>(null);
  const mobileChronicleScrollRef = useRef<HTMLDivElement | null>(null);
  const prevChronicleDirectionRef = useRef<ChronicleDirection>(settings.chronicleDirection);
  const handSectionRef = useRef<HTMLElement | null>(null);
  const handScrollRef = useRef<HTMLDivElement | null>(null);
  const handDragRef = useRef<{ active: boolean; startX: number; scrollLeft: number; moved: boolean }>({
    active: false,
    startX: 0,
    scrollLeft: 0,
    moved: false,
  });

  const is2v2 = view.variant === '2v2';
  const isAllAI = view.players.every((p) => p.isAI);
  const viewerIdx = view.players.findIndex((p) => p.id === view.viewerId);
  const viewerPublic = viewerIdx >= 0 ? view.players[viewerIdx] : undefined;
  const viewerIsHuman = !viewerPublic?.isAI && !view.viewerMasked;
  const isViewerMasked = Boolean(view.viewerMasked);

  useEffect(() => {
    setSortedHandOrder(null);
  }, [view.viewer.id]);

  const displayedHand = useMemo(() => {
    const newest = sortHandCards(view.viewer.hand, 'newest');
    if (!sortedHandOrder) return newest;
    const orderIdx = new Map(sortedHandOrder.map((id, i) => [id, i]));
    const newCards = newest.filter((c) => !orderIdx.has(c.instanceId));
    const existingSorted = newest
      .filter((c) => orderIdx.has(c.instanceId))
      .sort((a, b) => (orderIdx.get(a.instanceId) ?? 0) - (orderIdx.get(b.instanceId) ?? 0));
    return [...newCards, ...existingSorted];
  }, [view.viewer.hand, sortedHandOrder]);

  useEffect(() => {
    if (
      minimizedPromptId &&
      (!view.pendingPromptForViewer || view.pendingPromptForViewer.id !== minimizedPromptId)
    ) {
      setMinimizedPromptId(null);
    }
  }, [minimizedPromptId, view.pendingPromptForViewer]);

  const isPromptMinimized =
    Boolean(view.pendingPromptForViewer) &&
    view.pendingPromptForViewer?.id === minimizedPromptId;

  const isSetupMeldReady =
    view.phase === 'setup' &&
    view.pendingPromptForViewer?.kind === 'setup_meld' &&
    viewerIsHuman;

  useEffect(() => {
    setSetupMeldMode(false);
    setPendingMobileConfirm(null);
  }, [isSetupMeldReady, view.viewerId]);

  useEffect(() => {
    setActionMode('none');
    setHoveredDogmaColor(null);
    setSetupMeldMode(false);
    setShowAchievePicker(false);
    setPendingMobileConfirm(null);
    setMinimizedPromptId(null);
    setInspectCard(null);
    setInspectStack(null);
    setPileSummary(null);
    setAchievementsWonTarget(null);
    setShowJunkModal(false);
    setShowSpecialModal(false);
  }, [historyRevision, view.viewerId, view.viewerMasked]);

  const renderUndoRedoButtons = (compact = false) => {
    if (view.undoMode === 'off') return null;
    const btnSize = compact
      ? 'min-h-[30px] min-w-[30px] sm:min-h-[34px] sm:min-w-[34px] px-1.5 rounded-md'
      : 'h-6 w-6 rounded';
    return (
      <>
        <button
          type="button"
          onClick={onUndo}
          disabled={!canUndo || !onUndo}
          aria-label="Undo"
          title={canUndo ? 'Undo' : 'Nothing to undo'}
          className={`${btnSize} border inline-flex items-center justify-center shrink-0 transition-colors ${
            canUndo && onUndo
              ? 'border-t-border/25 bg-t-table text-t-text-soft hover:text-t-text hover:border-t-highlight cursor-pointer'
              : 'border-t-border/15 bg-t-table/45 text-t-text-faint opacity-35 cursor-not-allowed'
          }`}
        >
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={onRedo}
          disabled={!canRedo || !onRedo}
          aria-label="Redo"
          title={canRedo ? 'Redo' : 'Nothing to redo'}
          className={`${btnSize} border inline-flex items-center justify-center shrink-0 transition-colors ${
            canRedo && onRedo
              ? 'border-t-border/25 bg-t-table text-t-text-soft hover:text-t-text hover:border-t-highlight cursor-pointer'
              : 'border-t-border/15 bg-t-table/45 text-t-text-faint opacity-35 cursor-not-allowed'
          }`}
        >
          <Redo2 className="w-3.5 h-3.5" />
        </button>
      </>
    );
  };

  const isViewerTurn =
    view.phase === 'playing' &&
    view.currentPlayerId === view.viewerId &&
    !view.pendingPromptForViewer &&
    view.waitingOnPlayerId === null;

  const canActOnTurn = isViewerTurn && view.actionsRemaining > 0 && viewerIsHuman && !isViewerMasked;
  const canManualEndTurn =
    view.manualEndTurn &&
    !isViewerMasked &&
    view.phase === 'playing' &&
    view.actionsRemaining === 0 &&
    !view.pendingPromptForViewer &&
    view.waitingOnPlayerId === null &&
    ((viewerIsHuman && view.currentPlayerId === view.viewerId) || (isAllAI && !aiAutoMode));

  useEffect(() => {
    if (!canActOnTurn) {
      setActionMode('none');
      setShowAchievePicker(false);
    }
    setPendingMobileConfirm(null);
  }, [canActOnTurn, view.turnNumber, view.actionsRemaining, view.viewerId]);

  useEffect(() => {
    setPendingMobileConfirm(null);
  }, [actionMode, setupMeldMode]);

  useEffect(() => {
    if (actionMode !== 'dogma' || !canActOnTurn) {
      setHoveredDogmaColor(null);
    }
  }, [actionMode, canActOnTurn]);

  const previewDogmaColor: CardColor | null =
    actionMode === 'dogma' && canActOnTurn
      ? hoveredDogmaColor ??
        (pendingMobileConfirm?.kind === 'dogma' ? pendingMobileConfirm.color : null)
      : null;

  const iconLeaderClassesByPlayer = useMemo(
    () => computeIconLeaderClassesByPlayer(view.players),
    [view.players]
  );

  const previewDogmaCard = useMemo(() => {
    if (!previewDogmaColor) return null;
    const cards = view.viewer.board[previewDogmaColor].cards;
    const top = cards.length > 0 ? cards[cards.length - 1] : null;
    return top && top.abilities.length > 0 ? top : null;
  }, [previewDogmaColor, view.viewer.board]);

  const hasHeuristicAI = view.players.some(
    (p) => p.isAI && normalizeAIBackend(p.aiBackend) === 'heuristic'
  );
  const showAiTab = settings.debugUnlocked && settings.debugShowAiDecisions && hasHeuristicAI;
  const activeRec =
    (hintStage === 'suggested' || hintStage === 'confirm') &&
    recommendedAction &&
    'playerId' in recommendedAction &&
    recommendedAction.playerId === view.viewerId
      ? recommendedAction
      : null;

  useEffect(() => {
    if (!showAiTab && sidebarTab === 'ai') {
      setSidebarTab('chronicle');
    }
  }, [showAiTab, sidebarTab]);

  const currentPlayerPublic = view.players.find((p) => p.id === view.currentPlayerId);

  const viewerTeamId = view.viewer.teamId;

  const allyPlayer: PublicPlayerView | null =
    is2v2 && viewerIdx >= 0 ? view.players[(viewerIdx + 2) % 4] ?? null : null;
  const enemies2v2: PublicPlayerView[] =
    is2v2 && viewerIdx >= 0
      ? [view.players[(viewerIdx + 1) % 4], view.players[(viewerIdx + 3) % 4]].filter(
          (p): p is PublicPlayerView => Boolean(p)
        )
      : [];

  const opponents: PublicPlayerView[] = is2v2
    ? [allyPlayer, ...enemies2v2].filter((p): p is PublicPlayerView => Boolean(p))
    : view.players.filter((p) => p.id !== view.viewerId);

  const swipeOtherPlayers = useMemo(
    () => getSwipeModeOtherPlayers(view.players, view.viewerId),
    [view.players, view.viewerId]
  );

  const getPlayerPanelSurfaceClass = (teamId: string, isActiveTurn: boolean) => {
    if (!is2v2) {
      return isActiveTurn
        ? 'bg-t-panel-active border-t-accent'
        : 'bg-t-surface/90 border-t-border/18';
    }
    if (teamId === viewerTeamId) {
      return isActiveTurn
        ? 'bg-t-team-a-active border-t-team-a-active-border'
        : 'bg-t-team-a-bg/95 border-t-team-a-border/45';
    }
    return isActiveTurn
      ? 'bg-t-team-b-active border-t-accent'
      : 'bg-t-team-b-bg/95 border-t-team-b-border/45';
  };

  // Layout mode computation: Horizontal/Desktop vs Vertical/Mobile
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() =>
    typeof window !== 'undefined'
      ? { width: window.innerWidth, height: window.innerHeight }
      : { width: 1280, height: 800 }
  );
  useEffect(() => {
    const updateSize = () =>
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', updateSize);
    window.addEventListener('orientationchange', updateSize);
    return () => {
      window.removeEventListener('resize', updateSize);
      window.removeEventListener('orientationchange', updateSize);
    };
  }, []);

  const isLandscapeLayout = computeIsHorizontalView(
    settings.layoutMode,
    viewportSize.width,
    viewportSize.height
  );
  const isNarrowHorizontal = isLandscapeLayout && viewportSize.width < 1024;
  const isMobileCarousel = !isLandscapeLayout;
  const isSwipeCarousel = !isLandscapeLayout && settings.mobileViewMode === 'large_swipe';

  const mobileCarouselPanes = useMemo(() => {
    const panes: Array<{
      id: MobileSectionTab;
      label: string;
      player?: PublicPlayerView;
    }> = [
      { id: 'supply', label: 'Decks' },
      { id: 'play', label: isSwipeCarousel ? 'You' : 'Play' },
    ];
    if (isSwipeCarousel) {
      for (const opp of swipeOtherPlayers) {
        panes.push({ id: `player:${opp.id}`, label: opp.name, player: opp });
      }
    }
    panes.push({ id: 'chronicle', label: 'Log' });
    return panes;
  }, [isSwipeCarousel, swipeOtherPlayers]);

  const getCarouselPaneIndex = (tab: MobileSectionTab): number => {
    const idx = mobileCarouselPanes.findIndex((p) => p.id === tab);
    if (idx >= 0) return idx;
    const playIdx = mobileCarouselPanes.findIndex((p) => p.id === 'play');
    return playIdx >= 0 ? playIdx : 0;
  };

  const navigateMobileTab = (tab: MobileSectionTab, instant = false) => {
    setMobileTab(tab);
    if (isMobileCarousel && mobileCarouselRef.current) {
      const el = mobileCarouselRef.current;
      const targetLeft = getCarouselPaneIndex(tab) * el.clientWidth;
      if (instant) {
        el.scrollLeft = targetLeft;
      } else {
        el.scrollTo({ left: targetLeft, behavior: 'smooth' });
      }
    }
  };

  const mobileTabRef = useRef(mobileTab);
  mobileTabRef.current = mobileTab;

  useLayoutEffect(() => {
    if (!isMobileCarousel) return;
    const el = mobileCarouselRef.current;
    if (!el) return;
    const idx = mobileCarouselPanes.findIndex((p) => p.id === mobileTabRef.current);
    const playIdx = mobileCarouselPanes.findIndex((p) => p.id === 'play');
    const safeIdx = idx >= 0 ? idx : Math.max(0, playIdx);
    el.scrollLeft = safeIdx * el.clientWidth;
  }, [isMobileCarousel, settings.mobileViewMode, viewportSize.width, mobileCarouselPanes]);

  useEffect(() => {
    return () => {
      if (carouselScrollTimerRef.current !== null) {
        window.clearTimeout(carouselScrollTimerRef.current);
      }
    };
  }, []);

  const handleMobileCarouselScroll = () => {
    const el = mobileCarouselRef.current;
    if (!el || el.clientWidth <= 0) return;
    if (carouselScrollTimerRef.current !== null) {
      window.clearTimeout(carouselScrollTimerRef.current);
    }
    const syncTab = () => {
      const w = el.clientWidth;
      if (w <= 0) return;
      const idx = Math.max(
        0,
        Math.min(mobileCarouselPanes.length - 1, Math.round(el.scrollLeft / w))
      );
      const nextTab = mobileCarouselPanes[idx]?.id ?? 'play';
      setMobileTab((prev) => (prev === nextTab ? prev : nextTab));
    };
    const w = el.clientWidth;
    const nearestIdx = Math.max(
      0,
      Math.min(mobileCarouselPanes.length - 1, Math.round(el.scrollLeft / w))
    );
    if (Math.abs(el.scrollLeft - nearestIdx * w) < 3) {
      syncTab();
    } else {
      carouselScrollTimerRef.current = window.setTimeout(syncTab, 80);
    }
  };

  useEffect(() => {
    setPendingMobileConfirm(null);
  }, [isLandscapeLayout]);

  useEffect(() => {
    if (!isLandscapeLayout && !isSwipeCarousel && mobileTab.startsWith('player:')) {
      setMobileTab('play');
    }
  }, [isLandscapeLayout, isSwipeCarousel, mobileTab]);

  useLayoutEffect(() => {
    const prevDir = prevChronicleDirectionRef.current;
    const curDir = settings.chronicleDirection;
    const toggledToNewestTop = prevDir === 'chronological' && curDir !== 'chronological';
    prevChronicleDirectionRef.current = curDir;

    const showingChronicle = sidebarTab !== 'ai' || !showAiTab;
    if (!showingChronicle) return;

    const scrollToEdge = (toBottom: boolean) => {
      if (isLandscapeLayout) {
        const el = desktopChronicleScrollRef.current;
        if (el) el.scrollTop = toBottom ? el.scrollHeight : 0;
      } else if (isMobileCarousel) {
        const el = mobileChronicleScrollRef.current;
        if (el) el.scrollTop = toBottom ? el.scrollHeight : 0;
      }
    };

    if (curDir === 'chronological') {
      scrollToEdge(true);
    } else if (toggledToNewestTop) {
      scrollToEdge(false);
    }
  }, [
    settings.chronicleDirection,
    view.log.length,
    activeHintEntry?.id,
    sidebarTab,
    showAiTab,
    isLandscapeLayout,
    isMobileCarousel,
    mobileTab,
  ]);

  const currentMobileViewMeta =
    MOBILE_VIEW_MODES.find((m) => m.value === settings.mobileViewMode) ?? MOBILE_VIEW_MODES[0];

  const handleCycleMobileViewMode = () => {
    const idx = MOBILE_VIEW_MODES.findIndex((m) => m.value === settings.mobileViewMode);
    const next = MOBILE_VIEW_MODES[(idx + 1) % MOBILE_VIEW_MODES.length].value;
    onUpdateSettings({ mobileViewMode: next });
    if (next !== 'large_swipe' && mobileTab.startsWith('player:')) {
      setMobileTab('play');
    }
  };

  const drawAgeTarget = ALL_AGES.find(
    (age) => age >= Math.max(1, view.viewer.highestTopAge) && view.deckCounts[age] > 0
  );

  const eligibleAchieveAges = Array.from(
    new Set(
      view.standardAchievementBacks
        .map((b) => b.age)
        .filter(
          (age) =>
            view.viewer.scoreTotal >= age * 5 && view.viewer.highestTopAge >= age
        )
    )
  ).sort((a, b) => a - b);

  const dogmaReadyColors = ALL_COLORS.filter((color) => {
    const cards = view.viewer.board[color].cards;
    const top = cards.length > 0 ? cards[cards.length - 1] : null;
    return top !== null && top.abilities.length > 0;
  });

  useBackHandler(
    actionMode !== 'none',
    () => {
      setActionMode('none');
      setHoveredDogmaColor(null);
    },
    10
  );
  useBackHandler(setupMeldMode, () => setSetupMeldMode(false), 10);
  useBackHandler(pendingMobileConfirm !== null, () => setPendingMobileConfirm(null), 12);
  useBackHandler(pileSummary !== null, () => setPileSummary(null), 20);
  useBackHandler(achievementsWonTarget !== null, () => setAchievementsWonTarget(null), 20);
  useBackHandler(showJunkModal, () => setShowJunkModal(false), 20);
  useBackHandler(showSpecialModal, () => setShowSpecialModal(false), 20);
  useBackHandler(
    showAchievePicker && canActOnTurn && eligibleAchieveAges.length > 0,
    () => setShowAchievePicker(false),
    20
  );

  const handleMeldButtonPress = () => {
    if (!canActOnTurn || view.viewer.hand.length === 0) return;
    setShowAchievePicker(false);
    setPendingMobileConfirm(null);
    navigateMobileTab('play');
    setActionMode((prev) => (prev === 'meld' ? 'none' : 'meld'));
  };

  const handleAchieveButtonPress = () => {
    if (!canActOnTurn || eligibleAchieveAges.length === 0) return;
    setActionMode('none');
    setPendingMobileConfirm(null);
    setShowAchievePicker(true);
  };

  const handleDogmaButtonPress = () => {
    if (!canActOnTurn || dogmaReadyColors.length === 0) return;
    setShowAchievePicker(false);
    setPendingMobileConfirm(null);
    navigateMobileTab('play');
    setActionMode((prev) => (prev === 'dogma' ? 'none' : 'dogma'));
  };

  const scrollHandBy = (delta: number) => {
    const el = handScrollRef.current;
    if (!el) return;
    el.scrollBy({ left: delta, behavior: 'smooth' });
  };

  const onHandPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (settings.expandedHand || e.pointerType !== 'mouse' || e.button !== 0) return;
    const el = handScrollRef.current;
    if (!el) return;
    handDragRef.current = {
      active: true,
      startX: e.clientX,
      scrollLeft: el.scrollLeft,
      moved: false,
    };
  };

  const onHandPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const state = handDragRef.current;
    const el = handScrollRef.current;
    if (!state.active || !el) return;
    const dx = e.clientX - state.startX;
    if (Math.abs(dx) > 6) {
      state.moved = true;
    }
    el.scrollLeft = state.scrollLeft - dx;
  };

  const onHandPointerUp = () => {
    handDragRef.current.active = false;
  };

  const isCompactHand = mobileHandCompact;
  const handContainerHeightClass = isCompactHand
    ? settings.expandedHand
      ? settings.cardSize === 'large'
        ? 'min-h-[86px] max-h-[240px]'
        : settings.cardSize === 'medium'
        ? 'min-h-[76px] max-h-[210px]'
        : 'min-h-[66px] max-h-[180px]'
      : settings.cardSize === 'large'
      ? 'h-[86px] sm:h-[94px]'
      : settings.cardSize === 'medium'
      ? 'h-[76px] sm:h-[82px]'
      : 'h-[66px] sm:h-[70px]'
    : settings.expandedHand
    ? settings.cardSize === 'large'
      ? 'h-[476px] sm:h-[514px]'
      : settings.cardSize === 'medium'
      ? 'h-[408px] sm:h-[436px]'
      : 'h-[346px] sm:h-[364px]'
    : settings.cardSize === 'large'
    ? 'h-[234px] sm:h-[254px]'
    : settings.cardSize === 'medium'
    ? 'h-[198px] sm:h-[214px]'
    : 'h-[168px] sm:h-[178px]';

  const standardAchieveAges: Age[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const availableStandardAgeSet = new Set(view.standardAchievementBacks.map((b) => b.age));

  const sortedSpecialAchievements = useMemo(
    () =>
      getSortedSpecialAchievements(
        view.availableSpecialAchievements,
        view.players,
        view.specialAchievementStatus
      ),
    [view.availableSpecialAchievements, view.players, view.specialAchievementStatus]
  );

  const renderSupplySectionContent = (inlineSpecials = false) => (
    <div className={inlineSpecials ? 'space-y-2' : 'space-y-2.5'}>
      <div>
        <div className="flex items-center justify-between gap-2">
          <span className="font-display font-semibold text-xs sm:text-sm text-t-text">
            Decks
          </span>
          <button
            type="button"
            onClick={() => setShowJunkModal(true)}
            title="Inspect Junk pile"
            className="min-h-[26px] inline-flex items-center gap-1 rounded border border-t-border/20 bg-t-table px-2 py-0.5 font-mono-num text-[11px] text-t-text-soft hover:border-t-highlight cursor-pointer"
          >
            <Trash2 className="w-3 h-3 text-t-text-sub" />
            <span>{view.junkCount}</span>
          </button>
        </div>

        {/* 11 Age Decks */}
        <div className="mt-1.5 grid grid-cols-6 gap-1">
          {ALL_AGES.map((age) => {
            const count = view.deckCounts[age];
            const isNextDraw = drawAgeTarget === age;
            const isRecDraw = activeRec?.type === 'draw' && isNextDraw;
            return (
              <div
                key={age}
                title={`Age ${age}: ${AGE_NAMES[age]} (${count} left)`}
                className={`rounded border px-1 py-0.5 text-center ${
                  isRecDraw
                    ? `${REC_HIGHLIGHT_CLASS} bg-t-accent-surface`
                    : isNextDraw
                    ? 'border-t-accent bg-t-accent-surface'
                    : count === 0
                    ? 'border-t-border/10 bg-t-table/50 opacity-45'
                    : 'border-t-border/20 bg-t-table'
                }`}
              >
                <div className="font-mono-num text-[11px] font-bold text-t-text leading-tight">
                  {age}
                </div>
                <div className="font-mono-num text-[9.5px] text-t-text-sub leading-tight">
                  {count}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Achievements Section (2 rows of 5 for Ages 1..10 + Special button on desktop or inline list on mobile) */}
      <div className="pt-2 border-t border-t-border/15">
        <div className="flex items-center justify-between gap-2">
          <span className="font-display font-semibold text-xs sm:text-sm text-t-text">
            Achievements
          </span>
          {!inlineSpecials && (
            <button
              type="button"
              onClick={() => setShowSpecialModal(true)}
              className="min-h-[26px] rounded border border-t-border/20 bg-t-table px-2 py-0.5 font-mono-num text-[11px] text-t-text-soft hover:border-t-highlight cursor-pointer"
            >
              Special {view.availableSpecialAchievements.length}/5
            </button>
          )}
        </div>

        <div className="mt-1.5 grid grid-cols-5 gap-1">
          {standardAchieveAges.map((age) => {
            const available = availableStandardAgeSet.has(age);
            const isRecAchieve = activeRec?.type === 'achieve' && activeRec.age === age;
            return (
              <div
                key={age}
                title={
                  available
                    ? `Standard Achievement Age ${age} available`
                    : `Standard Achievement Age ${age} claimed or junked`
                }
                className={`rounded border py-1 text-center font-mono-num text-[11px] font-bold ${
                  isRecAchieve
                    ? `${REC_HIGHLIGHT_CLASS} bg-t-table text-t-text`
                    : available
                    ? 'border-t-border/25 bg-t-table text-t-text'
                    : 'border-t-border/10 bg-t-table/35 text-t-text-disabled line-through opacity-45'
                }`}
              >
                {age}
              </div>
            );
          })}
        </div>

        {inlineSpecials && (
          <div className="mt-2 pt-2 border-t border-t-border/15 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-display font-semibold text-xs text-t-text">
                Special Achievements
              </span>
              <span className="font-mono-num text-[10.5px] text-t-text-sub">
                {view.availableSpecialAchievements.length}/5 available
              </span>
            </div>
            <div className="space-y-1">
              {sortedSpecialAchievements.map(({ def: sa, available, ownerName, viaCardName }) => (
                <div
                  key={sa.id}
                  data-testid={`inline-special-${sa.id}`}
                  data-available={available ? 'true' : 'false'}
                  className={`rounded border px-2 py-1.5 text-xs ${
                    available
                      ? 'border-t-border/20 bg-t-table'
                      : 'border-t-border/10 bg-t-table/40 opacity-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 leading-tight">
                    <span
                      className={`font-display font-bold text-xs ${
                        available ? 'text-t-highlight' : 'text-t-text-faint'
                      }`}
                    >
                      {sa.name}
                    </span>
                    <span className="font-mono-num text-[10.5px] text-t-text-sub shrink-0">
                      {available ? (
                        <FormattedIconText
                          text={getSpecialAchievementProgressLabel(view, sa.id)}
                        />
                      ) : ownerName ? (
                        `Claimed (${ownerName})`
                      ) : (
                        'Junked'
                      )}
                    </span>
                  </div>
                  <p
                    className={`mt-0.5 leading-tight ${
                      viaCardName ? 'text-[10.5px] text-t-text-faint/80' : 'text-[11px] text-t-text-muted'
                    }`}
                  >
                    <FormattedIconText text={sa.description} />
                  </p>
                  <p className="mt-0.5 font-mono-num text-[10px] text-t-text-faint leading-tight">
                    {viaCardName
                      ? `Awarded by Dogma effect - ${viaCardName}`
                      : `Card: ${sa.altCardName} [${sa.altCardAge}]`}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  const renderPlayerIconStrip = (
    playerId: string,
    counts: Record<FunctionalIcon, number>,
    size: number
  ) => (
    <div
      className={`flex items-center ${
        isLandscapeLayout
          ? is2v2
            ? 'gap-1.5 text-xs'
            : 'gap-2.5 text-[13px]'
          : 'gap-[3px] sm:gap-1.5 text-[11.5px] sm:text-xs'
      } shrink-0 font-mono-num`}
    >
      {ALL_FUNCTIONAL_ICONS.map((ic) => {
        let dogmaBoxClass = '';
        if (previewDogmaCard && ic === previewDogmaCard.featuredIcon) {
          const actorCount = view.viewer.visibleIcons[ic];
          const targetCount = counts[ic];
          if (playerId === view.viewerId || targetCount === actorCount) {
            dogmaBoxClass = 'bg-[#EAB308]/18 ring-1 ring-[#EAB308]/65';
          } else if (targetCount > actorCount) {
            dogmaBoxClass = 'bg-[#38BDF8]/20 ring-1 ring-[#7DD3FC]/85';
          } else {
            dogmaBoxClass = 'bg-[#F87171]/22 ring-1 ring-[#FCA5A5]/85';
          }
        }
        return (
          <span
            key={ic}
            title={`${iconLabels[ic]}: ${counts[ic]}`}
            className={`relative inline-flex items-center ${
              isLandscapeLayout ? 'gap-1' : 'gap-[1px] sm:gap-0.5'
            } ${iconLeaderClassesByPlayer.get(playerId)?.[ic] ?? 'text-t-text'}`}
          >
            {dogmaBoxClass && (
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute -inset-x-[3px] -inset-y-[1px] rounded ${dogmaBoxClass}`}
              />
            )}
            <IconGlyph slot={ic} size={size} className="relative" />
            <span className="relative">{counts[ic]}</span>
          </span>
        );
      })}
    </div>
  );

  const renderMobileSupplyCard = (inCarousel: boolean) => (
    <section
      className={`${
        inCarousel ? 'min-h-full' : 'min-h-[calc(100dvh-3.75rem)] pb-safe'
      } rounded-lg bg-t-surface/95 border border-t-border/18 p-2.5`}
    >
      {!settings.mobileNavBar && (
        <div className="flex items-center justify-between gap-2 pb-1.5 mb-2 border-b border-t-border/15">
          {inCarousel ? (
            <>
              <span className="font-display text-sm font-bold text-t-text">
                Decks &amp; Achievements
              </span>
              <button
                type="button"
                onClick={() => navigateMobileTab('play')}
                className="min-h-[28px] px-2 rounded border border-t-border/20 bg-t-table text-[11px] font-medium text-t-text-soft hover:border-t-highlight inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Board</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => navigateMobileTab('play')}
                className="min-h-[28px] px-2 rounded border border-t-border/20 bg-t-table text-[11px] font-medium text-t-text-soft hover:border-t-highlight inline-flex items-center gap-1 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Board</span>
              </button>
              <button
                type="button"
                onClick={() => navigateMobileTab('chronicle')}
                className="min-h-[28px] px-2.5 rounded border border-t-border/20 bg-t-table text-[11px] font-mono-num text-t-text-soft hover:border-t-highlight cursor-pointer"
              >
                Log
              </button>
            </>
          )}
        </div>
      )}
      {renderSupplySectionContent(true)}
    </section>
  );

  const renderMobileChronicleCard = (inCarousel: boolean) => (
    <section
      className={`${
        inCarousel ? 'min-h-full' : 'min-h-[calc(100dvh-3.75rem)] pb-safe'
      } rounded-lg bg-t-surface/95 border border-t-border/20 p-2.5 space-y-2`}
    >
      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-t-border/15">
        <div className="flex items-center gap-2 min-w-0">
          {!settings.mobileNavBar && (
            <button
              type="button"
              onClick={() => navigateMobileTab('play')}
              className="min-h-[28px] px-2 rounded border border-t-border/20 bg-t-table text-[11px] font-medium text-t-text-soft hover:border-t-highlight inline-flex items-center gap-1 cursor-pointer shrink-0"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Board</span>
            </button>
          )}
          <h2 className="font-display text-sm font-bold text-t-text truncate">
            {sidebarTab === 'ai' && showAiTab ? 'AI Decisions' : 'Chronicle'}
          </h2>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {!settings.mobileNavBar && !inCarousel && (
            <button
              type="button"
              onClick={() => navigateMobileTab('supply')}
              className="min-h-[26px] px-2 rounded border border-t-border/20 bg-t-table font-mono-num text-[11px] text-t-text-soft hover:border-t-highlight cursor-pointer text-center shrink-0"
            >
              Decks
            </button>
          )}
          {canToggleChronicleMode && (sidebarTab !== 'ai' || !showAiTab) && onToggleChronicleMode && (
            <button
              type="button"
              onClick={onToggleChronicleMode}
              title="Toggle between Full Chronicle (hidden cards/decks shown) and Partial Chronicle (public information only)"
              className="min-h-[26px] px-2 rounded border border-t-border/20 bg-t-table font-mono-num text-[11px] text-t-text-soft hover:border-t-highlight cursor-pointer text-center shrink-0"
            >
              {chronicleMode === 'full' ? 'Full Log' : 'Partial Log'}
            </button>
          )}
          {showAiTab && (
            <button
              type="button"
              onClick={() =>
                setSidebarTab((prev) => (prev === 'chronicle' ? 'ai' : 'chronicle'))
              }
              className="min-h-[26px] w-[76px] rounded border border-t-border/20 bg-t-table px-2 py-0.5 font-mono-num text-[11px] text-t-text-soft hover:border-t-highlight cursor-pointer text-center shrink-0"
            >
              {sidebarTab === 'ai' ? 'AI' : 'Chronicle'}
            </button>
          )}
        </div>
      </div>
      {sidebarTab === 'ai' && showAiTab ? (
        <AIDecisionTraceList traces={aiTraces} hasHeuristicAI={hasHeuristicAI} />
      ) : (
        <GroupedChronicle
          log={view.log}
          direction={settings.chronicleDirection}
          hintEntry={activeHintEntry}
          onSelectCard={(def) => setInspectCard({ card: instantiateCard(def, 'log'), isOwnHand: false })}
        />
      )}
    </section>
  );

  const renderAiAssistanceBar = () => {
    if (view.aiAssistanceMode === 'off' || view.phase === 'gameover') return null;
    const playerProb = assistResult?.playerWinProb;
    const trueProb = assistResult?.trueWinProb;
    const isFullMode = view.aiAssistanceMode === 'full';
    const assistDisabled = !canRequestHint || hintStage === 'executing';
    const buttonStyleClass = assistDisabled
      ? 'border-t-border/15 bg-t-table/50 text-t-text-disabled opacity-50 cursor-not-allowed'
      : hintStage === 'confirm'
      ? 'border-t-highlight-bright bg-t-highlight text-t-on-accent ring-1 ring-t-highlight-bright cursor-pointer'
      : hintStage === 'suggested'
      ? 'border-t-accent bg-t-accent-surface text-t-highlight hover:border-t-highlight cursor-pointer'
      : 'border-t-border/20 bg-t-table text-t-text-soft hover:border-t-highlight cursor-pointer';

    return (
      <section
        aria-label="AI Engine Assistance"
        className="shrink-0 rounded-lg bg-t-surface/95 border border-t-border/18 px-2.5 py-1.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-2 font-mono-num text-xs">
            <span className="font-semibold text-t-text-sub uppercase text-[10px] tracking-wider">
              AI Eval
            </span>
            <span className="font-bold text-t-highlight">
              {playerProb !== undefined ? playerProb.toFixed(2) : '--'}
            </span>
            {isFullMode && (
              <span className="text-[11px] text-t-text-muted">
                True{' '}
                <strong className="text-t-text">
                  {trueProb !== undefined ? trueProb.toFixed(2) : '--'}
                </strong>
              </span>
            )}
            {assistLoading && (
              <span className="text-[10px] text-t-text-faint animate-pulse">…</span>
            )}
          </div>
          <button
            type="button"
            disabled={assistDisabled}
            onClick={() => onRequestHint?.()}
            className={`min-h-[26px] w-[78px] px-2 rounded border text-[11px] font-semibold inline-flex items-center justify-center gap-1 transition-colors shrink-0 ${buttonStyleClass}`}
            title={
              !canRequestHint
                ? 'Available on the active player turn'
                : hintStage === 'suggested'
                ? 'Prepare recommended move'
                : hintStage === 'confirm'
                ? 'Execute recommended move'
                : 'Show top 3 moves in Chronicle'
            }
          >
            {hintStage === 'idle' ? (
              <>
                <span>AI</span>
                <Lightbulb className="w-3 h-3" />
              </>
            ) : hintStage === 'suggested' ? (
              <span>Move</span>
            ) : (
              <span>Confirm</span>
            )}
          </button>
        </div>
      </section>
    );
  };

  const renderPortraitActionDock = (isFixed: boolean) => (
    <div
      className={`${
        isFixed ? 'fixed bottom-0 left-0 right-0 z-30' : 'shrink-0'
      } bg-t-table border-t border-t-border/20 px-2 py-1.5 pb-safe`}
    >
      {view.phase === 'gameover' ? (
        <button
          type="button"
          onClick={() => onReopenVictory?.()}
          className="max-w-3xl mx-auto w-full min-h-[40px] rounded-lg border bg-t-accent border-t-accent text-t-on-accent text-xs sm:text-sm font-bold flex items-center justify-center px-3 hover:bg-t-accent-hover transition-colors cursor-pointer"
        >
          End Game
        </button>
      ) : isPromptMinimized ? (
        <button
          type="button"
          onClick={() => setMinimizedPromptId(null)}
          className="max-w-3xl mx-auto w-full min-h-[40px] rounded-lg border bg-t-accent border-t-accent text-t-on-accent text-xs sm:text-sm font-bold flex items-center justify-center px-3 hover:bg-t-accent-hover transition-colors cursor-pointer"
        >
          Return
        </button>
      ) : view.phase === 'setup' ? (
        <button
          type="button"
          disabled={!isSetupMeldReady}
          onClick={() => {
            if (isSetupMeldReady) setSetupMeldMode((prev) => !prev);
          }}
          aria-pressed={setupMeldMode}
          className={`max-w-3xl mx-auto w-full min-h-[40px] rounded-lg border text-xs sm:text-sm font-bold flex items-center justify-center px-3 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
            activeRec?.type === 'setup_meld'
              ? `${REC_HIGHLIGHT_CLASS} bg-t-panel text-t-text`
              : setupMeldMode
              ? 'bg-t-highlight border-t-highlight-bright text-t-on-accent ring-1 ring-t-highlight-bright hover:bg-t-highlight-bright'
              : 'bg-t-panel border-t-border/35 text-t-text'
          }`}
        >
          {isSetupMeldReady
            ? 'Meld Starting Card'
            : isAllAI
            ? 'AI selecting starting melds...'
            : 'Waiting for opponent starting meld...'}
        </button>
      ) : (
        view.phase === 'playing' && (
          <div className="max-w-3xl mx-auto flex items-center gap-1.5">
            <div
              title="Actions remaining"
              className="min-h-[40px] min-w-[42px] rounded-lg border border-t-border/25 bg-t-surface px-1.5 flex flex-col items-center justify-center shrink-0"
            >
              <span className="text-[8px] uppercase text-t-text-sub leading-none">Act</span>
              <span className="font-mono-num text-sm font-bold text-t-highlight leading-tight">
                {view.actionsRemaining}
              </span>
            </div>

            <div className="flex-1 grid grid-cols-4 gap-1 sm:gap-1.5">
              <button
                type="button"
                disabled={!canActOnTurn}
                onClick={(e) => {
                  e.stopPropagation();
                  if (pendingMobileConfirm?.kind === 'draw') {
                    setPendingMobileConfirm(null);
                    setActionMode('none');
                    setShowAchievePicker(false);
                    onAction({ type: 'draw', playerId: view.viewerId });
                    return;
                  }
                  setActionMode('none');
                  setShowAchievePicker(false);
                  setPendingMobileConfirm({ kind: 'draw' });
                }}
                className={`min-h-[40px] rounded-lg border text-[11px] sm:text-xs font-bold transition-colors px-1 whitespace-nowrap truncate ${
                  pendingMobileConfirm?.kind === 'draw'
                    ? 'bg-t-highlight border-t-text text-t-on-accent ring-2 ring-t-text/70 cursor-pointer'
                    : activeRec?.type === 'draw' && canActOnTurn
                    ? `${REC_HIGHLIGHT_CLASS} bg-t-accent text-t-on-accent hover:bg-t-accent-hover cursor-pointer`
                    : canActOnTurn
                    ? 'bg-t-accent border-t-accent text-t-on-accent hover:bg-t-accent-hover cursor-pointer'
                    : 'bg-t-panel border-t-border/15 text-t-text-disabled opacity-50 cursor-not-allowed'
                }`}
              >
                {pendingMobileConfirm?.kind === 'draw'
                  ? 'Confirm'
                  : drawAgeTarget
                  ? `Draw [${drawAgeTarget}]`
                  : 'Draw [12+]'}
              </button>

              <button
                type="button"
                disabled={!canActOnTurn || view.viewer.hand.length === 0}
                onClick={(e) => {
                  e.stopPropagation();
                  handleMeldButtonPress();
                }}
                className={`min-h-[40px] rounded-lg border text-[11px] sm:text-xs font-bold transition-colors px-1 whitespace-nowrap truncate ${
                  actionMode === 'meld' && canActOnTurn
                    ? 'bg-t-highlight border-t-highlight-bright text-t-on-accent ring-1 ring-t-highlight-bright hover:bg-t-highlight-bright cursor-pointer'
                    : activeRec?.type === 'meld' && canActOnTurn && view.viewer.hand.length > 0
                    ? `${REC_HIGHLIGHT_CLASS} bg-t-accent text-t-on-accent hover:bg-t-accent-hover cursor-pointer`
                    : canActOnTurn && view.viewer.hand.length > 0
                    ? 'bg-t-accent border-t-accent text-t-on-accent hover:bg-t-accent-hover cursor-pointer'
                    : 'bg-t-panel border-t-border/15 text-t-text-disabled opacity-50 cursor-not-allowed'
                }`}
              >
                {actionMode === 'meld' ? 'Cancel' : 'Meld'}
              </button>

              <button
                type="button"
                disabled={!canActOnTurn || dogmaReadyColors.length === 0}
                onClick={(e) => {
                  e.stopPropagation();
                  handleDogmaButtonPress();
                }}
                className={`min-h-[40px] rounded-lg border text-[11px] sm:text-xs font-bold transition-colors px-1 whitespace-nowrap truncate ${
                  actionMode === 'dogma' && canActOnTurn
                    ? 'bg-t-highlight border-t-highlight-bright text-t-on-accent ring-1 ring-t-highlight-bright hover:bg-t-highlight-bright cursor-pointer'
                    : activeRec?.type === 'dogma' && canActOnTurn && dogmaReadyColors.length > 0
                    ? `${REC_HIGHLIGHT_CLASS} bg-t-accent text-t-on-accent hover:bg-t-accent-hover cursor-pointer`
                    : canActOnTurn && dogmaReadyColors.length > 0
                    ? 'bg-t-accent border-t-accent text-t-on-accent hover:bg-t-accent-hover cursor-pointer'
                    : 'bg-t-panel border-t-border/15 text-t-text-disabled opacity-50 cursor-not-allowed'
                }`}
              >
                {actionMode === 'dogma' ? 'Cancel' : 'Dogma'}
              </button>

              <button
                type="button"
                disabled={!canActOnTurn || eligibleAchieveAges.length === 0}
                onClick={(e) => {
                  e.stopPropagation();
                  if (pendingMobileConfirm?.kind === 'achieve') {
                    setPendingMobileConfirm(null);
                    handleAchieveButtonPress();
                    return;
                  }
                  setActionMode('none');
                  setShowAchievePicker(false);
                  setPendingMobileConfirm({ kind: 'achieve' });
                }}
                className={`min-h-[40px] rounded-lg border text-[11px] sm:text-xs font-bold transition-colors px-1 whitespace-nowrap truncate ${
                  pendingMobileConfirm?.kind === 'achieve'
                    ? 'bg-t-highlight border-t-text text-t-on-accent ring-2 ring-t-text/70 cursor-pointer'
                    : activeRec?.type === 'achieve' && canActOnTurn && eligibleAchieveAges.length > 0
                    ? `${REC_HIGHLIGHT_CLASS} bg-t-accent-soft text-t-on-accent hover:bg-t-accent-soft-hover cursor-pointer`
                    : canActOnTurn && eligibleAchieveAges.length > 0
                    ? 'bg-t-accent-soft border-t-accent-soft-border text-t-on-accent hover:bg-t-accent-soft-hover cursor-pointer'
                    : 'bg-t-panel border-t-border/20 text-t-text-faint opacity-60 cursor-not-allowed'
                }`}
              >
                {pendingMobileConfirm?.kind === 'achieve' ? 'Confirm' : 'Achieve'}
              </button>
            </div>

            {isAllAI && !canManualEndTurn ? (
              <button
                type="button"
                aria-label={isAiPaused ? 'Resume AI' : 'Pause AI'}
                title={isAiPaused ? 'Resume AI' : 'Pause AI'}
                onClick={() => onToggleAiPause?.()}
                className="min-h-[40px] min-w-[42px] rounded-lg border bg-t-accent border-t-accent text-t-on-accent hover:bg-t-accent-hover flex items-center justify-center shrink-0 transition-colors cursor-pointer"
              >
                {isAiPaused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
              </button>
            ) : (
              <button
                type="button"
                disabled={!canManualEndTurn}
                aria-label="End Turn"
                title="End Turn"
                onClick={() => {
                  setActionMode('none');
                  setShowAchievePicker(false);
                  onAction({ type: 'end_turn', playerId: view.currentPlayerId });
                }}
                className={`min-h-[40px] min-w-[42px] rounded-lg border flex items-center justify-center shrink-0 transition-colors ${
                  canManualEndTurn
                    ? 'bg-t-accent-soft border-t-accent-soft-border text-t-on-accent hover:bg-t-accent-soft-hover cursor-pointer'
                    : 'bg-t-panel border-t-border/20 text-t-text-faint opacity-60 cursor-not-allowed'
                }`}
              >
                <ArrowRight className="w-4 h-4" />
              </button>
            )}
          </div>
        )
      )}
    </div>
  );

  const isTwoLineHeader = !isLandscapeLayout || is2v2;
  const isMobileInSixthSlot = !isLandscapeLayout;
  const compactSixthSlotHeightClass =
    settings.textSize === 'large'
      ? 'h-[72px]'
      : settings.textSize === 'medium'
      ? 'h-[64px]'
      : 'h-[56px]';
  const compactSixthBtnSizingClass =
    settings.textSize === 'large'
      ? 'h-[34px] min-h-[34px] py-0 leading-none w-full min-w-0 px-1 text-[12.5px] truncate'
      : settings.textSize === 'medium'
      ? 'h-[30px] min-h-[30px] py-0 leading-none w-full min-w-0 px-1 text-[11.5px] truncate'
      : 'h-[25px] min-h-[25px] py-0 leading-none w-full min-w-0 px-1 text-[10.5px] truncate';
  const compactSixthNavBtnClass =
    settings.textSize === 'large'
      ? 'h-[34px] min-h-[34px] py-0 leading-none w-full min-w-0 px-0.5 rounded border border-t-border/20 bg-t-table font-mono-num text-[12px] text-t-text-soft hover:border-t-highlight cursor-pointer text-center truncate'
      : settings.textSize === 'medium'
      ? 'h-[30px] min-h-[30px] py-0 leading-none w-full min-w-0 px-0.5 rounded border border-t-border/20 bg-t-table font-mono-num text-[11px] text-t-text-soft hover:border-t-highlight cursor-pointer text-center truncate'
      : 'h-[25px] min-h-[25px] py-0 leading-none w-full min-w-0 px-0.5 rounded border border-t-border/20 bg-t-table font-mono-num text-[10px] text-t-text-soft hover:border-t-highlight cursor-pointer text-center truncate';

  const renderMobileSupplyLogPair = (heightClass: string, textClass = 'text-[10.5px]') => (
    <div className="grid grid-cols-2 gap-1 min-w-0">
      <button
        type="button"
        onClick={() => navigateMobileTab('supply')}
        className={`${heightClass} w-full min-w-0 px-1 rounded border border-t-border/20 bg-t-table font-mono-num ${textClass} text-t-text-soft hover:border-t-highlight cursor-pointer text-center truncate`}
        title="View Decks & Achievements"
      >
        Decks
      </button>
      <button
        type="button"
        onClick={() => navigateMobileTab('chronicle')}
        className={`${heightClass} w-full min-w-0 px-1 rounded border border-t-border/20 bg-t-table font-mono-num ${textClass} text-t-text-soft hover:border-t-highlight cursor-pointer text-center truncate`}
        title="View Match Log"
      >
        Log
      </button>
    </div>
  );

  const renderOtherPlayerCard = (
    opp: PublicPlayerView,
    useUltraCompact: boolean,
    useBoardCompact = false
  ) => {
    const isOppTurn = opp.id === view.currentPlayerId && view.phase === 'playing';
    const oppHighlights = view.lastTurnActionsByPlayer[opp.id] ?? [];
    const drawCountLastTurn = settings.highlightOpponentLastTurn
      ? oppHighlights.filter((h) => h.kind === 'draw').length
      : 0;
    const achieveCountLastTurn = settings.highlightOpponentLastTurn
      ? oppHighlights.filter((h) => h.kind === 'achieve').length
      : 0;

    const useSixthSlotMobile = !isLandscapeLayout;
    const btnSizingClass = useSixthSlotMobile
      ? useBoardCompact
        ? compactSixthBtnSizingClass
        : 'h-[25px] min-h-[25px] py-0 leading-none w-full min-w-0 px-1 text-[10.5px] truncate'
      : 'min-h-[26px] min-w-[66px] py-0.5 px-2 text-[11px]';

    const revealedTag = isAllAI || view.phase === 'gameover' ? 'Revealed' : 'Debug Revealed';

    const scoreBtn = (
      <button
        type="button"
        onClick={() =>
          setPileSummary({
            title: `${opp.name}'s Score Pile`,
            subtitle: opp.revealedScoreCards
              ? `${opp.scoreCount} cards · ${opp.scoreTotal} points total (${revealedTag})`
              : `${opp.scoreCount} cards · ${opp.scoreTotal} points total`,
            backs: opp.revealedScoreCards ? undefined : opp.scoreBacks,
            cards: opp.revealedScoreCards,
          })
        }
        className={`${btnSizingClass} rounded border border-t-border/20 bg-t-table font-mono-num text-t-text-soft hover:border-t-highlight cursor-pointer text-center`}
      >
        Score {opp.scoreTotal}
      </button>
    );

    const achBtn = (
      <button
        type="button"
        onClick={() =>
          setAchievementsWonTarget({
            playerName: opp.name,
            achievementTarget: view.achievementTarget,
            achievements: opp.achievementBacks,
          })
        }
        className={`${
          useSixthSlotMobile
            ? useBoardCompact
              ? compactSixthBtnSizingClass
              : 'h-[25px] min-h-[25px] py-0 leading-none w-full min-w-0 px-1 text-[10.5px] truncate'
            : 'min-h-[26px] min-w-[56px] py-0.5 px-2 text-[11px]'
        } rounded border bg-t-table font-mono-num text-t-text-soft hover:border-t-highlight cursor-pointer text-center ${
          achieveCountLastTurn >= 2
            ? 'border-t-highlight-dim/70 outline outline-1 outline-offset-[1.5px] outline-t-highlight-dim/60'
            : achieveCountLastTurn === 1
            ? 'border-t-highlight-dim/55'
            : 'border-t-border/20'
        }`}
      >
        {isTwoLineHeader
          ? `Ach ${opp.achievementCount}`
          : `Ach ${opp.achievementCount}/${view.achievementTarget}`}
      </button>
    );

    const handBtn = (
      <button
        type="button"
        onClick={() =>
          setPileSummary({
            title: `${opp.name}'s Hand`,
            subtitle: opp.revealedHandCards ? `${opp.handCount} cards (${revealedTag})` : `${opp.handCount} cards`,
            backs: opp.revealedHandCards ? undefined : opp.handBacks,
            cards: opp.revealedHandCards,
          })
        }
        className={`${
          useSixthSlotMobile
            ? useBoardCompact
              ? compactSixthBtnSizingClass
              : 'h-[25px] min-h-[25px] py-0 leading-none w-full min-w-0 px-1.5 text-[10.5px] truncate text-center'
            : 'min-h-[26px] py-0.5 px-2 text-[11px]'
        } rounded border bg-t-table font-mono-num text-t-text-soft hover:border-t-highlight cursor-pointer ${
          drawCountLastTurn >= 2
            ? 'border-t-highlight-dim/70 outline outline-1 outline-offset-[1.5px] outline-t-highlight-dim/60'
            : drawCountLastTurn === 1
            ? 'border-t-highlight-dim/55'
            : 'border-t-border/20'
        }`}
      >
        H {opp.handCount}
        {opp.handCount > 0 ? `: ${formatAgeCountsCompact(opp.handBacks)}` : ''}
      </button>
    );

    return (
      <div
        key={opp.id}
        data-testid={`player-board-${opp.id}`}
        data-team={opp.teamId}
        className={`rounded-lg border ${
          !isLandscapeLayout
            ? 'px-1 py-0.5 space-y-0.5'
            : useUltraCompact
            ? 'px-1.5 py-1 space-y-1'
            : 'px-2.5 py-1.5 space-y-1.5'
        } ${getPlayerPanelSurfaceClass(opp.teamId, isOppTurn)}`}
      >
        {isTwoLineHeader ? (
          <div className={`flex flex-col ${!isLandscapeLayout ? 'gap-0.5' : 'gap-1'}`}>
            <div className="flex items-center justify-between gap-1.5 min-w-0">
              <div className="flex items-center gap-1 min-w-0">
                <h2 className="font-display text-sm font-bold text-t-text truncate">{opp.name}</h2>
                {opp.isAI && (
                  <span className="text-[10.5px] font-mono-num text-t-text-sub shrink-0">AI</span>
                )}
              </div>
              {renderPlayerIconStrip(opp.id, opp.visibleIcons, isLandscapeLayout && is2v2 ? 25 : 22)}
            </div>
            {(isLandscapeLayout || !useBoardCompact) && (
              <div
                className={`${
                  !isLandscapeLayout ? 'hidden sm:flex' : 'flex'
                } flex-wrap items-center gap-1.5 min-w-0`}
              >
                {scoreBtn}
                {achBtn}
                {handBtn}
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
              <div className="lg:w-[152px] shrink-0 flex items-center gap-1.5 min-w-0">
                <h2 className="font-display text-sm font-bold text-t-text truncate">{opp.name}</h2>
                {opp.isAI && (
                  <span className="text-[10.5px] font-mono-num text-t-text-sub shrink-0">AI</span>
                )}
              </div>
              {scoreBtn}
              {achBtn}
              {handBtn}
            </div>
            {renderPlayerIconStrip(opp.id, opp.visibleIcons, 27)}
          </div>
        )}

        {/* Opponent 5 Color Stacks */}
        <div
          className={`grid ${
            isLandscapeLayout
              ? `grid-cols-5 ${useUltraCompact ? 'gap-0.5' : 'gap-1'}`
              : useBoardCompact
              ? 'grid-cols-2 gap-1'
              : 'grid-cols-2 sm:grid-cols-5 gap-x-1 gap-y-0.5'
          }`}
        >
          {ALL_COLORS.map((color) => {
            const stackHighlightCount = settings.highlightOpponentLastTurn
              ? oppHighlights.filter(
                  (h) => (h.kind === 'meld' || h.kind === 'dogma') && h.color === color
                ).length
              : 0;
            return (
              <ColorStackView
                key={color}
                stack={opp.board[color]}
                ultraCompact={useUltraCompact}
                boardCompact={useBoardCompact}
                isMobileLayout={!isLandscapeLayout}
                colorBlindMode={settings.colorBlindMode}
                cardSize={settings.textSize}
                textSize={settings.textSize}
                highlightBorder={stackHighlightCount === 1}
                highlightDouble={stackHighlightCount >= 2}
                onInspectStack={(st) =>
                  setInspectStack({ stack: st, isOwnBoard: false, ownerId: opp.id })
                }
              />
            );
          })}
          {useBoardCompact && (
            <div className={`${compactSixthSlotHeightClass} flex flex-col justify-between gap-1 min-w-0`}>
              <div className="grid grid-cols-2 gap-1 min-w-0">
                {scoreBtn}
                {achBtn}
              </div>
              {handBtn}
            </div>
          )}
          {!isLandscapeLayout && !useBoardCompact && (
            <div className="flex sm:hidden flex-col justify-center gap-1 min-w-0">
              <div className="grid grid-cols-2 gap-1 min-w-0">
                {scoreBtn}
                {achBtn}
              </div>
              {handBtn}
              {renderMobileSupplyLogPair('h-[25px] min-h-[25px]')}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      onClick={() => {
        if (pendingMobileConfirm) {
          setPendingMobileConfirm(null);
        }
      }}
      className={`${
        isLandscapeLayout || isMobileCarousel ? 'h-[100dvh] overflow-hidden' : 'min-h-screen'
      } bg-archival-table text-t-text flex flex-col`}
    >
      {/* Compact Top HUD */}
      <header className="sticky top-0 z-30 bg-t-table border-b border-t-border/15 px-safe sm:px-5 h-10 sm:h-12 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="min-w-0 flex flex-col sm:flex-row sm:items-baseline sm:gap-2.5">
            <div className="font-display text-sm sm:text-[15px] font-bold truncate leading-tight">
              {!isLandscapeLayout
                ? view.phase === 'setup'
                  ? `Setup - ${currentPlayerPublic?.name}`
                  : `T${view.turnNumber} - ${currentPlayerPublic?.name}`
                : view.phase === 'setup'
                ? `Setup · ${currentPlayerPublic?.name}`
                : `Turn ${view.turnNumber} · ${currentPlayerPublic?.name}`}
            </div>
            {isLandscapeLayout &&
              (view.phase === 'setup' ||
                (view.waitingOnPlayerId && view.waitingOnPlayerId !== view.viewerId)) && (
                <div className="text-[11px] text-t-text-sub font-mono-num truncate leading-tight">
                  {view.phase === 'setup'
                    ? 'Setup Meld'
                    : `Resolving ${view.players.find((p) => p.id === view.waitingOnPlayerId)?.name ?? 'opponent'}…`}
                </div>
              )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {renderUndoRedoButtons(true)}
          {!isLandscapeLayout && (
            <button
              type="button"
              onClick={handleCycleMobileViewMode}
              aria-label={`Switch mobile layout view (current: ${currentMobileViewMeta.label})`}
              title={currentMobileViewMeta.title}
              className="min-h-[30px] sm:min-h-[34px] w-[76px] sm:w-[82px] px-1.5 rounded-md border border-t-border/20 text-xs font-medium inline-flex items-center justify-center hover:bg-t-text/10 cursor-pointer shrink-0"
            >
              <span className="font-mono-num text-[11px]">{currentMobileViewMeta.label}</span>
            </button>
          )}
          <button
            type="button"
            {...settingsLongPressHandlers}
            aria-label="Settings"
            title="Settings"
            className="min-h-[30px] min-w-[30px] sm:min-h-[34px] sm:min-w-[34px] px-1.5 sm:px-2 rounded-md border border-t-border/20 text-xs font-medium inline-flex items-center justify-center hover:bg-t-text/10 cursor-pointer select-none"
          >
            <SettingsIcon className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Portrait Mode Tab Switcher */}
      {!isLandscapeLayout && settings.mobileNavBar && (
        <nav
          aria-label="Tabletop Sections"
          className="sticky top-10 sm:top-12 z-30 bg-t-table border-b border-t-border/15 px-2 py-0.5 grid gap-1 shrink-0"
          style={{ gridTemplateColumns: `repeat(${mobileCarouselPanes.length}, minmax(0, 1fr))` }}
        >
          {mobileCarouselPanes.map((tab) => {
            const active = mobileTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => navigateMobileTab(tab.id)}
                className={`min-h-[32px] rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap truncate px-1.5 ${
                  active
                    ? 'bg-t-accent text-t-on-accent'
                    : 'bg-t-panel text-t-text-muted hover:text-t-text'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>
      )}

      {/* Main Arena (Smooth CSS Scroll-Snap Carousel across all mobile modes; split columns on desktop) */}
      <div
        ref={isMobileCarousel ? mobileCarouselRef : undefined}
        data-testid={isMobileCarousel ? 'compact-mobile-carousel' : undefined}
        onScroll={isMobileCarousel ? handleMobileCarouselScroll : undefined}
        className={
          isMobileCarousel
            ? 'flex-1 min-h-0 w-full flex flex-row overflow-x-auto snap-x snap-mandatory'
            : `flex-1 min-h-0 max-w-[2360px] w-full mx-auto ${
                is2v2 || opponents.length > 1
                  ? 'px-2 lg:px-3 min-[1920px]:px-5 py-1.5 pb-2 flex flex-row gap-1.5'
                  : 'px-3 sm:px-4 min-[1920px]:px-6 py-2 pb-2 flex flex-row gap-2.5'
              }`
        }
      >
        {/* Carousel Pane 0 (Left): Decks & Inline Special Achievements */}
        {isMobileCarousel && (
          <div
            data-testid="carousel-pane-supply"
            className="w-full shrink-0 snap-start snap-always h-full overflow-y-auto px-1.5 sm:px-3 py-1 pb-safe"
          >
            {renderMobileSupplyCard(true)}
          </div>
        )}

        {/* Left/Center Playfield Column (Pane 1: Your Play Area / Combined Mobile Boards) */}
        <div
          data-testid={isMobileCarousel ? 'carousel-pane-play' : undefined}
          className={
            isMobileCarousel
              ? 'w-full shrink-0 snap-start snap-always h-full flex flex-col min-h-0'
              : 'flex-1 min-w-0 flex flex-col gap-1 min-h-0'
          }
        >
          <div
            className={
              isMobileCarousel
                ? 'flex-1 min-h-0 overflow-y-auto px-1 sm:px-3 py-0.5 space-y-0.5'
                : 'flex-1 min-h-0 overflow-y-auto space-y-1.5'
            }
          >
            {(() => {
              // Clockwise 2v2 desktop seating from bottom-left:
              // BL = Viewer (i), TL = i+1, TR = i+2 (Ally), BR = i+3
              const nextClockwise1 =
                is2v2 && viewerIdx >= 0 ? view.players[(viewerIdx + 1) % 4] : null;
              const nextClockwise2 =
                is2v2 && viewerIdx >= 0 ? view.players[(viewerIdx + 2) % 4] : null;
              const nextClockwise3 =
                is2v2 && viewerIdx >= 0 ? view.players[(viewerIdx + 3) % 4] : null;

              const visibleTopOpponents = isLandscapeLayout
                ? is2v2
                  ? [nextClockwise1, nextClockwise2].filter(
                      (p): p is PublicPlayerView => Boolean(p)
                    )
                  : opponents
                : opponents;

              const isCombinedMobileView = isMobileCarousel && !isSwipeCarousel;
              const isMobilePlayView = isMobileCarousel;
              const isCompactViewerBoard =
                !isLandscapeLayout && settings.mobileViewMode === 'compact';

              const viewerScoreBtn = (
                <button
                  type="button"
                  onClick={() =>
                    setPileSummary(
                      isViewerMasked
                        ? {
                            title: `${view.viewer.name}'s Score Pile`,
                            subtitle: `${viewerPublic?.scoreCount ?? 0} cards · Hidden during AI turn`,
                            backs: viewerPublic?.scoreBacks ?? [],
                          }
                        : {
                            title: `${view.viewer.name}'s Score Pile`,
                            subtitle: `${view.viewer.scorePile.length} cards · ${view.viewer.scoreTotal} points total`,
                            cards: view.viewer.scorePile,
                          }
                    )
                  }
                  className={`${
                    isMobileInSixthSlot
                      ? isCompactViewerBoard
                        ? compactSixthBtnSizingClass
                        : 'h-[25px] min-h-[25px] py-0 leading-none w-full min-w-0 px-1 text-[10.5px] truncate'
                      : 'min-h-[26px] min-w-[66px] py-0.5 px-2 text-[11px]'
                  } inline-flex items-center justify-center rounded border border-t-border/20 bg-t-table font-mono-num text-t-text-soft hover:border-t-highlight cursor-pointer`}
                  title="Inspect your score pile"
                >
                  <span>Score {view.viewer.scoreTotal}</span>
                </button>
              );

              const viewerAchBtn = (
                <button
                  type="button"
                  onClick={() =>
                    setAchievementsWonTarget({
                      playerName: view.viewer.name,
                      achievementTarget: view.achievementTarget,
                      achievements: view.viewer.achievements,
                    })
                  }
                  className={`${
                    isMobileInSixthSlot
                      ? isCompactViewerBoard
                        ? compactSixthBtnSizingClass
                        : 'h-[25px] min-h-[25px] py-0 leading-none w-full min-w-0 px-1 text-[10.5px] truncate'
                      : 'min-h-[26px] min-w-[56px] py-0.5 px-2 text-[11px]'
                  } inline-flex items-center justify-center rounded border bg-t-table font-mono-num text-t-text-soft hover:border-t-highlight cursor-pointer ${
                    activeRec?.type === 'achieve' ? REC_HIGHLIGHT_CLASS : 'border-t-border/20'
                  }`}
                  title="Inspect claimed achievements"
                >
                  <span>
                    {isTwoLineHeader
                      ? `Ach ${view.viewer.achievements.length}`
                      : `Ach ${view.viewer.achievements.length}/${view.achievementTarget}`}
                  </span>
                </button>
              );

              const viewerHandBtn = isAllAI ? (
                <button
                  type="button"
                  onClick={() =>
                    setPileSummary({
                      title: `${view.viewer.name}'s Hand`,
                      subtitle: `${view.viewer.hand.length} cards (Revealed)`,
                      cards: view.viewer.hand,
                    })
                  }
                  className={`${
                    isMobileInSixthSlot
                      ? isCompactViewerBoard
                        ? compactSixthBtnSizingClass
                        : 'h-[25px] min-h-[25px] py-0 leading-none w-full min-w-0 px-1.5 text-[10.5px] truncate text-center'
                      : 'min-h-[26px] py-0.5 px-2 text-[11px]'
                  } rounded border border-t-border/20 bg-t-table font-mono-num text-t-text-soft hover:border-t-highlight cursor-pointer`}
                  title={`Inspect ${view.viewer.name}'s hand`}
                >
                  H {view.viewer.hand.length}
                  {view.viewer.hand.length > 0
                    ? `: ${formatAgeCountsCompact(view.viewer.hand)}`
                    : ''}
                </button>
              ) : null;

              return (
                <>
                  {/* Desktop Top Opponents */}
                  {isLandscapeLayout && (
                    <section
                      className={`grid grid-cols-1 ${
                        visibleTopOpponents.length > 1 ? 'grid-cols-2 gap-1.5' : 'gap-1.5'
                      }`}
                      aria-label="Opponents"
                    >
                      {visibleTopOpponents.map((opp) =>
                        renderOtherPlayerCard(
                          opp,
                          is2v2 || visibleTopOpponents.length > 1 || isNarrowHorizontal,
                          false
                        )
                      )}
                    </section>
                  )}

                  {/* Mobile Compact or Vertical All-Opponents Section (above your board) */}
                  {isCombinedMobileView && opponents.length > 0 && (
                    <section className="space-y-0.5" aria-label="Opponents">
                      {opponents.map((opp) =>
                        renderOtherPlayerCard(
                          opp,
                          false,
                          settings.mobileViewMode === 'compact'
                        )
                      )}
                    </section>
                  )}

                  {/* Top Summary Bars on Mobile Swipe Your-Play-Area Pane (resembles Compact/Vertical player header bar) */}
                  {isSwipeCarousel && swipeOtherPlayers.length > 0 && (
                    <section className="space-y-0.5" aria-label="Other Players Summary">
                      {swipeOtherPlayers.map((opp) => (
                        <button
                          key={opp.id}
                          type="button"
                          onClick={() => navigateMobileTab(`player:${opp.id}`)}
                          className={`w-full text-left rounded-lg border px-1.5 py-0.5 cursor-pointer ${getPlayerPanelSurfaceClass(
                            opp.teamId,
                            opp.id === view.currentPlayerId && view.phase === 'playing'
                          )}`}
                        >
                          <div className="flex items-center justify-between gap-1.5 min-w-0">
                            <div className="flex items-center gap-1 min-w-0">
                              <span className="font-display text-sm font-bold text-t-text truncate">
                                {opp.name}
                              </span>
                              {opp.isAI && (
                                <span className="text-[10.5px] font-mono-num text-t-text-sub shrink-0">
                                  AI
                                </span>
                              )}
                            </div>
                            {renderPlayerIconStrip(opp.id, opp.visibleIcons, 22)}
                          </div>
                        </button>
                      ))}
                    </section>
                  )}

                  {/* Active Viewer (and Ally side-by-side in Desktop 2v2) + Hand */}
                  {(isLandscapeLayout || isMobilePlayView) && (
                    <div className={!isLandscapeLayout ? 'space-y-0.5' : 'space-y-1'}>
                      <div
                        className={
                          isLandscapeLayout && is2v2 && nextClockwise3
                            ? 'grid grid-cols-2 gap-1.5'
                            : !isLandscapeLayout
                            ? 'space-y-0.5'
                            : 'space-y-1'
                        }
                      >
                        {/* Viewer Board Panel (Bottom-Left in 2v2 Desktop) */}
                        {(() => {
                          const isCompactMobile = isCompactViewerBoard;
                          const isViewerUltraCompact =
                            isLandscapeLayout && (is2v2 || isNarrowHorizontal);
                          return (
                            <section
                              data-testid={`player-board-${view.viewer.id}`}
                              data-team={viewerTeamId}
                              className={`rounded-lg border ${
                                !isLandscapeLayout
                                  ? 'px-1 py-0.5 space-y-0.5'
                                  : isViewerUltraCompact
                                  ? 'px-1.5 py-1 space-y-1'
                                  : 'px-2.5 py-1.5 space-y-1.5'
                              } ${getPlayerPanelSurfaceClass(
                                viewerTeamId,
                                view.currentPlayerId === view.viewer.id && view.phase === 'playing'
                              )}`}
                              aria-label="Your Civilization"
                            >
                              {isTwoLineHeader ? (
                                <div className={`flex flex-col ${!isLandscapeLayout ? 'gap-0.5' : 'gap-1'}`}>
                                  <div className="flex items-center justify-between gap-1.5 min-w-0">
                                    <div className="flex items-center gap-1 min-w-0">
                                      <h2 className="font-display text-sm sm:text-[15px] font-bold text-t-text truncate">
                                        {view.viewer.name}
                                      </h2>
                                      {viewerPublic?.isAI && (
                                        <span className="text-[10.5px] font-mono-num text-t-text-sub shrink-0">
                                          AI
                                        </span>
                                      )}
                                    </div>
                                    {renderPlayerIconStrip(
                                      view.viewer.id,
                                      view.viewer.visibleIcons,
                                      isLandscapeLayout && is2v2 ? 25 : 22
                                    )}
                                  </div>
                                  {(isLandscapeLayout || !isCompactMobile) && (
                                    <div
                                      className={`${
                                        !isLandscapeLayout ? 'hidden sm:flex' : 'flex'
                                      } flex-wrap items-center gap-1.5 min-w-0`}
                                    >
                                      {viewerScoreBtn}
                                      {viewerAchBtn}
                                      {viewerHandBtn}
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                                    <div className="lg:w-[152px] shrink-0 flex items-center gap-1.5 min-w-0">
                                      <h2 className="font-display text-sm sm:text-[15px] font-bold text-t-text truncate">
                                        {view.viewer.name}
                                      </h2>
                                      {viewerPublic?.isAI && (
                                        <span className="text-[10.5px] font-mono-num text-t-text-sub shrink-0">
                                          AI
                                        </span>
                                      )}
                                    </div>
                                    {viewerScoreBtn}
                                    {viewerAchBtn}
                                    {viewerHandBtn}
                                  </div>
                                  {renderPlayerIconStrip(
                                    view.viewer.id,
                                    view.viewer.visibleIcons,
                                    27
                                  )}
                                </div>
                              )}

                              {/* Viewer 5 Color Stacks */}
                              <div
                                className={`grid ${
                                  isLandscapeLayout
                                    ? `grid-cols-5 ${isViewerUltraCompact ? 'gap-0.5' : 'gap-1'}`
                                    : isCompactMobile
                                    ? 'grid-cols-2 gap-1'
                                    : 'grid-cols-2 sm:grid-cols-5 gap-x-1 gap-y-0.5'
                                }`}
                              >
                                {ALL_COLORS.map((color) => {
                                  const top =
                                    view.viewer.board[color].cards[
                                      view.viewer.board[color].cards.length - 1
                                    ] ?? null;
                                  const canDogma =
                                    canActOnTurn && top !== null && top.abilities.length > 0;
                                  const isConfirmingDogma =
                                    !isLandscapeLayout &&
                                    actionMode === 'dogma' &&
                                    pendingMobileConfirm?.kind === 'dogma' &&
                                    pendingMobileConfirm.color === color;
                                  return (
                                    <ColorStackView
                                      key={color}
                                      stack={view.viewer.board[color]}
                                      ultraCompact={isViewerUltraCompact}
                                      boardCompact={isCompactMobile}
                                      isMobileLayout={!isLandscapeLayout}
                                      canDogma={canDogma}
                                      dogmaSelectMode={actionMode === 'dogma'}
                                      confirmOverlay={isConfirmingDogma}
                                      colorBlindMode={settings.colorBlindMode}
                                      cardSize={settings.textSize}
                                      textSize={settings.textSize}
                                      recommendedHighlight={
                                        activeRec?.type === 'dogma' && activeRec.color === color
                                      }
                                      onInspectStack={(st) => {
                                        if (actionMode === 'meld') {
                                          setActionMode('none');
                                        }
                                        if (setupMeldMode) {
                                          setSetupMeldMode(false);
                                        }
                                        setPendingMobileConfirm(null);
                                        setInspectStack({
                                          stack: st,
                                          isOwnBoard: true,
                                          ownerId: view.viewerId,
                                        });
                                      }}
                                      onDogmaHoverChange={(hovering) => {
                                        if (actionMode !== 'dogma' || !canActOnTurn) return;
                                        setHoveredDogmaColor((prev) =>
                                          hovering ? color : prev === color ? null : prev
                                        );
                                      }}
                                      onDogma={() => {
                                        if (!isLandscapeLayout) {
                                          setPendingMobileConfirm({ kind: 'dogma', color });
                                          return;
                                        }
                                        setHoveredDogmaColor(null);
                                        setActionMode('none');
                                        onAction({ type: 'dogma', playerId: view.viewerId, color });
                                      }}
                                      onConfirmAction={(e) => {
                                        e.stopPropagation();
                                        setPendingMobileConfirm(null);
                                        setHoveredDogmaColor(null);
                                        setActionMode('none');
                                        onAction({ type: 'dogma', playerId: view.viewerId, color });
                                      }}
                                    />
                                  );
                                })}
                                {isCompactMobile && (
                                  <div className={`${compactSixthSlotHeightClass} flex flex-col justify-between gap-1 min-w-0`}>
                                    <div className="grid grid-cols-2 gap-1 min-w-0">
                                      {viewerScoreBtn}
                                      {viewerAchBtn}
                                    </div>
                                    {viewerHandBtn ? (
                                      <div className="grid grid-cols-[1.25fr_1fr_1fr] gap-0.5 min-w-0">
                                        {viewerHandBtn}
                                        <button
                                          type="button"
                                          onClick={() => navigateMobileTab('supply')}
                                          className={compactSixthNavBtnClass}
                                          title="View Decks & Achievements"
                                        >
                                          Decks
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => navigateMobileTab('chronicle')}
                                          className={compactSixthNavBtnClass}
                                          title="View Match Log"
                                        >
                                          Log
                                        </button>
                                      </div>
                                    ) : (
                                      renderMobileSupplyLogPair(
                                        settings.textSize === 'large'
                                          ? 'h-[34px] min-h-[34px]'
                                          : settings.textSize === 'medium'
                                          ? 'h-[30px] min-h-[30px]'
                                          : 'h-[25px] min-h-[25px]',
                                        settings.textSize === 'large'
                                          ? 'text-[12.5px]'
                                          : settings.textSize === 'medium'
                                          ? 'text-[11.5px]'
                                          : 'text-[10.5px]'
                                      )
                                    )}
                                  </div>
                                )}
                                {!isLandscapeLayout && !isCompactMobile && (
                                  <div className="flex sm:hidden flex-col justify-center gap-1 min-w-0">
                                    <div className="grid grid-cols-2 gap-1 min-w-0">
                                      {viewerScoreBtn}
                                      {viewerAchBtn}
                                    </div>
                                    {viewerHandBtn}
                                    {renderMobileSupplyLogPair('h-[25px] min-h-[25px]')}
                                  </div>
                                )}
                              </div>
                            </section>
                          );
                        })()}

                        {/* Desktop 2v2 Bottom-Right Panel (Player 4 / (viewerIdx + 3) % 4) */}
                        {isLandscapeLayout && is2v2 && nextClockwise3 &&
                          renderOtherPlayerCard(nextClockwise3, true, false)}
                      </div>

                      {/* Hand Section (neutral surface; hidden in All-AI mode where H modal inspects hands) */}
                      {!isAllAI && (
                        <section
                          ref={handSectionRef}
                          className="rounded-lg border px-1.5 sm:px-2.5 py-0.5 sm:py-1.5 space-y-0.5 sm:space-y-1 bg-t-surface/95 border-t-border/25"
                          aria-label="Viewer Hand"
                        >
                          <div className="flex items-center justify-between gap-2 min-h-[24px]">
                            <span className="text-[11px] font-semibold uppercase tracking-wider text-t-text-sub truncate min-w-0">
                              {isViewerMasked
                                ? `${view.viewer.name}'s Hand (Hidden during AI turn)`
                                : viewerPublic?.isAI
                                ? `${view.viewer.name}'s Hand`
                                : 'Your Hand'}
                            </span>
                            <div className="flex items-center justify-end gap-1 sm:gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => setMobileHandCompact((prev) => !prev)}
                                aria-pressed={mobileHandCompact}
                                className="h-6 w-[64px] inline-flex items-center justify-center rounded border border-t-border/15 bg-t-table/80 text-[11px] font-medium text-t-text-sub hover:text-t-text hover:border-t-highlight/50 transition-colors cursor-pointer"
                              >
                                {mobileHandCompact ? 'Expand' : 'Compact'}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setSortedHandOrder(
                                    sortHandCards(view.viewer.hand, 'sorted').map((c) => c.instanceId)
                                  )
                                }
                                title="Sort hand by highest age, color, then name"
                                className="h-6 px-2 rounded border border-t-border/15 bg-t-table/80 text-[11px] font-medium text-t-text-sub hover:text-t-text hover:border-t-highlight/50 transition-colors cursor-pointer"
                              >
                                Sort
                              </button>
                              {!settings.expandedHand && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => scrollHandBy(-220)}
                                    aria-label="Scroll hand left"
                                    className="h-6 w-7 sm:w-8 rounded border border-t-border/15 bg-t-table/80 text-t-text-sub hover:text-t-text hover:border-t-highlight/50 flex items-center justify-center cursor-pointer"
                                  >
                                    <ChevronLeft className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => scrollHandBy(220)}
                                    aria-label="Scroll hand right"
                                    className="h-6 w-7 sm:w-8 rounded border border-t-border/15 bg-t-table/80 text-t-text-sub hover:text-t-text hover:border-t-highlight/50 flex items-center justify-center cursor-pointer"
                                  >
                                    <ChevronRight className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>

                          <div className={`${handContainerHeightClass} relative`}>
                            {isViewerMasked ? (
                              <div className="h-full rounded-md border border-dashed border-t-border/25 bg-t-table/45 flex items-center justify-center px-4 text-center text-xs text-t-text-sub">
                                Private hands are hidden while {currentPlayerPublic?.name ?? 'AI'} acts...
                              </div>
                            ) : displayedHand.length === 0 ? (
                              <div className="h-full rounded-md border border-dashed border-t-border/20 flex items-center justify-center text-xs text-t-text-faint">
                                Hand is empty
                              </div>
                            ) : (
                              <div
                                ref={handScrollRef}
                                data-no-drag-scroll="true"
                                onPointerDown={onHandPointerDown}
                                onPointerMove={onHandPointerMove}
                                onPointerUp={onHandPointerUp}
                                onPointerLeave={onHandPointerUp}
                                className={`${
                                  isCompactHand && settings.expandedHand
                                    ? settings.cardSize === 'large'
                                      ? 'max-h-[240px]'
                                      : settings.cardSize === 'medium'
                                      ? 'max-h-[210px]'
                                      : 'max-h-[180px]'
                                    : 'h-full'
                                } ${
                                  settings.expandedHand
                                    ? 'flex flex-wrap content-start gap-1.5 sm:gap-2 overflow-y-auto pr-1'
                                    : 'flex flex-nowrap items-start gap-1.5 sm:gap-2 overflow-x-auto overscroll-x-contain no-scrollbar cursor-grab active:cursor-grabbing'
                                }`}
                              >
                                {displayedHand.map((card) => {
                                  const isConfirmingMeld =
                                    !isLandscapeLayout &&
                                    ((pendingMobileConfirm?.kind === 'meld' &&
                                      actionMode === 'meld') ||
                                      (pendingMobileConfirm?.kind === 'setup_meld' &&
                                        setupMeldMode)) &&
                                    pendingMobileConfirm.cardInstanceId === card.instanceId;

                                  return (
                                    <CardTile
                                      key={card.instanceId}
                                      card={card}
                                      compact
                                      handCompact={isCompactHand}
                                      hideHexagonInHandCompact={!isLandscapeLayout}
                                      isMobileLayout={!isLandscapeLayout}
                                      confirmOverlay={isConfirmingMeld}
                                      colorBlindMode={settings.colorBlindMode}
                                      cardSize={settings.cardSize}
                                      textSize={settings.textSize}
                                      recommendedHighlight={
                                        (activeRec?.type === 'meld' ||
                                          activeRec?.type === 'setup_meld') &&
                                        activeRec.cardInstanceId === card.instanceId
                                      }
                                      selectable={
                                        (actionMode === 'meld' && canActOnTurn) ||
                                        (isSetupMeldReady && setupMeldMode)
                                      }
                                      onClick={(e) => {
                                        if (handDragRef.current.moved) {
                                          handDragRef.current.moved = false;
                                          return;
                                        }
                                        if (isSetupMeldReady && setupMeldMode) {
                                          if (!isLandscapeLayout) {
                                            e?.stopPropagation();
                                            setPendingMobileConfirm({
                                              kind: 'setup_meld',
                                              cardInstanceId: card.instanceId,
                                            });
                                            return;
                                          }
                                          onAction({
                                            type: 'setup_meld',
                                            playerId: view.viewerId,
                                            cardInstanceId: card.instanceId,
                                          });
                                          return;
                                        }
                                        if (actionMode === 'meld' && canActOnTurn) {
                                          if (!isLandscapeLayout) {
                                            e?.stopPropagation();
                                            setPendingMobileConfirm({
                                              kind: 'meld',
                                              cardInstanceId: card.instanceId,
                                            });
                                            return;
                                          }
                                          setActionMode('none');
                                          onAction({
                                            type: 'meld',
                                            playerId: view.viewerId,
                                            cardInstanceId: card.instanceId,
                                          });
                                        } else {
                                          if (actionMode === 'dogma') {
                                            setActionMode('none');
                                            setHoveredDogmaColor(null);
                                          }
                                          setPendingMobileConfirm(null);
                                          setInspectCard({ card, isOwnHand: true });
                                        }
                                      }}
                                      onConfirmAction={(e) => {
                                        e.stopPropagation();
                                        setPendingMobileConfirm(null);
                                        if (isSetupMeldReady && setupMeldMode) {
                                          setSetupMeldMode(false);
                                          onAction({
                                            type: 'setup_meld',
                                            playerId: view.viewerId,
                                            cardInstanceId: card.instanceId,
                                          });
                                        } else if (actionMode === 'meld' && canActOnTurn) {
                                          setActionMode('none');
                                          onAction({
                                            type: 'meld',
                                            playerId: view.viewerId,
                                            cardInstanceId: card.instanceId,
                                          });
                                        }
                                      }}
                                    />
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </section>
                      )}

                    </div>
                  )}
                </>
              );
            })()}

          </div>

          {/* Mobile Carousel Pane 1: AI Engine Assistance Bar directly above action dock */}
          {isMobileCarousel && view.aiAssistanceMode !== 'off' && view.phase !== 'gameover' && (
            <div className="shrink-0 px-1.5 py-1 bg-t-table/95 border-t border-t-border/15">
              {renderAiAssistanceBar()}
            </div>
          )}

          {/* Mobile Carousel Pane 1 Footer: Portrait Thumb-Zone Action Dock */}
          {isMobileCarousel && renderPortraitActionDock(false)}

          {/* Desktop Action Bar (Gameover / Prompt Inspect Return / Setup / Playing) */}
          {isLandscapeLayout && (
            <div className="shrink-0 pt-0.5">
              {view.phase === 'gameover' ? (
                <button
                  type="button"
                  onClick={() => onReopenVictory?.()}
                  className="w-full min-h-[40px] rounded-lg border bg-t-accent border-t-accent text-t-on-accent text-sm font-bold flex items-center justify-center px-4 hover:bg-t-accent-hover transition-colors cursor-pointer"
                >
                  End Game
                </button>
              ) : isPromptMinimized ? (
                <button
                  type="button"
                  onClick={() => setMinimizedPromptId(null)}
                  className="w-full min-h-[40px] rounded-lg border bg-t-accent border-t-accent text-t-on-accent text-sm font-bold flex items-center justify-center px-4 hover:bg-t-accent-hover transition-colors cursor-pointer"
                >
                  Return
                </button>
              ) : view.phase === 'setup' ? (
                <button
                  type="button"
                  disabled={!isSetupMeldReady}
                  onClick={() => {
                    if (isSetupMeldReady) setSetupMeldMode((prev) => !prev);
                  }}
                  aria-pressed={setupMeldMode}
                  className={`w-full min-h-[40px] rounded-lg border text-sm font-bold flex items-center justify-center px-4 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                    activeRec?.type === 'setup_meld'
                      ? `${REC_HIGHLIGHT_CLASS} bg-t-panel text-t-text`
                      : setupMeldMode
                      ? 'bg-t-highlight border-t-highlight-bright text-t-on-accent ring-1 ring-t-highlight-bright hover:bg-t-highlight-bright'
                      : 'bg-t-panel border-t-border/35 text-t-text hover:border-t-highlight'
                  }`}
                >
                  {isSetupMeldReady
                    ? 'Meld Starting Card'
                    : isAllAI
                    ? 'AI selecting starting melds...'
                    : 'Waiting for opponent starting meld...'}
                </button>
              ) : (
                view.phase === 'playing' && (
                  <div className="flex items-center gap-1.5 lg:gap-2">
                    <div
                      title="Actions remaining this turn"
                      className="min-h-[40px] min-w-[52px] lg:min-w-[68px] rounded-lg border border-t-border/25 bg-t-table px-2 flex flex-col items-center justify-center shrink-0"
                    >
                      <span className="text-[9px] uppercase tracking-wider text-t-text-sub leading-none">
                        Actions
                      </span>
                      <span className="font-mono-num text-sm font-bold text-t-highlight leading-tight">
                        {view.actionsRemaining}
                      </span>
                    </div>

                    <div className="flex-1 grid grid-cols-4 gap-1.5 lg:gap-2">
                      <button
                        type="button"
                        disabled={!canActOnTurn}
                        onClick={() => {
                          setActionMode('none');
                          setShowAchievePicker(false);
                          onAction({ type: 'draw', playerId: view.viewerId });
                        }}
                        className={`min-h-[40px] rounded-lg border text-xs lg:text-sm font-bold transition-colors px-1.5 lg:px-3 whitespace-nowrap truncate ${
                          activeRec?.type === 'draw' && canActOnTurn
                            ? `${REC_HIGHLIGHT_CLASS} bg-t-accent text-t-on-accent hover:bg-t-accent-hover cursor-pointer`
                            : canActOnTurn
                            ? 'bg-t-accent border-t-accent text-t-on-accent hover:bg-t-accent-hover cursor-pointer'
                            : 'bg-t-panel border-t-border/15 text-t-text-disabled opacity-50 cursor-not-allowed'
                        }`}
                      >
                        {drawAgeTarget ? `Draw [${drawAgeTarget}]` : 'Draw [12+]'}
                      </button>

                      <button
                        type="button"
                        disabled={!canActOnTurn || view.viewer.hand.length === 0}
                        onClick={handleMeldButtonPress}
                        className={`min-h-[40px] rounded-lg border text-xs lg:text-sm font-bold transition-colors px-1.5 lg:px-3 whitespace-nowrap truncate ${
                          actionMode === 'meld' && canActOnTurn
                            ? 'bg-t-highlight border-t-highlight-bright text-t-on-accent ring-1 ring-t-highlight-bright hover:bg-t-highlight-bright cursor-pointer'
                            : activeRec?.type === 'meld' && canActOnTurn && view.viewer.hand.length > 0
                            ? `${REC_HIGHLIGHT_CLASS} bg-t-accent text-t-on-accent hover:bg-t-accent-hover cursor-pointer`
                            : canActOnTurn && view.viewer.hand.length > 0
                            ? 'bg-t-accent border-t-accent text-t-on-accent hover:bg-t-accent-hover cursor-pointer'
                            : 'bg-t-panel border-t-border/15 text-t-text-disabled opacity-50 cursor-not-allowed'
                        }`}
                      >
                        {actionMode === 'meld' ? 'Cancel Meld' : 'Meld'}
                      </button>

                      <button
                        type="button"
                        disabled={!canActOnTurn || dogmaReadyColors.length === 0}
                        title={
                          dogmaReadyColors.length === 0
                            ? 'No top cards with dogma abilities'
                            : 'Activate a top card dogma'
                        }
                        onClick={handleDogmaButtonPress}
                        className={`min-h-[40px] rounded-lg border text-xs lg:text-sm font-bold transition-colors px-1.5 lg:px-3 whitespace-nowrap truncate ${
                          actionMode === 'dogma' && canActOnTurn
                            ? 'bg-t-highlight border-t-highlight-bright text-t-on-accent ring-1 ring-t-highlight-bright hover:bg-t-highlight-bright cursor-pointer'
                            : activeRec?.type === 'dogma' && canActOnTurn && dogmaReadyColors.length > 0
                            ? `${REC_HIGHLIGHT_CLASS} bg-t-accent text-t-on-accent hover:bg-t-accent-hover cursor-pointer`
                            : canActOnTurn && dogmaReadyColors.length > 0
                            ? 'bg-t-accent border-t-accent text-t-on-accent hover:bg-t-accent-hover cursor-pointer'
                            : 'bg-t-panel border-t-border/15 text-t-text-disabled opacity-50 cursor-not-allowed'
                        }`}
                      >
                        {actionMode === 'dogma' ? 'Cancel Dogma' : 'Dogma'}
                      </button>

                      <button
                        type="button"
                        disabled={!canActOnTurn || eligibleAchieveAges.length === 0}
                        onClick={handleAchieveButtonPress}
                        className={`min-h-[40px] rounded-lg border text-xs lg:text-sm font-bold transition-colors px-1.5 lg:px-3 whitespace-nowrap truncate ${
                          activeRec?.type === 'achieve' && canActOnTurn && eligibleAchieveAges.length > 0
                            ? `${REC_HIGHLIGHT_CLASS} bg-t-accent-soft text-t-on-accent hover:bg-t-accent-soft-hover cursor-pointer`
                            : canActOnTurn && eligibleAchieveAges.length > 0
                            ? 'bg-t-accent-soft border-t-accent-soft-border text-t-on-accent hover:bg-t-accent-soft-hover cursor-pointer'
                            : 'bg-t-panel border-t-border/20 text-t-text-faint opacity-60 cursor-not-allowed'
                        }`}
                      >
                        Achieve
                      </button>
                    </div>

                    {isAllAI && !canManualEndTurn ? (
                      <button
                        type="button"
                        aria-label={isAiPaused ? 'Resume AI' : 'Pause AI'}
                        title={isAiPaused ? 'Resume AI' : 'Pause AI'}
                        onClick={() => onToggleAiPause?.()}
                        className="min-h-[40px] min-w-[52px] lg:min-w-[68px] rounded-lg border bg-t-accent border-t-accent text-t-on-accent hover:bg-t-accent-hover flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                      >
                        {isAiPaused ? (
                          <Play className="w-4 h-4" />
                        ) : (
                          <Pause className="w-4 h-4" />
                        )}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={!canManualEndTurn}
                        aria-label="End Turn"
                        title="End Turn"
                        onClick={() => {
                          setActionMode('none');
                          setShowAchievePicker(false);
                          onAction({ type: 'end_turn', playerId: view.currentPlayerId });
                        }}
                        className={`min-h-[40px] min-w-[52px] lg:min-w-[68px] rounded-lg border flex items-center justify-center shrink-0 transition-colors ${
                          canManualEndTurn
                            ? 'bg-t-accent-soft border-t-accent-soft-border text-t-on-accent hover:bg-t-accent-soft-hover cursor-pointer'
                            : 'bg-t-panel border-t-border/20 text-t-text-faint opacity-60 cursor-not-allowed'
                        }`}
                      >
                        <ArrowRight className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                )
              )}
            </div>
          )}
        </div>

        {/* Mobile Swipe Mode Middle Panes: Opponent #1, Ally (2v2), Opponent #2 */}
        {isSwipeCarousel &&
          swipeOtherPlayers.map((opp) => (
            <div
              key={opp.id}
              data-testid={`carousel-pane-player-${opp.id}`}
              className="w-full shrink-0 snap-start snap-always h-full flex flex-col min-h-0"
            >
              <div className="flex-1 min-h-0 overflow-y-auto px-1 sm:px-3 py-0.5 space-y-1">
                {renderOtherPlayerCard(opp, false, false)}
              </div>
              {renderPortraitActionDock(false)}
            </div>
          ))}

        {/* Mobile Carousel Right Pane: Chronicle / AI Log */}
        {isMobileCarousel && (
          <div
            ref={mobileChronicleScrollRef}
            data-testid="carousel-pane-chronicle"
            className="w-full shrink-0 snap-start snap-always h-full overflow-y-auto px-1.5 sm:px-3 py-1 pb-safe"
          >
            {renderMobileChronicleCard(true)}
          </div>
        )}

        {/* Landscape Right Command Sidebar: Decks + Achievements + Chronicle */}
        {isLandscapeLayout && (
          <aside
            className={`flex flex-col ${
              is2v2 || opponents.length > 1
                ? 'w-[196px] md:w-[228px] lg:w-[252px] xl:w-[292px] min-[1920px]:w-[360px]'
                : 'w-[200px] md:w-[236px] lg:w-[280px] xl:w-[320px] min-[1920px]:w-[376px]'
            } shrink-0 gap-2 min-h-0 overflow-y-auto`}
          >
            <section className="shrink-0 rounded-lg bg-t-surface/95 border border-t-border/18 p-2.5">
              {renderSupplySectionContent(false)}
            </section>

            <section className="flex-1 min-h-[120px] flex flex-col rounded-lg bg-t-surface/95 border border-t-border/18 p-2.5">
              <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-t-border/15 shrink-0">
                <h2 className="font-display text-xs font-bold uppercase tracking-wider text-t-text">
                  {sidebarTab === 'ai' && showAiTab ? 'AI Decisions' : 'Chronicle'}
                </h2>
                <div className="flex items-center gap-1.5 shrink-0">
                  {canToggleChronicleMode &&
                    (sidebarTab !== 'ai' || !showAiTab) &&
                    onToggleChronicleMode && (
                      <button
                        type="button"
                        onClick={onToggleChronicleMode}
                        title="Toggle between Full Chronicle (hidden cards/decks shown) and Partial Chronicle (public information only)"
                        className="min-h-[26px] px-2 rounded border border-t-border/20 bg-t-table font-mono-num text-[11px] text-t-text-soft hover:border-t-highlight cursor-pointer text-center shrink-0"
                      >
                        {chronicleMode === 'full' ? 'Full Log' : 'Partial Log'}
                      </button>
                    )}
                  {showAiTab && (
                    <button
                      type="button"
                      onClick={() =>
                        setSidebarTab((prev) => (prev === 'chronicle' ? 'ai' : 'chronicle'))
                      }
                      className="min-h-[26px] w-[76px] rounded border border-t-border/20 bg-t-table px-2 py-0.5 font-mono-num text-[11px] text-t-text-soft hover:border-t-highlight cursor-pointer text-center shrink-0"
                    >
                      {sidebarTab === 'ai' ? 'AI' : 'Chronicle'}
                    </button>
                  )}
                </div>
              </div>
              <div
                ref={desktopChronicleScrollRef}
                className="flex-1 min-h-0 overflow-y-auto pr-0.5"
              >
                {sidebarTab === 'ai' && showAiTab ? (
                  <AIDecisionTraceList traces={aiTraces} hasHeuristicAI={hasHeuristicAI} />
                ) : (
                  <GroupedChronicle
                    log={view.log}
                    direction={settings.chronicleDirection}
                    hintEntry={activeHintEntry}
                    onSelectCard={(def) =>
                      setInspectCard({ card: instantiateCard(def, 'log'), isOwnHand: false })
                    }
                  />
                )}
              </div>
            </section>

            {renderAiAssistanceBar()}
          </aside>
        )}
      </div>

      {/* Portrait Dogma Choice / Victory handled via modals */}

      {/* Dogma Choice Prompt Modal */}
      <DogmaPromptModal
        prompt={suppressPrompts || isPromptMinimized ? null : view.pendingPromptForViewer}
        viewerId={view.viewerId}
        board={view.viewer.board}
        activeDogma={view.activeDogmaForViewer}
        onInspectBoard={() => {
          if (view.pendingPromptForViewer) {
            setMinimizedPromptId(view.pendingPromptForViewer.id);
          }
        }}
        onAnswer={onAction}
      />

      {/* Age Breakdown & Score Pile Inspector Modal */}
      <PileSummaryModal
        target={pileSummary}
        onInspectCard={(card) => setInspectCard({ card, isOwnHand: false })}
        onClose={() => setPileSummary(null)}
      />

      {/* Claimed Achievements List Modal */}
      <AchievementsWonModal
        target={achievementsWonTarget}
        onClose={() => setAchievementsWonTarget(null)}
      />

      {/* Junk Pile & Junked Achievements Modal */}
      <JunkPileModal
        open={showJunkModal}
        view={view}
        onClose={() => setShowJunkModal(false)}
      />

      {/* Special Achievements Info Modal */}
      <SpecialAchievementsModal
        open={showSpecialModal}
        view={view}
        onClose={() => setShowSpecialModal(false)}
      />

      {/* Available Achievements Picker Modal */}
      <AchieveModal
        open={showAchievePicker && canActOnTurn && eligibleAchieveAges.length > 0}
        scoreTotal={view.viewer.scoreTotal}
        highestTopAge={view.viewer.highestTopAge}
        standardAchievementBacks={view.standardAchievementBacks}
        onClaim={(age) => {
          setShowAchievePicker(false);
          onAction({ type: 'achieve', playerId: view.viewerId, age });
        }}
        onClose={() => setShowAchievePicker(false)}
      />

      {/* Full Card / Stack Inspector Modal */}
      <CardInspectorModal
        card={inspectCard?.card ?? null}
        stack={inspectStack?.stack ?? null}
        dogmaParticipants={
          inspectStack &&
          inspectStack.stack.cards.length > 0 &&
          inspectStack.stack.cards[inspectStack.stack.cards.length - 1].abilities.length > 0
            ? computeDogmaParticipantStatuses(
                view.players,
                inspectStack.ownerId,
                inspectStack.stack.cards[inspectStack.stack.cards.length - 1],
                view.variant
              )
            : undefined
        }
        meldLabel={isSetupMeldReady ? 'Meld Starting Card' : 'Meld'}
        onDogma={
          inspectStack?.isOwnBoard &&
          canActOnTurn &&
          inspectStack.stack.cards.length > 0 &&
          inspectStack.stack.cards[inspectStack.stack.cards.length - 1].abilities.length > 0
            ? () => {
                const targetColor = inspectStack.stack.color;
                setInspectCard(null);
                setInspectStack(null);
                setPendingMobileConfirm(null);
                setHoveredDogmaColor(null);
                setActionMode('none');
                onAction({ type: 'dogma', playerId: view.viewerId, color: targetColor });
              }
            : undefined
        }
        onMeld={
          inspectCard?.isOwnHand &&
          (isSetupMeldReady || canActOnTurn) &&
          view.viewer.hand.some((c) => c.instanceId === inspectCard.card.instanceId)
            ? () => {
                const targetId = inspectCard.card.instanceId;
                setInspectCard(null);
                setInspectStack(null);
                setPendingMobileConfirm(null);
                setHoveredDogmaColor(null);
                setActionMode('none');
                if (isSetupMeldReady) {
                  setSetupMeldMode(false);
                  onAction({
                    type: 'setup_meld',
                    playerId: view.viewerId,
                    cardInstanceId: targetId,
                  });
                } else {
                  onAction({
                    type: 'meld',
                    playerId: view.viewerId,
                    cardInstanceId: targetId,
                  });
                }
              }
            : undefined
        }
        onClose={() => {
          setInspectCard(null);
          setInspectStack(null);
        }}
      />
    </div>
  );
};
