import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Award,
  Cpu,
  Download,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AVAILABLE_DATABASE_AGES, BASE_CARD_DATABASE, instantiateCard } from '../data/cards/catalog';
import { CHANGELOG_ENTRIES, LATEST_VERSION } from '../data/changelog';
import { getSpecialAchievementProgressLabel } from '../engine/ai';
import {
  AGE_NAMES,
  ALL_COLORS,
  COLOR_LABELS,
  formatIconText,
  SPECIAL_ACHIEVEMENTS,
} from '../engine/constants';
import { getStackVisibleIcons } from '../engine/splay';
import { useBackHandler } from '../contexts/BackNavigationContext';
import { FormattedIconText } from '../contexts/IconNamingContext';
import {
  clearAutoMatch,
  deleteSaveSlot,
  deserializeGameState,
  isLocalStorageAvailable,
  listSaveSlots,
  loadAutoMatch,
  saveNamedSlot,
  serializeGameState,
  type SaveSlotRecord,
} from '../engine/storage';
import type { AppSettings } from '../engine/settings';
import {
  getTDWeightMetadata,
  importTDWeightBundleJsonAsync,
  resetTDWeightsAsync,
  type TDVariantMetadata,
} from '../engine/tdWeights';
import type {
  Age,
  CardBack,
  CardColor,
  CardInstance,
  ClaimedAchievement,
  ColorStack,
  DogmaExecutionContext,
  FunctionalIcon,
  GameState,
  PendingPrompt,
  PlayerBoard,
  PlayerView,
  PublicPlayerView,
  SelfExecuteEvent,
  SpecialAchievementId,
  TurnAction,
} from '../engine/types';
import {
  formatSpecialAwardCardName,
  getChooseCardsOrderHint,
  getChooseOrderInstruction,
  getSortedSpecialAchievements,
  getZeroSelectionSkipLabels,
  resolveChooseCardsOrderMode,
  resolveChooseOrderMode,
  sortCardsByAge,
  type CardAgeSortOrder,
  type DogmaFailureNoticeSummary,
  type DogmaParticipantStatus,
} from '../engine/uiHelpers';
import { CardTile, groupCountByAge } from './CardView';
import { COLOR_THEMES, ColorShapeMark, IconGlyph } from './IconGlyph';
import { OfflineExportButton } from './OfflineExportButton';
import { downloadTextFile } from '../utils/offlineExport';

interface EscapeEntry {
  id: symbol;
  priority: number;
  seq: number;
  onClose: () => void;
}

const activeEscapeEntries: EscapeEntry[] = [];
let nextEscapeSeq = 1;
let escapeListenerAttached = false;

function handleGlobalEscapeKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || activeEscapeEntries.length === 0) return;
  let top = activeEscapeEntries[0];
  for (let i = 1; i < activeEscapeEntries.length; i++) {
    const candidate = activeEscapeEntries[i];
    if (
      candidate.priority > top.priority ||
      (candidate.priority === top.priority && candidate.seq > top.seq)
    ) {
      top = candidate;
    }
  }
  e.preventDefault();
  top.onClose();
}

function useEscapeKey(active: boolean, onClose: () => void, priority = 50) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    const entry: EscapeEntry = {
      id: Symbol('escape'),
      priority,
      seq: nextEscapeSeq++,
      onClose: () => onCloseRef.current(),
    };
    activeEscapeEntries.push(entry);
    if (!escapeListenerAttached) {
      window.addEventListener('keydown', handleGlobalEscapeKeyDown);
      escapeListenerAttached = true;
    }
    return () => {
      const idx = activeEscapeEntries.indexOf(entry);
      if (idx >= 0) activeEscapeEntries.splice(idx, 1);
      if (activeEscapeEntries.length === 0 && escapeListenerAttached) {
        window.removeEventListener('keydown', handleGlobalEscapeKeyDown);
        escapeListenerAttached = false;
      }
    };
  }, [active, priority]);
}

const DOGMA_PARTICIPANT_TONE_CLASSES: Record<
  DogmaParticipantStatus['highlight'],
  { box: string; text: string }
> = {
  blue: {
    box: 'bg-[#38BDF8]/20 border-[#7DD3FC]/85',
    text: 'text-[#BAE6FD]',
  },
  yellow: {
    box: 'bg-[#EAB308]/18 border-[#EAB308]/65',
    text: 'text-[#FDE047]/90',
  },
  red: {
    box: 'bg-[#F87171]/22 border-[#FCA5A5]/85',
    text: 'text-[#FECACA]',
  },
};

const DogmaParticipantsList: React.FC<{
  participants: DogmaParticipantStatus[];
  featuredIcon: FunctionalIcon;
  desktopLayout?: 'column' | 'grid';
  stopClickPropagation?: boolean;
  dimmed?: boolean;
}> = ({
  participants,
  featuredIcon,
  desktopLayout = 'column',
  stopClickPropagation = false,
  dimmed = false,
}) => {
  const stopProps = stopClickPropagation
    ? { onClick: (e: React.MouseEvent) => e.stopPropagation() }
    : {};
  const dimClasses = dimmed ? 'opacity-35 grayscale brightness-75' : '';

  return (
    <>
      {/* Mobile: compact 2-column strip below the card */}
      <div
        className={`sm:hidden grid grid-cols-2 gap-1 w-full transition-[opacity,filter] duration-150 ${dimClasses}`}
        {...stopProps}
      >
        {participants.map((p) => {
          const tone = DOGMA_PARTICIPANT_TONE_CLASSES[p.highlight];
          return (
            <div
              key={p.playerId}
              className={`rounded border px-1.5 py-1 flex items-center justify-between gap-1 text-[10px] leading-tight ${tone.box}`}
            >
              <span className="font-semibold text-t-text truncate min-w-0">
                {p.playerName}
              </span>
              <span className="inline-flex items-center gap-1 shrink-0 font-mono-num">
                <span className="inline-flex items-center gap-0.5 text-t-text">
                  <IconGlyph slot={featuredIcon} size={12} />
                  {p.iconCount}
                </span>
                <span className={`font-semibold ${tone.text}`}>{p.shortStatus}</span>
              </span>
            </div>
          );
        })}
      </div>

      {/* Desktop: column beside single card, or grid below multi-card splayed stack */}
      <div
        className={`${
          desktopLayout === 'column'
            ? 'hidden sm:flex sm:flex-col sm:w-[220px] shrink-0 gap-1.5'
            : `hidden sm:grid ${
                participants.length === 3 ? 'sm:grid-cols-3 max-w-2xl' : 'sm:grid-cols-2 max-w-lg'
              } w-full mx-auto gap-1.5`
        } transition-[opacity,filter] duration-150 ${dimClasses}`}
        {...stopProps}
      >
        {participants.map((p) => {
          const tone = DOGMA_PARTICIPANT_TONE_CLASSES[p.highlight];
          return (
            <div
              key={p.playerId}
              className={`rounded-lg border px-2.5 py-2 flex items-center justify-between gap-2 ${tone.box}`}
            >
              <div className="min-w-0">
                <div className="text-xs font-semibold text-t-text truncate">
                  {p.playerName}
                </div>
                <div className={`text-[11px] font-medium ${tone.text}`}>{p.statusLabel}</div>
              </div>
              <div className="inline-flex items-center gap-1 font-mono-num text-xs font-bold text-t-text shrink-0">
                <IconGlyph slot={featuredIcon} size={17} />
                <span>{p.iconCount}</span>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
};

const CardSortOrderButton: React.FC<{
  order: CardAgeSortOrder;
  onToggle: () => void;
}> = ({ order, onToggle }) => (
  <button
    type="button"
    onClick={onToggle}
    aria-label={
      order === 'desc'
        ? 'Sorted High to Low (click for Low to High)'
        : 'Sorted Low to High (click for High to Low)'
    }
    title={order === 'desc' ? 'High to Low' : 'Low to High'}
    className="h-6 w-6 rounded border border-t-border/20 bg-t-table text-t-text-sub hover:text-t-text hover:border-t-highlight inline-flex items-center justify-center cursor-pointer shrink-0"
  >
    {order === 'desc' ? <ArrowUp className="w-3.5 h-3.5" /> : <ArrowDown className="w-3.5 h-3.5" />}
  </button>
);

export const DogmaPromptModal: React.FC<{
  prompt: PendingPrompt | null;
  viewerId: string;
  board: PlayerBoard;
  activeDogma?: DogmaExecutionContext | null;
  onAnswer: (action: TurnAction) => void;
  onInspectBoard?: () => void;
}> = ({ prompt, viewerId, board, activeDogma, onAnswer, onInspectBoard }) => {
  const [selectedCardIds, setSelectedCardIds] = useState<string[]>([]);
  const [orderedIds, setOrderedIds] = useState<string[]>([]);
  const [confirmingSkip, setConfirmingSkip] = useState(false);
  const [cardSortOrder, setCardSortOrder] = useState<CardAgeSortOrder>('desc');
  const [inspectedCard, setInspectedCard] = useState<CardInstance | null>(null);
  const cardTapRef = useRef<{ id: string; time: number; prevIds: string[] } | null>(null);

  useEffect(() => {
    setSelectedCardIds([]);
    setOrderedIds([]);
    setConfirmingSkip(false);
    setCardSortOrder('desc');
    setInspectedCard(null);
    cardTapRef.current = null;
  }, [prompt]);

  const isPromptVisible = Boolean(prompt && prompt.kind !== 'setup_meld');
  useBackHandler(isPromptVisible, () => onInspectBoard?.(), 20);
  useBackHandler(isPromptVisible && confirmingSkip, () => setConfirmingSkip(false), 25);

  if (!prompt || prompt.kind === 'setup_meld') return null;

  const activeStep = activeDogma?.steps[activeDogma.currentStepIndex];
  const selfExecuteDepth = activeStep?.selfExecuteDepth ?? activeDogma?.selfExecuteDepth ?? 0;

  const inspectButton = onInspectBoard ? (
    <button
      type="button"
      onClick={onInspectBoard}
      aria-label="Inspect board state"
      title="Inspect board state"
      className="min-h-[34px] min-w-[34px] shrink-0 rounded-lg border border-t-border/25 bg-t-table text-t-text-muted hover:text-t-highlight hover:border-t-highlight flex items-center justify-center cursor-pointer"
    >
      <Search className="w-4 h-4" />
    </button>
  ) : null;

  const renderPromptHeader = (title: string, subtitle?: string) => (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        {selfExecuteDepth > 0 && (
          <div className="mb-1 flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center rounded-md border border-t-accent bg-t-accent-surface px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-t-highlight">
              Self-Executing · Non-demand only
              {selfExecuteDepth > 1 ? ` · Chain Depth ${selfExecuteDepth}` : ''}
            </span>
          </div>
        )}
        <h2 className="font-display text-lg font-bold text-t-highlight">
          <FormattedIconText text={title} />
        </h2>
        {subtitle && (
          <p className="text-xs text-t-text-soft mt-1 leading-relaxed">
            <FormattedIconText text={subtitle} />
          </p>
        )}
      </div>
      {inspectButton}
    </div>
  );

  if (prompt.kind === 'choose_color') {
    const targetLabel = prompt.splayDirection;
    const skipLabels = getZeroSelectionSkipLabels(prompt);

    return (
      <div
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
        role="dialog"
        aria-modal="true"
        aria-label={prompt.title}
        onClick={() => {
          if (confirmingSkip) setConfirmingSkip(false);
        }}
      >
        <div className="w-full sm:max-w-md rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-accent p-5 text-t-text shadow-2xl space-y-4">
          {renderPromptHeader(prompt.title, prompt.subtitle)}

          <div className="space-y-2">
            {prompt.options.map((color) => {
              const stack = board[color];
              const currentLabel = stack.splay;
              const theme = COLOR_THEMES[color];
              return (
                <button
                  key={color}
                  type="button"
                  onClick={() => {
                    setConfirmingSkip(false);
                    onAnswer({
                      type: 'answer_prompt',
                      playerId: viewerId,
                      promptId: prompt.id,
                      selectedColor: color,
                    });
                  }}
                  className="w-full min-h-[48px] rounded-lg border border-t-border/25 bg-t-table px-3.5 py-2 flex items-center justify-between gap-3 hover:border-t-highlight cursor-pointer text-left"
                >
                  <div className="flex items-center gap-2.5">
                    <span
                      className="w-3 h-7 rounded-sm shrink-0"
                      style={{ backgroundColor: theme.header }}
                    />
                    <ColorShapeMark color={color} size={14} />
                    <span className="font-display text-sm font-bold capitalize text-t-text">
                      {color}
                    </span>
                  </div>
                  <span className="font-mono-num text-xs text-t-text-sub">
                    {stack.cards.length} cards · {currentLabel}
                    {targetLabel ? ` → ${targetLabel}` : ''}
                  </span>
                </button>
              );
            })}
          </div>

          {prompt.allowSkip && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (!confirmingSkip) {
                  setConfirmingSkip(true);
                  return;
                }
                setConfirmingSkip(false);
                onAnswer({
                  type: 'answer_prompt',
                  playerId: viewerId,
                  promptId: prompt.id,
                });
              }}
              className={`w-full min-h-[44px] rounded-lg border text-sm transition-colors cursor-pointer ${
                confirmingSkip
                  ? 'border-t-highlight bg-t-accent-surface text-t-highlight font-bold ring-1 ring-t-highlight/50'
                  : 'border-t-border/25 text-t-text-muted font-medium hover:bg-t-text/10'
              }`}
            >
              {confirmingSkip ? skipLabels.confirmLabel : skipLabels.idleLabel}
            </button>
          )}
        </div>
      </div>
    );
  }

  if (prompt.kind === 'choose_cards') {
    const toggleCard = (instanceId: string) => {
      setConfirmingSkip(false);
      setSelectedCardIds((prev) => {
        if (prev.includes(instanceId)) {
          return prev.filter((id) => id !== instanceId);
        }
        if (prompt.max === 1) {
          return [instanceId];
        }
        if (prev.length >= prompt.max) {
          return prev;
        }
        return [...prev, instanceId];
      });
    };

    const canChooseZero = prompt.allowSkip || prompt.min === 0;
    const skipLabels = getZeroSelectionSkipLabels(prompt);
    const canConfirm =
      selectedCardIds.length > 0 &&
      selectedCardIds.length >= prompt.min &&
      selectedCardIds.length <= prompt.max;
    const resolvedOrderMode = resolveChooseCardsOrderMode(prompt);
    const isOrderedMulti = resolvedOrderMode !== 'none';
    const orderHint = isOrderedMulti ? getChooseCardsOrderHint(resolvedOrderMode) : '';

    const sortedCandidates = sortCardsByAge(prompt.candidates, cardSortOrder);

    const handleCardTap = (instanceId: string) => {
      const now = Date.now();
      const prev = cardTapRef.current;
      if (prev && prev.id === instanceId && now - prev.time <= 320) {
        cardTapRef.current = null;
        setSelectedCardIds(prev.prevIds);
        const card = prompt.candidates.find((c) => c.instanceId === instanceId);
        if (card) setInspectedCard(card);
        return;
      }
      cardTapRef.current = { id: instanceId, time: now, prevIds: selectedCardIds };
      toggleCard(instanceId);
    };

    return (
      <>
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label={prompt.title}
          onClick={() => {
            if (confirmingSkip) setConfirmingSkip(false);
          }}
        >
          <div className="w-full sm:max-w-3xl max-h-[90vh] flex flex-col rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-accent text-t-text shadow-2xl overflow-hidden">
            <div className="p-5 pb-3 border-b border-t-border/15 shrink-0">
              {renderPromptHeader(prompt.title, prompt.subtitle)}
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-t-text-sub font-mono-num">
                <span>
                  <FormattedIconText text={prompt.sourceLabel} />
                  {orderHint ? ` · ${orderHint}` : ''}
                  {prompt.candidates.length > 0 ? ' · Double-tap to inspect' : ''}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  {prompt.candidates.length > 1 && (
                    <CardSortOrderButton
                      order={cardSortOrder}
                      onToggle={() => setCardSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
                    />
                  )}
                  <span>
                    Selected: <strong className="text-t-highlight">{selectedCardIds.length}</strong> /{' '}
                    {prompt.min === prompt.max ? prompt.max : `${prompt.min}–${prompt.max}`}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-5">
              <div className="flex flex-wrap justify-center sm:justify-start gap-3">
                {sortedCandidates.map((card) => {
                  const orderIdx = selectedCardIds.indexOf(card.instanceId);
                  const isSelected = orderIdx !== -1;
                  return (
                    <div key={card.instanceId} className="relative">
                      {isSelected && (
                        <span className="absolute -top-2 -right-2 z-10 w-6 h-6 rounded-full bg-t-highlight text-t-on-accent font-mono-num text-xs font-bold flex items-center justify-center shadow-md pointer-events-none">
                          {isOrderedMulti ? `#${orderIdx + 1}` : '✓'}
                        </span>
                      )}
                      <CardTile
                        card={card}
                        compact
                        selected={isSelected}
                        onClick={() => handleCardTap(card.instanceId)}
                      />
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="p-4 border-t border-t-border/15 bg-t-table/70 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div>
                {selectedCardIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedCardIds([]);
                      setConfirmingSkip(false);
                    }}
                    className="min-h-[44px] px-4 rounded-lg border border-t-border/25 text-sm font-medium text-t-text-soft hover:bg-t-text/10 cursor-pointer"
                  >
                    Reset
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {canChooseZero && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!confirmingSkip) {
                        setSelectedCardIds([]);
                        setConfirmingSkip(true);
                        return;
                      }
                      setConfirmingSkip(false);
                      onAnswer({
                        type: 'answer_prompt',
                        playerId: viewerId,
                        promptId: prompt.id,
                        selectedCardIds: [],
                      });
                    }}
                    className={`min-h-[44px] px-4 rounded-lg border text-sm transition-colors cursor-pointer ${
                      confirmingSkip
                        ? 'border-t-highlight bg-t-accent-surface text-t-highlight font-bold ring-1 ring-t-highlight/50'
                        : 'border-t-border/25 text-t-text-muted font-medium hover:bg-t-text/10'
                    }`}
                  >
                    {confirmingSkip ? skipLabels.confirmLabel : skipLabels.idleLabel}
                  </button>
                )}
                <button
                  type="button"
                  disabled={!canConfirm}
                  onClick={() => {
                    setConfirmingSkip(false);
                    onAnswer({
                      type: 'answer_prompt',
                      playerId: viewerId,
                      promptId: prompt.id,
                      selectedCardIds,
                    });
                  }}
                  className="min-h-[44px] px-5 rounded-lg bg-t-accent text-t-on-accent text-sm font-bold hover:bg-t-accent-hover disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  {selectedCardIds.length > 0
                    ? `Confirm Selection (${selectedCardIds.length})`
                    : 'Confirm Selection'}
                </button>
              </div>
            </div>
          </div>
        </div>
        {inspectedCard && (
          <CardInspectorModal card={inspectedCard} onClose={() => setInspectedCard(null)} />
        )}
      </>
    );
  }

  if (prompt.kind === 'choose_yes_no') {
    return (
      <div
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
        role="dialog"
        aria-modal="true"
        aria-label={prompt.title}
      >
        <div className="w-full sm:max-w-md rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-accent p-5 text-t-text shadow-2xl space-y-4">
          {renderPromptHeader(prompt.title, prompt.subtitle)}
          <div className="flex flex-col sm:flex-row gap-2">
            <button
              type="button"
              onClick={() =>
                onAnswer({
                  type: 'answer_prompt',
                  playerId: viewerId,
                  promptId: prompt.id,
                  confirmed: true,
                })
              }
              className="flex-1 min-h-[44px] px-4 rounded-lg bg-t-accent text-t-on-accent text-sm font-bold hover:bg-t-accent-hover cursor-pointer"
            >
              {prompt.confirmLabel}
            </button>
            <button
              type="button"
              onClick={() =>
                onAnswer({
                  type: 'answer_prompt',
                  playerId: viewerId,
                  promptId: prompt.id,
                  confirmed: false,
                })
              }
              className="flex-1 min-h-[44px] px-4 rounded-lg border border-t-border/25 text-sm font-medium text-t-text-muted hover:bg-t-text/10 cursor-pointer"
            >
              {prompt.declineLabel}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (prompt.kind === 'choose_value') {
    return (
      <div
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
        role="dialog"
        aria-modal="true"
        aria-label={prompt.title}
      >
        <div className="w-full sm:max-w-md rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-accent p-5 text-t-text shadow-2xl space-y-4">
          {renderPromptHeader(prompt.title, prompt.subtitle)}
          <div className="flex flex-wrap gap-2">
            {prompt.options.map((val) => (
              <button
                key={val}
                type="button"
                onClick={() =>
                  onAnswer({
                    type: 'answer_prompt',
                    playerId: viewerId,
                    promptId: prompt.id,
                    selectedValue: val,
                  })
                }
                className="flex-1 min-w-[100px] min-h-[48px] px-4 rounded-lg bg-t-accent text-t-on-accent font-mono-num text-sm font-bold hover:bg-t-accent-hover cursor-pointer"
              >
                Age {val} ({AGE_NAMES[val]})
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (prompt.kind === 'choose_option') {
    return (
      <div
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
        role="dialog"
        aria-modal="true"
        aria-label={prompt.title}
      >
        <div className="w-full sm:max-w-lg rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-accent p-5 text-t-text shadow-2xl space-y-4">
          {renderPromptHeader(prompt.title, prompt.subtitle)}
          <div className="space-y-2">
            {prompt.options.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() =>
                  onAnswer({
                    type: 'answer_prompt',
                    playerId: viewerId,
                    promptId: prompt.id,
                    selectedOptionId: opt.id,
                  })
                }
                className="w-full min-h-[48px] rounded-lg border border-t-border/25 bg-t-table px-4 py-2.5 text-left hover:border-t-highlight cursor-pointer space-y-0.5"
              >
                <div className="text-sm font-semibold text-t-text">
                  <FormattedIconText text={opt.label} />
                </div>
                {opt.description && (
                  <div className="text-xs text-t-text-sub font-mono-num">
                    <FormattedIconText text={opt.description} />
                  </div>
                )}
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (prompt.kind === 'choose_order') {
    const toggleOrderCard = (instanceId: string) => {
      setOrderedIds((prev) =>
        prev.includes(instanceId)
          ? prev.filter((id) => id !== instanceId)
          : [...prev, instanceId]
      );
    };
    const isComplete = orderedIds.length === prompt.cards.length;

    const sortedOrderCards = sortCardsByAge(prompt.cards, cardSortOrder);

    const handleOrderCardTap = (instanceId: string) => {
      const now = Date.now();
      const prev = cardTapRef.current;
      if (prev && prev.id === instanceId && now - prev.time <= 320) {
        cardTapRef.current = null;
        setOrderedIds(prev.prevIds);
        const card = prompt.cards.find((c) => c.instanceId === instanceId);
        if (card) setInspectedCard(card);
        return;
      }
      cardTapRef.current = { id: instanceId, time: now, prevIds: orderedIds };
      toggleOrderCard(instanceId);
    };

    const orderMode = resolveChooseOrderMode(prompt);
    const orderInstruction = getChooseOrderInstruction(orderMode, prompt.cards.length);

    return (
      <>
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label={prompt.title}
        >
          <div className="w-full sm:max-w-3xl max-h-[88vh] flex flex-col rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-accent text-t-text shadow-2xl overflow-hidden">
            <div className="p-5 pb-3 border-b border-t-border/15 shrink-0">
              {renderPromptHeader(prompt.title, prompt.subtitle)}
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-t-text-sub">
                  {orderInstruction} Double-tap to inspect.
                </p>
                {prompt.cards.length > 1 && (
                  <CardSortOrderButton
                    order={cardSortOrder}
                    onToggle={() => setCardSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
                  />
                )}
              </div>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto p-5">
              <div className="flex flex-wrap justify-center sm:justify-start gap-3">
                {sortedOrderCards.map((c) => {
                  const orderIdx = orderedIds.indexOf(c.instanceId);
                  const isSelected = orderIdx !== -1;
                  return (
                    <div key={c.instanceId} className="relative">
                      {isSelected && (
                        <span className="absolute -top-2 -right-2 z-10 w-6 h-6 rounded-full bg-t-highlight text-t-on-accent font-mono-num text-xs font-bold flex items-center justify-center shadow-md pointer-events-none">
                          #{orderIdx + 1}
                        </span>
                      )}
                      <CardTile
                        card={c}
                        compact
                        selected={isSelected}
                        onClick={() => handleOrderCardTap(c.instanceId)}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="p-4 border-t border-t-border/15 bg-t-table/70 flex items-center justify-between gap-2 shrink-0">
              <button
                type="button"
                disabled={orderedIds.length === 0}
                onClick={() => setOrderedIds([])}
                className="min-h-[44px] px-4 rounded-lg border border-t-border/25 text-sm font-medium text-t-text-soft hover:bg-t-text/10 disabled:opacity-35 cursor-pointer"
              >
                Reset
              </button>
              <button
                type="button"
                disabled={!isComplete}
                onClick={() =>
                  onAnswer({
                    type: 'answer_prompt',
                    playerId: viewerId,
                    promptId: prompt.id,
                    orderedCardIds: orderedIds,
                  })
                }
                className="min-h-[44px] px-5 rounded-lg bg-t-accent text-t-on-accent text-sm font-bold hover:bg-t-accent-hover disabled:opacity-40 cursor-pointer"
              >
                Confirm Order ({orderedIds.length}/{prompt.cards.length})
              </button>
            </div>
          </div>
        </div>
        {inspectedCard && (
          <CardInspectorModal card={inspectedCard} onClose={() => setInspectedCard(null)} />
        )}
      </>
    );
  }

  return null;
};

export interface PileSummaryTarget {
  title: string;
  subtitle?: string;
  backs?: CardBack[];
  cards?: CardInstance[];
}

export const PileSummaryModal: React.FC<{
  target: PileSummaryTarget | null;
  onInspectCard: (card: CardInstance) => void;
  onClose: () => void;
}> = ({ target, onInspectCard, onClose }) => {
  const [cardSortOrder, setCardSortOrder] = useState<CardAgeSortOrder>('desc');

  useEffect(() => {
    setCardSortOrder('desc');
  }, [target]);

  useEscapeKey(Boolean(target), onClose, 50);

  if (!target) return null;

  const items = target.cards ?? target.backs ?? [];
  const ageCounts = groupCountByAge(items);
  const sortedCards = target.cards ? sortCardsByAge(target.cards, cardSortOrder) : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={target.title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-lg max-h-[85vh] overflow-y-auto rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-border/25 p-5 text-t-text shadow-2xl space-y-4">
        <div className="flex items-center justify-between gap-4 pb-3 border-b border-t-border/15">
          <div>
            <h2 className="font-display text-lg font-bold">{target.title}</h2>
            {target.subtitle && (
              <p className="text-xs text-t-text-sub font-mono-num mt-0.5">{target.subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Pile Summary"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-t-text/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Numeric count per Age */}
        <div>
          <h3 className="text-xs font-semibold text-t-text-sub mb-2">
            Count by Age ({items.length} total)
          </h3>
          {ageCounts.length === 0 ? (
            <p className="text-xs text-t-text-faint">No cards in this pile.</p>
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
              {ageCounts.map(({ age, count }) => (
                <div
                  key={age}
                  className="rounded-lg border border-t-border/20 bg-t-table px-3 py-2 flex items-center justify-between"
                >
                  <div>
                    <div className="font-mono-num text-xs font-bold text-t-highlight">
                      Age {age}
                    </div>
                    <div className="text-[10px] text-t-text-faint truncate max-w-[72px]">
                      {AGE_NAMES[age]}
                    </div>
                  </div>
                  <span className="font-mono-num text-base font-bold text-t-text">
                    {count}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* If visible to viewer (Hand / Score Pile), allow clicking any card to inspect full text */}
        {sortedCards && sortedCards.length > 0 && (
          <div className="pt-3 border-t border-t-border/15 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-t-text-sub">
                Cards (Tap any card to inspect full details)
              </h3>
              {sortedCards.length > 1 && (
                <CardSortOrderButton
                  order={cardSortOrder}
                  onToggle={() => setCardSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
                />
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {sortedCards.map((card) => {
                const theme = COLOR_THEMES[card.color];
                return (
                  <button
                    key={card.instanceId}
                    type="button"
                    onClick={() => onInspectCard(card)}
                    className="flex items-center justify-between gap-2 rounded-lg border border-t-border/20 bg-t-table px-3 py-2 text-left hover:border-t-highlight cursor-pointer min-h-[44px]"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="font-mono-num text-xs font-bold px-1.5 py-0.5 rounded shrink-0"
                        style={{ backgroundColor: theme.header, color: theme.text }}
                      >
                        {card.age}
                      </span>
                      <ColorShapeMark color={card.color} size={11} />
                      <span className="font-display text-xs font-semibold truncate text-t-text">
                        {card.name}
                      </span>
                    </div>
                    <span className="text-[11px] text-t-text-sub shrink-0">Inspect</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

const SplayedPileVisual: React.FC<{
  stack: ColorStack;
  focusedCardId: string | null;
  hoveredCardId: string | null;
  onSelectCard: (card: CardInstance) => void;
  onClearFocus: () => void;
  onHoverCard: (cardId: string | null) => void;
}> = ({ stack, focusedCardId, hoveredCardId, onSelectCard, onClearFocus, onHoverCard }) => {
  const [viewport, setViewport] = useState(() =>
    typeof window !== 'undefined'
      ? { w: window.innerWidth, h: window.innerHeight }
      : { w: 1024, h: 768 }
  );

  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const viewportW = viewport.w;
  const viewportH = viewport.h;
  const hasSidebar = viewportW >= 768;
  const isLandscapePhone = viewportW >= 540 && viewportW > viewportH;
  const useHorizontalCard = viewportW >= 640 || isLandscapePhone;
  const cards = stack.cards; // index 0 = bottom, index n-1 = top
  const n = cards.length;
  const theme = COLOR_THEMES[stack.color];

  // Bound Column 1 width strictly so splayed cards never overlap Column 2 on desktop (>= 768px)
  const desktopAvailableW = Math.min(896, viewportW - 32) - 292;
  const modalInnerW = hasSidebar
    ? Math.min(600, Math.max(300, desktopAvailableW))
    : Math.max(276, viewportW - 44);
  const hasHorizSpread = n > 1 && stack.splay !== 'up';
  const cardW = useHorizontalCard
    ? Math.min(
        356,
        Math.max(
          hasSidebar ? 280 : 260,
          modalInnerW - (hasHorizSpread ? Math.min(hasSidebar ? 180 : 160, (n - 1) * 28) : 0)
        )
      )
    : Math.max(204, Math.min(240, modalInnerW - (hasHorizSpread ? Math.min(80, (n - 1) * 20) : 0)));
  const cardH = useHorizontalCard
    ? viewportH < 460
      ? cardW < 320
        ? 248
        : 236
      : 254
    : viewportH < 640
    ? 296
    : 330;

  const maxOffsetX = hasSidebar ? Math.max(0, modalInnerW - cardW - 12) : Math.max(0, modalInnerW - cardW);
  const maxOffsetY = viewportH < 460 ? 96 : hasSidebar ? 140 : 124;

  const stepX =
    n > 1
      ? stack.splay === 'left' || stack.splay === 'right' || stack.splay === 'aslant'
        ? Math.min(46, Math.floor(maxOffsetX / (n - 1)))
        : stack.splay === 'none'
        ? Math.min(12, Math.floor(Math.min(52, maxOffsetX) / (n - 1)))
        : 0
      : 0;

  const stepY =
    n > 1
      ? stack.splay === 'up' || stack.splay === 'aslant'
        ? Math.min(36, Math.floor(maxOffsetY / (n - 1)))
        : stack.splay === 'none'
        ? Math.min(10, Math.floor(42 / (n - 1)))
        : 0
      : 0;

  const positions = cards.map((_, idx) => {
    switch (stack.splay) {
      case 'right':
        return { x: idx * stepX, y: 0 };
      case 'left':
        return { x: (n - 1 - idx) * stepX, y: 0 };
      case 'up':
        return { x: 0, y: (n - 1 - idx) * stepY };
      case 'aslant':
        return { x: idx * stepX, y: (n - 1 - idx) * stepY };
      case 'none':
        return { x: idx * stepX, y: idx * stepY };
    }
  });

  const stageW = cardW + Math.max(0, ...positions.map((p) => p.x));
  const stageH = cardH + Math.max(0, ...positions.map((p) => p.y));
  const reversedCards = [...cards].reverse();
  const activeCardId = hoveredCardId ?? focusedCardId;

  return (
    <div className="space-y-3">
      <div className="flex flex-col md:flex-row md:items-start gap-4">
        {/* Column 1: Bounded overlapping pile visual (centered across modal when space allows) */}
        <div className="flex-1 min-w-0 overflow-hidden p-1 flex items-center">
          <div className="flex-1 min-w-0" aria-hidden="true" />
          {hasSidebar && (
            <div className="w-[226px] shrink min-w-0" aria-hidden="true" />
          )}
          <div
            className="relative shrink-0 max-w-full cursor-default"
            style={{ width: `${stageW}px`, height: `${stageH}px` }}
            role="group"
            aria-label={`Overlapping ${stack.color} pile (${stack.splay})`}
            onClick={(e) => e.stopPropagation()}
          >
            {cards.map((c, idx) => {
              const pos = positions[idx];
              const isTop = idx === n - 1;
              const isFocused = c.instanceId === activeCardId;
              const isDimmed = activeCardId !== null && !isFocused;

              return (
                <button
                  key={c.instanceId}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (focusedCardId === c.instanceId) {
                      onClearFocus();
                    } else {
                      onSelectCard(c);
                    }
                  }}
                  style={{
                    left: `${pos.x}px`,
                    top: `${pos.y}px`,
                    width: `${cardW}px`,
                    height: `${cardH}px`,
                    zIndex: isFocused ? n + 10 : idx + 1,
                    backgroundColor: theme.soft,
                    color: '#1F1A17',
                  }}
                  className={`absolute flex flex-col rounded-lg border overflow-hidden text-left shadow-lg transition-all duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-t-highlight ${
                    isFocused
                      ? 'ring-2 ring-t-highlight border-t-highlight shadow-2xl'
                      : isDimmed
                      ? 'opacity-35 grayscale brightness-75 border-[#1F1A17]/60'
                      : 'border-[#1F1A17]/85 hover:ring-2 hover:ring-t-accent'
                  }`}
                  aria-label={`Inspect ${isTop ? 'Top card' : `Card #${n - idx}`}: ${c.name} (Age ${c.age})`}
                >
                  {/* Card Header */}
                  <div
                    className="w-full px-2.5 py-1.5 flex items-center justify-between gap-1.5 shrink-0"
                    style={{ backgroundColor: theme.header, color: theme.text }}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <ColorShapeMark color={c.color} size={12} />
                      <span className="font-display text-xs sm:text-sm font-bold truncate">
                        {c.name}
                      </span>
                    </div>
                    <span className="font-mono-num text-[11px] font-semibold px-1.5 py-0.5 rounded bg-black/30 shrink-0">
                      {c.age}
                    </span>
                  </div>

                  {/* L-Shaped Middle with Full Unclipped Prose */}
                  <div className="flex flex-1 min-h-0">
                    <div className="w-9 sm:w-10 shrink-0 flex flex-col items-center pt-2">
                      <IconGlyph slot={c.icons.tl} size={26} />
                    </div>
                    <div className="flex-1 min-w-0 bg-[#F5EFE2] rounded-bl-md border-l border-b border-[#1F1A17]/15 p-2 flex flex-col gap-1.5 overflow-y-auto">
                      {c.abilities.length > 0 ? (
                        c.abilities.map((ab) => {
                          const demandBody = ab.text.replace(/^I DEMAND\s*/i, '');
                          return (
                            <div
                              key={ab.index}
                              className={`rounded px-2 py-1.5 flex items-start gap-1.5 text-[10.5px] sm:text-[11.5px] leading-[1.3] ${
                                ab.isDemand
                                  ? 'bg-[#21110F] text-[#F5EFE2]'
                                  : 'bg-[#E9DFC9] text-[#1F1A17] border border-[#1F1A17]/10'
                              }`}
                            >
                              <IconGlyph slot={ab.icon} size={16} className="shrink-0 mt-[1px]" />
                              <span className="min-w-0">
                                {ab.isDemand ? (
                                  <>
                                    <strong className="font-bold tracking-wide text-[#F6C945] mr-1">
                                      I DEMAND
                                    </strong>
                                    <span>
                                      <FormattedIconText text={demandBody} />
                                    </span>
                                  </>
                                ) : (
                                  <span>
                                    <FormattedIconText text={ab.text} />
                                  </span>
                                )}
                              </span>
                            </div>
                          );
                        })
                      ) : (
                        <span className="text-[11px] font-mono-num text-[#6E6053]">
                          {c.defId}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Bottom 3 Icons (BL, BC, BR) */}
                  <div className="flex items-center justify-between px-2.5 py-1.5 shrink-0">
                    <IconGlyph slot={c.icons.bl} size={26} />
                    <IconGlyph slot={c.icons.bc} size={26} />
                    <IconGlyph slot={c.icons.br} size={26} />
                  </div>
                </button>
              );
            })}
          </div>
          <div className="flex-1 min-w-0" aria-hidden="true" />
        </div>

        {/* Column 2 (Desktop >= 768px): Fixed-width vertical list of truncated card buttons */}
        {hasSidebar && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-[210px] shrink-0 flex flex-col gap-1.5 max-h-[420px] overflow-y-auto pr-0.5 cursor-default"
          >
            {reversedCards.map((c, revIdx) => {
              const isFocused = c.instanceId === focusedCardId;
              const isHovered = c.instanceId === hoveredCardId;
              const prefix = revIdx === 0 ? 'Top' : `#${revIdx + 1}`;
              return (
                <button
                  key={c.instanceId}
                  type="button"
                  title={`${prefix}: ${c.name} [${c.age}]`}
                  onMouseEnter={() => onHoverCard(c.instanceId)}
                  onMouseLeave={() => onHoverCard(null)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (focusedCardId === c.instanceId) {
                      onClearFocus();
                    } else {
                      onSelectCard(c);
                    }
                  }}
                  className={`w-full min-h-[34px] rounded-md border px-2.5 py-1 text-left text-xs cursor-pointer transition-colors truncate ${
                    isFocused
                      ? 'border-t-highlight bg-t-accent-surface text-t-highlight font-semibold'
                      : isHovered
                      ? 'border-t-highlight/75 bg-t-stack-active text-t-text'
                      : 'border-t-border/20 bg-t-table text-t-text-muted hover:border-t-highlight/60'
                  }`}
                >
                  {prefix}: {c.name}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Compact (< 768px): Bottom equal-width index buttons (Top, #2, #3...) */}
      {!hasSidebar && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="flex flex-wrap items-center justify-center gap-1.5 cursor-default"
        >
          {reversedCards.map((c, revIdx) => {
            const isFocused = c.instanceId === focusedCardId;
            const prefix = revIdx === 0 ? 'Top' : `#${revIdx + 1}`;
            return (
              <button
                key={c.instanceId}
                type="button"
                aria-label={`${prefix}: ${c.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  if (focusedCardId === c.instanceId) {
                    onClearFocus();
                  } else {
                    onSelectCard(c);
                  }
                }}
                className={`w-[54px] min-h-[32px] rounded-md border px-1.5 py-1 text-center font-mono-num text-xs cursor-pointer transition-colors ${
                  isFocused
                    ? 'border-t-highlight bg-t-accent-surface text-t-highlight font-semibold'
                    : 'border-t-border/20 bg-t-table text-t-text-muted hover:border-t-highlight/60'
                }`}
              >
                {prefix}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

const STACK_SPLAY_TEXT: Record<ColorStack['splay'], string> = {
  none: 'Unsplayed',
  left: 'Splayed left',
  right: 'Splayed right',
  up: 'Splayed up',
  aslant: 'Splayed aslant',
};

export const CardInspectorModal: React.FC<{
  card?: CardInstance | null;
  stack?: ColorStack | null;
  dogmaParticipants?: DogmaParticipantStatus[];
  onDogma?: () => void;
  onMeld?: () => void;
  meldLabel?: string;
  backPriority?: number;
  onClose: () => void;
}> = ({
  card,
  stack,
  dogmaParticipants,
  onDogma,
  onMeld,
  meldLabel = 'Meld',
  backPriority = 30,
  onClose,
}) => {
  const [focusedCardId, setFocusedCardId] = useState<string | null>(null);
  const [hoveredCardId, setHoveredCardId] = useState<string | null>(null);

  useBackHandler(Boolean(card || stack), onClose, backPriority);
  useEscapeKey(Boolean(card || stack), onClose, Math.max(50, 100 - backPriority));

  useEffect(() => {
    setFocusedCardId(null);
    setHoveredCardId(null);
  }, [stack, card]);

  if (!card && !stack) return null;

  const activeCardId = hoveredCardId ?? focusedCardId;
  const stackIcons = stack ? getStackVisibleIcons(stack) : null;
  const topStackCard =
    stack && stack.cards.length > 0 ? stack.cards[stack.cards.length - 1] : null;
  const examinedCard =
    card ??
    (stack
      ? (activeCardId
          ? stack.cards.find((c) => c.instanceId === activeCardId)
          : topStackCard) ?? null
      : null);

  const isMultiStack = Boolean(stack && stack.cards.length >= 2);
  const hasDogmaParticipants = Boolean(
    stack &&
      topStackCard &&
      dogmaParticipants &&
      dogmaParticipants.length > 0
  );
  const isViewingCoveredCard = Boolean(
    activeCardId && topStackCard && activeCardId !== topStackCard.instanceId
  );
  const nonZeroStackIcons = stackIcons
    ? (Object.keys(stackIcons) as FunctionalIcon[]).filter((ic) => stackIcons[ic] > 0)
    : [];

  return (
      <div
        className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4 cursor-pointer"
        role="dialog"
        aria-modal="true"
        aria-label="Card Inspector"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      >
      <div
        className={`w-full ${
          isMultiStack
            ? 'sm:max-w-4xl'
            : hasDogmaParticipants
            ? 'sm:max-w-2xl'
            : 'sm:max-w-md'
        } max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-accent p-4 sm:p-5 text-t-text shadow-2xl space-y-3`}
      >
        <div className="text-center space-y-1">
          <div className="text-[11px] font-mono-num uppercase tracking-wider text-t-text-sub">
            {stack
              ? `${STACK_SPLAY_TEXT[stack.splay]} · ${stack.cards.length} card${
                  stack.cards.length === 1 ? '' : 's'
                }${examinedCard ? ` · ${examinedCard.defId}` : ''}`
              : card
              ? `Age ${card.age} · ${COLOR_LABELS[card.color]} · ${card.defId}`
              : ''}
          </div>
          <h2 className="font-display text-lg font-bold text-t-highlight capitalize flex items-center justify-center gap-1.5">
            {stack && <ColorShapeMark color={stack.color} size={15} />}
            <span>{stack ? `${stack.color} Stack` : card?.name}</span>
          </h2>
          {nonZeroStackIcons.length > 0 && stackIcons && (
            <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 pt-0.5 text-[11px] text-t-text-muted">
              {nonZeroStackIcons.map((ic) => (
                <span key={ic} className="inline-flex items-center gap-1 font-mono-num">
                  <IconGlyph slot={ic} size={17} />
                  <strong className="text-t-highlight">{stackIcons[ic]}</strong>
                </span>
              ))}
            </div>
          )}
        </div>

        {stack && stack.cards.length >= 2 && (
          <>
            <SplayedPileVisual
              stack={stack}
              focusedCardId={focusedCardId}
              hoveredCardId={hoveredCardId}
              onSelectCard={(clicked) => setFocusedCardId(clicked.instanceId)}
              onClearFocus={() => setFocusedCardId(null)}
              onHoverCard={setHoveredCardId}
            />
            {hasDogmaParticipants && topStackCard && dogmaParticipants && (
              <DogmaParticipantsList
                participants={dogmaParticipants}
                featuredIcon={topStackCard.featuredIcon}
                desktopLayout="grid"
                stopClickPropagation
                dimmed={isViewingCoveredCard}
              />
            )}
          </>
        )}

        {stack && stack.cards.length === 1 && (
          hasDogmaParticipants && topStackCard && dogmaParticipants ? (
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-center gap-2.5 sm:gap-4">
              <div className="w-full sm:flex-1 sm:min-w-0 flex justify-center">
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="w-full max-w-[344px] sm:max-w-[368px] cursor-default"
                >
                  <CardTile card={stack.cards[0]} />
                </div>
              </div>
              <DogmaParticipantsList
                participants={dogmaParticipants}
                featuredIcon={topStackCard.featuredIcon}
                stopClickPropagation
              />
            </div>
          ) : (
            <div className="flex justify-center">
              <div
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-[344px] sm:max-w-[368px] cursor-default"
              >
                <CardTile card={stack.cards[0]} />
              </div>
            </div>
          )
        )}

        {card && (
          <div className="flex justify-center">
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[344px] sm:max-w-[368px] cursor-default"
            >
              <CardTile card={card} />
            </div>
          </div>
        )}

        {onDogma && (
          <div className="flex justify-center pt-1" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDogma();
              }}
              className="w-full max-w-[344px] sm:max-w-[368px] min-h-[44px] rounded-lg border border-t-highlight-bright bg-t-highlight text-t-on-accent text-sm font-bold shadow-md hover:bg-t-highlight-bright transition-colors cursor-pointer"
            >
              Dogma
            </button>
          </div>
        )}

        {onMeld && (
          <div className="flex justify-center pt-1" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onMeld();
              }}
              className="w-full max-w-[344px] sm:max-w-[368px] min-h-[44px] rounded-lg border border-t-highlight-bright bg-t-highlight text-t-on-accent text-sm font-bold shadow-md hover:bg-t-highlight-bright transition-colors cursor-pointer"
            >
              {meldLabel}
            </button>
          </div>
        )}

        <p className="text-center text-[11px] text-t-text-faint">
          {isMultiStack
            ? focusedCardId
              ? 'Click card or stack button to return · click outside to close'
              : 'Click any covered card to bring forward · click outside to close'
            : 'Click anywhere outside card to close'}
        </p>
      </div>
    </div>
  );
};

export const RulesModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  useBackHandler(true, onClose, 50);
  useEscapeKey(true, onClose, 50);
  return (
  <div
    className="fixed inset-0 z-50 flex items-stretch sm:items-center justify-center bg-black/75 p-0 sm:p-4"
    role="dialog"
    aria-modal="true"
    aria-label="Rules"
    onClick={(e) => {
      if (e.target === e.currentTarget) onClose();
    }}
  >
    <div className="w-full sm:max-w-4xl h-[100dvh] max-h-[100dvh] sm:h-auto sm:max-h-[88vh] flex flex-col rounded-none sm:rounded-xl bg-t-panel border border-t-border/25 text-t-text shadow-2xl overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-safe pt-safe pb-2.5 border-b border-t-border/15 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onClose}
            aria-label="Back from Rules"
            className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 rounded-lg border border-t-border/20 text-xs font-medium text-t-text-muted hover:text-t-text hover:bg-t-text/10 cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back</span>
          </button>
          <span className="h-4 w-px bg-t-accent/40 shrink-0" aria-hidden="true" />
          <h2 className="font-display text-base sm:text-xl font-bold leading-tight truncate">
            Rules
          </h2>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 text-sm text-t-text-soft leading-relaxed">
        <p>
          During Innovation, 4th edition, you play the progress of human society through 11 ages,
          hoping to defeat your opponents. Cards represent the various innovations of your society.
        </p>

        <section>
          <h3 className="font-display font-bold text-t-highlight">Goal of the game</h3>
          <p className="mt-1">
            Win by: <strong>6 achievements</strong> (<strong>5</strong> in 3p), or highest score
            when attempting to draw a card above age 11, a card win effect, or elimination of
            opponents.
          </p>
        </section>

        <section>
          <h3 className="font-display font-bold text-t-highlight">Turn Structure</h3>
          <p className="mt-1">
            Each turn, a player chooses <strong>2</strong> of the following actions (1&times; on the
            first turn, or first 2 turns on 2v2); repeats are permitted:
          </p>
          <ul className="mt-1.5 list-disc pl-5 space-y-1.5">
            <li>
              <strong>DRAW</strong> &ndash; Draw a card from the deck matching the highest top card
              on your tableau. If the deck is empty, draw from the deck one higher.
            </li>
            <li>
              <strong>MELD</strong> &ndash; Place a card on the matching colour pile, continuing any
              splay.
            </li>
            <li>
              <strong>DOGMA</strong> &ndash; Activate a top card:
              <ul className="mt-1 list-disc pl-5 space-y-1 text-[13px] text-t-text-muted">
                <li>
                  <strong>Standard actions:</strong> Opponents with equal or more featured icons
                  perform the action first (Sharing). If opponents share the action, even if unwanted
                  or negative, the player performs a free draw action.
                </li>
                <li>
                  <strong>I DEMAND actions:</strong> Opponents with fewer featured icons are
                  vulnerable and perform the action in turn order.
                </li>
              </ul>
            </li>
            <li>
              <strong>ACHIEVE</strong> &ndash; Claim an available Standard Achievement.
              Requirements: top card of &ge; age, score &ge; 5 &times; age of achievement. Points
              are not spent.
            </li>
          </ul>
        </section>

        <section>
          <h3 className="font-display font-bold text-t-highlight">Key words</h3>
          <ul className="mt-1 list-disc pl-5 space-y-1">
            <li>
              <strong>Splay</strong> &ndash; Must have 2+ cards in a colour to splay. Covered cards
              expose additional icons depending on the direction they are splayed. Options: Left,
              Right, Up, Aslant. If &le; 1 card, reset to unsplayed.
            </li>
            <li>
              <strong>Return</strong> &ndash; Cards are returned under the appropriate deck. Player
              may choose the order.
            </li>
            <li>
              <strong>Junk</strong> &ndash; Cards are set aside and out of the game, unless
              specified by an action.
            </li>
            <li>
              <strong>Tuck</strong> &ndash; Move card under the appropriate stack.
            </li>
            <li>
              <strong>Self-execute</strong> &ndash; When self-executing a card, execute all
              non-demand effects, ignoring sharing.
            </li>
          </ul>
        </section>

        <section>
          <h3 className="font-display font-bold text-t-highlight">Other rules</h3>
          <ul className="mt-1 list-disc pl-5 space-y-1">
            <li>
              If you ever need to draw from a deck and it is empty, draw from the deck one higher.
            </li>
            <li>
              Sharing and vulnerability to Dogmas is only determined at the start of the Dogma
              action.
            </li>
            <li>All Dogma effects are mandatory unless they have the word &ldquo;May&rdquo;.</li>
            <li>
              Clarifying &ldquo;You&rdquo; in Dogma effects: Dogma effects are read from the active
              player; shared effects are read by the other players.
            </li>
            <li>
              <strong>Chain rule</strong> &ndash; When self-executing a card&apos;s effect, if you
              would self-execute another card, draw and achieve an 11; this is the Chain
              Achievement. There is no limit to the number of Chain Achievements that may be
              achieved.
            </li>
          </ul>
        </section>

        <section>
          <h3 className="font-display font-bold text-t-highlight">Special Achievements</h3>
          <p className="mt-1">
            Won as soon as the player is eligible, and count towards achievements along with standard
            achievements. Each Special Achievement can alternatively be claimed through a dogma effect.
          </p>
          <ul className="mt-1.5 list-disc pl-5 space-y-1">
            {Object.values(SPECIAL_ACHIEVEMENTS).map((sa) => (
              <li key={sa.id}>
                <strong>{sa.name}</strong>: <FormattedIconText text={sa.description} />
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h3 className="font-display font-bold text-t-highlight">2v2 Team Rules</h3>
          <p className="mt-1">
            Teammates sit across from each other and share a combined 6-achievement victory target.
            Teammates share non-demand Dogma effects and are immune to Demands, while hands and
            score piles remain hidden. The sharing bonus (free draw) is only granted when
            opponents, not allies share in the dogma.
          </p>
        </section>
      </div>
    </div>
  </div>
  );
};

export const SaveLoadModal: React.FC<{
  currentState: GameState | null;
  onLoadState: (state: GameState) => void;
  onDeleteAutoSave?: () => void;
  onClose: () => void;
}> = ({ currentState, onLoadState, onDeleteAutoSave, onClose }) => {
  const [slots, setSlots] = useState<SaveSlotRecord[]>(() => listSaveSlots());
  const [autoSave, setAutoSave] = useState<GameState | null>(() => loadAutoMatch());
  const [slotName, setSlotName] = useState('');
  const [importText, setImportText] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const storageAvailable = useMemo(() => isLocalStorageAvailable(), []);

  useBackHandler(true, onClose, 50);
  useEscapeKey(true, onClose, 50);

  const handleSaveSlot = () => {
    if (!currentState) return;
    if (!storageAvailable) {
      setFeedback('localStorage is restricted in this browser context. Use Download .json Save below.');
      return;
    }
    saveNamedSlot(currentState, slotName);
    setSlots(listSaveSlots());
    setSlotName('');
    setFeedback('Saved current match to localStorage slot.');
  };

  const handleDeleteSlot = (id: string) => {
    setSlots(deleteSaveSlot(id));
  };

  const handleLoadSlot = (record: SaveSlotRecord) => {
    try {
      const loaded = deserializeGameState(record.stateJson);
      onLoadState(loaded);
      onClose();
    } catch {
      setFeedback('Could not load save slot.');
    }
  };

  const handleCopyExport = async () => {
    if (!currentState || typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(serializeGameState(currentState));
      setFeedback('Copied match JSON to clipboard.');
    } catch {
      setFeedback('Clipboard unavailable in this browser context.');
    }
  };

  const handleDownloadJson = () => {
    if (!currentState) return;
    const stamp = new Date().toISOString().slice(0, 10);
    const fileName = `innovation-save-turn-${currentState.turnNumber}-${stamp}.json`;
    downloadTextFile(fileName, serializeGameState(currentState));
    setFeedback(`Downloaded ${fileName}.`);
  };

  const handleFileImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = typeof reader.result === 'string' ? reader.result : '';
        const parsed = deserializeGameState(text);
        onLoadState(parsed);
        onClose();
      } catch {
        setFeedback('Invalid save state JSON file.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleImport = () => {
    try {
      const parsed = deserializeGameState(importText);
      onLoadState(parsed);
      onClose();
    } catch {
      setFeedback('Invalid save state JSON.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-stretch sm:items-center justify-center bg-black/75 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Save and Load Matches"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-4xl h-[100dvh] max-h-[100dvh] sm:h-auto sm:max-h-[88vh] flex flex-col rounded-none sm:rounded-xl bg-t-panel border border-t-border/25 text-t-text shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-safe pt-safe pb-2.5 border-b border-t-border/15 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={onClose}
              aria-label="Back from Save Menu"
              className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 rounded-lg border border-t-border/20 text-xs font-medium text-t-text-muted hover:text-t-text hover:bg-t-text/10 cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>
            <span className="h-4 w-px bg-t-accent/40 shrink-0" aria-hidden="true" />
            <h2 className="font-display text-base sm:text-xl font-bold truncate">
              Save &amp; Resume
            </h2>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-4 sm:p-5">

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-t-table border border-t-accent/30 px-3.5 py-3">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-t-highlight">Shareable Offline Game</div>
            <div className="text-[11px] text-t-text-sub mt-0.5">
              Download a single self-contained .html file that runs anywhere offline.
            </div>
          </div>
          <OfflineExportButton compact />
        </div>

        {!storageAvailable && (
          <p className="mt-3 rounded-lg border border-[#E26D5C]/40 bg-[#8E2920]/25 px-3 py-2 text-xs text-t-text">
            Browser localStorage is blocked for this local file context. You can still save and restore matches using .json save files below.
          </p>
        )}

        {feedback && (
          <p className="mt-3 text-xs text-t-highlight" role="status">
            {feedback}
          </p>
        )}

        {currentState && (
          <div className="mt-4 space-y-2.5 pb-4 border-b border-t-border/15">
            <label htmlFor="save-slot-name" className="block text-xs font-medium text-t-text-muted">
              Save Current Match (localStorage)
            </label>
            <div className="flex gap-2">
              <input
                id="save-slot-name"
                type="text"
                value={slotName}
                onChange={(e) => setSlotName(e.target.value)}
                placeholder={`Turn ${currentState.turnNumber} (${currentState.variant})`}
                className="flex-1 min-h-[44px] rounded-lg bg-t-table border border-t-border/25 px-3 text-sm text-t-text placeholder:text-t-text-disabled"
              />
              <button
                type="button"
                onClick={handleSaveSlot}
                className="min-h-[44px] px-4 rounded-lg bg-t-accent text-t-on-accent text-sm font-semibold hover:bg-t-accent-hover cursor-pointer whitespace-nowrap"
              >
                Save Slot
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleDownloadJson}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-lg border border-t-border/25 text-xs font-medium text-t-text hover:bg-t-text/10 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download .json Save</span>
              </button>
              <button
                type="button"
                onClick={handleCopyExport}
                className="min-h-[38px] text-xs text-t-text-muted underline hover:text-t-text cursor-pointer"
              >
                Copy Match JSON to Clipboard
              </button>
            </div>
          </div>
        )}

        {autoSave && autoSave.phase !== 'gameover' && (
          <div className="mt-4 space-y-2 pb-4 border-b border-t-border/15">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-t-highlight">
              Last Saved / Active Match
            </h3>
            <div className="flex items-center justify-between gap-2 rounded-lg bg-t-table border border-t-accent/40 px-3 py-2">
              <div className="min-w-0">
                <div className="text-sm font-medium truncate">
                  {autoSave.players.map((p) => p.name).join(' vs ')}
                </div>
                <div className="text-[11px] text-t-text-faint">
                  {autoSave.variant} · Turn {autoSave.turnNumber}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    onLoadState(autoSave);
                    onClose();
                  }}
                  className="min-h-[38px] px-3 rounded bg-t-accent text-t-on-accent text-xs font-semibold hover:bg-t-accent-hover cursor-pointer"
                >
                  Resume
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const stamp = new Date().toISOString().slice(0, 10);
                    const fileName = `innovation-save-turn-${autoSave.turnNumber}-${stamp}.json`;
                    downloadTextFile(fileName, serializeGameState(autoSave));
                    setFeedback(`Downloaded ${fileName}.`);
                  }}
                  aria-label="Download last saved match JSON"
                  title="Download .json Save"
                  className="min-h-[38px] px-2.5 rounded border border-t-border/20 text-xs text-t-text-muted hover:bg-t-text/10 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    clearAutoMatch();
                    setAutoSave(null);
                    onDeleteAutoSave?.();
                  }}
                  aria-label="Delete last saved match"
                  className="min-h-[38px] px-2.5 rounded border border-t-border/20 text-xs text-t-text-muted hover:bg-t-text/10 cursor-pointer"
                >
                  Delete
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="mt-4 space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-t-text-sub">
            Saved Slots (localStorage)
          </h3>
          {slots.length === 0 ? (
            <p className="text-xs text-t-text-faint">No manual save slots yet.</p>
          ) : (
            <div className="space-y-2">
              {slots.map((slot) => (
                <div
                  key={slot.id}
                  className="flex items-center justify-between gap-2 rounded-lg bg-t-table border border-t-border/15 px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium truncate">{slot.label}</div>
                    <div className="text-[11px] text-t-text-faint">
                      {slot.variant} · Turn {slot.turnNumber}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleLoadSlot(slot)}
                      className="min-h-[38px] px-3 rounded bg-t-accent text-t-on-accent text-xs font-semibold hover:bg-t-accent-hover cursor-pointer"
                    >
                      Load
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteSlot(slot.id)}
                      aria-label={`Delete save ${slot.label}`}
                      className="min-h-[38px] px-2.5 rounded border border-t-border/20 text-xs text-t-text-muted hover:bg-t-text/10 cursor-pointer"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="mt-4 pt-4 border-t border-t-border/15 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="import-save-json" className="block text-xs font-medium text-t-text-muted">
              Import Save State JSON
            </label>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleFileImport}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 min-h-[36px] px-2.5 rounded-lg border border-t-border/25 text-xs font-medium text-t-text hover:bg-t-text/10 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Load .json File</span>
            </button>
          </div>
          <textarea
            id="import-save-json"
            rows={2}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder="Paste exported save JSON..."
            className="w-full rounded-lg bg-t-table border border-t-border/25 p-2.5 text-xs font-mono-num text-t-text placeholder:text-t-text-disabled"
          />
          <button
            type="button"
            onClick={handleImport}
            disabled={!importText.trim()}
            className="min-h-[44px] w-full rounded-lg border border-t-border/30 text-sm font-medium text-t-text hover:bg-t-text/10 disabled:opacity-40 cursor-pointer"
          >
            Load Imported JSON
          </button>
        </div>
        </div>
      </div>
    </div>
  );
};

export const CardBrowserModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [selectedAge, setSelectedAge] = useState<'all' | Age>('all');
  const [selectedColor, setSelectedColor] = useState<'all' | CardColor>('all');
  const [search, setSearch] = useState('');
  const [inspectedCard, setInspectedCard] = useState<CardInstance | null>(null);

  useBackHandler(true, onClose, 50);
  useEscapeKey(true, onClose, 50);

  const cardInstances = useMemo(
    () => BASE_CARD_DATABASE.map((def) => instantiateCard(def)),
    []
  );

  const filtered = useMemo(() => {
    const rawQ = search.trim().toLowerCase();
    const aliasQ = rawQ.replace(/\bcoin\b/g, 'crown');
    return cardInstances.filter((c) => {
      if (selectedAge !== 'all' && c.age !== selectedAge) return false;
      if (selectedColor !== 'all' && c.color !== selectedColor) return false;
      if (!rawQ) return true;
      return (
        c.name.toLowerCase().includes(rawQ) ||
        c.defId.toLowerCase().includes(rawQ) ||
        c.abilities.some((ab) => {
          const descText = formatIconText(ab.text, 'descriptors').toLowerCase();
          const offText = formatIconText(ab.text, 'official').toLowerCase();
          return (
            ab.text.toLowerCase().includes(rawQ) ||
            descText.includes(rawQ) ||
            descText.includes(aliasQ) ||
            offText.includes(rawQ)
          );
        })
      );
    });
  }, [cardInstances, selectedAge, selectedColor, search]);

  const [visibleLimit, setVisibleLimit] = useState(36);
  useEffect(() => {
    setVisibleLimit(36);
  }, [selectedAge, selectedColor, search]);
  const visibleCards = useMemo(
    () => filtered.slice(0, visibleLimit),
    [filtered, visibleLimit]
  );

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-stretch sm:items-center justify-center bg-black/80 p-0 sm:p-4"
        role="dialog"
        aria-modal="true"
        aria-label="Card Database"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="w-full sm:max-w-4xl h-[100dvh] max-h-[100dvh] sm:h-[86vh] flex flex-col rounded-none sm:rounded-xl bg-t-panel border border-t-border/25 text-t-text shadow-2xl overflow-hidden">
          {/* Header */}
          <div className="flex items-center justify-between gap-2 px-safe pt-safe pb-2 border-b border-t-border/15 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={onClose}
                aria-label="Back from Card Database"
                className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 rounded-lg border border-t-border/20 text-xs font-medium text-t-text-muted hover:text-t-text hover:bg-t-text/10 cursor-pointer shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>
              <span className="h-4 w-px bg-t-accent/40 shrink-0" aria-hidden="true" />
              <h2 className="font-display text-base sm:text-xl font-bold leading-tight truncate">
                Card Database
              </h2>
            </div>
            <span className="text-[11px] sm:text-xs text-t-text-sub font-mono-num shrink-0">
              {filtered.length}/{cardInstances.length}
            </span>
          </div>

          {/* Filter Bar */}
          <div className="px-3 sm:px-5 py-2 sm:py-2.5 border-b border-t-border/15 space-y-1.5 sm:space-y-2 bg-t-table/65 shrink-0">
            <div className="relative">
              <Search className="w-4 h-4 text-t-text-faint absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search card name, ID (e.g. B016), or ability text..."
                aria-label="Search cards"
                className="w-full min-h-[34px] sm:min-h-[38px] rounded-lg bg-t-table border border-t-border/25 pl-9 pr-3 text-xs sm:text-sm text-t-text placeholder:text-t-text-disabled"
              />
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              <button
                type="button"
                onClick={() => setSelectedAge('all')}
                className={`min-h-[32px] px-2.5 rounded-md text-xs font-semibold border cursor-pointer shrink-0 ${
                  selectedAge === 'all'
                    ? 'bg-t-accent text-t-on-accent border-t-accent'
                    : 'bg-t-table text-t-text-muted border-t-border/20 hover:border-t-highlight/50'
                }`}
              >
                All
              </button>
              {AVAILABLE_DATABASE_AGES.map((age) => (
                <button
                  key={age}
                  type="button"
                  onClick={() => setSelectedAge(age)}
                  className={`min-h-[32px] min-w-[32px] px-2 rounded-md text-xs font-mono-num font-semibold border cursor-pointer shrink-0 ${
                    selectedAge === age
                      ? 'bg-t-accent text-t-on-accent border-t-accent'
                      : 'bg-t-table text-t-text-muted border-t-border/20 hover:border-t-highlight/50'
                  }`}
                >
                  {age}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-6 w-full sm:w-[516px] gap-1 sm:gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedColor('all')}
                className={`min-h-[32px] px-1.5 sm:px-2 rounded-md text-xs font-medium border inline-flex items-center justify-center cursor-pointer ${
                  selectedColor === 'all'
                    ? 'bg-t-text text-t-on-text-btn border-t-text'
                    : 'bg-t-table text-t-text-muted border-t-border/20'
                }`}
              >
                All
              </button>
              {ALL_COLORS.map((color) => {
                const shortColor: Record<CardColor, string> = {
                  red: 'R',
                  yellow: 'Y',
                  green: 'G',
                  blue: 'B',
                  purple: 'P',
                };
                return (
                  <button
                    key={color}
                    type="button"
                    onClick={() => setSelectedColor(color)}
                    className={`min-h-[32px] px-1.5 sm:px-2 rounded-md text-xs font-medium border inline-flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer ${
                      selectedColor === color
                        ? 'bg-t-text text-t-on-text-btn border-t-text'
                        : 'bg-t-table text-t-text-muted border-t-border/20 hover:border-t-highlight/50'
                    }`}
                  >
                    <ColorShapeMark color={color} size={11} />
                    <span className="sm:hidden">{shortColor[color]}</span>
                    <span className="hidden sm:inline">{COLOR_LABELS[color]}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Cards Grid */}
          <div className="flex-1 min-h-0 overflow-y-auto p-5">
            {filtered.length === 0 ? (
              <div className="py-12 text-center text-sm text-t-text-faint">
                No cards match the current filter.
              </div>
            ) : (
              <>
                <div className="flex flex-wrap justify-center sm:justify-start gap-3">
                  {visibleCards.map((card) => (
                    <CardTile
                      key={card.instanceId}
                      card={card}
                      compact
                      colorBlindMode
                      onClick={() => setInspectedCard(card)}
                    />
                  ))}
                </div>
                {visibleCards.length < filtered.length && (
                  <div className="mt-4 flex justify-center">
                    <button
                      type="button"
                      onClick={() => setVisibleLimit((prev) => prev + 36)}
                      className="min-h-[38px] px-4 rounded-lg border border-t-border/25 bg-t-table text-xs font-semibold text-t-text hover:border-t-highlight cursor-pointer"
                    >
                      Show more ({visibleCards.length} of {filtered.length})
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {inspectedCard && (
        <CardInspectorModal
          card={inspectedCard}
          backPriority={70}
          onClose={() => setInspectedCard(null)}
        />
      )}
    </>
  );
};

export const AchieveModal: React.FC<{
  open: boolean;
  scoreTotal: number;
  highestTopAge: number;
  standardAchievementBacks: CardBack[];
  onClaim: (age: Age) => void;
  onClose: () => void;
}> = ({
  open,
  scoreTotal,
  highestTopAge,
  standardAchievementBacks,
  onClaim,
  onClose,
}) => {
  useEscapeKey(open, onClose, 50);
  if (!open) return null;

  const sortedBacks = [...standardAchievementBacks].sort((a, b) => a.age - b.age);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Claim Standard Achievement"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-lg max-h-[88vh] flex flex-col rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-accent text-t-text shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-safe pt-safe pb-2.5 border-b border-t-border/15 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={onClose}
              aria-label="Back to Board"
              className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 rounded-lg border border-t-border/20 text-xs font-medium text-t-text-muted hover:text-t-text hover:bg-t-text/10 cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>
            <span className="h-4 w-px bg-t-accent/40 shrink-0" aria-hidden="true" />
            <h2 className="font-display text-base sm:text-lg font-bold text-t-highlight flex items-center gap-1.5 truncate">
              <Award className="w-4 h-4 shrink-0" />
              <span className="truncate">Achievements</span>
            </h2>
          </div>
          <p className="text-[11px] text-t-text-sub font-mono-num shrink-0">
            Score <strong className="text-t-highlight">{scoreTotal}</strong> · Top{' '}
            <strong className="text-t-highlight">[{highestTopAge}]</strong>
          </p>
        </div>

        <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 space-y-2">
          {sortedBacks.length === 0 ? (
            <p className="text-sm text-t-text-faint py-6 text-center">
              No standard achievements remain available.
            </p>
          ) : (
            sortedBacks.map((back) => {
              const requiredScore = back.age * 5;
              const hasPoints = scoreTotal >= requiredScore;
              const hasTopCard = highestTopAge >= back.age;
              const eligible = hasPoints && hasTopCard;

              const rowContent = (
                <>
                  <div className="min-w-0 space-y-1 text-left">
                    <div className="font-display text-sm font-bold text-t-text truncate">
                      Age {back.age}: {AGE_NAMES[back.age]}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 font-mono-num text-[11px]">
                      <span
                        className={`rounded border px-1.5 py-0.5 leading-none ${
                          hasPoints
                            ? 'border-t-highlight-dim/45 bg-t-table text-t-highlight'
                            : 'border-t-border/18 bg-t-table/70 text-t-text-faint'
                        }`}
                      >
                        [{requiredScore} points]
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 leading-none ${
                          hasTopCard
                            ? 'border-t-highlight-dim/45 bg-t-table text-t-highlight'
                            : 'border-t-border/18 bg-t-table/70 text-t-text-faint'
                        }`}
                      >
                        [Age {back.age}]
                      </span>
                    </div>
                  </div>
                  {eligible && (
                    <span className="min-h-[34px] px-3.5 rounded-lg bg-t-accent text-t-on-accent text-xs font-bold inline-flex items-center justify-center shrink-0">
                      Claim
                    </span>
                  )}
                </>
              );

              if (eligible) {
                return (
                  <button
                    key={back.instanceId}
                    type="button"
                    onClick={() => onClaim(back.age)}
                    className="w-full rounded-lg border border-t-highlight-dim/55 bg-t-stack-active hover:border-t-highlight hover:bg-t-accent-surface px-3.5 py-2.5 flex items-center justify-between gap-3 transition-colors cursor-pointer"
                  >
                    {rowContent}
                  </button>
                );
              }

              return (
                <div
                  key={back.instanceId}
                  className="rounded-lg border border-t-border/15 bg-t-table/60 px-3.5 py-2.5 flex items-center justify-between gap-3 opacity-50"
                >
                  {rowContent}
                </div>
              );
            })
          )}
        </div>

        <div className="px-4 py-2.5 border-t border-t-border/15 bg-t-table/70 flex items-center justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[36px] px-4 rounded-lg border border-t-border/25 text-xs font-medium text-t-text-soft hover:bg-t-text/10 cursor-pointer shrink-0"
          >
            Back
          </button>
        </div>
      </div>
    </div>
  );
};

export const AboutModal: React.FC<{
  onClose: () => void;
  onOpenBenchmark?: () => void;
  onWeightsChanged?: () => void;
  initialSubView?: 'main' | 'changelog' | 'ai';
}> = ({ onClose, onOpenBenchmark, onWeightsChanged, initialSubView = 'main' }) => {
  const [subView, setSubView] = useState<'main' | 'changelog' | 'ai'>(initialSubView);
  const [tdMeta, setTdMeta] = useState<TDVariantMetadata[]>(() => getTDWeightMetadata());
  const [tdStatus, setTdStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const weightFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setSubView(initialSubView);
  }, [initialSubView]);

  useBackHandler(true, onClose, 50);
  useBackHandler(subView !== 'main', () => setSubView('main'), 60);
  useEscapeKey(true, () => {
    if (subView !== 'main') {
      setSubView('main');
    } else {
      onClose();
    }
  }, 50);

  const handleWeightFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    try {
      const updated = new Set<string>();
      for (const file of files) {
        const text = await file.text();
        const res = await importTDWeightBundleJsonAsync(text);
        if (!res.ok) {
          setTdStatus({
            kind: 'err',
            text: `${file.name}: ${res.error ?? 'Failed to import weights.'}`,
          });
          setTdMeta(getTDWeightMetadata());
          return;
        }
        for (const v of res.updatedVariants ?? []) updated.add(v);
      }
      setTdMeta(getTDWeightMetadata());
      onWeightsChanged?.();
      setTdStatus({
        kind: 'ok',
        text: `Imported custom TD weights for ${Array.from(updated).join(', ')}.`,
      });
    } catch {
      setTdStatus({ kind: 'err', text: 'Could not read selected file(s).' });
    }
  };

  const modalTitle =
    subView === 'ai' ? 'AI' : subView === 'changelog' ? 'Changelog' : 'About';

  const handleHeaderBack = () => {
    if (subView !== 'main') {
      setSubView('main');
    } else {
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-stretch sm:items-center justify-center bg-black/75 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={modalTitle}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-4xl h-[100dvh] max-h-[100dvh] sm:h-auto sm:max-h-[88vh] flex flex-col rounded-none sm:rounded-xl bg-t-panel border border-t-border/25 text-t-text shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-safe pt-safe pb-2.5 sm:px-5 sm:py-3 border-b border-t-border/15 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={handleHeaderBack}
              aria-label={subView !== 'main' ? 'Back to About' : 'Back from About'}
              className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 rounded-lg border border-t-border/20 text-xs font-medium text-t-text-muted hover:text-t-text hover:bg-t-text/10 cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>
            <span className="h-4 w-px bg-t-accent/40 shrink-0" aria-hidden="true" />
            <h2 className="font-display text-base sm:text-xl font-bold truncate">
              {modalTitle}
            </h2>
          </div>
          {subView === 'changelog' && (
            <span className="font-mono-num text-xs text-t-text-faint shrink-0">
              v{LATEST_VERSION}
            </span>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {subView === 'main' && (
            <>
              <div className="space-y-2.5 text-sm text-t-text-soft leading-relaxed">
                <p className="font-semibold text-t-text">CitrusSquid</p>
                <p>Based on Innovation, 4th edition by Carl Chudyk.</p>
                <p className="text-xs sm:text-sm text-t-text-muted leading-relaxed">
                  This is an unofficial, non-commercial fan project created with permission from
                  Asmadi Games. It is not affiliated with, endorsed, or supported by Asmadi Games
                  or designer Carl Chudyk. Innovation is a trademark of Asmadi Games. All game
                  rules, card names, and concepts belong to their respective owners.
                </p>
                <div className="pt-1 space-y-2.5 text-xs sm:text-sm text-t-text-muted leading-relaxed">
                  <p className="font-semibold text-t-text">About this game:</p>
                  <p>
                    This is an entirely vibe coded project, made with Gemini Hydrogen and Neon.
                    What a time we live in. Over the last few years, AI has gone from a curiosity
                    to something we can now use to make a finished project. I don&apos;t have much
                    coding experience and work a full time job in another field, so without it I
                    would never have been able to make this. I was able to rapidly iterate and
                    complete this in a few weeks, while also using it as an easily accessible
                    source of information to improve my skills and knowledge. Prior to this, I never
                    knew how to use Git, how to design a UI, or how to create an AI for a board
                    game. I hope you enjoy playing this as much as I enjoyed making it.
                  </p>
                  <p>
                    Let me know via the{' '}
                    <a
                      href="https://boardgamegeek.com/thread/3804492/innovation-4th-edition-unofficial-digital-adaption"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-t-highlight underline hover:text-t-highlight-bright"
                    >
                      Innovation BoardGameGeek thread
                    </a>{' '}
                    or{' '}
                    <a
                      href="https://github.com/citrussquid"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-t-highlight underline hover:text-t-highlight-bright"
                    >
                      GitHub
                    </a>{' '}
                    if you find any issues, have any suggestions, or if you can consistently beat
                    the Expert level AI. I&apos;d love to know how it holds up.
                  </p>
                  <p>
                    I would like to also offer a thank you to Asmadi Games for letting me produce
                    this unofficial version of their wonderful creation, and for everyone who has
                    offered me feedback and found bugs in the game.
                  </p>
                </div>
              </div>

              <div className="pt-3 border-t border-t-border/15 space-y-3">
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setSubView('changelog')}
                    className="min-h-[44px] px-4 rounded-lg border border-t-border/25 bg-t-table text-sm font-semibold text-t-highlight hover:border-t-highlight hover:bg-t-text/5 cursor-pointer transition-colors"
                  >
                    Changelog
                  </button>
                  <button
                    type="button"
                    onClick={() => setSubView('ai')}
                    className="min-h-[44px] px-4 rounded-lg border border-t-border/25 bg-t-table text-sm font-semibold text-t-highlight hover:border-t-highlight hover:bg-t-text/5 cursor-pointer transition-colors"
                  >
                    AI
                  </button>
                </div>
              </div>
            </>
          )}

          {subView === 'ai' && (
            <>
              {/* TD AI Methodology & Benchmark */}
              <section className="rounded-lg border border-t-border/18 bg-t-table p-3.5 space-y-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-t-highlight">
                  TD AI Methodology
                </h3>
                <p className="text-xs text-t-text-soft leading-relaxed">
                  The v5 neural TD(λ) AI uses a 2-layer funnel network (827→192→80→2 in 1v1,
                  997→192→80→3 in 3p FFA, and 1,180→256→80→2 in 2v2) with cleaned dense inputs
                  and zero hidden information. Each mode was warmstarted on 4,000 Heuristic games
                  and trained across 50,000 self-play games (λ = 0.7, turn-boundary γ = 0.985,
                  intra-turn γ = 0.998, cosine LR, fresh-target trajectory replay, and Champion
                  Gating). Five TD tiers scale search depth and non-achievement temperature from
                  the same network while separating 2-way achievement gating at Action 2 (1v1 Elo
                  anchored at Old Hard TD = 1,500): Very Easy (~755) and Easy (~1,103) use 1-ply
                  softmax evaluation around Heuristic (~1,067); Medium (~1,308) bridges Easy and
                  Hard with 3 draw samples, 2 dogma worlds, 1-action opponent reply, and fast
                  Action-2 combo checks; Hard (~1,509) adds 2-candidate Action-2 beam search (up to
                  3 action-plies, greedy achievements); and Expert (~1,670; 1,595 in 3p FFA; 1,600
                  in 2v2) runs full greedy Expectiminimax up to 4 action-plies with a 5-candidate
                  Action-2 beam (3-draw branching), full Dogma prompt continuation, and 4-world
                  2-action opponent counter-play plus Max^n multiplayer threat checks.
                </p>
                {onOpenBenchmark && (
                  <button
                    type="button"
                    onClick={onOpenBenchmark}
                    className="w-full min-h-[42px] rounded-lg bg-t-accent text-t-on-accent text-xs sm:text-sm font-bold hover:bg-t-accent-hover inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                  >
                    <Activity className="w-4 h-4" />
                    <span>AI Arena</span>
                  </button>
                )}
              </section>

              {/* TD AI Weights */}
              <section className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-t-highlight flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5" />
                  <span>TD AI Weights</span>
                </h3>

                <div className="rounded-lg border border-t-border/18 bg-t-table p-3 space-y-2.5">
                  <div className="space-y-1.5">
                    {tdMeta.map((item) => {
                      const label =
                        item.variant === '1v1'
                          ? '1 v 1'
                          : item.variant === '1v1v1'
                          ? '3p FFA'
                          : '2 v 2';
                      const sourceLabel =
                        item.source === 'custom'
                          ? 'Custom Imported'
                          : item.source === 'bundled'
                          ? 'Bundled Trained'
                          : 'Not Loaded';
                      return (
                        <div
                          key={item.variant}
                          className="flex items-center justify-between gap-2 rounded-md border border-t-border/12 bg-t-panel/80 px-2.5 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-t-text">{label}</span>
                              <span
                                className={`font-mono-num text-[10px] font-semibold ${
                                  item.source === 'custom'
                                    ? 'text-[#8FD19E]'
                                    : item.source === 'bundled'
                                    ? 'text-t-highlight'
                                    : 'text-t-text-faint'
                                }`}
                              >
                                {sourceLabel}
                              </span>
                            </div>
                            <div className="font-mono-num text-[10.5px] text-t-text-faint">
                              {item.layerSizes.join('→')} ({item.activation}) · {item.warmstartGames}w
                              + {item.trainedGames} TD
                              {item.benchmarkWinRate !== undefined
                                ? ` · ${(item.benchmarkWinRate * 100).toFixed(0)}% vs Heuristic`
                                : ''}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <input
                    ref={weightFileInputRef}
                    type="file"
                    accept=".json,application/json"
                    multiple
                    onChange={handleWeightFileChange}
                    className="hidden"
                    aria-label="Upload TD weights JSON file(s)"
                  />

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => weightFileInputRef.current?.click()}
                      className="min-h-[40px] rounded-lg border border-t-accent/60 bg-t-accent-surface/75 px-3 text-xs font-semibold text-t-highlight hover:bg-t-accent-surface inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Import Weights JSON</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void resetTDWeightsAsync().then((res) => {
                          setTdMeta(getTDWeightMetadata());
                          onWeightsChanged?.();
                          if (res.ok) {
                            setTdStatus({
                              kind: 'ok',
                              text: 'Reset all variants to bundled weights.',
                            });
                          } else {
                            setTdStatus({
                              kind: 'err',
                              text: res.error ?? 'Reset in-memory weights, but failed to clear persisted weights.',
                            });
                          }
                        });
                      }}
                      className="min-h-[40px] rounded-lg border border-t-border/25 bg-t-panel px-3 text-xs font-semibold text-t-text-soft hover:border-t-highlight/50 inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Reset to Bundled</span>
                    </button>
                  </div>

                  {tdStatus && (
                    <p
                      role="status"
                      className={`text-[11px] leading-snug ${
                        tdStatus.kind === 'err' ? 'text-[#E89B90]' : 'text-[#8FD19E]'
                      }`}
                    >
                      {tdStatus.text}
                    </p>
                  )}
                </div>
              </section>
            </>
          )}

          {subView === 'changelog' && (
            <div className="rounded-lg border border-t-border/15 bg-t-table p-3.5 text-xs text-t-text-muted space-y-2.5">
              {CHANGELOG_ENTRIES.map((entry, idx) => (
                <div
                  key={entry.version}
                  className={idx > 0 ? 'pt-2 border-t border-t-border/10' : undefined}
                >
                  <div className="font-mono-num font-bold text-t-text mb-0.5">
                    v{entry.version}
                  </div>
                  <p>{entry.summary}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export interface OpponentMoveNotice {
  id: string;
  actorName: string;
  kind: 'dogma' | 'meld' | 'draw' | 'achieve';
  title: string;
  card?: CardInstance;
  featuredIcon?: FunctionalIcon;
  dogmaParticipants?: DogmaParticipantStatus[];
  drawnAges?: Age[];
  achievedAge?: Age;
  actionLabel?: string;
  isRecap?: boolean;
  details: string[];
}

function formatOpponentMoveDisplayTitle(notice: OpponentMoveNotice): string {
  if (!notice.isRecap) return notice.title;
  if (notice.kind === 'dogma') {
    return notice.title.replace(/^Dogma\s*-\s*/i, 'Dogma Recap - ');
  }
  if (notice.kind === 'meld') {
    return notice.title.replace(/^Meld\s*-\s*/i, 'Meld Recap - ');
  }
  if (notice.kind === 'draw') {
    return `${notice.actorName} Draw Recap`;
  }
  if (notice.kind === 'achieve') {
    return `${notice.actorName} Achieve Recap`;
  }
  return `Recap: ${notice.title}`;
}

export const OpponentMoveModal: React.FC<{
  notice: OpponentMoveNotice | null;
  onDismiss: () => void;
}> = ({ notice, onDismiss }) => {
  useEscapeKey(Boolean(notice), onDismiss, 60);
  if (!notice) return null;

  const displayTitle = formatOpponentMoveDisplayTitle(notice);
  const hasDogmaList = Boolean(
    notice.card &&
      notice.featuredIcon &&
      notice.dogmaParticipants &&
      notice.dogmaParticipants.length > 0
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4 cursor-pointer"
      role="dialog"
      aria-modal="true"
      aria-label={displayTitle}
      onClick={onDismiss}
    >
      <div
        className={`relative w-full ${
          hasDogmaList ? 'sm:max-w-2xl' : 'sm:max-w-md'
        } max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-accent p-4 sm:p-5 text-t-text shadow-2xl space-y-3 sm:space-y-4`}
      >
        {notice.actionLabel && (
          <span className="pointer-events-none absolute top-3 right-4 text-[10.5px] font-mono-num text-t-text-faint">
            {notice.actionLabel}
          </span>
        )}
        <div className="text-center space-y-1">
          <div className="px-12 text-[11px] font-mono-num uppercase tracking-wider text-t-text-sub">
            {notice.actorName}
          </div>
          <h2 className="font-display text-lg font-bold text-t-highlight">{displayTitle}</h2>
        </div>

        {notice.card && hasDogmaList && notice.featuredIcon && notice.dogmaParticipants ? (
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-center gap-2.5 sm:gap-4">
            <div className="w-full sm:flex-1 sm:min-w-0 flex justify-center">
              <CardTile card={notice.card} />
            </div>

            <DogmaParticipantsList
              participants={notice.dogmaParticipants}
              featuredIcon={notice.featuredIcon}
            />
          </div>
        ) : (
          notice.card && (
            <div className="flex justify-center">
              <CardTile card={notice.card} />
            </div>
          )
        )}

        {notice.drawnAges && notice.drawnAges.length > 0 && (
          <div className="flex flex-wrap justify-center gap-2 py-2">
            {notice.drawnAges.map((age, idx) => (
              <div
                key={`${age}_${idx}`}
                className="w-20 h-28 rounded-xl border-2 border-t-accent/70 bg-t-table flex flex-col items-center justify-center gap-1 shadow-lg"
              >
                <span className="font-mono-num text-2xl font-bold text-t-highlight">{age}</span>
                <span className="text-[10px] text-t-text-sub">{AGE_NAMES[age]}</span>
              </div>
            ))}
          </div>
        )}

        {notice.achievedAge !== undefined && (
          <div className="flex justify-center py-2">
            <div className="rounded-xl border-2 border-t-accent bg-t-accent-surface px-5 py-3 flex items-center gap-2.5 text-t-highlight">
              <Award className="w-5 h-5" />
              <span className="font-mono-num text-base font-bold">
                Age {notice.achievedAge} · {AGE_NAMES[notice.achievedAge]}
              </span>
            </div>
          </div>
        )}

        {notice.details.length > 0 && (
          <div className="rounded-lg border border-t-border/15 bg-t-table p-3 space-y-1 text-xs text-t-text-muted max-h-28 sm:max-h-36 overflow-y-auto">
            {notice.details.map((line, i) => (
              <p key={i} className="leading-snug">
                <FormattedIconText text={line} />
              </p>
            ))}
          </div>
        )}

        <div className="flex justify-center pt-0.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDismiss();
            }}
            className="text-center text-[11px] text-t-text-faint hover:text-t-text underline-offset-2 hover:underline px-3 py-1 rounded cursor-pointer"
          >
            Click anywhere to continue
          </button>
        </div>
      </div>
    </div>
  );
};

export const SelfExecuteModal: React.FC<{
  event: SelfExecuteEvent | null;
  isRecap?: boolean;
  onDismiss: () => void;
}> = ({ event, isRecap = false, onDismiss }) => {
  useEscapeKey(Boolean(event), onDismiss, 60);
  if (!event) return null;

  const displayTitle = isRecap
    ? `Self-Execute Recap: ${event.card.name}`
    : `${event.card.name} Self-Executes`;

  return (
    <div
      className="fixed inset-0 z-[52] flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4 cursor-pointer"
      role="dialog"
      aria-modal="true"
      aria-label={displayTitle}
      onClick={onDismiss}
    >
      <div className="relative w-full sm:max-w-md max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-accent p-4 sm:p-5 text-t-text shadow-2xl space-y-3">
        {event.actionLabel && (
          <span className="pointer-events-none absolute top-3 right-4 text-[10.5px] font-mono-num text-t-text-faint">
            {event.actionLabel}
          </span>
        )}
        <div className="text-center space-y-1">
          <div className="px-12 text-[11px] font-mono-num uppercase tracking-wider text-t-text-sub">
            {event.actorName}
            {event.isSharing ? ' (Share)' : ''} · Triggered by {event.sourceCardName}
          </div>
          <h2 className="font-display text-lg font-bold text-t-highlight">{displayTitle}</h2>
          <div className="pt-0.5 flex flex-wrap justify-center gap-1.5">
            <span
              className={`inline-flex items-center rounded-md border px-2.5 py-0.5 text-[11px] font-semibold tracking-wide ${
                event.hasNonDemandAbilities
                  ? 'border-t-border/25 bg-t-table text-t-text-muted'
                  : 'border-t-border/20 bg-t-table text-t-text-faint'
              }`}
            >
              {event.hasNonDemandAbilities
                ? 'Non-demand effects only · No sharing'
                : 'No non-demand abilities'}
            </span>
            {event.chainTriggered && (
              <span className="inline-flex items-center rounded-md border border-t-accent bg-t-accent-surface px-2.5 py-0.5 text-[11px] font-semibold tracking-wide text-t-highlight">
                Chain Rule · Depth {event.depth}
              </span>
            )}
          </div>
          {event.triggerSummary && (
            <p className="pt-1 text-[11px] text-t-text-sub leading-snug">
              <FormattedIconText text={`Via ${event.sourceCardName}: ${event.triggerSummary}`} />
            </p>
          )}
        </div>

        <div className="flex justify-center">
          <CardTile card={event.card} />
        </div>

        {event.details.length > 0 && (
          <div className="rounded-lg border border-t-border/15 bg-t-table p-3 space-y-1 text-xs text-t-text-muted max-h-28 sm:max-h-36 overflow-y-auto">
            {event.details.map((line, i) => (
              <p key={i} className="leading-snug">
                <FormattedIconText text={line} />
              </p>
            ))}
          </div>
        )}

        <div className="flex justify-center pt-0.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDismiss();
            }}
            className="text-center text-[11px] text-t-text-faint hover:text-t-text underline-offset-2 hover:underline px-3 py-1 rounded cursor-pointer"
          >
            Click anywhere to continue
          </button>
        </div>
      </div>
    </div>
  );
};

export const CardActionNoticeModal: React.FC<{
  notice: DogmaFailureNoticeSummary | null;
  onDismiss: () => void;
}> = ({ notice, onDismiss }) => {
  useEscapeKey(Boolean(notice), onDismiss, 60);
  const sourceCard = useMemo(() => {
    if (!notice?.cardDefId) return null;
    const def = BASE_CARD_DATABASE.find((c) => c.id === notice.cardDefId);
    return def ? instantiateCard(def, `notice_src_${def.id}`) : null;
  }, [notice?.cardDefId]);

  if (!notice) return null;

  const displayTitle = notice.isRecap
    ? `Dogma Recap - ${notice.cardName}`
    : `Dogma - ${notice.cardName}`;

  return (
    <div
      className="fixed inset-0 z-[54] flex items-end sm:items-center justify-center bg-black/65 p-0 sm:p-4 cursor-pointer"
      role="dialog"
      aria-modal="true"
      aria-label={`${notice.cardName} action ${notice.isRecap ? 'recap' : 'notice'}`}
      onClick={onDismiss}
    >
      <div className="relative w-full sm:max-w-md max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-accent p-4 sm:p-5 text-t-text shadow-2xl space-y-3 sm:space-y-4">
        {notice.actionLabel && (
          <span className="pointer-events-none absolute top-3 right-4 text-[10.5px] font-mono-num text-t-text-faint">
            {notice.actionLabel}
          </span>
        )}
        <div className="text-center space-y-1">
          <div className="px-12 text-[11px] font-mono-num uppercase tracking-wider text-t-text-sub">
            {notice.activatingPlayerName} · {notice.isRecap ? 'Card Action Recap' : 'Card Action Notice'}
          </div>
          <h2 className="font-display text-lg font-bold text-t-highlight">{displayTitle}</h2>
        </div>

        {sourceCard && (
          <div className="flex justify-center">
            <CardTile card={sourceCard} />
          </div>
        )}

        {notice.details.length > 0 && (
          <div className="rounded-lg border border-t-border/15 bg-t-table p-3 space-y-1 text-xs text-t-text-muted max-h-32 sm:max-h-40 overflow-y-auto">
            {notice.details.map((detail) => (
              <p key={detail.id} className="leading-snug">
                <FormattedIconText text={detail.line} />
              </p>
            ))}
          </div>
        )}

        <div className="flex justify-center pt-0.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDismiss();
            }}
            className="text-center text-[11px] text-t-text-faint hover:text-t-text underline-offset-2 hover:underline px-3 py-1 rounded cursor-pointer"
          >
            Click anywhere to continue
          </button>
        </div>
      </div>
    </div>
  );
};

export interface AchievementsWonTarget {
  playerName: string;
  achievementTarget: number;
  achievements: ReadonlyArray<ClaimedAchievement | PublicPlayerView['achievementBacks'][number]>;
}

export const AchievementsWonModal: React.FC<{
  target: AchievementsWonTarget | null;
  onClose: () => void;
}> = ({ target, onClose }) => {
  useEscapeKey(Boolean(target), onClose, 50);
  if (!target) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`${target.playerName} Achievements`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-md max-h-[85vh] flex flex-col rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-border/25 p-5 text-t-text shadow-2xl space-y-4">
        <div className="flex items-center justify-between gap-4 pb-3 border-b border-t-border/15">
          <div>
            <h2 className="font-display text-lg font-bold flex items-center gap-2">
              <Award className="w-5 h-5 text-t-highlight" />
              <span>{target.playerName}&apos;s Achievements</span>
            </h2>
            <p className="text-xs font-mono-num text-t-text-sub mt-0.5">
              {target.achievements.length} / {target.achievementTarget} required
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Achievements"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-t-text/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto space-y-2">
          {target.achievements.length === 0 ? (
            <p className="text-xs text-t-text-faint py-6 text-center">
              No achievements claimed yet.
            </p>
          ) : (
            target.achievements.map((ach) => {
              const viaCardName =
                ach.kind === 'special' && ach.viaCardName
                  ? formatSpecialAwardCardName(ach.viaCardName, ach.specialId)
                  : null;
              return (
                <div
                  key={ach.id}
                  className="rounded-lg border border-t-border/20 bg-t-table px-3.5 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-t-text">
                      {ach.kind === 'special'
                        ? SPECIAL_ACHIEVEMENTS[ach.specialId!].name
                        : ach.kind === 'chain'
                        ? `Chain Achievement · Age ${ach.age}`
                        : `Standard Achievement · Age ${ach.age} (${AGE_NAMES[ach.age!]})`}
                    </div>
                    {ach.kind === 'special' && (
                      <>
                        <div
                          className={`mt-0.5 ${
                            viaCardName
                              ? 'text-[10.5px] text-t-text-faint/80'
                              : 'text-[11px] text-t-text-sub'
                          }`}
                        >
                          <FormattedIconText text={SPECIAL_ACHIEVEMENTS[ach.specialId!].description} />
                        </div>
                        {viaCardName && (
                          <div className="mt-1 text-[11px] font-medium text-t-text-soft">
                            Awarded by Dogma effect - {viaCardName}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                  <span className="font-mono-num text-[11px] uppercase px-2 py-0.5 rounded bg-t-panel border border-t-border/20 text-t-highlight shrink-0">
                    {ach.kind === 'special' ? 'Special' : ach.kind === 'chain' ? 'Chain' : `[${ach.age}]`}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};

export const JunkPileModal: React.FC<{
  open: boolean;
  view: PlayerView;
  onClose: () => void;
}> = ({ open, view, onClose }) => {
  useEscapeKey(open, onClose, 50);
  if (!open) return null;

  const ageCounts = groupCountByAge(view.junkBacks);
  const junkedSpecials = (Object.keys(SPECIAL_ACHIEVEMENTS) as SpecialAchievementId[]).filter(
    (id) => view.specialAchievementStatus[id].status === 'junked'
  );
  const junkedStandard = [...view.junkedStandardAges].sort((a, b) => a - b);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Junk Pile"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-lg max-h-[85vh] overflow-y-auto rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-border/25 p-5 text-t-text shadow-2xl space-y-4">
        <div className="flex items-center justify-between gap-4 pb-3 border-b border-t-border/15">
          <div>
            <h2 className="font-display text-lg font-bold flex items-center gap-2">
              <Trash2 className="w-5 h-5 text-t-highlight" />
              <span>Junk Pile</span>
            </h2>
            <p className="text-xs font-mono-num text-t-text-sub mt-0.5">
              {view.junkCount} junked card(s) · {junkedStandard.length + junkedSpecials.length} junked achievement(s)
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Junk Pile"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-t-text/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-2">
          <h3 className="text-xs font-semibold text-t-text-sub">Junked Cards by Age</h3>
          {ageCounts.length === 0 ? (
            <p className="text-xs text-t-text-faint">No cards in the Junk pile.</p>
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
              {ageCounts.map(({ age, count }) => (
                <div
                  key={age}
                  className="rounded-lg border border-t-border/20 bg-t-table px-3 py-2 flex items-center justify-between"
                >
                  <div>
                    <div className="font-mono-num text-xs font-bold text-t-highlight">Age {age}</div>
                    <div className="text-[10px] text-t-text-faint truncate max-w-[72px]">
                      {AGE_NAMES[age]}
                    </div>
                  </div>
                  <span className="font-mono-num text-base font-bold text-t-text">{count}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="pt-3 border-t border-t-border/15 space-y-2">
          <h3 className="text-xs font-semibold text-t-text-sub">Junked Achievements</h3>
          {junkedStandard.length === 0 && junkedSpecials.length === 0 ? (
            <p className="text-xs text-t-text-faint">No achievements have been junked.</p>
          ) : (
            <div className="space-y-1.5">
              {junkedStandard.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {junkedStandard.map((age) => (
                    <span
                      key={age}
                      className="rounded border border-t-border/25 bg-t-table px-2.5 py-1 font-mono-num text-xs text-t-text-soft"
                    >
                      Standard [{age}] · {AGE_NAMES[age]}
                    </span>
                  ))}
                </div>
              )}
              {junkedSpecials.map((sp) => (
                <div
                  key={sp}
                  className="rounded-lg border border-t-border/20 bg-t-table px-3 py-2 flex items-center justify-between text-xs"
                >
                  <span className="font-semibold text-t-highlight inline-flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" />
                    {SPECIAL_ACHIEVEMENTS[sp].name}
                  </span>
                  <span className="text-[11px] font-mono-num text-t-text-faint">Junked</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export const SpecialAchievementsModal: React.FC<{
  open: boolean;
  view: PlayerView;
  onClose: () => void;
}> = ({ open, view, onClose }) => {
  useEscapeKey(open, onClose, 50);
  if (!open) return null;

  const sortedSpecials = getSortedSpecialAchievements(
    view.availableSpecialAchievements,
    view.players,
    view.specialAchievementStatus
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Special Achievements"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-lg max-h-[85vh] flex flex-col rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-border/25 p-4 text-t-text shadow-2xl space-y-3">
        <div className="flex items-center justify-between gap-3 pb-2 border-b border-t-border/15">
          <div>
            <h2 className="font-display text-base sm:text-lg font-bold">Special Achievements</h2>
            <p className="text-[11px] font-mono-num text-t-text-sub">
              {view.availableSpecialAchievements.length} / 5 available
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Special Achievements"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg hover:bg-t-text/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5">
          {sortedSpecials.map(({ def: sa, available, ownerName, viaCardName }) => (
            <div
              key={sa.id}
              className={`rounded-md border px-2.5 py-2 text-xs ${
                available
                  ? 'border-t-border/25 bg-t-table'
                  : 'border-t-border/10 bg-t-table/45 opacity-55'
              }`}
            >
              <div className="flex items-center justify-between gap-2 font-semibold">
                <span className={available ? 'text-t-highlight' : 'text-t-text-faint'}>{sa.name}</span>
                <span className="font-mono-num text-[11px] text-t-text-sub">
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
                className={`mt-0.5 leading-snug ${
                  viaCardName ? 'text-[10.5px] text-t-text-faint/80' : 'text-[11px] text-t-text-muted'
                }`}
              >
                <FormattedIconText text={sa.description} />
              </p>
              <p className="mt-0.5 text-[10.5px] font-mono-num text-t-text-faint">
                {viaCardName
                  ? `Awarded by Dogma effect - ${viaCardName}`
                  : `Card: ${sa.altCardName} [${sa.altCardAge}]`}
              </p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export interface AchievementPopupNotice {
  id: string;
  playerName: string;
  kind: 'standard' | 'special' | 'chain';
  title: string;
  subtitle?: string;
  viaCardName?: string;
  actionLabel?: string;
  isRecap?: boolean;
}

export const AchievementPopupModal: React.FC<{
  notice: AchievementPopupNotice | null;
  onDismiss: () => void;
}> = ({ notice, onDismiss }) => {
  useEscapeKey(Boolean(notice), onDismiss, 60);
  if (!notice) return null;

  const displayTitle = notice.isRecap ? `Recap: ${notice.title}` : notice.title;
  const awardedByDogma = notice.kind === 'special' && Boolean(notice.viaCardName);

  return (
    <div
      className="fixed inset-0 z-[65] flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4 cursor-pointer"
      role="dialog"
      aria-modal="true"
      aria-label={displayTitle}
      onClick={onDismiss}
    >
      <div className="relative w-full sm:max-w-sm rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-accent p-5 text-t-text shadow-2xl space-y-3 text-center">
        {notice.actionLabel && (
          <span className="pointer-events-none absolute top-3 right-4 text-[10.5px] font-mono-num text-t-text-faint">
            {notice.actionLabel}
          </span>
        )}
        <div className="w-11 h-11 mx-auto rounded-full bg-t-accent-surface border border-t-accent flex items-center justify-center text-t-highlight">
          {notice.kind === 'special' ? <Sparkles className="w-5 h-5" /> : <Award className="w-5 h-5" />}
        </div>
        <div className="px-10 text-[11px] font-mono-num uppercase tracking-wider text-t-text-sub">
          {notice.playerName}
        </div>
        {awardedByDogma ? (
          <>
            <div className="rounded-lg border border-t-border/20 bg-t-table/70 px-3.5 py-2.5 space-y-1">
              <h2 className="font-display text-lg font-bold text-t-highlight">{displayTitle}</h2>
              {notice.subtitle && (
                <p className="text-[11px] text-t-text-faint leading-snug">
                  <FormattedIconText text={notice.subtitle} />
                </p>
              )}
            </div>
            <p className="text-xs font-semibold text-t-text-soft">
              Awarded by Dogma effect - {notice.viaCardName}
            </p>
          </>
        ) : (
          <>
            <h2 className="font-display text-lg font-bold text-t-highlight">{displayTitle}</h2>
            {notice.subtitle && (
              <p className="text-xs text-t-text-muted">
                <FormattedIconText text={notice.subtitle} />
              </p>
            )}
          </>
        )}
        <div className="flex justify-center pt-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDismiss();
            }}
            className="text-center text-[11px] text-t-text-faint hover:text-t-text underline-offset-2 hover:underline px-3 py-1 rounded cursor-pointer"
          >
            Click anywhere to continue
          </button>
        </div>
      </div>
    </div>
  );
};

export const AllAISetupModal: React.FC<{
  open: boolean;
  autoMode: boolean;
  onChangeAutoMode: (next: boolean) => void;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onConfirmStart: () => void;
  onCancel: () => void;
}> = ({
  open,
  autoMode,
  onChangeAutoMode,
  settings,
  onUpdateSettings,
  onConfirmStart,
  onCancel,
}) => {
  useBackHandler(open, onCancel, 50);
  useEscapeKey(open, onCancel, 50);
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="AI Match Options"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="w-full sm:max-w-md rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-accent text-t-text shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-t-border/15">
          <h2 className="font-display text-lg font-bold text-t-highlight">AI Match Options</h2>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close AI Match Options"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-t-text/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-3">
          {/* Auto Mode */}
          <div className="rounded-lg border border-t-border/18 bg-t-table px-3.5 py-2.5 space-y-2">
            <div>
              <div className="text-sm font-semibold text-t-text">Auto Mode</div>
              <div className="text-[11px] text-t-text-faint mt-0.5 leading-snug">
                {autoMode
                  ? 'All popups advance automatically. Use the bottom Pause button anytime.'
                  : 'Click through popups manually and press End Turn when Auto End Turn is off.'}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => onChangeAutoMode(true)}
                className={`min-h-[36px] rounded-md text-xs font-bold border transition-colors cursor-pointer ${
                  autoMode
                    ? 'bg-t-accent text-t-on-accent border-t-accent'
                    : 'bg-t-panel text-t-text-muted border-t-border/20 hover:text-t-text'
                }`}
              >
                YES
              </button>
              <button
                type="button"
                onClick={() => onChangeAutoMode(false)}
                className={`min-h-[36px] rounded-md text-xs font-bold border transition-colors cursor-pointer ${
                  !autoMode
                    ? 'bg-t-accent text-t-on-accent border-t-accent'
                    : 'bg-t-panel text-t-text-muted border-t-border/20 hover:text-t-text'
                }`}
              >
                NO
              </button>
            </div>
          </div>

          {/* Automatically End Turn (synced with Settings) */}
          <button
            type="button"
            role="switch"
            aria-checked={settings.autoEndTurn}
            onClick={() => onUpdateSettings({ autoEndTurn: !settings.autoEndTurn })}
            className="w-full flex items-center justify-between gap-4 rounded-lg border border-t-border/18 bg-t-table px-3.5 py-2.5 text-left hover:border-t-highlight/60 cursor-pointer transition-colors"
          >
            <span className="text-sm font-semibold text-t-text">
              Automatically End Turn in AI games
            </span>
            <span
              className={`shrink-0 inline-flex items-center w-11 h-6 rounded-full p-0.5 transition-colors ${
                settings.autoEndTurn ? 'bg-t-accent' : 'bg-t-elevated'
              }`}
            >
              <span
                className={`w-5 h-5 rounded-full bg-t-text shadow transition-transform ${
                  settings.autoEndTurn ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </span>
          </button>

          {/* Achievement Popups (synced with Settings) */}
          <button
            type="button"
            role="switch"
            aria-checked={settings.achievementPopups}
            onClick={() => onUpdateSettings({ achievementPopups: !settings.achievementPopups })}
            className="w-full flex items-center justify-between gap-4 rounded-lg border border-t-border/18 bg-t-table px-3.5 py-2.5 text-left hover:border-t-highlight/60 cursor-pointer transition-colors"
          >
            <span className="text-sm font-semibold text-t-text">Achievement Popups</span>
            <span
              className={`shrink-0 inline-flex items-center w-11 h-6 rounded-full p-0.5 transition-colors ${
                settings.achievementPopups ? 'bg-t-accent' : 'bg-t-elevated'
              }`}
            >
              <span
                className={`w-5 h-5 rounded-full bg-t-text shadow transition-transform ${
                  settings.achievementPopups ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </span>
          </button>
        </div>

        <div className="px-5 py-4 border-t border-t-border/15 bg-t-table/70 flex items-center gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="flex-1 min-h-[44px] rounded-lg border border-t-border/25 text-sm font-medium text-t-text-muted hover:bg-t-text/10 cursor-pointer"
          >
            Back
          </button>
          <button
            type="button"
            onClick={onConfirmStart}
            className="flex-1 min-h-[44px] rounded-lg bg-t-accent text-t-on-accent text-sm font-bold hover:bg-t-accent-hover cursor-pointer"
          >
            Begin AI Match
          </button>
        </div>
      </div>
    </div>
  );
};
