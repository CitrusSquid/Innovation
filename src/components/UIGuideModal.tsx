import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Monitor,
  Settings,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { ALL_COLORS, ALL_FUNCTIONAL_ICONS } from '../engine/constants';
import { computeIsHorizontalView, type LayoutMode } from '../engine/settings';
import { getVisibleIconCounts } from '../engine/splay';
import type {
  CardColor,
  CardInstance,
  ColorStack,
  FunctionalIcon,
  PlayerBoard,
} from '../engine/types';
import { BASE_CARD_DATABASE, instantiateCard } from '../data/cards/catalog';
import { CardTile, ColorStackView } from './CardView';
import { IconGlyph } from './IconGlyph';
import { useIconNaming } from '../contexts/IconNamingContext';

interface UIGuideModalProps {
  layoutMode?: LayoutMode;
  onClose: () => void;
}

interface UIGuideLegendItem {
  id: number;
  title: string;
  summary: string;
}

const DESKTOP_LEGEND: UIGuideLegendItem[] = [
  {
    id: 1,
    title: 'Settings and Debug Unlock',
    summary:
      'Opens gameplay, display, saves, and offline export options. Hold down the Settings button for 5 seconds (here or on the Title Screen) to unlock or hide Debug Tools.',
  },
  {
    id: 2,
    title: 'Icon Tally and Comparison',
    summary:
      'Gold numbers highlight the sole leader for each icon (amber when tied). Hovering over a card with Dogma selected (or holding a finger over an icon on touch) highlights icons where colouring shows comparison to the player: Blue - Higher, Yellow - Tied, Red - Lower.',
  },
  {
    id: 3,
    title: 'Score, Achievements, and Hand',
    summary:
      'Click Score, Ach, or H on a player panel to view score pile age counts, claimed achievements, and hidden hand age counts.',
  },
  {
    id: 4,
    title: 'Board Stacks',
    summary:
      'Displays top cards, splay arrows, exposed covered icons, and stack size. Click any stack to inspect all cards in the stack.',
  },
  {
    id: 5,
    title: 'Hand and Controls',
    summary:
      'Displays cards in your hand. Use Compact/Expand, Sort (Newest vs Age, Colour, and Name), and the scroll arrows. Click a card to inspect it, or click a card while Meld is active to play it.',
  },
  {
    id: 6,
    title: 'Action Bar',
    summary:
      'Displays remaining actions and turn actions: Draw, Meld, Dogma, Achieve, and End Turn (or Pause/Play in Auto AI matches).',
  },
  {
    id: 7,
    title: 'Decks, Junk, and Achievements',
    summary:
      'Displays remaining cards in Ages 1–11 (gold highlight marks the next Draw age), the Junk pile button, available Standard Achievements (1–10), and Special Achievements (0–5).',
  },
  {
    id: 8,
    title: 'Chronicle Log, Undo, and Order Toggle',
    summary:
      'Scrollable match history grouped by turn. When Undo is enabled in Match Setup, Undo/Redo buttons appear beside the Chronicle header controls. Click the up/down arrow to switch between Newest on top and Newest on bottom.',
  },
];

const MOBILE_LEGEND: UIGuideLegendItem[] = [
  ...DESKTOP_LEGEND.slice(0, 6),
  {
    id: 7,
    title: 'Decks and Achievements View',
    summary:
      'Tap Decks in the 6th board slot (or swipe left from Your Board) to view Age 1–11 deck counts, Junk, Standard Achievements, and Special Achievements.',
  },
  {
    id: 8,
    title: 'Chronicle Log, Undo, and Order Toggle',
    summary:
      'Tap Log in the 6th board slot (or swipe right across to the end) to read match history. When Undo is enabled, Undo/Redo buttons appear in the top bar and Chronicle header.',
  },
  {
    id: 9,
    title: 'Mobile View Switcher',
    summary:
      'Cycles between Compact (3-pane swipeable compact boards, decks, and log), Vertical (3-pane swipeable full boards, decks, and log), and Swipe (swipeable Decks, Your Board, each Opponent/Ally, and Log).',
  },
];

const STANDARD_DECK_COUNTS: Array<[number, number]> = [
  [1, 6],
  [2, 5],
  [3, 9],
  [4, 9],
  [5, 9],
  [6, 9],
  [7, 9],
  [8, 9],
  [9, 9],
  [10, 9],
  [11, 10],
];

const noopInspect = (_stack: ColorStack) => {};

function buildSampleCard(cardId: string, suffix: string): CardInstance {
  const def = BASE_CARD_DATABASE.find((entry) => entry.id === cardId);
  if (!def) {
    throw new Error(`Missing card definition ${cardId} for UI Guide`);
  }
  return instantiateCard(def, suffix);
}

interface CalloutBadgeProps {
  id: number;
  selectedId: number | null;
  onSelect: (id: number) => void;
  className?: string;
}

const CalloutBadge: React.FC<CalloutBadgeProps> = ({
  id,
  selectedId,
  onSelect,
  className = '',
}) => {
  const isActive = selectedId === id;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onSelect(id);
      }}
      onMouseEnter={() => onSelect(id)}
      aria-label={`Guide marker ${id}`}
      className={`pointer-events-auto z-30 w-6 h-6 rounded-full font-mono-num text-[11px] font-bold flex items-center justify-center transition-all cursor-pointer shadow-[0_2px_8px_rgba(0,0,0,0.85)] border ${
        isActive
          ? 'bg-t-highlight text-t-on-accent border-t-text scale-110 ring-2 ring-t-highlight/60'
          : 'bg-t-deep/95 text-t-highlight border-t-highlight hover:bg-t-highlight hover:text-t-on-accent'
      } ${className}`}
    >
      {id}
    </button>
  );
};

interface GuideIconStripProps {
  counts: Record<FunctionalIcon, number>;
  leaderCounts: Record<FunctionalIcon, { max: number; tied: boolean }>;
  comparisonIcon: FunctionalIcon;
  comparisonOutcome: 'higher' | 'tied' | 'lower';
  size: number;
  compact?: boolean;
}

const GuideIconStrip: React.FC<GuideIconStripProps> = ({
  counts,
  leaderCounts,
  comparisonIcon,
  comparisonOutcome,
  size,
  compact = false,
}) => (
  <div className={`flex items-center ${compact ? 'gap-1.5' : 'gap-2'} min-w-0`}>
    {ALL_FUNCTIONAL_ICONS.map((icon) => {
      const value = counts[icon];
      const leader = leaderCounts[icon];
      const isSoleLeader = leader.max > 0 && value === leader.max && !leader.tied;
      const isTiedLeader = leader.max > 0 && value === leader.max && leader.tied;
      const isCompared = icon === comparisonIcon;

      let pillClass = '';
      if (isCompared) {
        if (comparisonOutcome === 'higher') {
          pillClass = 'border border-sky-400 bg-sky-500/25 text-sky-200';
        } else if (comparisonOutcome === 'tied') {
          pillClass = 'border border-[#F6C945] bg-[#F6C945]/25 text-[#F6C945]';
        } else {
          pillClass = 'border border-rose-400 bg-rose-500/25 text-rose-200';
        }
      }

      const numClass = isCompared
        ? ''
        : isSoleLeader
        ? 'text-t-highlight font-bold'
        : isTiedLeader
        ? 'text-t-accent font-semibold'
        : value > 0
        ? 'text-t-text-soft/90'
        : 'text-t-text-faint';

      return (
        <span
          key={icon}
          className={`inline-flex items-center ${compact ? 'gap-0.5 text-[10.5px]' : 'gap-1 text-[11px]'} font-mono-num rounded ${
            isCompared ? 'px-1 py-0.5' : ''
          } ${pillClass}`}
        >
          <IconGlyph slot={icon} size={size} />
          <span className={numClass}>{value}</span>
        </span>
      );
    })}
  </div>
);

interface ScaledPreviewFrameProps {
  designWidth: number;
  fitHeight?: boolean;
  children: React.ReactNode;
}

const ScaledPreviewFrame: React.FC<ScaledPreviewFrameProps> = ({
  designWidth,
  fitHeight = false,
  children,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [hostWidth, setHostWidth] = useState<number>(designWidth);
  const [hostHeight, setHostHeight] = useState<number>(0);
  const [contentHeight, setContentHeight] = useState<number>(0);

  useEffect(() => {
    const hostEl = hostRef.current;
    const contentEl = contentRef.current;
    const scrollParent = hostEl?.parentElement ?? null;
    if (!hostEl || !contentEl) return;

    const updateSizes = () => {
      const nextHostW = hostEl.clientWidth;
      const nextContentH = contentEl.scrollHeight;
      if (nextHostW > 0) setHostWidth(nextHostW);
      if (nextContentH > 0) setContentHeight(nextContentH);
      if (scrollParent) {
        const style = getComputedStyle(scrollParent);
        const padY =
          (parseFloat(style.paddingTop) || 0) +
          (parseFloat(style.paddingBottom) || 0);
        const availH = scrollParent.clientHeight - padY;
        if (availH > 0) setHostHeight(availH);
      }
    };

    updateSizes();
    const ro = new ResizeObserver(updateSizes);
    ro.observe(hostEl);
    ro.observe(contentEl);
    if (scrollParent) ro.observe(scrollParent);
    return () => ro.disconnect();
  }, [designWidth]);

  const widthScale = hostWidth / designWidth;
  const heightScale =
    fitHeight && hostHeight >= 360 && contentHeight > 0
      ? hostHeight / contentHeight
      : 1;
  const scale = Math.min(1, Math.max(0.25, Math.min(widthScale, heightScale)));
  const scaledWidth = Math.round(designWidth * scale);
  const scaledHeight =
    contentHeight > 0 ? Math.ceil(contentHeight * scale) : undefined;

  return (
    <div ref={hostRef} className="w-full flex justify-center">
      <div
        className="relative shrink-0"
        style={{
          width: `${scaledWidth}px`,
          height: scaledHeight ? `${scaledHeight}px` : 'auto',
        }}
      >
        <div
          ref={contentRef}
          style={{
            width: `${designWidth}px`,
            transform: `scale(${scale})`,
            transformOrigin: 'top left',
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
};

export const UIGuideModal: React.FC<UIGuideModalProps> = ({ layoutMode = 'auto', onClose }) => {
  const { formatText } = useIconNaming();
  const [mode, setMode] = useState<'desktop' | 'mobile'>(() => {
    if (typeof window === 'undefined') return 'desktop';
    return computeIsHorizontalView(layoutMode, window.innerWidth, window.innerHeight)
      ? 'desktop'
      : 'mobile';
  });
  const [selectedId, setSelectedId] = useState<number | null>(1);

  const legend = mode === 'desktop' ? DESKTOP_LEGEND : MOBILE_LEGEND;

  const sampleGame = useMemo(() => {
    const aiBoard: PlayerBoard = {
      red: { color: 'red', cards: [buildSampleCard('B001', 'ai-r1')], splay: 'none' },
      yellow: {
        color: 'yellow',
        cards: [buildSampleCard('B004', 'ai-y1'), buildSampleCard('B019', 'ai-y2')],
        splay: 'right',
      },
      green: { color: 'green', cards: [buildSampleCard('B008', 'ai-g1')], splay: 'none' },
      blue: { color: 'blue', cards: [buildSampleCard('B012', 'ai-b1')], splay: 'none' },
      purple: { color: 'purple', cards: [], splay: 'none' },
    };

    const playerBoard: PlayerBoard = {
      red: { color: 'red', cards: [], splay: 'none' },
      yellow: { color: 'yellow', cards: [buildSampleCard('B006', 'p1-y1')], splay: 'none' },
      green: {
        color: 'green',
        cards: [buildSampleCard('B009', 'p1-g1'), buildSampleCard('B021', 'p1-g2')],
        splay: 'left',
      },
      blue: { color: 'blue', cards: [buildSampleCard('B023', 'p1-b1')], splay: 'none' },
      purple: { color: 'purple', cards: [buildSampleCard('B015', 'p1-p1')], splay: 'none' },
    };

    const hand: CardInstance[] = [
      buildSampleCard('B022', 'hand-1'),
      buildSampleCard('B024', 'hand-2'),
      buildSampleCard('B025', 'hand-3'),
    ];

    const aiIcons = getVisibleIconCounts(aiBoard);
    const playerIcons = getVisibleIconCounts(playerBoard);

    const leaderCounts = {} as Record<
      FunctionalIcon,
      { max: number; tied: boolean }
    >;
    for (const icon of ALL_FUNCTIONAL_ICONS) {
      const a = aiIcons[icon];
      const p = playerIcons[icon];
      const max = Math.max(a, p);
      leaderCounts[icon] = { max, tied: max > 0 && a === p };
    }

    const comparisonIcon: FunctionalIcon = 'lightbulb';
    const aiCompOutcome: 'higher' | 'tied' | 'lower' =
      aiIcons[comparisonIcon] > playerIcons[comparisonIcon]
        ? 'higher'
        : aiIcons[comparisonIcon] < playerIcons[comparisonIcon]
        ? 'lower'
        : 'tied';

    return {
      aiBoard,
      playerBoard,
      hand,
      aiIcons,
      playerIcons,
      leaderCounts,
      comparisonIcon,
      aiCompOutcome,
    };
  }, []);

  const highlightRing = (id: number) =>
    selectedId === id ? 'ring-2 ring-t-highlight/90' : '';

  const renderDesktopPreview = () => (
    <ScaledPreviewFrame designWidth={1120} fitHeight={true}>
      <div className="w-[1120px] rounded-xl border border-t-border/25 bg-t-deep shadow-2xl overflow-hidden text-t-text">
        {/* Desktop Top HUD */}
        <div className="px-3 py-1.5 bg-t-table border-b border-t-border/15 flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <span className="font-display text-sm font-bold text-t-text">
              Turn 9 · Player 1
            </span>
            <span className="text-xs text-t-text-sub font-mono-num">
              2 act left · Goal 6
            </span>
          </div>
          <div className={`relative shrink-0 rounded ${highlightRing(1)}`}>
            <button
              type="button"
              onClick={() => setSelectedId(1)}
              className="w-8 h-8 rounded bg-t-panel border border-t-border/25 text-t-text-soft flex items-center justify-center cursor-pointer"
              aria-label="Settings preview"
            >
              <Settings size={15} />
            </button>
            <CalloutBadge
              id={1}
              selectedId={selectedId}
              onSelect={setSelectedId}
              className="absolute -bottom-2 -left-2"
            />
          </div>
        </div>

        {/* Desktop Main Tabletop + Sidebar */}
        <div className="flex items-stretch gap-2 p-2">
          {/* Left Column */}
          <div className="flex-1 min-w-0 flex flex-col gap-2">
            {/* Opponent Panel */}
            <section className="rounded-lg border border-t-border/20 bg-t-surface/90 px-2.5 py-1.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-[140px] shrink-0 flex items-center gap-1.5 min-w-0">
                    <h3 className="font-display text-sm font-bold text-t-text truncate">
                      AI Archivist
                    </h3>
                    <span className="text-[10.5px] font-mono-num text-t-text-sub shrink-0">
                      AI
                    </span>
                  </div>
                  <div
                    className={`relative flex items-center gap-1.5 rounded ${highlightRing(3)}`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedId(3)}
                      className="px-1.5 py-0.5 rounded border border-t-border/20 bg-t-table/80 font-mono-num text-[11px] text-t-text-soft cursor-pointer"
                    >
                      Score 6
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedId(3)}
                      className="px-1.5 py-0.5 rounded border border-t-border/20 bg-t-table/80 font-mono-num text-[11px] text-t-text-soft cursor-pointer"
                    >
                      Ach 2/6
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedId(3)}
                      className="px-1.5 py-0.5 rounded border border-t-border/20 bg-t-table/80 font-mono-num text-[11px] text-t-text-soft cursor-pointer"
                    >
                      H 3
                    </button>
                    <CalloutBadge
                      id={3}
                      selectedId={selectedId}
                      onSelect={setSelectedId}
                      className="absolute top-1/2 -translate-y-1/2 -right-7"
                    />
                  </div>
                </div>

                <div
                  className={`relative rounded px-1 py-0.5 ${highlightRing(2)}`}
                >
                  <GuideIconStrip
                    counts={sampleGame.aiIcons}
                    leaderCounts={sampleGame.leaderCounts}
                    comparisonIcon={sampleGame.comparisonIcon}
                    comparisonOutcome={sampleGame.aiCompOutcome}
                    size={19}
                  />
                  <CalloutBadge
                    id={2}
                    selectedId={selectedId}
                    onSelect={setSelectedId}
                    className="absolute top-1/2 -translate-y-1/2 -left-7"
                  />
                </div>
              </div>

              <div className="grid grid-cols-5 gap-1">
                {ALL_COLORS.map((color: CardColor) => (
                  <ColorStackView
                    key={`desk-ai-${color}`}
                    stack={sampleGame.aiBoard[color]}
                    cardSize="small"
                    highlightBorder={color === 'green'}
                    onInspectStack={noopInspect}
                  />
                ))}
              </div>
            </section>

            {/* Active Player Panel */}
            <section className="rounded-lg border border-t-accent/70 bg-t-panel-active/95 shadow-[inset_0_0_24px_color-mix(in_oklab,var(--t-highlight)_6%,transparent)] px-2.5 py-1.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-[140px] shrink-0">
                    <h3 className="font-display text-sm font-bold text-t-text truncate">
                      Player 1
                    </h3>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="px-1.5 py-0.5 rounded border border-t-border/20 bg-t-table/80 font-mono-num text-[11px] text-t-text-soft">
                      Score 8
                    </span>
                    <span className="px-1.5 py-0.5 rounded border border-t-border/20 bg-t-table/80 font-mono-num text-[11px] text-t-text-soft">
                      Ach 2/6
                    </span>
                  </div>
                </div>

                <GuideIconStrip
                  counts={sampleGame.playerIcons}
                  leaderCounts={sampleGame.leaderCounts}
                  comparisonIcon={sampleGame.comparisonIcon}
                  comparisonOutcome="tied"
                  size={19}
                />
              </div>

              <div className="relative grid grid-cols-5 gap-1">
                {ALL_COLORS.map((color: CardColor) => (
                  <div
                    key={`desk-p1-${color}`}
                    className={`relative rounded-lg ${
                      color === 'blue' ? highlightRing(4) : ''
                    }`}
                  >
                    <ColorStackView
                      stack={sampleGame.playerBoard[color]}
                      cardSize="small"
                      canDogma={sampleGame.playerBoard[color].cards.length > 0}
                      dogmaSelectMode={true}
                      highlightBorder={color === 'blue'}
                      onInspectStack={noopInspect}
                      onDogma={() => setSelectedId(4)}
                    />
                    {color === 'blue' && (
                      <CalloutBadge
                        id={4}
                        selectedId={selectedId}
                        onSelect={setSelectedId}
                        className="absolute -top-2.5 right-1"
                      />
                    )}
                  </div>
                ))}
              </div>
            </section>

            {/* Your Hand */}
            <section
              className={`relative rounded-lg border border-t-border/20 bg-t-surface/80 px-2.5 py-2 space-y-1.5 ${highlightRing(5)}`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-t-text-sub">
                    Your Hand
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <span className="px-2 py-0.5 rounded border border-t-border/20 bg-t-table/80 text-[11px] text-t-text-soft">
                    Compact
                  </span>
                  <span className="px-2 py-0.5 rounded border border-t-border/20 bg-t-table/80 text-[11px] text-t-text-soft">
                    Sort
                  </span>
                  <span className="w-6 h-6 rounded border border-t-border/20 bg-t-table/80 flex items-center justify-center text-t-text-faint">
                    <ChevronLeft size={13} />
                  </span>
                  <span className="w-6 h-6 rounded border border-t-border/20 bg-t-table/80 flex items-center justify-center text-t-text-faint">
                    <ChevronRight size={13} />
                  </span>
                </div>
              </div>
              <CalloutBadge
                id={5}
                selectedId={selectedId}
                onSelect={setSelectedId}
                className="absolute -top-2.5 left-28"
              />
              <div className="flex items-start gap-2 overflow-hidden h-[178px]">
                {sampleGame.hand.map((card) => (
                  <CardTile
                    key={card.instanceId}
                    card={card}
                    compact={true}
                    cardSize="small"
                    onClick={() => setSelectedId(5)}
                  />
                ))}
              </div>
            </section>
          </div>

          {/* Right Command Sidebar */}
          <aside className="w-[252px] shrink-0 flex flex-col gap-2">
            {/* Decks + Achievements */}
            <div className={`relative rounded-lg space-y-2 ${highlightRing(7)}`}>
              <section className="rounded-lg border border-t-border/20 bg-t-surface/90 p-2 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="font-display text-sm font-bold text-t-text">
                    Decks
                  </h4>
                  <span className="px-1.5 py-0.5 rounded border border-t-border/20 bg-t-table font-mono-num text-[11px] text-t-text-soft inline-flex items-center gap-1">
                    <Trash2 size={11} className="text-t-text-sub" />0
                  </span>
                </div>
                <div className="grid grid-cols-6 gap-1">
                  {STANDARD_DECK_COUNTS.map(([age, count]) => {
                    const isNextDraw = age === 2;
                    return (
                      <div
                        key={`desk-deck-${age}`}
                        className={`rounded border py-1 text-center leading-tight font-mono-num ${
                          isNextDraw
                            ? 'border-t-accent bg-t-accent-surface text-t-highlight'
                            : 'border-t-border/15 bg-t-table/80 text-t-text-soft'
                        }`}
                      >
                        <div className="text-[11px] font-bold">{age}</div>
                        <div className="text-[10px] opacity-80">{count}</div>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="rounded-lg border border-t-border/20 bg-t-surface/90 p-2 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="font-display text-sm font-bold text-t-text">
                    Achievements
                  </h4>
                  <span className="px-1.5 py-0.5 rounded border border-t-border/20 bg-t-table font-mono-num text-[10.5px] text-t-text-soft">
                    Special 4/5
                  </span>
                </div>
                <div className="grid grid-cols-5 gap-1">
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((age) => (
                    <div
                      key={`desk-ach-${age}`}
                      className={`rounded border py-1 text-center font-mono-num text-[11px] ${
                        age <= 2
                          ? 'border-t-border/10 bg-t-table/30 text-t-text-disabled line-through'
                          : 'border-t-border/15 bg-t-table/80 text-t-text-soft'
                      }`}
                    >
                      {age}
                    </div>
                  ))}
                </div>
              </section>

              <CalloutBadge
                id={7}
                selectedId={selectedId}
                onSelect={setSelectedId}
                className="absolute -top-2.5 left-16"
              />
            </div>

            {/* Chronicle */}
            <section
              className={`relative flex-1 min-h-0 rounded-lg border border-t-border/20 bg-t-surface/90 p-2 flex flex-col gap-1.5 ${highlightRing(8)}`}
            >
              <div className="flex items-center justify-between gap-2">
                <h4 className="font-display text-xs font-bold tracking-wider uppercase text-t-text">
                  Chronicle
                </h4>
                <button
                  type="button"
                  onClick={() => setSelectedId(8)}
                  className="w-6 h-6 rounded border border-t-border/20 bg-t-table text-t-text-sub flex items-center justify-center cursor-pointer"
                  aria-label="Chronicle order toggle preview"
                >
                  <ArrowUp size={12} />
                </button>
              </div>
              <CalloutBadge
                id={8}
                selectedId={selectedId}
                onSelect={setSelectedId}
                className="absolute -top-2 right-7"
              />
              <div className="space-y-1.5 overflow-hidden text-[11px]">
                <div className="rounded border border-t-border/15 bg-t-table/75 p-2 space-y-1">
                  <div className="font-semibold text-t-highlight">Turn 8</div>
                  <div className="text-t-text-soft font-medium">AI Archivist</div>
                  <div className="text-t-text-sub leading-snug">
                    [Action 1] Melded FERMENTING (Age 2 yellow).
                  </div>
                  <div className="text-t-text-sub leading-snug">
                    {formatText('[Action 2] Activated FERMENTING (leaf).')}
                  </div>
                </div>
                <div className="rounded border border-t-border/15 bg-t-table/75 p-2 space-y-1">
                  <div className="font-semibold text-t-text-sub">Turn 7</div>
                  <div className="text-t-text-soft font-medium">Player 1</div>
                  <div className="text-t-text-sub leading-snug">
                    [Action 1] Claimed Standard Achievement 2.
                  </div>
                </div>
              </div>
            </section>
          </aside>
        </div>

        {/* Desktop Action Bar */}
        <div
          className={`relative px-2.5 py-2 border-t border-t-border/15 bg-t-table/95 flex items-center gap-1.5 ${highlightRing(6)}`}
        >
          <CalloutBadge
            id={6}
            selectedId={selectedId}
            onSelect={setSelectedId}
            className="absolute -top-3 left-1/2 -translate-x-1/2"
          />
          <div className="px-2.5 py-1 rounded border border-t-border/20 bg-t-surface flex flex-col items-center leading-tight shrink-0">
            <span className="text-[9px] uppercase tracking-wider text-t-text-sub">
              Actions
            </span>
            <span className="text-xs font-mono-num font-bold text-t-highlight">
              2
            </span>
          </div>
          <button
            type="button"
            onClick={() => setSelectedId(6)}
            className="flex-1 h-9 rounded-md font-display font-bold text-sm bg-t-accent text-t-on-accent cursor-pointer"
          >
            Draw [2]
          </button>
          <button
            type="button"
            onClick={() => setSelectedId(6)}
            className="flex-1 h-9 rounded-md font-display font-bold text-sm bg-t-accent text-t-on-accent cursor-pointer"
          >
            Meld
          </button>
          <button
            type="button"
            onClick={() => setSelectedId(6)}
            className="flex-1 h-9 rounded-md font-display font-bold text-sm bg-t-highlight text-t-on-accent ring-2 ring-t-highlight/50 cursor-pointer"
          >
            Dogma
          </button>
          <button
            type="button"
            onClick={() => setSelectedId(6)}
            className="flex-1 h-9 rounded-md font-display font-bold text-sm bg-t-panel border border-t-border/15 text-t-text-disabled cursor-pointer"
          >
            Achieve
          </button>
          <button
            type="button"
            onClick={() => setSelectedId(6)}
            className="w-14 h-9 rounded-md bg-t-table border border-t-border/20 text-t-text-faint flex items-center justify-center cursor-pointer"
            aria-label="End turn preview"
          >
            <ArrowRight size={15} />
          </button>
        </div>
      </div>
    </ScaledPreviewFrame>
  );

  const renderMobilePreview = () => (
    <ScaledPreviewFrame designWidth={382} fitHeight={true}>
      <div className="w-[382px] rounded-[24px] border-[3px] border-t-elevated bg-t-deep shadow-2xl overflow-hidden text-t-text">
        {/* Mobile Top HUD */}
        <div className="px-2.5 py-1.5 border-b border-t-border/15 bg-t-table flex items-center justify-between gap-2">
          <span className="font-display text-sm font-bold text-t-text truncate">
            T9 - Player 1
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <div className={`relative rounded ${highlightRing(9)}`}>
              <button
                type="button"
                onClick={() => setSelectedId(9)}
                className="px-2.5 py-1 rounded border border-t-highlight/50 bg-t-accent-surface text-t-highlight text-xs font-medium inline-flex items-center cursor-pointer"
              >
                <span>Compact</span>
              </button>
              <CalloutBadge
                id={9}
                selectedId={selectedId}
                onSelect={setSelectedId}
                className="absolute -bottom-2 -left-2"
              />
            </div>

            <div className={`relative rounded ${highlightRing(1)}`}>
              <button
                type="button"
                onClick={() => setSelectedId(1)}
                className="w-8 h-8 rounded border border-t-border/25 bg-t-panel text-t-text-soft flex items-center justify-center cursor-pointer"
                aria-label="Mobile settings preview"
              >
                <Settings size={15} />
              </button>
              <CalloutBadge
                id={1}
                selectedId={selectedId}
                onSelect={setSelectedId}
                className="absolute -bottom-2 -right-1"
              />
            </div>
          </div>
        </div>

        {/* Mobile Scrollable Compact Content */}
        <div className="px-1.5 py-1.5 space-y-1.5">
          {/* Opponent Panel */}
          <section className="rounded-lg border border-t-border/20 bg-t-surface/90 px-1.5 py-1 space-y-1">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <h3 className="font-display text-sm font-bold text-t-text truncate">
                  AI Archivist
                </h3>
                <span className="text-[10.5px] font-mono-num text-t-text-sub shrink-0">
                  AI
                </span>
              </div>
              <div className={`relative rounded px-0.5 ${highlightRing(2)}`}>
                <GuideIconStrip
                  counts={sampleGame.aiIcons}
                  leaderCounts={sampleGame.leaderCounts}
                  comparisonIcon={sampleGame.comparisonIcon}
                  comparisonOutcome={sampleGame.aiCompOutcome}
                  size={16}
                  compact={true}
                />
                <CalloutBadge
                  id={2}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                  className="absolute top-1/2 -translate-y-1/2 -left-6"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1">
              {ALL_COLORS.map((color: CardColor) => (
                <ColorStackView
                  key={`mob-ai-${color}`}
                  stack={sampleGame.aiBoard[color]}
                  boardCompact={true}
                  cardSize="small"
                  highlightBorder={color === 'yellow'}
                  onInspectStack={noopInspect}
                />
              ))}

              {/* 6th Slot: Score / Ach / H */}
              <div
                className={`relative h-[56px] flex flex-col justify-between gap-1 min-w-0 rounded ${highlightRing(3)}`}
              >
                <div className="grid grid-cols-2 gap-1 min-w-0">
                  <button
                    type="button"
                    onClick={() => setSelectedId(3)}
                    className="h-[25px] rounded border border-t-border/20 bg-t-table/85 font-mono-num text-[10.5px] text-t-text-soft cursor-pointer"
                  >
                    Score 6
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedId(3)}
                    className="h-[25px] rounded border border-t-border/20 bg-t-table/85 font-mono-num text-[10.5px] text-t-text-soft cursor-pointer"
                  >
                    Ach 2/6
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedId(3)}
                  className="h-[25px] w-full rounded border border-t-border/20 bg-t-table/85 font-mono-num text-[10.5px] text-t-text-soft cursor-pointer"
                >
                  H 3
                </button>
                <CalloutBadge
                  id={3}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                  className="absolute top-1/2 -translate-y-1/2 -left-3"
                />
              </div>
            </div>
          </section>

          {/* Active Player Panel */}
          <section className="rounded-lg border border-t-accent/70 bg-t-panel-active/95 px-1.5 py-1 space-y-1">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <h3 className="font-display text-sm font-bold text-t-text truncate">
                Player 1
              </h3>
              <GuideIconStrip
                counts={sampleGame.playerIcons}
                leaderCounts={sampleGame.leaderCounts}
                comparisonIcon={sampleGame.comparisonIcon}
                comparisonOutcome="tied"
                size={16}
                compact={true}
              />
            </div>

            <div className="grid grid-cols-2 gap-1">
              {ALL_COLORS.map((color: CardColor) => (
                <div
                  key={`mob-p1-${color}`}
                  className={`relative rounded ${
                    color === 'blue' ? highlightRing(4) : ''
                  }`}
                >
                  <ColorStackView
                    stack={sampleGame.playerBoard[color]}
                    boardCompact={true}
                    cardSize="small"
                    canDogma={sampleGame.playerBoard[color].cards.length > 0}
                    dogmaSelectMode={true}
                    highlightBorder={color === 'blue'}
                    onInspectStack={noopInspect}
                    onDogma={() => setSelectedId(4)}
                  />
                  {color === 'blue' && (
                    <CalloutBadge
                      id={4}
                      selectedId={selectedId}
                      onSelect={setSelectedId}
                      className="absolute -top-2 right-1"
                    />
                  )}
                </div>
              ))}

              {/* 6th Slot: Score / Ach / Decks / Log */}
              <div className="h-[56px] flex flex-col justify-between gap-1 min-w-0">
                <div className="grid grid-cols-2 gap-1 min-w-0">
                  <span className="h-[25px] flex items-center justify-center rounded border border-t-border/20 bg-t-table/85 font-mono-num text-[10.5px] text-t-text-soft">
                    Score 8
                  </span>
                  <span className="h-[25px] flex items-center justify-center rounded border border-t-border/20 bg-t-table/85 font-mono-num text-[10.5px] text-t-text-soft">
                    Ach 2/6
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1 min-w-0">
                  <div className={`relative rounded ${highlightRing(7)}`}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(7)}
                      className="h-[25px] w-full rounded border border-t-border/20 bg-t-table font-mono-num text-[10px] text-t-text-soft cursor-pointer"
                    >
                      Decks
                    </button>
                    <CalloutBadge
                      id={7}
                      selectedId={selectedId}
                      onSelect={setSelectedId}
                      className="absolute -bottom-2 -left-1.5"
                    />
                  </div>
                  <div className={`relative rounded ${highlightRing(8)}`}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(8)}
                      className="h-[25px] w-full rounded border border-t-border/20 bg-t-table font-mono-num text-[10px] text-t-text-soft cursor-pointer"
                    >
                      Log
                    </button>
                    <CalloutBadge
                      id={8}
                      selectedId={selectedId}
                      onSelect={setSelectedId}
                      className="absolute -bottom-2 -right-1"
                    />
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Your Hand */}
          <section
            className={`relative rounded-lg border border-t-border/20 bg-t-surface/80 px-2 py-1.5 space-y-1.5 ${highlightRing(5)}`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-t-text-sub">
                Your Hand
              </span>
              <div className="flex items-center gap-1">
                <span className="px-2 py-0.5 rounded border border-t-border/20 bg-t-table/80 text-[11px] text-t-text-soft">
                  Compact
                </span>
                <span className="px-2 py-0.5 rounded border border-t-border/20 bg-t-table/80 text-[11px] text-t-text-soft">
                  Sort
                </span>
                <span className="w-6 h-6 rounded border border-t-border/20 bg-t-table/80 flex items-center justify-center text-t-text-faint">
                  <ChevronLeft size={13} />
                </span>
                <span className="w-6 h-6 rounded border border-t-border/20 bg-t-table/80 flex items-center justify-center text-t-text-faint">
                  <ChevronRight size={13} />
                </span>
              </div>
            </div>
            <CalloutBadge
              id={5}
              selectedId={selectedId}
              onSelect={setSelectedId}
              className="absolute -top-2.5 left-24"
            />
            <div className="flex items-start gap-2 overflow-hidden h-[168px] sm:h-[178px]">
              {sampleGame.hand.map((card) => (
                <CardTile
                  key={`mob-hand-${card.instanceId}`}
                  card={card}
                  compact={true}
                  hideHexagonInHandCompact={true}
                  cardSize="small"
                  onClick={() => setSelectedId(5)}
                />
              ))}
            </div>
          </section>
        </div>

        {/* Mobile Portrait Thumb-Zone Action Dock */}
        <div
          className={`relative mt-1 px-2 py-1.5 border-t border-t-border/15 bg-t-table flex items-center gap-1 ${highlightRing(6)}`}
        >
          <CalloutBadge
            id={6}
            selectedId={selectedId}
            onSelect={setSelectedId}
            className="absolute -top-3 left-1/2 -translate-x-1/2"
          />
          <div className="px-2 py-1 rounded border border-t-border/20 bg-t-surface flex flex-col items-center leading-none shrink-0">
            <span className="text-[8px] uppercase tracking-wider text-t-text-sub">
              Act
            </span>
            <span className="text-xs font-mono-num font-bold text-t-highlight">
              2
            </span>
          </div>
          <button
            type="button"
            onClick={() => setSelectedId(6)}
            className="flex-1 h-9 rounded font-display font-bold text-xs bg-t-accent text-t-on-accent cursor-pointer"
          >
            Draw [2]
          </button>
          <button
            type="button"
            onClick={() => setSelectedId(6)}
            className="flex-1 h-9 rounded font-display font-bold text-xs bg-t-accent text-t-on-accent cursor-pointer"
          >
            Meld
          </button>
          <button
            type="button"
            onClick={() => setSelectedId(6)}
            className="flex-1 h-9 rounded font-display font-bold text-xs bg-t-highlight text-t-on-accent ring-1 ring-t-highlight cursor-pointer"
          >
            Dogma
          </button>
          <button
            type="button"
            onClick={() => setSelectedId(6)}
            className="flex-1 h-9 rounded font-display font-bold text-xs bg-t-panel border border-t-border/15 text-t-text-disabled cursor-pointer"
          >
            Achieve
          </button>
          <button
            type="button"
            onClick={() => setSelectedId(6)}
            className="w-9 h-9 rounded bg-t-table border border-t-border/20 text-t-text-faint flex items-center justify-center shrink-0 cursor-pointer"
            aria-label="Mobile end turn preview"
          >
            <ArrowRight size={14} />
          </button>
        </div>
      </div>
    </ScaledPreviewFrame>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-stretch sm:items-center justify-center bg-black/75 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="UI Guide"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-6xl h-[100dvh] max-h-[100dvh] sm:h-auto sm:max-h-[94vh] flex flex-col rounded-none sm:rounded-xl bg-t-panel border border-t-border/25 text-t-text shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-safe pt-safe pb-2.5 sm:px-5 sm:py-3 border-b border-t-border/15 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={onClose}
              aria-label="Back from UI Guide"
              className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 rounded-lg border border-t-border/20 text-xs font-medium text-t-text-muted hover:text-t-text hover:bg-t-text/10 cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>
            <span className="h-4 w-px bg-t-accent/40 shrink-0" aria-hidden="true" />
            <h2 className="font-display text-base sm:text-xl font-bold leading-tight truncate">
              UI Guide
            </h2>
          </div>

          <div className="inline-flex rounded-lg border border-t-border/20 bg-t-deep p-0.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setMode('desktop');
                setSelectedId((prev) => (prev === 9 ? 1 : prev));
              }}
              className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                mode === 'desktop'
                  ? 'bg-t-accent text-t-on-accent font-semibold'
                  : 'text-t-text-sub hover:text-t-text'
              }`}
            >
              <Monitor size={14} />
              <span>Desktop</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('mobile')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                mode === 'mobile'
                  ? 'bg-t-accent text-t-on-accent font-semibold'
                  : 'text-t-text-sub hover:text-t-text'
              }`}
            >
              <Smartphone size={14} />
              <span>Mobile</span>
            </button>
          </div>
        </div>

        <div className="px-3 sm:px-5 py-1.5 border-b border-t-border/15 bg-t-table/65 shrink-0">
          <p className="text-[11px] sm:text-xs text-t-text-sub">
            Annotated mid-game overview. Click or hover over any numbered marker or legend entry to highlight it.
          </p>
        </div>

        {/* Body: Preview + Legend Sidebar */}
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          <div className="flex-1 min-w-0 bg-t-deep p-3 sm:p-4 overflow-y-auto overflow-x-hidden flex flex-col items-center justify-start">
            {mode === 'desktop' ? renderDesktopPreview() : renderMobilePreview()}
          </div>

          <aside className="w-full lg:w-[340px] xl:w-[360px] shrink-0 border-t lg:border-t-0 lg:border-l border-t-border/15 bg-t-surface overflow-y-auto p-3 sm:p-4 space-y-2 max-h-[38vh] lg:max-h-none">
            <div className="flex items-center justify-between pb-1 border-b border-t-border/10">
              <span className="text-xs font-semibold uppercase tracking-wider text-t-highlight">
                {mode === 'desktop' ? 'Desktop Legend' : 'Mobile Legend'}
              </span>
              <span className="text-[11px] font-mono-num text-t-text-faint">
                {legend.length} items
              </span>
            </div>

            {legend.map((item) => {
              const isActive = selectedId === item.id;
              return (
                <button
                  key={`${mode}-${item.id}`}
                  type="button"
                  onClick={() => setSelectedId(item.id)}
                  onMouseEnter={() => setSelectedId(item.id)}
                  className={`w-full text-left rounded-lg border p-2.5 transition-colors cursor-pointer ${
                    isActive
                      ? 'border-t-highlight/80 bg-t-accent-surface'
                      : 'border-t-border/15 bg-t-table/80 hover:border-t-border/35'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <span
                      className={`mt-0.5 w-5 h-5 rounded-full font-mono-num text-[11px] font-bold flex items-center justify-center shrink-0 ${
                        isActive
                          ? 'bg-t-highlight text-t-on-accent'
                          : 'bg-t-deep text-t-highlight border border-t-highlight/60'
                      }`}
                    >
                      {item.id}
                    </span>
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-xs font-semibold text-t-text">
                        {item.title}
                      </div>
                      <p className="text-[11.5px] leading-relaxed text-t-text-sub">
                        {item.summary}
                      </p>
                    </div>
                  </div>
                </button>
              );
            })}
          </aside>
        </div>
      </div>
    </div>
  );
};
