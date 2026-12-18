import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Layers,
} from 'lucide-react';
import {
  ALL_FUNCTIONAL_ICONS,
  formatAgeCountsCompact,
  groupCountByAge,
  type AgeCountItem,
} from '../engine/constants';
import type { CardSizeMode } from '../engine/settings';
import { getExposedSlots } from '../engine/splay';
import type {
  CardBack,
  CardInstance,
  ColorStack,
  FunctionalIcon,
  SplayDirection,
} from '../engine/types';
import { COLOR_THEMES, ColorShapeMark, IconGlyph } from './IconGlyph';
import { FormattedIconText, useIconNaming } from '../contexts/IconNamingContext';

const SPLAY_LABELS: Record<SplayDirection, string> = {
  none: 'Unsplayed',
  left: 'Splayed left',
  right: 'Splayed right',
  up: 'Splayed up',
  aslant: 'Splayed aslant',
};

const SplayArrowIcon: React.FC<{ direction: SplayDirection; size?: number }> = ({
  direction,
  size = 11,
}) => {
  switch (direction) {
    case 'left':
      return <ArrowLeft style={{ width: size, height: size }} className="shrink-0 text-t-highlight" aria-hidden="true" />;
    case 'right':
      return <ArrowRight style={{ width: size, height: size }} className="shrink-0 text-t-highlight" aria-hidden="true" />;
    case 'up':
      return <ArrowUp style={{ width: size, height: size }} className="shrink-0 text-t-highlight" aria-hidden="true" />;
    case 'aslant':
      return <ArrowUpRight style={{ width: size, height: size }} className="shrink-0 text-t-highlight" aria-hidden="true" />;
    default:
      return null;
  }
};

type ExposedIconSummaryItem = {
  icon: FunctionalIcon;
  count: number;
};

const ExposedIconsStrip: React.FC<{
  exposedIconsList: FunctionalIcon[];
  iconSize: number;
}> = ({ exposedIconsList, iconSize }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const indivMeasureRef = useRef<HTMLDivElement | null>(null);
  const summaryMeasureRef = useRef<HTMLDivElement | null>(null);
  const ellipsisMeasureRef = useRef<HTMLSpanElement | null>(null);

  const { individualItems, summaryItems } = useMemo<{
    individualItems: FunctionalIcon[];
    summaryItems: ExposedIconSummaryItem[];
  }>(() => {
    if (exposedIconsList.length === 0) {
      return { individualItems: [], summaryItems: [] };
    }
    const countsByIcon = new Map<FunctionalIcon, number>();
    for (const ic of exposedIconsList) {
      countsByIcon.set(ic, (countsByIcon.get(ic) ?? 0) + 1);
    }
    const sortedEntries = Array.from(countsByIcon.entries()).sort(
      (a, b) =>
        b[1] - a[1] ||
        ALL_FUNCTIONAL_ICONS.indexOf(a[0]) - ALL_FUNCTIONAL_ICONS.indexOf(b[0])
    );
    const flat: FunctionalIcon[] = [];
    for (const [icon, count] of sortedEntries) {
      for (let i = 0; i < count; i++) {
        flat.push(icon);
      }
    }
    return {
      individualItems: flat,
      summaryItems: sortedEntries.map(([icon, count]) => ({ icon, count })),
    };
  }, [exposedIconsList]);

  const [displayState, setDisplayState] = useState<{
    mode: 'individual' | 'summary';
    visibleCount: number;
  }>(() => ({ mode: 'individual', visibleCount: individualItems.length }));

  useLayoutEffect(() => {
    const container = containerRef.current;
    const indivMeasure = indivMeasureRef.current;
    const summaryMeasure = summaryMeasureRef.current;
    if (!container || !indivMeasure || !summaryMeasure || individualItems.length === 0) {
      setDisplayState((prev) =>
        prev.mode === 'individual' && prev.visibleCount === individualItems.length
          ? prev
          : { mode: 'individual', visibleCount: individualItems.length }
      );
      return;
    }

    const recalc = () => {
      const avail = container.getBoundingClientRect().width;
      if (avail < 4) return;

      const indivChildren = Array.from(indivMeasure.children) as HTMLElement[];
      if (indivChildren.length > 0) {
        const indivLeft = indivMeasure.getBoundingClientRect().left;
        const indivRight = indivChildren[indivChildren.length - 1].getBoundingClientRect().right;
        if (indivRight - indivLeft <= avail + 0.75) {
          setDisplayState((prev) =>
            prev.mode === 'individual' && prev.visibleCount === individualItems.length
              ? prev
              : { mode: 'individual', visibleCount: individualItems.length }
          );
          return;
        }
      }

      const sumChildren = Array.from(summaryMeasure.children) as HTMLElement[];
      if (sumChildren.length === 0) return;
      const sumLeft = summaryMeasure.getBoundingClientRect().left;
      const sumRight = sumChildren[sumChildren.length - 1].getBoundingClientRect().right;
      if (sumRight - sumLeft <= avail + 0.75) {
        setDisplayState((prev) =>
          prev.mode === 'summary' && prev.visibleCount === summaryItems.length
            ? prev
            : { mode: 'summary', visibleCount: summaryItems.length }
        );
        return;
      }

      const ellipsisWidth = ellipsisMeasureRef.current?.getBoundingClientRect().width ?? 8;
      const maxRight = Math.max(0, avail - ellipsisWidth - 2);
      let fit = 0;
      for (let i = 0; i < sumChildren.length; i++) {
        const childRight = sumChildren[i].getBoundingClientRect().right - sumLeft;
        if (childRight <= maxRight + 0.5) {
          fit = i + 1;
        } else {
          break;
        }
      }

      if (summaryItems.length === 1 && fit === 0 && avail >= iconSize - 2) {
        fit = 1;
      }

      setDisplayState((prev) =>
        prev.mode === 'summary' && prev.visibleCount === fit
          ? prev
          : { mode: 'summary', visibleCount: fit }
      );
    };

    recalc();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(recalc);
      ro.observe(container);
      return () => ro.disconnect();
    }
  }, [individualItems, summaryItems, iconSize]);

  if (individualItems.length === 0) {
    return <div className="flex-1 min-w-0" />;
  }

  const renderSummaryItem = (item: ExposedIconSummaryItem, idx: number) => (
    <span
      key={`${item.icon}_sum_${idx}`}
      className={`inline-flex items-center gap-[1px] font-mono-num ${
        iconSize >= 18 ? 'text-[10.5px]' : 'text-[9.5px]'
      } font-semibold text-t-text shrink-0 leading-none`}
    >
      <IconGlyph slot={item.icon} size={iconSize} className="shrink-0" />
      {item.count > 1 && <span>{item.count}</span>}
    </span>
  );

  const isTruncated =
    displayState.mode === 'summary' && displayState.visibleCount < summaryItems.length;

  return (
    <div
      ref={containerRef}
      style={{ height: Math.max(16, iconSize) }}
      className={`relative flex-1 min-w-0 flex items-center ${
        displayState.mode === 'summary' ? 'gap-[2px]' : 'gap-[1px]'
      } overflow-hidden`}
    >
      {/* Hidden w-max measurers so ResizeObserver gets exact subpixel widths for all 3 tiers */}
      <div
        ref={indivMeasureRef}
        aria-hidden="true"
        className="pointer-events-none invisible absolute left-0 top-0 w-max flex items-center gap-[1px] whitespace-nowrap"
      >
        {individualItems.map((icon, idx) => (
          <IconGlyph key={`${icon}_mi_${idx}`} slot={icon} size={iconSize} className="shrink-0" />
        ))}
      </div>
      <div
        ref={summaryMeasureRef}
        aria-hidden="true"
        className="pointer-events-none invisible absolute left-0 top-0 w-max flex items-center gap-[2px] whitespace-nowrap"
      >
        {summaryItems.map((item, idx) => renderSummaryItem(item, idx))}
      </div>
      <span
        ref={ellipsisMeasureRef}
        aria-hidden="true"
        className="pointer-events-none invisible absolute left-0 top-0 font-mono-num text-[9.5px] leading-none"
      >
        …
      </span>

      {displayState.mode === 'individual'
        ? individualItems
            .slice(0, displayState.visibleCount)
            .map((icon, idx) => (
              <IconGlyph key={`${icon}_i_${idx}`} slot={icon} size={iconSize} className="shrink-0" />
            ))
        : summaryItems
            .slice(0, displayState.visibleCount)
            .map((item, idx) => renderSummaryItem(item, idx))}

      {isTruncated && (
        <span className="font-mono-num text-[9.5px] leading-none text-t-text-sub shrink-0">
          …
        </span>
      )}
    </div>
  );
};

export { formatAgeCountsCompact, groupCountByAge, type AgeCountItem };

export interface AbilityMeasureInput {
  naturalHeight: number;
  naturalLines: number;
  padBorderY: number;
  iconOuterHeight: number;
  lineHeight: number;
}

/**
 * Dynamically allocates per-ability line-clamp budgets inside a dense card body:
 * - When all abilities fit within `availHeight`, none are truncated (`null`).
 * - Otherwise, every ability receives at least 1 line and remaining height is
 *   distributed via water-filling (equalizing lower line counts first, breaking ties
 *   toward earlier abilities) so short effects cede unused space to longer ones.
 */
export function allocateAbilityLineClamps(
  availHeight: number,
  gapY: number,
  items: ReadonlyArray<AbilityMeasureInput>
): Array<number | null> {
  const count = items.length;
  if (count === 0) return [];
  const totalGap = (count - 1) * gapY;
  const totalNatural = items.reduce((sum, item) => sum + item.naturalHeight, 0) + totalGap;
  if (totalNatural <= availHeight + 0.25) {
    return items.map(() => null);
  }

  const rowHeight = (idx: number, lines: number): number => {
    const item = items[idx];
    if (lines >= item.naturalLines) return item.naturalHeight;
    return item.padBorderY + Math.max(item.iconOuterHeight, lines * item.lineHeight);
  };

  const alloc = items.map(() => 1);
  let currentTotal =
    alloc.reduce((sum, lines, idx) => sum + rowHeight(idx, lines), 0) + totalGap;

  while (true) {
    let bestIdx = -1;
    let bestLines = Number.POSITIVE_INFINITY;
    let bestDelta = 0;

    for (let i = 0; i < count; i++) {
      if (alloc[i] >= items[i].naturalLines) continue;
      const delta = rowHeight(i, alloc[i] + 1) - rowHeight(i, alloc[i]);
      if (currentTotal + delta <= availHeight + 0.25 && alloc[i] < bestLines) {
        bestLines = alloc[i];
        bestIdx = i;
        bestDelta = delta;
      }
    }

    if (bestIdx === -1) break;
    alloc[bestIdx] += 1;
    currentTotal += bestDelta;
  }

  return alloc.map((lines, idx) => (lines >= items[idx].naturalLines ? null : lines));
}

function getFallbackLineClampClass(
  mode: 'board' | 'hand' | 'full',
  effectiveTextSize: CardSizeMode,
  ultraCompact: boolean,
  count: number
): string {
  if (mode === 'full') return '';
  if (mode === 'hand') {
    if (effectiveTextSize === 'large') {
      if (count >= 3) return 'line-clamp-2';
      if (count === 2) return 'line-clamp-3 sm:line-clamp-4';
      return 'line-clamp-8';
    }
    if (effectiveTextSize === 'medium') {
      if (count >= 3) return 'line-clamp-2';
      if (count === 2) return 'line-clamp-3';
      return 'line-clamp-7 sm:line-clamp-8';
    }
    if (count >= 3) return 'line-clamp-2';
    if (count === 2) return 'line-clamp-3';
    return 'line-clamp-7';
  }
  // mode === 'board'
  if (effectiveTextSize === 'large') {
    if (count >= 3) return ultraCompact ? 'line-clamp-1' : 'line-clamp-2';
    if (count === 2) return ultraCompact ? 'line-clamp-2 sm:line-clamp-3' : 'line-clamp-3';
    return ultraCompact ? 'line-clamp-6' : 'line-clamp-7';
  }
  if (effectiveTextSize === 'medium') {
    if (count >= 3) return ultraCompact ? 'line-clamp-1' : 'line-clamp-1 sm:line-clamp-2';
    if (count === 2) return ultraCompact ? 'line-clamp-2' : 'line-clamp-3';
    return ultraCompact ? 'line-clamp-5 sm:line-clamp-6' : 'line-clamp-6';
  }
  if (count >= 3) return 'line-clamp-1';
  if (count === 2) return 'line-clamp-2';
  return 'line-clamp-5';
}

const ABILITY_CLAMP_CACHE_MAX = 600;
const abilityClampCache = new Map<string, Array<number | null>>();

function getCachedAbilityClamps(key: string): Array<number | null> | undefined {
  return abilityClampCache.get(key);
}

function setCachedAbilityClamps(key: string, clamps: Array<number | null>): void {
  if (abilityClampCache.size >= ABILITY_CLAMP_CACHE_MAX) {
    abilityClampCache.clear();
  }
  abilityClampCache.set(key, clamps);
}

export const AbilityRows: React.FC<{
  abilities: CardInstance['abilities'];
  defId: string;
  color: CardInstance['color'];
  mode?: 'board' | 'hand' | 'full';
  cardSize?: CardSizeMode;
  textSize?: CardSizeMode;
  ultraCompact?: boolean;
  isMobileLayout?: boolean;
}> = ({
  abilities,
  defId,
  color,
  mode = 'full',
  cardSize = 'small',
  textSize,
  ultraCompact = false,
  isMobileLayout = false,
}) => {
  const { iconNamesMode } = useIconNaming();
  const effectiveTextSize = textSize ?? cardSize;
  const isDense = mode !== 'full';
  const count = abilities.length;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const iconRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const textRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const [dynamicClamps, setDynamicClamps] = useState<Array<number | null> | null>(null);
  const dynamicClampsRef = useRef<Array<number | null> | null>(dynamicClamps);
  dynamicClampsRef.current = dynamicClamps;

  useLayoutEffect(() => {
    if (!isDense || count === 0) {
      if (dynamicClampsRef.current !== null) {
        setDynamicClamps(null);
      }
      return;
    }

    const recalc = () => {
      const root = rootRef.current;
      const list = listRef.current;
      if (!root || !list) return;

      const rootRect = root.getBoundingClientRect();
      const availHeight = rootRect.height;
      if (availHeight < 4) return;
      const cacheKey = `${defId}|${mode}|${cardSize}|${effectiveTextSize}|${ultraCompact ? 1 : 0}|${isMobileLayout ? 1 : 0}|${iconNamesMode}|${Math.round(rootRect.width)}|${Math.round(availHeight)}`;
      const cachedClamps = getCachedAbilityClamps(cacheKey);
      if (cachedClamps) {
        const prevClamps = dynamicClampsRef.current;
        const unchanged =
          prevClamps !== null &&
          prevClamps.length === cachedClamps.length &&
          prevClamps.every((v, idx) => v === cachedClamps[idx]);
        if (!unchanged) {
          setDynamicClamps(cachedClamps);
        }
        return;
      }

      const rows = rowRefs.current.slice(0, count);
      const icons = iconRefs.current.slice(0, count);
      const texts = textRefs.current.slice(0, count);
      if (rows.some((r) => !r) || icons.some((ic) => !ic) || texts.some((t) => !t)) {
        return;
      }

      const savedStyles = texts.map((t) => ({
        display: t!.style.display,
        boxOrient: t!.style.webkitBoxOrient,
        lineClamp: t!.style.webkitLineClamp,
        overflow: t!.style.overflow,
      }));

      for (const t of texts) {
        t!.style.display = 'block';
        t!.style.webkitBoxOrient = '';
        t!.style.webkitLineClamp = '';
        t!.style.overflow = '';
      }

      const gapY =
        rows.length >= 2
          ? Math.max(
              0,
              rows[1]!.getBoundingClientRect().top - rows[0]!.getBoundingClientRect().bottom
            )
          : 0;

      const metrics: AbilityMeasureInput[] = rows.map((rowEl, idx) => {
        const r = rowEl!;
        const t = texts[idx]!;
        const ic = icons[idx]!;
        const rowRect = r.getBoundingClientRect();
        const textRect = t.getBoundingClientRect();
        const iconRect = ic.getBoundingClientRect();
        const rowStyle = window.getComputedStyle(r);
        const textStyle = window.getComputedStyle(t);
        const iconStyle = window.getComputedStyle(ic);
        const padBorderY =
          (parseFloat(rowStyle.paddingTop) || 0) +
          (parseFloat(rowStyle.paddingBottom) || 0) +
          (parseFloat(rowStyle.borderTopWidth) || 0) +
          (parseFloat(rowStyle.borderBottomWidth) || 0);
        const cssLineHeight =
          parseFloat(textStyle.lineHeight) ||
          (parseFloat(textStyle.fontSize) || 12) * 1.2;
        const iconOuterHeight =
          iconRect.height + (parseFloat(iconStyle.marginTop) || 0);
        const naturalLines = Math.max(1, Math.round(textRect.height / cssLineHeight));
        const lineHeight =
          naturalLines > 0 && textRect.height > 0
            ? textRect.height / naturalLines
            : cssLineHeight;

        return {
          naturalHeight: rowRect.height,
          naturalLines,
          padBorderY,
          iconOuterHeight,
          lineHeight,
        };
      });

      for (let i = 0; i < texts.length; i++) {
        const saved = savedStyles[i];
        texts[i]!.style.display = saved.display;
        texts[i]!.style.webkitBoxOrient = saved.boxOrient;
        texts[i]!.style.webkitLineClamp = saved.lineClamp;
        texts[i]!.style.overflow = saved.overflow;
      }

      const nextClamps = allocateAbilityLineClamps(availHeight, gapY, metrics);
      setCachedAbilityClamps(cacheKey, nextClamps);
      const prevClamps = dynamicClampsRef.current;
      const unchanged =
        prevClamps !== null &&
        prevClamps.length === nextClamps.length &&
        prevClamps.every((v, idx) => v === nextClamps[idx]);

      if (!unchanged) {
        setDynamicClamps(nextClamps);
      }
    };

    recalc();
    if (typeof ResizeObserver !== 'undefined' && rootRef.current) {
      const ro = new ResizeObserver(recalc);
      ro.observe(rootRef.current);
      return () => ro.disconnect();
    }
  }, [
    isDense,
    count,
    abilities,
    mode,
    cardSize,
    effectiveTextSize,
    ultraCompact,
    isMobileLayout,
    iconNamesMode,
  ]);

  if (count === 0) {
    const denseEmptyTextClass =
      effectiveTextSize === 'large'
        ? 'text-[13.5px] leading-tight'
        : effectiveTextSize === 'medium'
        ? 'text-[11.5px] leading-tight'
        : 'text-[9.5px] leading-tight';
    return (
      <div className="w-full flex flex-col justify-between h-full text-[#6E6053]">
        <span className={isDense ? denseEmptyTextClass : 'text-xs leading-snug'}>
          {isDense ? 'No dogma effect' : 'No dogma effects.'}
        </span>
        {!isDense && (
          <span className="font-mono-num text-[11px] text-[#857668]">
            ID: {defId} · {color}
          </span>
        )}
      </div>
    );
  }

  const densePaddingClass = ultraCompact
    ? 'px-0.5 py-[1px] gap-0.5'
    : isMobileLayout
    ? 'px-0.5 py-[1px] gap-0.5'
    : 'px-1 py-0.5 gap-1';
  const denseTextClass = ultraCompact
    ? effectiveTextSize === 'large'
      ? `${densePaddingClass} text-[12px] sm:text-[12.5px] leading-[1.18]`
      : effectiveTextSize === 'medium'
      ? `${densePaddingClass} text-[10.5px] sm:text-[11px] leading-[1.18]`
      : `${densePaddingClass} text-[9px] sm:text-[9.5px] leading-[1.16]`
    : effectiveTextSize === 'large'
    ? `${densePaddingClass} text-[13.5px] sm:text-[14px] leading-[1.2]`
    : effectiveTextSize === 'medium'
    ? `${densePaddingClass} text-[11.5px] sm:text-[12px] leading-[1.18]`
    : `${densePaddingClass} text-[9px] sm:text-[9.5px] leading-[1.16]`;

  const denseGlyphSize = ultraCompact
    ? effectiveTextSize === 'large'
      ? 15
      : effectiveTextSize === 'medium'
      ? 13
      : 11
    : isMobileLayout
    ? effectiveTextSize === 'large'
      ? 20
      : effectiveTextSize === 'medium'
      ? 17
      : 14
    : effectiveTextSize === 'large'
    ? 17
    : effectiveTextSize === 'medium'
    ? 14
    : 12;
  const fallbackClampClass = getFallbackLineClampClass(
    mode,
    effectiveTextSize,
    ultraCompact,
    count
  );
  const hasMeasuredClamps =
    isDense && dynamicClamps !== null && dynamicClamps.length === count;

  const listContent = (
    <div
      ref={isDense ? listRef : undefined}
      className={`w-full ${isDense ? 'space-y-0.5' : 'space-y-2'}`}
    >
      {abilities.map((ab, idx) => {
        const demandBody = ab.text.replace(/^I DEMAND\s*/i, '');
        const measuredClamp = hasMeasuredClamps ? dynamicClamps[idx] : undefined;
        const textClassName = !isDense
          ? 'break-words block'
          : hasMeasuredClamps
          ? measuredClamp === null
            ? 'break-words block'
            : 'break-words'
          : `break-words ${fallbackClampClass || 'block'}`;
        const textStyle: React.CSSProperties | undefined =
          hasMeasuredClamps && measuredClamp !== null && measuredClamp !== undefined
            ? {
                display: '-webkit-box',
                WebkitBoxOrient: 'vertical',
                WebkitLineClamp: measuredClamp,
                overflow: 'hidden',
              }
            : undefined;

        return (
          <div
            key={ab.index}
            ref={(el) => {
              rowRefs.current[idx] = el;
            }}
            className={`w-full rounded flex items-start overflow-hidden ${
              isDense ? denseTextClass : 'px-2.5 py-2 gap-2 text-[12.5px] leading-[1.35]'
            } ${
              ab.isDemand
                ? 'bg-[#21110F] text-[#F5EFE2]'
                : 'bg-[#E9DFC9] text-[#1F1A17] border border-[#1F1A17]/10'
            }`}
          >
            <span
              ref={(el) => {
                iconRefs.current[idx] = el;
              }}
              className="shrink-0 mt-[1px] inline-flex leading-none"
            >
              <IconGlyph slot={ab.icon} size={isDense ? denseGlyphSize : 18} />
            </span>
            <span className="min-w-0 flex-1">
              <span
                ref={(el) => {
                  textRefs.current[idx] = el;
                }}
                className={textClassName}
                style={textStyle}
              >
                {ab.isDemand ? (
                  <>
                    <strong
                      className={`font-bold text-[#F6C945] ${
                        isDense ? '' : 'tracking-wide mr-0.5'
                      }`}
                    >
                      I DEMAND
                    </strong>
                    {' '}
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
            </span>
          </div>
        );
      })}
    </div>
  );

  if (!isDense) {
    return listContent;
  }

  return (
    <div ref={rootRef} className="w-full h-full flex-1 min-h-0 overflow-hidden">
      {listContent}
    </div>
  );
};

export const CardTile: React.FC<{
  card: CardInstance;
  compact?: boolean;
  handCompact?: boolean;
  hideHexagonInHandCompact?: boolean;
  isMobileLayout?: boolean;
  selected?: boolean;
  selectable?: boolean;
  disabled?: boolean;
  actionLabel?: string;
  confirmOverlay?: boolean;
  colorBlindMode?: boolean;
  cardSize?: CardSizeMode;
  textSize?: CardSizeMode;
  recommendedHighlight?: boolean;
  onClick?: (e?: React.MouseEvent) => void;
  onAction?: () => void;
  onConfirmAction?: (e: React.MouseEvent) => void;
}> = React.memo(({
  card,
  compact = false,
  handCompact = false,
  hideHexagonInHandCompact = false,
  isMobileLayout = false,
  selected = false,
  selectable = false,
  disabled = false,
  actionLabel,
  confirmOverlay = false,
  colorBlindMode = false,
  cardSize = 'small',
  textSize,
  recommendedHighlight = false,
  onClick,
  onAction,
  onConfirmAction,
}) => {
  const theme = COLOR_THEMES[card.color];
  const effectiveTextSize = textSize ?? cardSize;

  if (compact) {
    const isNarrowMobileCompactHand = handCompact && hideHexagonInHandCompact;
    const widthClass = isNarrowMobileCompactHand
      ? cardSize === 'large'
        ? 'w-[156px]'
        : cardSize === 'medium'
        ? 'w-[132px]'
        : 'w-[110px]'
      : handCompact
      ? cardSize === 'large'
        ? 'w-[200px] sm:w-[222px]'
        : cardSize === 'medium'
        ? 'w-[168px] sm:w-[186px]'
        : 'w-[140px] sm:w-[152px]'
      : cardSize === 'large'
      ? 'w-[208px] sm:w-[234px]'
      : cardSize === 'medium'
      ? 'w-[174px] sm:w-[194px]'
      : 'w-[146px] sm:w-[158px]';
    const bodyHeightClass =
      cardSize === 'large'
        ? 'h-[156px] sm:h-[170px]'
        : cardSize === 'medium'
        ? 'h-[126px] sm:h-[136px]'
        : 'h-[100px] sm:h-[108px]';
    const iconSize = handCompact
      ? isMobileLayout
        ? cardSize === 'large'
          ? 31
          : cardSize === 'medium'
          ? 27
          : 23
        : cardSize === 'large'
        ? 27
        : cardSize === 'medium'
        ? 23
        : 19
      : isMobileLayout
      ? cardSize === 'large'
        ? 30
        : cardSize === 'medium'
        ? 26
        : 23
      : cardSize === 'large'
      ? 25
      : cardSize === 'medium'
      ? 22
      : 19;
    const headerTitleClass =
      effectiveTextSize === 'large'
        ? 'text-[15px] sm:text-[15.5px]'
        : effectiveTextSize === 'medium'
        ? 'text-[13px] sm:text-[13.5px]'
        : 'text-[11px] sm:text-xs';
    const headerAgeClass =
      effectiveTextSize === 'large'
        ? 'text-xs'
        : effectiveTextSize === 'medium'
        ? 'text-[11px]'
        : 'text-[10px]';
    const tlColClass = isMobileLayout
      ? cardSize === 'large'
        ? 'w-[34px] pt-0.5 px-0'
        : cardSize === 'medium'
        ? 'w-[30px] pt-0.5 px-0'
        : 'w-[26px] pt-0.5 px-0'
      : cardSize === 'large'
      ? 'w-8 sm:w-9 pt-1.5 px-0.5'
      : 'w-7 sm:w-8 pt-1.5 px-0.5';

    return (
      <div className={`flex flex-col shrink-0 ${widthClass}`}>
        <div className="relative flex flex-col">
          <button
            type="button"
            onClick={onClick}
            disabled={disabled && !onClick}
            className={`group relative flex flex-col rounded-lg border overflow-hidden text-left transition-all duration-150 select-none touch-manipulation cursor-pointer focus-visible:outline-2 focus-visible:outline-t-highlight ${
              selected || confirmOverlay
                ? 'ring-2 ring-t-highlight border-t-highlight'
                : recommendedHighlight
                ? 'ring-2 ring-[#38BDF8] border-[#38BDF8] shadow-[0_0_12px_rgba(56,189,248,0.45)]'
                : selectable
                ? 'border-[#1F1A17]/75 hover:border-t-highlight hover:ring-2 hover:ring-t-highlight/60 hover:shadow-[0_0_12px_color-mix(in_oklab,var(--t-highlight)_28%,transparent)]'
                : 'border-[#1F1A17]/75 hover:border-t-highlight/80'
            }`}
            style={{
              backgroundColor: theme.soft,
              color: '#1F1A17',
            }}
            aria-label={
              selectable
                ? `Meld ${card.name}, Age ${card.age} ${card.color}`
                : `Inspect ${card.name}, Age ${card.age} ${card.color}`
            }
          >
            {selectable && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-[5] bg-t-highlight/0 group-hover:bg-t-highlight/14 transition-colors duration-150"
              />
            )}
            {/* Compact Header: Name + Age */}
            <div
              className={`w-full ${
                isNarrowMobileCompactHand ? 'px-1.5 gap-1' : 'px-2 gap-1.5'
              } ${isMobileLayout ? 'py-[3px]' : 'py-1'} flex items-center justify-between`}
              style={{ backgroundColor: theme.header, color: theme.text }}
            >
              <div className="flex items-center gap-1 min-w-0">
                {colorBlindMode && <ColorShapeMark color={card.color} size={10} />}
                <span className={`font-display font-bold tracking-tight truncate ${headerTitleClass}`}>
                  {card.name}
                </span>
              </div>
              <span
                className={`font-mono-num ${headerAgeClass} font-semibold px-1 py-0.5 rounded bg-black/30 shrink-0 leading-none`}
              >
                {card.age}
              </span>
            </div>

            {handCompact ? (
              isNarrowMobileCompactHand ? (
                <div className="px-1 py-0.5 flex items-center justify-evenly gap-0.5 bg-[#F5EFE2]/75">
                  {([card.icons.tl, card.icons.bl, card.icons.bc, card.icons.br] as const)
                    .filter((slot) => slot !== 'hexagon')
                    .map((slot, idx) => (
                      <IconGlyph key={`${slot}_${idx}`} slot={slot} size={iconSize} />
                    ))}
                </div>
              ) : (
                <div
                  className={`${
                    isMobileLayout ? 'px-1 py-0.5 gap-0.5' : 'px-2 py-2 gap-1'
                  } flex items-center justify-between bg-[#F5EFE2]/75`}
                >
                  <IconGlyph slot={card.icons.tl} size={iconSize} />
                  <IconGlyph slot={card.icons.bl} size={iconSize} />
                  <IconGlyph slot={card.icons.bc} size={iconSize} />
                  <IconGlyph slot={card.icons.br} size={iconSize} />
                </div>
              )
            ) : (
              <>
                {/* L-Shaped Body: Left pale TL column + Fixed-height Parchment Effects Box */}
                <div className="flex min-h-0">
                  <div className={`${tlColClass} shrink-0 flex flex-col items-center`}>
                    <IconGlyph slot={card.icons.tl} size={iconSize} />
                  </div>
                  <div
                    className={`flex-1 min-w-0 min-h-0 bg-[#F5EFE2] rounded-bl-md border-l border-b border-[#1F1A17]/15 p-1 ${bodyHeightClass} overflow-hidden flex flex-col justify-start`}
                  >
                    <AbilityRows
                      abilities={card.abilities}
                      defId={card.defId}
                      color={card.color}
                      mode="hand"
                      cardSize={cardSize}
                      textSize={effectiveTextSize}
                      isMobileLayout={isMobileLayout}
                    />
                  </div>
                </div>

                {/* Bottom 3 Icon Slots (BL, BC, BR) */}
                <div
                  className={`flex items-center justify-between ${
                    isMobileLayout ? 'px-1 py-0.5' : 'px-2 py-1'
                  }`}
                >
                  <IconGlyph slot={card.icons.bl} size={iconSize} />
                  <IconGlyph slot={card.icons.bc} size={iconSize} />
                  <IconGlyph slot={card.icons.br} size={iconSize} />
                </div>
              </>
            )}
          </button>

          {confirmOverlay && onConfirmAction && (
            <div className="absolute inset-0 z-10 flex items-center justify-center rounded-lg bg-black/55 backdrop-blur-[1px] p-2">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onConfirmAction(e);
                }}
                className="min-h-[38px] px-3.5 rounded-md bg-t-accent border border-t-table text-t-on-accent text-xs font-bold shadow-lg hover:bg-t-accent-hover cursor-pointer"
              >
                Confirm
              </button>
            </div>
          )}
        </div>

        {actionLabel && onAction && (
          <button
            type="button"
            onClick={onAction}
            disabled={disabled}
            className="mt-1.5 w-full min-h-[38px] rounded-md px-2 py-1 text-xs font-semibold text-t-on-accent bg-t-accent hover:bg-t-accent-hover disabled:opacity-40 transition-colors cursor-pointer"
          >
            {actionLabel}
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      className="relative flex flex-col rounded-xl border border-[#1F1A17]/80 overflow-hidden w-[344px] sm:w-[368px] max-w-full select-none shadow-lg"
      style={{
        backgroundColor: theme.soft,
        color: '#1F1A17',
      }}
    >
      {/* Expanded Header strip */}
      <div
        className="w-full text-left px-3 py-2.5 flex items-center justify-between gap-2"
        style={{ backgroundColor: theme.header, color: theme.text }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <ColorShapeMark color={card.color} size={14} />
          <span className="font-display font-bold text-base tracking-tight truncate">
            {card.name}
          </span>
        </div>
        <span className="font-mono-num text-xs font-semibold px-2 py-0.5 rounded bg-black/30 shrink-0">
          {card.age}
        </span>
      </div>

      {/* L-Shaped Body: Left pale TL column + Generous Parchment Effects Box */}
      <div className="flex flex-1 min-h-0">
        <div className="w-11 sm:w-12 shrink-0 flex flex-col items-center pt-3 px-1">
          <IconGlyph slot={card.icons.tl} size={31} />
        </div>
        <div className="flex-1 min-w-0 bg-[#F5EFE2] rounded-bl-lg border-l border-b border-[#1F1A17]/15 p-3 min-h-[172px] sm:min-h-[180px] flex flex-col justify-start gap-2">
          <AbilityRows
            abilities={card.abilities}
            defId={card.defId}
            color={card.color}
            mode="full"
          />
        </div>
      </div>

      {/* Bottom 3 Icon Slots (BL, BC, BR) */}
      <div className="flex items-center justify-between px-3.5 py-2.5">
        <IconGlyph slot={card.icons.bl} size={31} />
        <IconGlyph slot={card.icons.bc} size={31} />
        <IconGlyph slot={card.icons.br} size={31} />
      </div>
    </div>
  );
});

export const ColorStackView: React.FC<{
  stack: ColorStack;
  canDogma?: boolean;
  dogmaSelectMode?: boolean;
  ultraCompact?: boolean;
  boardCompact?: boolean;
  isMobileLayout?: boolean;
  confirmOverlay?: boolean;
  colorBlindMode?: boolean;
  cardSize?: CardSizeMode;
  textSize?: CardSizeMode;
  highlightBorder?: boolean;
  highlightDouble?: boolean;
  recommendedHighlight?: boolean;
  onInspectStack: (stack: ColorStack) => void;
  onDogma?: () => void;
  onDogmaHoverChange?: (hovering: boolean) => void;
  onConfirmAction?: (e: React.MouseEvent) => void;
}> = React.memo(({
  stack,
  canDogma = false,
  dogmaSelectMode = false,
  ultraCompact = false,
  boardCompact = false,
  isMobileLayout = false,
  confirmOverlay = false,
  colorBlindMode = false,
  cardSize = 'small',
  textSize,
  highlightBorder = false,
  highlightDouble = false,
  recommendedHighlight = false,
  onInspectStack,
  onDogma,
  onDogmaHoverChange,
  onConfirmAction,
}) => {
  const effectiveTextSize = textSize ?? cardSize;
  const theme = COLOR_THEMES[stack.color];
  const topCard = stack.cards.length > 0 ? stack.cards[stack.cards.length - 1] : null;
  const coveredCards = stack.cards.slice(0, -1);
  const exposedSlots = getExposedSlots(stack.splay);
  const isDogmaTargetable = dogmaSelectMode && canDogma;

  const handleCardPress = (e: React.MouseEvent) => {
    if (isDogmaTargetable && onDogma) {
      e.stopPropagation();
      onDogma();
      return;
    }
    onInspectStack(stack);
  };

  // Build exposed icon glyphs (in boardCompact mode, always include topCard's functional icons
  // so unsplayed stacks show all card icons and splayed stacks show splayed + top card icons)
  const exposedIconsList: FunctionalIcon[] = [];
  if (coveredCards.length > 0 && exposedSlots.length > 0) {
    for (const c of coveredCards) {
      for (const slot of exposedSlots) {
        const ic = c.icons[slot];
        if (ic !== 'hexagon') {
          exposedIconsList.push(ic);
        }
      }
    }
  }
  if (boardCompact && topCard) {
    for (const slot of ['tl', 'bl', 'bc', 'br'] as const) {
      const ic = topCard.icons[slot];
      if (ic !== 'hexagon') {
        exposedIconsList.push(ic);
      }
    }
  }

  if (boardCompact) {
    const compactHeightClass =
      effectiveTextSize === 'large'
        ? 'h-[72px]'
        : effectiveTextSize === 'medium'
        ? 'h-[64px]'
        : 'h-[56px]';
    const compactTitleClass =
      effectiveTextSize === 'large'
        ? 'text-[14.5px] leading-tight'
        : effectiveTextSize === 'medium'
        ? 'text-[12.5px] leading-tight'
        : 'text-[10.5px] leading-tight';
    const compactAgeClass =
      effectiveTextSize === 'large'
        ? 'text-[12.5px]'
        : effectiveTextSize === 'medium'
        ? 'text-[11px]'
        : 'text-[10px]';
    const compactAbilityTextClass =
      effectiveTextSize === 'large'
        ? 'text-[13.5px] leading-tight'
        : effectiveTextSize === 'medium'
        ? 'text-[11.5px] leading-tight'
        : 'text-[9.5px] leading-tight';
    const compactAbilityClampClass = 'truncate';
    const compactAbilityIconSize =
      effectiveTextSize === 'large' ? 20 : effectiveTextSize === 'medium' ? 18 : 15;
    const compactExposedIconSize =
      effectiveTextSize === 'large' ? 21 : effectiveTextSize === 'medium' ? 19 : 17;
    const compactSplayIconSize =
      effectiveTextSize === 'large' ? 18 : effectiveTextSize === 'medium' ? 16 : 15;
    const compactStripHeightClass =
      effectiveTextSize === 'large' ? 'h-[22px]' : effectiveTextSize === 'medium' ? 'h-[20px]' : 'h-[18px]';
    const compactCountTextClass =
      effectiveTextSize === 'large'
        ? 'text-[11px]'
        : effectiveTextSize === 'medium'
        ? 'text-[10px]'
        : 'text-[9px]';
    const compactEmptyTextClass =
      effectiveTextSize === 'large'
        ? 'text-[13px]'
        : effectiveTextSize === 'medium'
        ? 'text-[11.5px]'
        : 'text-[10px]';

    if (!topCard) {
      return (
        <div
          className={`${compactHeightClass} flex items-center justify-center rounded-lg border border-dashed border-t-border/15 bg-t-table/45 px-1.5 text-center`}
          title={`Empty ${stack.color} stack`}
        >
          {colorBlindMode ? (
            <span className={`inline-flex items-center gap-1 ${compactEmptyTextClass} font-medium text-t-text-faint capitalize`}>
              <ColorShapeMark color={stack.color} size={effectiveTextSize === 'large' ? 12 : 10} />
              <span>{stack.color}</span>
            </span>
          ) : (
            <span className={`${compactEmptyTextClass} font-medium text-t-text-faint capitalize truncate`}>
              {stack.color}
            </span>
          )}
        </div>
      );
    }

    const firstAbility = topCard.abilities[0] ?? null;
    const firstDemandBody = firstAbility
      ? firstAbility.text.replace(/^I DEMAND\s*/i, '')
      : '';

    return (
      <div
        onMouseEnter={() => {
          if (isDogmaTargetable) onDogmaHoverChange?.(true);
        }}
        onMouseLeave={() => {
          if (isDogmaTargetable) onDogmaHoverChange?.(false);
        }}
        className={`relative ${compactHeightClass} flex flex-col justify-between rounded-lg border p-[1px] transition-all ${
          confirmOverlay
            ? 'border-t-highlight ring-2 ring-t-highlight bg-t-stack-active'
            : recommendedHighlight
            ? 'border-[#38BDF8] ring-2 ring-[#38BDF8] shadow-[0_0_12px_rgba(56,189,248,0.45)] bg-t-surface'
            : highlightDouble
            ? 'border-t-highlight-dim/70 outline outline-1 outline-offset-[1.5px] outline-t-highlight-dim/60 bg-t-surface'
            : highlightBorder
            ? 'border-t-highlight-dim/55 bg-t-surface'
            : isDogmaTargetable
            ? 'border-t-border/30 bg-t-surface hover:border-t-highlight/80'
            : 'border-t-border/20 bg-t-surface'
        }`}
      >
        <button
          type="button"
          onClick={handleCardPress}
          style={{ backgroundColor: theme.soft, color: '#1F1A17' }}
          className="group relative w-full text-left rounded-[5px] overflow-hidden border border-[#1F1A17] cursor-pointer hover:brightness-105 transition focus-visible:outline-2 focus-visible:outline-t-highlight flex flex-col flex-1 min-h-0"
          aria-label={
            isDogmaTargetable
              ? `Activate Dogma on ${topCard.name}`
              : `Inspect ${stack.color} stack: ${topCard.name} (${topCard.age}), ${stack.cards.length} cards`
          }
          title={`${topCard.name} (${topCard.age}) · ${stack.cards.length} cards · ${
            coveredCards.length > 0 ? SPLAY_LABELS[stack.splay] : 'Unsplayed'
          }`}
        >
          <div
            className="px-1 py-[1px] flex items-center justify-between gap-1 shrink-0"
            style={{ backgroundColor: theme.header, color: theme.text }}
          >
            <div className="flex items-center gap-1 min-w-0">
              {colorBlindMode && <ColorShapeMark color={stack.color} size={effectiveTextSize === 'large' ? 10 : 8} />}
              <span className={`font-display font-bold ${compactTitleClass} truncate`}>
                {topCard.name}
              </span>
            </div>
            <span
              className={`font-mono-num ${compactAgeClass} font-semibold px-1 py-[1px] rounded bg-black/30 shrink-0 leading-none`}
            >
              {topCard.age}
            </span>
          </div>

          <div
            className={`pl-[1px] pr-0.5 py-[1px] ${compactAbilityTextClass} flex-1 min-h-0 flex items-center gap-[2px] min-w-0 ${
              firstAbility?.isDemand
                ? 'bg-[#21110F] text-[#F5EFE2]'
                : 'bg-[#F5EFE2] text-[#1F1A17]'
            }`}
          >
            {firstAbility ? (
              <>
                <IconGlyph slot={firstAbility.icon} size={compactAbilityIconSize} className="shrink-0" />
                <span className={`${compactAbilityClampClass} min-w-0`}>
                  {firstAbility.isDemand ? (
                    <>
                      <strong className="font-bold text-[#F6C945]">I DEMAND</strong>{' '}
                      <span>
                        <FormattedIconText text={firstDemandBody} />
                      </span>
                    </>
                  ) : (
                    <span>
                      <FormattedIconText text={firstAbility.text} />
                    </span>
                  )}
                </span>
              </>
            ) : (
              <span className="text-[#6E6053] truncate">No dogma effect</span>
            )}
          </div>
        </button>

        <div
          className={`${compactStripHeightClass} flex items-center justify-between gap-0.5 px-[1px] leading-none shrink-0`}
          title={coveredCards.length > 0 ? SPLAY_LABELS[stack.splay] : 'Unsplayed'}
        >
          <div className="flex items-center gap-0.5 flex-1 min-w-0">
            {coveredCards.length > 0 && stack.splay !== 'none' && (
              <SplayArrowIcon direction={stack.splay} size={compactSplayIconSize} />
            )}
            <ExposedIconsStrip exposedIconsList={exposedIconsList} iconSize={compactExposedIconSize} />
          </div>
          <span
            className={`inline-flex items-center gap-[1px] font-mono-num ${compactCountTextClass} text-t-text-sub shrink-0`}
            title={`${stack.cards.length} card${stack.cards.length === 1 ? '' : 's'} in stack`}
          >
            <Layers className="w-2.5 h-2.5" />
            {stack.cards.length}
          </span>
        </div>

        {confirmOverlay && onConfirmAction && (
          <div className="absolute inset-0 z-10 flex items-center justify-center rounded-lg bg-black/55 backdrop-blur-[1px] p-1">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onConfirmAction(e);
              }}
              className="min-h-[32px] px-3 rounded-md bg-t-accent border border-t-table text-t-on-accent text-xs font-bold shadow-lg hover:bg-t-accent-hover cursor-pointer"
            >
              Confirm
            </button>
          </div>
        )}
      </div>
    );
  }

  const stackFixedHeightClass =
    effectiveTextSize === 'large'
      ? ultraCompact
        ? 'h-[204px] sm:h-[218px]'
        : isMobileLayout
        ? 'h-[198px] sm:h-[228px]'
        : 'h-[226px] sm:h-[244px]'
      : effectiveTextSize === 'medium'
      ? ultraCompact
        ? 'h-[170px] sm:h-[182px]'
        : isMobileLayout
        ? 'h-[166px] sm:h-[190px]'
        : 'h-[190px] sm:h-[204px]'
      : ultraCompact
      ? 'h-[142px] sm:h-[148px]'
      : isMobileLayout
      ? 'h-[130px] sm:h-[146px]'
      : 'h-[150px] sm:h-[160px]';

  const iconSize = isMobileLayout
    ? effectiveTextSize === 'large'
      ? 28
      : effectiveTextSize === 'medium'
      ? 25
      : 22
    : effectiveTextSize === 'large'
    ? ultraCompact
      ? 20
      : 24
    : effectiveTextSize === 'medium'
    ? ultraCompact
      ? 17
      : 21
    : ultraCompact
    ? 14
    : 18;

  const exposedIconSize = isMobileLayout
    ? effectiveTextSize === 'large'
      ? 20
      : effectiveTextSize === 'medium'
      ? 19
      : 18
    : ultraCompact
    ? 14
    : 16;

  const boardHeaderTitleClass =
    effectiveTextSize === 'large'
      ? ultraCompact
        ? 'text-[12.5px] sm:text-[13px]'
        : 'text-[14px] sm:text-[14.5px]'
      : effectiveTextSize === 'medium'
      ? ultraCompact
        ? 'text-[11.5px] sm:text-[12px]'
        : 'text-[12.5px] sm:text-[13px]'
      : 'text-[10.5px] sm:text-[11px]';

  const boardHeaderAgeClass =
    effectiveTextSize === 'large'
      ? 'text-xs'
      : effectiveTextSize === 'medium'
      ? 'text-[11px]'
      : 'text-[10px]';

  const boardTlColClass = ultraCompact
    ? 'w-[18px] px-[1px] pt-1'
    : isMobileLayout
    ? effectiveTextSize === 'large'
      ? 'w-8 px-0 pt-0'
      : effectiveTextSize === 'medium'
      ? 'w-7 px-0 pt-0'
      : 'w-6 px-0 pt-0'
    : 'w-6 sm:w-7 px-0.5 pt-1';

  if (!topCard) {
    return (
      <div
        className={`${stackFixedHeightClass} flex flex-col items-center justify-center rounded-lg border border-dashed border-t-border/15 bg-t-table/45 px-1.5 py-1.5 text-center`}
      >
        {colorBlindMode && <ColorShapeMark color={stack.color} size={effectiveTextSize === 'large' ? 13 : 11} />}
        <span
          className={`${colorBlindMode ? 'mt-1' : ''} ${
            effectiveTextSize === 'large'
              ? 'text-[13px]'
              : effectiveTextSize === 'medium'
              ? 'text-[11.5px]'
              : 'text-[10.5px]'
          } font-medium text-t-text-faint capitalize`}
        >
          {stack.color}
        </span>
      </div>
    );
  }

  return (
    <div
      onMouseEnter={() => {
        if (isDogmaTargetable) onDogmaHoverChange?.(true);
      }}
      onMouseLeave={() => {
        if (isDogmaTargetable) onDogmaHoverChange?.(false);
      }}
      className={`relative ${stackFixedHeightClass} flex flex-col rounded-lg border ${
        ultraCompact ? 'p-0.5' : isMobileLayout ? 'px-0.5 py-0' : 'p-1'
      } transition-all ${
        confirmOverlay
          ? 'border-t-highlight ring-2 ring-t-highlight bg-t-stack-active'
          : recommendedHighlight
          ? 'border-[#38BDF8] ring-2 ring-[#38BDF8] shadow-[0_0_12px_rgba(56,189,248,0.45)] bg-t-surface'
          : highlightDouble
          ? 'border-t-highlight-dim/70 outline outline-1 outline-offset-[1.5px] outline-t-highlight-dim/60 bg-t-surface'
          : highlightBorder
          ? 'border-t-highlight-dim/55 bg-t-surface'
          : isDogmaTargetable
          ? 'border-t-border/30 bg-t-surface hover:border-t-highlight/80'
          : 'border-t-border/20 bg-t-surface'
      }`}
    >
      {/* Top Card */}
      <button
        type="button"
        onClick={handleCardPress}
        className="group relative w-full text-left rounded-md overflow-hidden border border-[#1F1A17] cursor-pointer hover:brightness-105 transition focus-visible:outline-2 focus-visible:outline-t-highlight flex flex-col flex-1 min-h-0 justify-between"
        style={{ backgroundColor: theme.soft, color: '#1F1A17' }}
        aria-label={
          isDogmaTargetable
            ? `Activate Dogma on ${topCard.name}`
            : `Inspect ${stack.color} stack (${stack.cards.length} cards, ${SPLAY_LABELS[stack.splay]})`
        }
      >
        <div
          className={`${isMobileLayout ? 'px-1 py-[1px]' : 'px-1.5 py-0.5'} flex items-center justify-between gap-1 shrink-0`}
          style={{ backgroundColor: theme.header, color: '#FFFFFF' }}
        >
          <div className="flex items-center gap-1 min-w-0">
            {colorBlindMode && <ColorShapeMark color={stack.color} size={effectiveTextSize === 'large' ? 11 : 9} />}
            <span className={`font-display font-bold truncate ${boardHeaderTitleClass}`}>
              {topCard.name}
            </span>
          </div>
          <span className={`font-mono-num ${boardHeaderAgeClass} font-semibold bg-black/30 px-1 rounded shrink-0`}>
            {topCard.age}
          </span>
        </div>

        <div className="flex flex-1 min-h-0">
          <div className={`${boardTlColClass} shrink-0 flex flex-col items-center`}>
            <IconGlyph slot={topCard.icons.tl} size={iconSize} />
          </div>
          <div
            className={`flex-1 min-w-0 min-h-0 bg-[#F5EFE2] rounded-bl-[4px] border-l border-b border-[#1F1A17]/15 ${
              ultraCompact ? 'p-0.5' : isMobileLayout ? 'px-1 py-0.5' : 'p-1'
            } overflow-hidden h-full flex flex-col`}
          >
            <AbilityRows
              abilities={topCard.abilities}
              defId={topCard.defId}
              color={topCard.color}
              mode="board"
              cardSize={cardSize}
              textSize={effectiveTextSize}
              ultraCompact={ultraCompact}
              isMobileLayout={isMobileLayout}
            />
          </div>
        </div>

        <div
          className={`flex items-center justify-between shrink-0 ${
            isMobileLayout ? 'px-1 py-0' : 'px-1.5 py-0.5'
          }`}
        >
          <IconGlyph slot={topCard.icons.bl} size={iconSize} />
          <IconGlyph slot={topCard.icons.bc} size={iconSize} />
          <IconGlyph slot={topCard.icons.br} size={iconSize} />
        </div>
      </button>

      {/* Single-line Splay Arrow + Sorted Exposed Icons + Stack Depth Box */}
      <div
        className={`${
          isMobileLayout ? 'mt-0 h-[19px] px-[1px]' : 'mt-[2px] h-[20px] px-0.5'
        } rounded bg-t-table/85 border border-t-border/10 flex items-center justify-between gap-0.5 overflow-hidden shrink-0`}
        title={coveredCards.length > 0 ? SPLAY_LABELS[stack.splay] : 'Unsplayed'}
      >
        <div className="flex items-center gap-0.5 flex-1 min-w-0">
          {coveredCards.length > 0 && stack.splay !== 'none' && (
            <SplayArrowIcon direction={stack.splay} size={ultraCompact ? 13 : isMobileLayout ? 15 : 14} />
          )}
          <ExposedIconsStrip
            exposedIconsList={exposedIconsList}
            iconSize={exposedIconSize}
          />
        </div>
        <span
          className="inline-flex items-center gap-[1px] font-mono-num text-[9px] text-t-text-sub shrink-0"
          title={`${stack.cards.length} card${stack.cards.length === 1 ? '' : 's'} in stack`}
        >
          <Layers className="w-2.5 h-2.5" />
          {stack.cards.length}
        </span>
      </div>

      {confirmOverlay && onConfirmAction && (
        <div className="absolute inset-0 z-10 flex items-center justify-center rounded-lg bg-black/55 backdrop-blur-[1px] p-2">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onConfirmAction(e);
            }}
            className="min-h-[38px] px-3.5 rounded-md bg-t-accent border border-t-table text-t-on-accent text-xs font-bold shadow-lg hover:bg-t-accent-hover cursor-pointer"
          >
            Confirm
          </button>
        </div>
      )}
    </div>
  );
});

export const CardBackChip: React.FC<{ back: CardBack; label?: string }> = ({ back, label }) => (
  <div
    className="inline-flex items-center gap-1.5 rounded border border-t-border/30 bg-t-panel px-2 py-1 text-xs text-t-text"
    title={`Age ${back.age} (${back.set})`}
  >
    <span className="font-mono-num font-bold text-t-highlight">{back.age}</span>
    {label && <span className="text-[11px] text-t-text-sub">{label}</span>}
  </div>
);
