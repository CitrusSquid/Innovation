import { BASE_CARD_DATABASE } from '../data/cards/catalog';
import { ALL_AGES, ALL_COLORS, ALL_FUNCTIONAL_ICONS, EMPIRE_ICONS } from './constants';
import {
  countDemandTopCards,
  countWonderEligibleColors,
  getTopCard,
  getTopCards,
  getVisibleIconCounts,
} from './splay';
import type {
  Age,
  CardColor,
  CardDefinition,
  CardInstance,
  FunctionalIcon,
  GameState,
  GameVariant,
  PlayerBoard,
  PlayerView,
  SplayDirection,
} from './types';

export interface TDFeatureDescriptor {
  index: number;
  block: string;
  name: string;
}

export const TD_FEATURE_VERSION = 4;
export const TD_CARD_COUNT = BASE_CARD_DATABASE.length;

const BLOCK_A_SIZE = 40;
const SLOT0_SIZE = 54;
const OPP_SLOT_1V1_SIZE = 56;
const OPP_SLOT_MULTI_SIZE = 57;
const BLOCK_C_2V2_SIZE = 20;
const BLOCK_D_BASE_NO_ALLY = 130;
const BLOCK_D_2V2 = 131;

export function getTDBaseFeatureSize(variant: GameVariant): number {
  if (variant === '1v1') {
    return BLOCK_A_SIZE + SLOT0_SIZE + OPP_SLOT_1V1_SIZE + BLOCK_D_BASE_NO_ALLY; // 280
  }
  if (variant === '1v1v1') {
    return BLOCK_A_SIZE + SLOT0_SIZE + OPP_SLOT_MULTI_SIZE * 2 + BLOCK_D_BASE_NO_ALLY; // 338
  }
  return BLOCK_A_SIZE + SLOT0_SIZE + OPP_SLOT_MULTI_SIZE * 3 + BLOCK_C_2V2_SIZE + BLOCK_D_2V2; // 416
}

export function getTDEChannelCount(variant: GameVariant): number {
  if (variant === '1v1') return 5;
  if (variant === '1v1v1') return 6;
  return 7;
}

export function getTDInputSize(variant: GameVariant): number {
  return getTDBaseFeatureSize(variant) + TD_CARD_COUNT * getTDEChannelCount(variant);
}

export const TD_BASE_FEATURE_SIZE = getTDBaseFeatureSize('2v2');
export const TD_MAX_INPUT_SIZE = getTDInputSize('2v2');
export const TD_INPUT_SIZE = TD_MAX_INPUT_SIZE;

const CARD_INDEX_BY_DEF_ID: ReadonlyMap<string, number> = new Map(
  BASE_CARD_DATABASE.map((def, i) => [def.id, i])
);

const SPLAY_NORM: Record<SplayDirection, number> = {
  none: 0,
  left: 0.25,
  right: 0.5,
  up: 0.75,
  aslant: 1,
};

const CATALOG_BY_AGE: Record<Age, readonly CardDefinition[]> = ALL_AGES.reduce((acc, age) => {
  acc[age] = BASE_CARD_DATABASE.filter((c) => c.age === age);
  return acc;
}, {} as Record<Age, readonly CardDefinition[]>);

const AGE_CARD_CAPACITY: Record<Age, number> = ALL_AGES.reduce((acc, age) => {
  acc[age] = age === 1 ? 15 : 10;
  return acc;
}, {} as Record<Age, number>);

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function sumAllIcons(counts: Record<FunctionalIcon, number>): number {
  let s = 0;
  for (const ic of ALL_FUNCTIONAL_ICONS) s += counts[ic];
  return s;
}

function scoreBacksTotal(backs: ReadonlyArray<{ age: Age }>): number {
  let s = 0;
  for (const b of backs) s += b.age;
  return s;
}

interface TDNPlayerSlot {
  id: string;
  teamId: string;
  eliminated: boolean;
  board: PlayerBoard;
  visibleIcons: Record<FunctionalIcon, number>;
  highestTopAge: number;
  scoreTotal: number;
  handCount: number;
  handAges: ReadonlyArray<Age>;
  achievementCount: number;
}

interface TDNContext {
  viewerId: string;
  currentPlayerId: string;
  variant: GameVariant;
  turnNumber: number;
  actionsRemaining: number;
  achievementTarget: number;
  standardAges: ReadonlyArray<Age>;
  availableSpecialAchievements: ReadonlyArray<string>;
  deckCounts: Record<Age, number>;
  viewerHand: ReadonlyArray<CardInstance>;
  viewerScorePile: ReadonlyArray<CardInstance>;
  viewerAchievements: ReadonlyArray<{ card?: CardInstance }>;
  slots: TDNPlayerSlot[];
}

function collectSeenDefIdsFromContext(ctx: TDNContext): Set<string> {
  const seen = new Set<string>();
  for (const p of ctx.slots) {
    for (const c of ALL_COLORS) {
      for (const card of p.board[c].cards) {
        seen.add(card.defId);
      }
    }
  }
  for (const card of ctx.viewerHand) seen.add(card.defId);
  for (const card of ctx.viewerScorePile) seen.add(card.defId);
  for (const ach of ctx.viewerAchievements) {
    if (ach.card) seen.add(ach.card.defId);
  }
  return seen;
}

function countReadyStandardAchFromAges(
  score: number,
  highestTopAge: number,
  standardAges: ReadonlyArray<Age>
): number {
  let ready = 0;
  for (const age of standardAges) {
    if (score >= age * 5 && highestTopAge >= age) ready += 1;
  }
  return ready;
}

function collectRotatedActiveSlots(
  players: ReadonlyArray<TDNPlayerSlot>,
  viewerId: string,
  variant: GameVariant
): TDNPlayerSlot[] {
  const viewerIdx = players.findIndex((p) => p.id === viewerId);
  const self = viewerIdx >= 0 ? players[viewerIdx] : players[0];
  if (!self) return [];

  if (variant === '1v1') {
    const opp = players.find((p) => p.id !== self.id);
    return opp ? [self, opp] : [self];
  }

  if (variant === '1v1v1') {
    const ordered: TDNPlayerSlot[] = [self];
    for (let off = 1; off < players.length; off++) {
      ordered.push(players[(viewerIdx + off) % players.length]);
    }
    return ordered.slice(0, 3);
  }

  // 2v2: [Self, Ally, Next clockwise Opp, Other Opp]
  const ally = players.find((p) => p.id !== self.id && p.teamId === self.teamId);
  const opps: TDNPlayerSlot[] = [];
  for (let off = 1; off < players.length; off++) {
    const cand = players[(viewerIdx + off) % players.length];
    if (cand.teamId !== self.teamId) opps.push(cand);
  }
  const res: TDNPlayerSlot[] = [self];
  if (ally) res.push(ally);
  if (opps[0]) res.push(opps[0]);
  if (opps[1]) res.push(opps[1]);
  return res;
}

function writeCompactSlotFeatures(
  out: Float32Array,
  offset: number,
  slot: TDNPlayerSlot,
  isSelf: boolean,
  ctx: TDNContext,
  selfIcons: Record<FunctionalIcon, number>
): number {
  let idx = offset;
  const slotScore = slot.scoreTotal;
  const slotIcons = slot.visibleIcons;
  const slotTopAge = slot.highestTopAge;

  let handSum = 0;
  let handTechAbove = 0;
  for (let i = 0; i < slot.handAges.length; i++) {
    const age = slot.handAges[i];
    handSum += age;
    if (age > slotTopAge) handTechAbove += 1;
  }
  const meanHandAge = slot.handAges.length > 0 ? handSum / slot.handAges.length : 0;

  if (!isSelf && ctx.variant !== '1v1') {
    out[idx++] = slot.eliminated ? 1 : 0;
  }

  out[idx++] = clamp(slotScore / 40, 0, 1.5);
  out[idx++] = clamp(slot.achievementCount / Math.max(1, ctx.achievementTarget), 0, 1.5);
  out[idx++] = clamp(slotTopAge / 11, 0, 1);
  out[idx++] = clamp(slot.handCount / 10, 0, 1.5);
  out[idx++] = clamp(meanHandAge / 11, 0, 1);
  out[idx++] = clamp(handTechAbove / 5, 0, 1.2);
  for (const ic of ALL_FUNCTIONAL_ICONS) {
    out[idx++] = clamp(slotIcons[ic] / 12, 0, 1.5);
  }

  const slotOpponents = ctx.slots.filter(
    (p) => !p.eliminated && p.id !== slot.id && (ctx.variant !== '2v2' || p.teamId !== slot.teamId)
  );
  let vulnerableCount = 0;
  let shareCount = 0;

  // Per color board stack: 8 features * 5 = 40
  for (const color of ALL_COLORS) {
    const stack = slot.board[color];
    const top = getTopCard(stack);
    if (!top) {
      idx += 8;
      continue;
    }

    let minAge = top.age;
    let maxAge = top.age;
    for (const c of stack.cards) {
      if (c.age < minAge) minAge = c.age;
      if (c.age > maxAge) maxAge = c.age;
    }

    const fi = top.featuredIcon;
    const myCountForFi = slotIcons[fi];
    const maxOppForFi = slotOpponents.reduce((m, o) => Math.max(m, o.visibleIcons[fi]), 0);
    const hasMajority = myCountForFi > maxOppForFi ? 1 : 0;
    const hasDemand = top.abilities.some((a) => a.isDemand) ? 1 : 0;
    const hasNonDemand = top.abilities.some((a) => !a.isDemand) ? 1 : 0;

    if (!isSelf) {
      if (slotIcons[fi] < selfIcons[fi]) vulnerableCount += 1;
      else shareCount += 1;
    }

    out[idx++] = 1; // hasTop
    out[idx++] = clamp(top.age / 11, 0, 1);
    out[idx++] = clamp(stack.cards.length / 6, 0, 1.5);
    out[idx++] = SPLAY_NORM[stack.splay];
    out[idx++] = hasMajority;
    out[idx++] = hasDemand;
    out[idx++] = hasNonDemand;
    out[idx++] = clamp((maxAge - minAge) / 10, 0, 1);
  }

  out[idx++] = clamp(
    countReadyStandardAchFromAges(slotScore, slotTopAge, ctx.standardAges) / 5,
    0,
    1.2
  );

  if (!isSelf) {
    out[idx++] = clamp(vulnerableCount / 5, 0, 1);
    out[idx++] = clamp(shareCount / 5, 0, 1);
  }

  return idx;
}

function extractTDFeaturesFromContext(ctx: TDNContext, target?: Float32Array): Float32Array {
  const inputSize = getTDInputSize(ctx.variant);
  const out =
    target && target.length >= inputSize
      ? target.length === inputSize
        ? target
        : target.subarray(0, inputSize)
      : new Float32Array(inputSize);
  out.fill(0);

  const selfSlot = ctx.slots.find((p) => p.id === ctx.viewerId) ?? ctx.slots[0];
  const selfIcons = selfSlot.visibleIcons;
  const selfScore = selfSlot.scoreTotal;
  const selfAch = selfSlot.achievementCount;
  const selfTopAge = selfSlot.highestTopAge;
  const selfTotalIcons = sumAllIcons(selfIcons);

  const opponents = ctx.slots.filter(
    (p) =>
      p.id !== ctx.viewerId &&
      !p.eliminated &&
      (ctx.variant !== '2v2' || p.teamId !== selfSlot.teamId)
  );
  const ally =
    ctx.variant === '2v2'
      ? ctx.slots.find(
          (p) => p.id !== ctx.viewerId && !p.eliminated && p.teamId === selfSlot.teamId
        ) ?? null
      : null;

  let maxOppScore = 0;
  let maxOppAch = 0;
  let maxOppTopAge = 0;
  let maxOppIcons = 0;
  for (const opp of opponents) {
    if (opp.scoreTotal > maxOppScore) maxOppScore = opp.scoreTotal;
    if (opp.achievementCount > maxOppAch) maxOppAch = opp.achievementCount;
    if (opp.highestTopAge > maxOppTopAge) maxOppTopAge = opp.highestTopAge;
    const ic = sumAllIcons(opp.visibleIcons);
    if (ic > maxOppIcons) maxOppIcons = ic;
  }

  let idx = 0;

  // --- Block A: Global & Relative Match Context (40 features) ---
  out[idx++] = clamp(ctx.turnNumber / 40, 0, 1.5);
  out[idx++] = clamp(ctx.actionsRemaining / 2, 0, 1);

  out[idx++] = clamp(selfScore / 40, 0, 1.5);
  out[idx++] = clamp(selfAch / Math.max(1, ctx.achievementTarget), 0, 1.5);
  out[idx++] = clamp(selfTopAge / 11, 0, 1);
  out[idx++] = clamp(ctx.viewerHand.length / 10, 0, 1.5);
  const selfReadyAch = countReadyStandardAchFromAges(selfScore, selfTopAge, ctx.standardAges);
  out[idx++] = clamp(selfReadyAch / 5, 0, 1.2);

  for (const ic of ALL_FUNCTIONAL_ICONS) {
    out[idx++] = clamp(selfIcons[ic] / 12, 0, 1.5);
  }

  const stdCount = ctx.standardAges.length;
  let minStdAge = 11;
  let maxStdAge = 0;
  for (const age of ctx.standardAges) {
    if (age < minStdAge) minStdAge = age;
    if (age > maxStdAge) maxStdAge = age;
  }
  out[idx++] = clamp(stdCount / 10, 0, 1);
  out[idx++] = stdCount > 0 ? minStdAge / 11 : 1;
  out[idx++] = stdCount > 0 ? maxStdAge / 11 : 0;
  out[idx++] = clamp(ctx.availableSpecialAchievements.length / 5, 0, 1);

  // 5 individual special-achievement readiness channels
  const availSpecial = new Set(ctx.availableSpecialAchievements);
  out[idx++] = availSpecial.has('monument')
    ? clamp(countDemandTopCards(selfSlot.board) / 4, 0, 1)
    : 0;
  if (availSpecial.has('empire')) {
    let met = 0;
    for (const ic of EMPIRE_ICONS) met += Math.min(1, selfIcons[ic] / 3);
    out[idx++] = met / 6;
  } else {
    out[idx++] = 0;
  }
  out[idx++] = availSpecial.has('world') ? clamp(selfIcons.clock / 12, 0, 1) : 0;
  out[idx++] = availSpecial.has('wonder')
    ? clamp(countWonderEligibleColors(selfSlot.board) / 5, 0, 1)
    : 0;
  if (availSpecial.has('universe')) {
    let high = 0;
    for (const col of ALL_COLORS) {
      const top = getTopCard(selfSlot.board[col]);
      if (top && top.age >= 8) high += 1;
    }
    out[idx++] = clamp(high / 5, 0, 1);
  } else {
    out[idx++] = 0;
  }

  for (const age of ALL_AGES) {
    out[idx++] = clamp((ctx.deckCounts[age] ?? 0) / AGE_CARD_CAPACITY[age], 0, 1);
  }

  const nextAchCost = stdCount > 0 ? minStdAge * 5 : 55;
  const allyScoreTotal = ally ? ally.scoreTotal : 0;
  const selfTeamScore = ctx.variant === '2v2' ? selfScore + allyScoreTotal : selfScore;
  const oppTeamScore =
    ctx.variant === '2v2'
      ? opponents.reduce((s, o) => s + o.scoreTotal, 0)
      : maxOppScore;
  out[idx++] = clamp((selfTeamScore - oppTeamScore) / (ctx.variant === '2v2' ? 50 : 30), -1.5, 1.5);
  out[idx++] = clamp((selfAch - maxOppAch) / Math.max(1, ctx.achievementTarget), -1, 1);
  out[idx++] = clamp((selfTopAge - maxOppTopAge) / 10, -1, 1);
  out[idx++] = clamp((selfTotalIcons - maxOppIcons) / 15, -1.5, 1.5);
  out[idx++] = stdCount > 0 ? clamp((selfScore - nextAchCost) / 20, -1.5, 1.5) : 0;
  out[idx++] = stdCount > 0 ? clamp((maxOppScore - nextAchCost) / 20, -1.5, 1.5) : 0;

  // --- Block B: Compact Active Player Slots ---
  const activeSlots = collectRotatedActiveSlots(ctx.slots, ctx.viewerId, ctx.variant);
  for (let s = 0; s < activeSlots.length; s++) {
    idx = writeCompactSlotFeatures(out, idx, activeSlots[s], s === 0, ctx, selfIcons);
  }

  // --- Block C: 2v2 Team & Ally Synergy Features (20 features in 2v2 only) ---
  if (ctx.variant === '2v2') {
    const allyAch = ally ? ally.achievementCount : 0;
    const allyScore = ally ? ally.scoreTotal : 0;
    const allyTopAge = ally ? ally.highestTopAge : 0;
    const allyIcons = ally ? ally.visibleIcons : null;

    const teamAch = selfAch + allyAch;
    const oppTeamAch = opponents.reduce((s, o) => s + o.achievementCount, 0);

    out[idx++] = clamp(teamAch / 4, 0, 1.5);
    out[idx++] = clamp(teamAch / 6, 0, 1.2);
    out[idx++] = clamp(oppTeamAch / 4, 0, 1.5);
    out[idx++] = clamp(oppTeamAch / 6, 0, 1.2);
    out[idx++] = clamp((teamAch - oppTeamAch) / 4, -1.5, 1.5);

    out[idx++] = clamp(allyScore / Math.max(5, nextAchCost), 0, 1.5);
    out[idx++] = clamp(Math.max(0, nextAchCost - allyScore) / 25, 0, 1.5);
    out[idx++] = stdCount > 0 && allyScore >= nextAchCost && allyTopAge >= minStdAge ? 1 : 0;
    out[idx++] = ally
      ? clamp(countReadyStandardAchFromAges(allyScore, allyTopAge, ctx.standardAges) / 5, 0, 1.2)
      : 0;
    out[idx++] = clamp(selfScore / Math.max(5, nextAchCost), 0, 1.5);

    for (const color of ALL_COLORS) {
      const top = getTopCard(selfSlot.board[color]);
      if (!top || !allyIcons || top.abilities.length === 0) {
        out[idx++] = 0;
        out[idx++] = 0;
        continue;
      }
      const fi = top.featuredIcon;
      const hasNonDemand = top.abilities.some((a) => !a.isDemand);
      const selfCount = selfIcons[fi];
      const allyCount = allyIcons[fi];
      const maxOppCount = opponents.reduce((m, o) => Math.max(m, o.visibleIcons[fi]), 0);
      out[idx++] = hasNonDemand && allyCount >= selfCount && maxOppCount < selfCount ? 1 : 0;
      out[idx++] = allyCount >= selfCount && maxOppCount <= selfCount ? 1 : 0;
    }
  }

  // --- Block D: Hand, Icon Margin Thresholds, Unseen Pool, Tactical Flags, Turn Ownership ---
  const handAgeCounts = new Float32Array(12);
  let handTechUp = 0;
  let handEmptyColor = 0;
  let handSplayMatch = 0;
  let handStale = 0;
  let bestHandAge = 0;
  const handColorCounts: Record<CardColor, number> = {
    red: 0,
    yellow: 0,
    green: 0,
    blue: 0,
    purple: 0,
  };

  for (const c of ctx.viewerHand) {
    handAgeCounts[c.age] += 1;
    handColorCounts[c.color] += 1;
    if (c.age > bestHandAge) bestHandAge = c.age;
    if (c.age > selfTopAge) handTechUp += 1;
    if (c.age <= selfTopAge - 3) handStale += 1;
    if (selfSlot.board[c.color].cards.length === 0) handEmptyColor += 1;
    else handSplayMatch += 1;
  }

  for (const age of ALL_AGES) {
    out[idx++] = clamp(handAgeCounts[age] / 4, 0, 1.5);
  }
  out[idx++] = clamp(handTechUp / 4, 0, 1.5);
  out[idx++] = clamp(handEmptyColor / 5, 0, 1);
  out[idx++] = clamp(handSplayMatch / 5, 0, 1.2);
  out[idx++] = clamp(Math.max(0, ctx.viewerHand.length - 4) / 5, 0, 1.5);
  out[idx++] = clamp(handStale / 4, 0, 1.5);

  for (const col of ALL_COLORS) {
    out[idx++] = clamp(handColorCounts[col] / 4, 0, 1.5);
  }

  const oppApproachingAge4 = opponents.some(
    (o) => o.highestTopAge >= 3 || o.handAges.some((age) => age >= 4)
  );
  const myTopIds = new Set(getTopCards(selfSlot.board).map((c) => c.defId));
  const myHandIds = new Set(ctx.viewerHand.map((c) => c.defId));
  const hasGunpowderRisk =
    oppApproachingAge4 &&
    ALL_COLORS.some((c) => {
      const t = getTopCard(selfSlot.board[c]);
      return (
        t !== null &&
        (t.icons.tl === 'tower' ||
          t.icons.bl === 'tower' ||
          t.icons.bc === 'tower' ||
          t.icons.br === 'tower')
      );
    });
  const hasMasonryMonument =
    (myTopIds.has('B006') || myHandIds.has('B006')) && selfSlot.board.red.cards.length === 3;
  const hasSelfServiceLive = myTopIds.has('B101') || myHandIds.has('B101');
  const hasAltWinLive =
    myTopIds.has('B084') ||
    myHandIds.has('B084') ||
    myTopIds.has('B090') ||
    myHandIds.has('B090') ||
    hasSelfServiceLive ||
    myTopIds.has('B102') ||
    myHandIds.has('B102') ||
    myTopIds.has('B106') ||
    myHandIds.has('B106') ||
    myTopIds.has('B113') ||
    myHandIds.has('B113');
  const spaceTrafficActive =
    myTopIds.has('B111') ||
    myHandIds.has('B111') ||
    oppsHasTop(opponents, 'B111');
  const hasSpaceTrafficRisk =
    spaceTrafficActive &&
    ALL_COLORS.some((col) => selfSlot.board[col].cards[0]?.age === 11);

  out[idx++] = hasGunpowderRisk ? 1 : 0;
  out[idx++] = hasMasonryMonument ? 1 : 0;
  out[idx++] = hasAltWinLive ? 1 : 0;
  out[idx++] = hasSelfServiceLive ? 1 : 0;
  out[idx++] = hasSpaceTrafficRisk ? 1 : 0;
  out[idx++] = clamp(bestHandAge / 11, 0, 1);

  // D2: Icon balance + exact -1/0/+1 sharing/demand thresholds across all 7 icons (35)
  for (const ic of ALL_FUNCTIONAL_ICONS) {
    const oppMax = opponents.reduce((m, o) => Math.max(m, o.visibleIcons[ic]), 0);
    const selfVal = selfIcons[ic];
    out[idx++] = clamp((selfVal - oppMax) / 8, -1.5, 1.5);
    out[idx++] = selfVal > oppMax ? 1 : 0;
    out[idx++] = selfVal === oppMax && oppMax > 0 ? 1 : 0;
    out[idx++] = oppMax - selfVal === 1 ? 1 : 0;
    out[idx++] = oppMax > selfVal ? clamp((oppMax - selfVal) / 8, 0, 1.5) : 0;
  }

  // D3: Unseen Pool Probabilities across Ages 1..11 (55)
  const seen = collectSeenDefIdsFromContext(ctx);
  const oppHandAgeCounts = new Float32Array(12);
  for (const opp of opponents) {
    for (const age of opp.handAges) {
      oppHandAgeCounts[age] += 1;
    }
  }

  for (const age of ALL_AGES) {
    const allInAge = CATALOG_BY_AGE[age];
    const cap = AGE_CARD_CAPACITY[age];
    let unseenCount = 0;
    let demandCount = 0;
    let emptyColorMatchCount = 0;

    for (const def of allInAge) {
      if (seen.has(def.id)) continue;
      unseenCount += 1;
      if (def.abilities.some((a) => a.isDemand)) demandCount += 1;
      if (selfSlot.board[def.color].cards.length === 0) {
        emptyColorMatchCount += 1;
      }
    }

    const denom = Math.max(1, unseenCount);
    out[idx++] = clamp(unseenCount / cap, 0, 1);
    out[idx++] = unseenCount > 0 ? demandCount / denom : 0;
    out[idx++] = unseenCount > 0 ? emptyColorMatchCount / denom : 0;
    out[idx++] = clamp(oppHandAgeCounts[age] / denom, 0, 1);
    out[idx++] = clamp((ctx.deckCounts[age] ?? 0) / denom, 0, 1);
  }

  // D4: Tactical & Endgame Flags (10)
  let unsplayedMultiStacks = 0;
  for (const col of ALL_COLORS) {
    const st = selfSlot.board[col];
    if (st.cards.length >= 2 && st.splay === 'none') unsplayedMultiStacks += 1;
  }
  const oppReadyNow = opponents.some(
    (o) => countReadyStandardAchFromAges(o.scoreTotal, o.highestTopAge, ctx.standardAges) > 0
  );

  out[idx++] = clamp(unsplayedMultiStacks / 5, 0, 1);
  out[idx++] = ctx.viewerHand.some((c) => c.age >= 4) ? 1 : 0;
  out[idx++] = oppReadyNow ? 1 : 0;
  out[idx++] = selfReadyAch > 0 ? 1 : 0;
  out[idx++] = stdCount > 0 && selfScore < nextAchCost && nextAchCost - selfScore <= 5 ? 1 : 0;
  out[idx++] = stdCount > 0 && maxOppScore < nextAchCost && nextAchCost - maxOppScore <= 5 ? 1 : 0;
  out[idx++] =
    (ctx.variant === '2v2' ? selfAch + (ally?.achievementCount ?? 0) : selfAch) >=
    ctx.achievementTarget - 1
      ? 1
      : 0;
  out[idx++] =
    (ctx.variant === '2v2'
      ? opponents.reduce((s, o) => s + o.achievementCount, 0)
      : maxOppAch) >=
    ctx.achievementTarget - 1
      ? 1
      : 0;
  out[idx++] = (ctx.deckCounts[11] ?? 0) <= 2 ? 1 : 0;
  out[idx++] = selfTeamScore > oppTeamScore ? 1 : 0;

  // D5: Turn-ownership & active-player action signals (3 in 1v1/1v1v1, 4 in 2v2)
  const isViewerTurn = ctx.currentPlayerId === ctx.viewerId;
  const isAllyTurn = Boolean(ally && ctx.currentPlayerId === ally.id);
  out[idx++] = isViewerTurn ? 1 : 0;
  if (ctx.variant === '2v2') {
    out[idx++] = isAllyTurn ? 1 : 0;
  }
  out[idx++] = isViewerTurn ? clamp(ctx.actionsRemaining / 2, 0, 1) : 0;
  out[idx++] = !isViewerTurn ? clamp(ctx.actionsRemaining / 2, 0, 1) : 0;

  // --- Block E: Compact Per-Variant Sparse Card-Identity Channels ---
  const writeStackCardIds = (
    board: PlayerBoard,
    topOffset: number | null,
    stackOffset: number | null,
    unsplayedWeight = 0.35
  ) => {
    for (const color of ALL_COLORS) {
      const stack = board[color];
      const len = stack.cards.length;
      if (len === 0) continue;
      if (topOffset !== null) {
        const topIdx = CARD_INDEX_BY_DEF_ID.get(stack.cards[len - 1].defId);
        if (topIdx !== undefined) {
          out[topOffset + topIdx] = 1;
        }
      }
      if (stackOffset !== null && len > 1) {
        const weight = stack.splay !== 'none' ? 1 : unsplayedWeight;
        for (let c = 0; c < len - 1; c++) {
          const cardIdx = CARD_INDEX_BY_DEF_ID.get(stack.cards[c].defId);
          if (cardIdx !== undefined && weight > out[stackOffset + cardIdx]) {
            out[stackOffset + cardIdx] = weight;
          }
        }
      }
    }
  };

  const chSelfTop = idx;
  const chSelfStack = chSelfTop + TD_CARD_COUNT;
  const chSelfHand = chSelfStack + TD_CARD_COUNT;
  const chPrimaryOppTop = chSelfHand + TD_CARD_COUNT;

  writeStackCardIds(selfSlot.board, chSelfTop, chSelfStack, 0.35);

  for (const card of ctx.viewerHand) {
    const cardIdx = CARD_INDEX_BY_DEF_ID.get(card.defId);
    if (cardIdx !== undefined) {
      out[chSelfHand + cardIdx] = 1;
    }
  }

  if (ctx.variant === '1v1') {
    const chOppStack = chPrimaryOppTop + TD_CARD_COUNT;
    const primaryOpp = activeSlots[1];
    if (primaryOpp && !primaryOpp.eliminated) {
      writeStackCardIds(primaryOpp.board, chPrimaryOppTop, chOppStack, 0.35);
    }
  } else if (ctx.variant === '1v1v1') {
    const chOtherOppTop = chPrimaryOppTop + TD_CARD_COUNT;
    const chOppsStack = chOtherOppTop + TD_CARD_COUNT;
    const primaryOpp = activeSlots[1];
    if (primaryOpp && !primaryOpp.eliminated) {
      writeStackCardIds(primaryOpp.board, chPrimaryOppTop, chOppsStack, 0.35);
    }
    const otherOpp = activeSlots[2];
    if (otherOpp && !otherOpp.eliminated) {
      writeStackCardIds(otherOpp.board, chOtherOppTop, chOppsStack, 0.35);
    }
  } else {
    const chOtherOppTop = chPrimaryOppTop + TD_CARD_COUNT;
    const chOppsStack = chOtherOppTop + TD_CARD_COUNT;
    const chAllyBoard = chOppsStack + TD_CARD_COUNT;
    const allySlot = activeSlots.find((s) => s.id !== selfSlot.id && s.teamId === selfSlot.teamId);
    if (allySlot && !allySlot.eliminated) {
      writeStackCardIds(allySlot.board, chAllyBoard, chAllyBoard, 0.35);
    }
    const oppSlots = activeSlots.filter((s) => s.teamId !== selfSlot.teamId);
    if (oppSlots[0] && !oppSlots[0].eliminated) {
      writeStackCardIds(oppSlots[0].board, chPrimaryOppTop, chOppsStack, 0.35);
    }
    if (oppSlots[1] && !oppSlots[1].eliminated) {
      writeStackCardIds(oppSlots[1].board, chOtherOppTop, chOppsStack, 0.35);
    }
  }

  return out;
}

function oppsHasTop(opponents: ReadonlyArray<TDNPlayerSlot>, defId: string): boolean {
  for (const o of opponents) {
    for (const c of getTopCards(o.board)) {
      if (c.defId === defId) return true;
    }
  }
  return false;
}

/**
 * Extracts a compact per-variant v4 normalized feature vector strictly from fair-play `PlayerView`.
 */
export function extractTDFeatures(view: PlayerView, target?: Float32Array): Float32Array {
  const slots: TDNPlayerSlot[] = view.players.map((p) => {
    const isSelf = p.id === view.viewerId;
    return {
      id: p.id,
      teamId: p.teamId,
      eliminated: p.eliminated,
      board: p.board,
      visibleIcons: isSelf ? view.viewer.visibleIcons : p.visibleIcons,
      highestTopAge: isSelf ? view.viewer.highestTopAge : p.highestTopAge,
      scoreTotal: isSelf ? view.viewer.scoreTotal : scoreBacksTotal(p.scoreBacks),
      handCount: isSelf ? view.viewer.hand.length : p.handCount,
      handAges: isSelf
        ? view.viewer.hand.map((c) => c.age)
        : p.handBacks.map((b) => b.age),
      achievementCount: p.achievementCount,
    };
  });

  return extractTDFeaturesFromContext(
    {
      viewerId: view.viewerId,
      currentPlayerId: view.currentPlayerId,
      variant: view.variant,
      turnNumber: view.turnNumber,
      actionsRemaining: view.actionsRemaining,
      achievementTarget: view.achievementTarget,
      standardAges: view.standardAchievementBacks.map((b) => b.age),
      availableSpecialAchievements: view.availableSpecialAchievements,
      deckCounts: view.deckCounts,
      viewerHand: view.viewer.hand,
      viewerScorePile: view.viewer.scorePile,
      viewerAchievements: view.viewer.achievements,
      slots,
    },
    target
  );
}

/**
 * Zero-projection fair-play feature extractor directly over `GameState` for high-speed
 * training/search leaf evaluation. Reads strictly the same visible zones as `extractTDFeatures`.
 */
export function extractTDFeaturesFromState(
  state: GameState,
  viewerId: string,
  target?: Float32Array
): Float32Array {
  const viewer = state.players.find((p) => p.id === viewerId);
  if (!viewer) {
    throw new Error(`Unknown viewerId: ${viewerId}`);
  }

  const deckCounts = {} as Record<Age, number>;
  for (const age of ALL_AGES) {
    deckCounts[age] = state.decks[age].length;
  }

  const slots: TDNPlayerSlot[] = state.players.map((p) => {
    let highest: Age | 0 = 0;
    for (const color of ALL_COLORS) {
      const top = getTopCard(p.board[color]);
      if (top && top.age > highest) highest = top.age;
    }
    return {
      id: p.id,
      teamId: p.teamId,
      eliminated: p.eliminated,
      board: p.board,
      visibleIcons: getVisibleIconCounts(p.board),
      highestTopAge: highest,
      scoreTotal: scoreBacksTotal(p.scorePile),
      handCount: p.hand.length,
      handAges: p.hand.map((c) => c.age),
      achievementCount: p.achievements.length,
    };
  });

  return extractTDFeaturesFromContext(
    {
      viewerId,
      currentPlayerId: state.players[state.currentPlayerIndex]?.id ?? viewerId,
      variant: state.variant,
      turnNumber: state.turnNumber,
      actionsRemaining: state.actionsRemaining,
      achievementTarget: state.achievementTarget,
      standardAges: state.standardAchievements.map((c) => c.age),
      availableSpecialAchievements: state.availableSpecialAchievements,
      deckCounts,
      viewerHand: viewer.hand,
      viewerScorePile: viewer.scorePile,
      viewerAchievements: viewer.achievements,
      slots,
    },
    target
  );
}

/**
 * Enumerates every compact v4 input slot for `variant` in the exact order written
 * by `extractTDFeaturesFromContext`.
 */
export function getTDFeatureDescriptors(variant: GameVariant = '2v2'): TDFeatureDescriptor[] {
  const out: TDFeatureDescriptor[] = [];
  const push = (block: string, name: string) => {
    out.push({
      index: out.length,
      block,
      name,
    });
  };

  // Block A (40)
  push('A', 'turn_number');
  push('A', 'actions_remaining');
  push('A', 'self_score');
  push('A', 'self_achievements');
  push('A', 'self_highest_top_age');
  push('A', 'self_hand_count');
  push('A', 'self_ready_std_ach');
  for (const ic of ALL_FUNCTIONAL_ICONS) push('A', `self_icon_${ic}`);
  push('A', 'std_ach_remaining');
  push('A', 'min_std_ach_age');
  push('A', 'max_std_ach_age');
  push('A', 'avail_special_ach_count');
  push('A', 'special_readiness_monument');
  push('A', 'special_readiness_empire');
  push('A', 'special_readiness_world');
  push('A', 'special_readiness_wonder');
  push('A', 'special_readiness_universe');
  for (const age of ALL_AGES) push('A', `deck_ratio_age_${age}`);
  push('A', 'score_diff_vs_max_opp');
  push('A', 'ach_diff_vs_max_opp');
  push('A', 'top_age_diff_vs_max_opp');
  push('A', 'total_icon_diff_vs_max_opp');
  push('A', 'self_score_to_next_ach');
  push('A', 'opp_score_to_next_ach');

  // Block B (active slots only)
  const slotNames =
    variant === '1v1'
      ? ['slot0_self', 'slot1_opp']
      : variant === '1v1v1'
      ? ['slot0_self', 'slot1_opp1', 'slot2_opp2']
      : ['slot0_self', 'slot1_ally', 'slot2_opp1', 'slot3_opp2'];

  for (let s = 0; s < slotNames.length; s++) {
    const prefix = slotNames[s];
    const block = `B${s}`;
    const isSelf = s === 0;
    if (!isSelf && variant !== '1v1') {
      push(block, `${prefix}_eliminated`);
    }
    push(block, `${prefix}_score`);
    push(block, `${prefix}_achievements`);
    push(block, `${prefix}_highest_top_age`);
    push(block, `${prefix}_hand_count`);
    push(block, `${prefix}_mean_hand_age`);
    push(block, `${prefix}_hand_tech_above`);
    for (const ic of ALL_FUNCTIONAL_ICONS) push(block, `${prefix}_icon_${ic}`);
    for (const color of ALL_COLORS) {
      push(block, `${prefix}_${color}_has_top`);
      push(block, `${prefix}_${color}_top_age`);
      push(block, `${prefix}_${color}_stack_size`);
      push(block, `${prefix}_${color}_splay`);
      push(block, `${prefix}_${color}_has_majority`);
      push(block, `${prefix}_${color}_has_demand`);
      push(block, `${prefix}_${color}_has_non_demand`);
      push(block, `${prefix}_${color}_age_spread`);
    }
    push(block, `${prefix}_ready_std_ach`);
    if (!isSelf) {
      push(block, `${prefix}_vulnerable_count`);
      push(block, `${prefix}_share_count`);
    }
  }

  // Block C (2v2 only)
  if (variant === '2v2') {
    push('C', 'team_ach_div4');
    push('C', 'team_ach_div6');
    push('C', 'opp_team_ach_div4');
    push('C', 'opp_team_ach_div6');
    push('C', 'team_ach_diff');
    push('C', 'ally_score_to_next_ach');
    push('C', 'ally_score_gap_to_next_ach');
    push('C', 'ally_can_claim_next_ach');
    push('C', 'ally_ready_std_ach');
    push('C', 'self_score_to_next_ach');
    for (const color of ALL_COLORS) {
      push('C', `ally_strict_aligned_${color}`);
      push('C', `ally_not_outgunned_${color}`);
    }
  }

  // Block D
  for (const age of ALL_AGES) push('D1', `hand_age_count_${age}`);
  push('D1', 'hand_tech_up');
  push('D1', 'hand_empty_color');
  push('D1', 'hand_splay_match');
  push('D1', 'hand_excess_over_4');
  push('D1', 'hand_stale');
  for (const col of ALL_COLORS) push('D1', `hand_color_count_${col}`);
  push('D1', 'has_gunpowder_risk');
  push('D1', 'has_masonry_monument');
  push('D1', 'has_alt_win_live');
  push('D1', 'has_self_service_live');
  push('D1', 'has_space_traffic_risk');
  push('D1', 'best_hand_age');

  for (const ic of ALL_FUNCTIONAL_ICONS) {
    push('D2', `icon_diff_${ic}`);
    push('D2', `icon_has_majority_${ic}`);
    push('D2', `icon_tied_${ic}`);
    push('D2', `icon_deficit_1_${ic}`);
    push('D2', `icon_deficit_${ic}`);
  }

  for (const age of ALL_AGES) {
    push('D3', `unseen_ratio_age_${age}`);
    push('D3', `unseen_demand_ratio_age_${age}`);
    push('D3', `unseen_empty_color_ratio_age_${age}`);
    push('D3', `unseen_opp_hand_ratio_age_${age}`);
    push('D3', `unseen_deck_ratio_age_${age}`);
  }

  push('D4', 'unsplayed_multi_stacks');
  push('D4', 'has_age4_plus_in_hand');
  push('D4', 'opp_ready_std_ach');
  push('D4', 'self_has_ready_std_ach');
  push('D4', 'self_within_5_of_next_ach');
  push('D4', 'opp_within_5_of_next_ach');
  push('D4', 'self_match_point');
  push('D4', 'opp_match_point');
  push('D4', 'age_12_draw_imminent');
  push('D4', 'leads_score_for_age12');

  push('D5', 'is_viewer_turn');
  if (variant === '2v2') {
    push('D5', 'is_ally_turn');
  }
  push('D5', 'self_actions_remaining');
  push('D5', 'other_actions_remaining');

  // Block E
  const channels =
    variant === '1v1'
      ? [
          { block: 'E0', prefix: 'self_top' },
          { block: 'E1', prefix: 'self_stack' },
          { block: 'E2', prefix: 'self_hand' },
          { block: 'E3', prefix: 'primary_opp_top' },
          { block: 'E5', prefix: 'opps_stack' },
        ]
      : variant === '1v1v1'
      ? [
          { block: 'E0', prefix: 'self_top' },
          { block: 'E1', prefix: 'self_stack' },
          { block: 'E2', prefix: 'self_hand' },
          { block: 'E3', prefix: 'primary_opp_top' },
          { block: 'E4', prefix: 'other_opp_top' },
          { block: 'E5', prefix: 'opps_stack' },
        ]
      : [
          { block: 'E0', prefix: 'self_top' },
          { block: 'E1', prefix: 'self_stack' },
          { block: 'E2', prefix: 'self_hand' },
          { block: 'E3', prefix: 'primary_opp_top' },
          { block: 'E4', prefix: 'other_opp_top' },
          { block: 'E5', prefix: 'opps_stack' },
          { block: 'E6', prefix: 'ally_board' },
        ];

  for (const ch of channels) {
    for (const def of BASE_CARD_DATABASE) {
      push(ch.block, `${ch.prefix}_${def.id}_${def.name}`);
    }
  }

  return out;
}
