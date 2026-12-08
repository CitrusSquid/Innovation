import { AGE_NAMES, ALL_COLORS, formatIconText, SPECIAL_ACHIEVEMENTS } from './constants';
import type { ChronicleDirection, IconNamesMode, ShowOpponentMovesMode } from './settings';
import type {
  ActionLogEntry,
  Age,
  CardColor,
  CardInstance,
  CardOrderMode,
  DogmaFailureRecord,
  FunctionalIcon,
  GameState,
  GameVariant,
  MatchChronologyEvent,
  PendingPrompt,
  PublicPlayerView,
  RepeatDrawStepEvent,
  SelfExecuteEvent,
  SpecialAchievementDef,
  SpecialAchievementId,
  SpecialAchievementStatus,
  SpecialAchievementStatusMap,
} from './types';

const COLOR_ORDER_INDEX: Record<CardColor, number> = ALL_COLORS.reduce(
  (acc, c, idx) => {
    acc[c] = idx;
    return acc;
  },
  {} as Record<CardColor, number>
);

export type CardAgeSortOrder = 'desc' | 'asc';

/**
 * Sorts cards deterministically by age (high-to-low or low-to-high), then canonical color, then name.
 */
export function sortCardsByAge(
  cards: ReadonlyArray<CardInstance>,
  order: CardAgeSortOrder = 'desc'
): CardInstance[] {
  return [...cards].sort((a, b) => {
    const ageDiff = order === 'desc' ? b.age - a.age : a.age - b.age;
    return (
      ageDiff ||
      COLOR_ORDER_INDEX[a.color] - COLOR_ORDER_INDEX[b.color] ||
      a.name.localeCompare(b.name)
    );
  });
}

export interface SpecialAchievementDisplayRow {
  def: SpecialAchievementDef;
  available: boolean;
  status: SpecialAchievementStatus;
  ownerName: string | null;
  viaCardName: string | null;
}

/**
 * Sorts Special Achievements so available ones come first in canonical order
 * and obtained/junked ones are grouped at the bottom of the list.
 */
export function getSortedSpecialAchievements(
  availableIds: ReadonlyArray<SpecialAchievementId>,
  players: ReadonlyArray<Pick<PublicPlayerView, 'name' | 'achievementBacks'> & { id?: string }>,
  statusMap?: SpecialAchievementStatusMap
): SpecialAchievementDisplayRow[] {
  const availableSet = new Set(availableIds);
  const ownerBySpecial = new Map<
    SpecialAchievementId,
    { playerId: string; playerName: string; viaCardName: string | null }
  >();
  for (const p of players) {
    for (const a of p.achievementBacks) {
      if (a.kind === 'special' && a.specialId) {
        ownerBySpecial.set(a.specialId, {
          playerId: p.id ?? '',
          playerName: p.name,
          viaCardName: a.viaCardName ? formatSpecialAwardCardName(a.viaCardName, a.specialId) : null,
        });
      }
    }
  }

  const all = Object.values(SPECIAL_ACHIEVEMENTS).map<SpecialAchievementDisplayRow>((def) => {
    const owner = ownerBySpecial.get(def.id);
    const status: SpecialAchievementStatus = statusMap
      ? statusMap[def.id]
      : availableSet.has(def.id)
      ? { status: 'available' }
      : owner
      ? { status: 'claimed', playerId: owner.playerId, playerName: owner.playerName }
      : { status: 'junked' };

    return {
      def,
      available: status.status === 'available',
      status,
      ownerName: status.status === 'claimed' ? status.playerName : null,
      viaCardName: status.status === 'claimed' ? owner?.viaCardName ?? null : null,
    };
  });

  const availableRows = all.filter((r) => r.available);
  const unavailableRows = all.filter((r) => !r.available);
  return [...availableRows, ...unavailableRows];
}

export interface ZeroSelectionLabels {
  idleLabel: string;
  confirmLabel: string;
}

/**
 * Computes consistent two-step confirmation labels ('Choose None' vs 'Skip')
 * for optional selection prompts based on card wording and selection multiplicity.
 */
export function getZeroSelectionSkipLabels(
  prompt: Extract<PendingPrompt, { kind: 'choose_cards' | 'choose_color' }>
): ZeroSelectionLabels {
  const subtitle = (prompt.subtitle ?? '').toLowerCase();
  if (prompt.kind === 'choose_cards') {
    const isMultiOptional =
      prompt.max > 1 || /\b(up to|any number)\b/i.test(subtitle);
    if (isMultiOptional) {
      return {
        idleLabel: 'Choose None',
        confirmLabel: 'Confirm Choose None',
      };
    }
    return {
      idleLabel: 'Skip',
      confirmLabel: 'Confirm Skip',
    };
  }

  // choose_color optional prompts (e.g. "You may splay your red or green cards left")
  return {
    idleLabel: 'Skip',
    confirmLabel: 'Confirm Skip',
  };
}

/**
 * Resolves the effective ordering mode for a `choose_order` prompt,
 * falling back to title/subtitle cues for legacy saved states.
 */
export function resolveChooseOrderMode(
  prompt: Extract<PendingPrompt, { kind: 'choose_order' }>
): CardOrderMode {
  if (prompt.orderMode) return prompt.orderMode;
  const text = `${prompt.title} ${prompt.subtitle ?? ''}`;
  if (/\bto Tuck\b|\bfurthest bottom\b/i.test(text)) return 'tuck';
  if (/\bReturn\b/i.test(text)) return 'return';
  return 'meld';
}

/**
 * Resolves whether click order matters on a multi-card `choose_cards` prompt,
 * falling back to title/sourceLabel cues for legacy saved states.
 */
export function resolveChooseCardsOrderMode(
  prompt: Extract<PendingPrompt, { kind: 'choose_cards' }>
): CardOrderMode | 'none' {
  if (prompt.max <= 1 || prompt.candidates.length <= 1) return 'none';
  if (prompt.orderMode) return prompt.orderMode;
  const text = `${prompt.title} ${prompt.sourceLabel}`;
  if (/\bmeld order\b|\bMASONRY\b|\bROAD BUILDING\b/i.test(text)) return 'meld';
  if (/\bLIGHTING\b|\bSUBURBIA\b/i.test(text)) return 'tuck';
  if (
    /\breturn order\b|\bPOTTERY\b|\bTOOLS\b|\bCURRENCY\b|\bDEMOCRACY\b|\bANTIBIOTICS\b|\bQUANTUM THEORY\b|\bHYPERSONICS\b|\bDATABASES\b|\bCLIMATOLOGY\b/i.test(
      text
    )
  ) {
    return 'return';
  }
  return 'none';
}

/**
 * Unambiguous click-order instruction for dedicated `choose_order` prompts.
 */
export function getChooseOrderInstruction(mode: CardOrderMode, cardCount: number): string {
  const lastIdx = Math.max(2, cardCount);
  switch (mode) {
    case 'meld':
      return `Click in meld order: #1 = melded first (goes under) → #${lastIdx} = melded last (ends on top).`;
    case 'tuck':
      return `Click in tuck order: #1 = tucked first (higher in stack) → #${lastIdx} = tucked last (at bottom).`;
    case 'return':
      return `Click in return order: #1 = returned first (higher in deck, drawn sooner) → #${lastIdx} = returned last (at bottom).`;
  }
}

/**
 * Unambiguous inline click-order hint for ordered multi-select `choose_cards` prompts.
 */
export function getChooseCardsOrderHint(mode: CardOrderMode): string {
  switch (mode) {
    case 'meld':
      return 'Click in meld order (#1 = melded first / goes under → last = ends on top)';
    case 'tuck':
      return 'Click in tuck order (#1 = tucked first / higher in stack → last = at bottom)';
    case 'return':
      return 'Click in return order (#1 = returned first / higher in deck → last = at bottom)';
  }
}

export interface GroupedLogItem {
  entry: ActionLogEntry;
  subEntries: ActionLogEntry[];
}

export interface PlayerLogGroup {
  actorId: string;
  actorName: string;
  entries: GroupedLogItem[];
}

export interface TurnLogGroup {
  turn: number;
  players: PlayerLogGroup[];
}

export function formatSpecialAwardCardName(
  rawCardName: string,
  specialId?: SpecialAchievementId
): string {
  const trimmed = rawCardName.trim();
  if (!trimmed) return '';
  if (specialId) {
    const meta = SPECIAL_ACHIEVEMENTS[specialId];
    if (meta.altCardName.toUpperCase() === trimmed.toUpperCase()) {
      return meta.altCardName;
    }
  }
  return trimmed.replace(/\b[A-Za-z]+\b/g, (word) => word[0].toUpperCase() + word.slice(1).toLowerCase());
}

export function groupLogEntries(
  log: ReadonlyArray<ActionLogEntry>,
  directionOrNewestFirst: boolean | ChronicleDirection = 'reverse',
  options?: { useFullChronicle?: boolean; viewerId?: string }
): TurnLogGroup[] {
  const direction: ChronicleDirection =
    typeof directionOrNewestFirst === 'boolean'
      ? directionOrNewestFirst
        ? 'reverse'
        : 'chronological'
      : directionOrNewestFirst;
  const turnsNewestTop = direction !== 'chronological';
  const actionsNewestTop = direction === 'reverse';

  const useFull = options?.useFullChronicle ?? false;
  const filtered = useFull ? log : log.filter((entry) => !entry.fullOnly);
  const byParent = new Map<string, ActionLogEntry[]>();
  const topLevelEntries: ActionLogEntry[] = [];

  for (const rawEntry of filtered) {
    const resolvedMessage = useFull
      ? (rawEntry.fullMessage ?? rawEntry.message)
      : ((options?.viewerId ? rawEntry.viewerMessages?.[options.viewerId] : undefined) ?? rawEntry.message);
    const entry =
      resolvedMessage === rawEntry.message ? rawEntry : { ...rawEntry, message: resolvedMessage };
    if (entry.parentLogId) {
      const children = byParent.get(entry.parentLogId) ?? [];
      children.push(entry);
      byParent.set(entry.parentLogId, children);
    } else {
      topLevelEntries.push(entry);
    }
  }

  const byTurn = new Map<number, ActionLogEntry[]>();
  for (const entry of topLevelEntries) {
    const list = byTurn.get(entry.turn) ?? [];
    list.push(entry);
    byTurn.set(entry.turn, list);
  }

  const turns = Array.from(byTurn.keys()).sort((a, b) => (turnsNewestTop ? b - a : a - b));
  return turns.map((turn) => {
    const turnEntries = byTurn.get(turn) ?? [];
    const orderedEntries = actionsNewestTop ? [...turnEntries].reverse() : turnEntries;
    const playerGroups: PlayerLogGroup[] = [];
    for (const entry of orderedEntries) {
      const rawSubs = byParent.get(entry.id) ?? [];
      const groupedItem: GroupedLogItem = {
        entry,
        subEntries: actionsNewestTop ? [...rawSubs].reverse() : [...rawSubs],
      };
      const last = playerGroups[playerGroups.length - 1];
      if (last && last.actorId === entry.actorId) {
        last.entries.push(groupedItem);
      } else {
        playerGroups.push({
          actorId: entry.actorId,
          actorName: entry.actorName,
          entries: [groupedItem],
        });
      }
    }
    return { turn, players: playerGroups };
  });
}

export interface MatchChroniclePlayerSummary {
  id: string;
  name: string;
  teamId?: string;
  score: number;
  achievements: number;
  highestTopAge: number;
  isWinner: boolean;
}

export function formatMatchChronicleText(params: {
  summary: string;
  reason: string;
  totalTurns: number;
  variant: GameVariant;
  seed?: number;
  players: ReadonlyArray<MatchChroniclePlayerSummary>;
  chronology: ReadonlyArray<MatchChronologyEvent>;
  log: ReadonlyArray<ActionLogEntry>;
  iconNamesMode?: IconNamesMode;
  useOfficialIconNames?: boolean;
  useFullChronicle?: boolean;
}): string {
  const {
    summary,
    reason,
    totalTurns,
    variant,
    seed,
    players,
    chronology,
    log,
    iconNamesMode,
    useOfficialIconNames = false,
    useFullChronicle = true,
  } = params;
  const resolvedIconMode: IconNamesMode =
    iconNamesMode ?? (useOfficialIconNames ? 'official' : 'descriptors');
  const textIconMode: IconNamesMode = resolvedIconMode === 'official' ? 'official' : 'descriptors';
  const variantLabel = variant === '1v1v1' ? '3p FFA' : variant;
  const lines: string[] = [
    'Innovation 4th Edition - Match Chronicle',
    `Variant: ${variantLabel} | Turns: ${totalTurns}${seed !== undefined ? ` | Seed: ${seed}` : ''}`,
    `Result: ${formatIconText(summary, textIconMode)} (${reason.replace(/_/g, ' ')})`,
    '',
    'Final Standings:',
  ];

  for (const p of players) {
    const teamTag = variant === '2v2' && p.teamId ? `[Team ${p.teamId}] ` : '';
    const winTag = p.isWinner ? ' (Winner)' : '';
    lines.push(
      `- ${teamTag}${p.name}${winTag}: ${p.achievements} Ach, ${p.score} Pts, Highest Top Age ${p.highestTopAge}`
    );
  }

  if (chronology.length > 0) {
    lines.push('', 'Key Milestones:');
    for (const ev of chronology) {
      const label = formatIconText(ev.label, textIconMode);
      const text = label.startsWith(ev.playerName)
        ? label
        : `${ev.playerName} · ${label}`;
      lines.push(`- [Turn ${ev.turn}] ${text}`);
    }
  }

  lines.push('', 'Turn-by-Turn Chronicle:');
  const turnGroups = groupLogEntries(log, false, { useFullChronicle });
  for (const tg of turnGroups) {
    lines.push('');
    lines.push(tg.turn === 0 ? '=== Setup ===' : `=== Turn ${tg.turn} ===`);
    for (const pg of tg.players) {
      if (pg.actorId !== 'system') {
        lines.push(`${pg.actorName}:`);
      }
      for (const { entry, subEntries } of pg.entries) {
        const tag = entry.actionTag ? `[${entry.actionTag}] ` : '';
        const msg = formatIconText(entry.message.replace(/\n+/g, ' '), textIconMode);
        lines.push(`  ${tag}${msg}`);
        for (const sub of subEntries) {
          const subTag = sub.actionTag ? `[${sub.actionTag}] ` : '';
          const subMsg = formatIconText(sub.message.replace(/\n+/g, ' '), textIconMode);
          lines.push(`    - ${subTag}${subMsg}`);
        }
      }
    }
  }

  return lines.join('\n') + '\n';
}

export interface AchievementNoticeSummary {
  id: string;
  playerName: string;
  kind: 'standard' | 'special' | 'chain';
  title: string;
  subtitle?: string;
  viaCardName?: string;
  actionLabel?: string;
  isRecap?: boolean;
}

export function collectAchievementIdSet(state: GameState): Set<string> {
  const ids = new Set<string>();
  for (const p of state.players) {
    for (const a of p.achievements) ids.add(a.id);
  }
  return ids;
}

function collectAchievementNoticesFromSeenIds(
  seenIds: ReadonlySet<string>,
  nextState: GameState,
  achievementPopupsEnabled = true
): AchievementNoticeSummary[] {
  if (!achievementPopupsEnabled) return [];
  const notices: AchievementNoticeSummary[] = [];
  for (const p of nextState.players) {
    for (const a of p.achievements) {
      if (seenIds.has(a.id)) continue;
      const actionLabel = nextState.achievementActionLabels?.[a.id];
      if (a.kind === 'special' && a.specialId) {
        const meta = SPECIAL_ACHIEVEMENTS[a.specialId];
        const viaCardName = a.viaCardName
          ? formatSpecialAwardCardName(a.viaCardName, a.specialId)
          : undefined;
        notices.push({
          id: a.id,
          playerName: p.name,
          kind: 'special',
          title: `Special Achievement: ${meta.name}`,
          subtitle: meta.description,
          ...(viaCardName ? { viaCardName } : {}),
          ...(actionLabel ? { actionLabel } : {}),
        });
      } else if (nextState.phase !== 'gameover') {
        if (a.kind === 'chain' && a.age !== undefined) {
          notices.push({
            id: a.id,
            playerName: p.name,
            kind: 'chain',
            title: `Chain Achievement · Age ${a.age}`,
            subtitle: AGE_NAMES[a.age],
            ...(actionLabel ? { actionLabel } : {}),
          });
        } else if (a.age !== undefined) {
          notices.push({
            id: a.id,
            playerName: p.name,
            kind: 'standard',
            title: `Standard Achievement · Age ${a.age}`,
            subtitle: AGE_NAMES[a.age],
            ...(actionLabel ? { actionLabel } : {}),
          });
        }
      }
    }
  }
  return notices;
}

/**
 * Collects newly awarded achievement popup notices between two states.
 * Respects `achievementPopupsEnabled`; when enabled, Special Achievements still pop up on gameover.
 */
export function collectAchievementNotices(
  prevState: GameState,
  nextState: GameState,
  achievementPopupsEnabled = true
): AchievementNoticeSummary[] {
  if (!achievementPopupsEnabled) return [];
  return collectAchievementNoticesFromSeenIds(
    collectAchievementIdSet(prevState),
    nextState,
    achievementPopupsEnabled
  );
}

export interface SequentialPopupBaseline {
  selfExecuteCount: number;
  repeatDrawCount: number;
  seenAchievementIds: ReadonlySet<string>;
}

export type SequentialPopupEvent =
  | { kind: 'self_execute'; seq: number; event: SelfExecuteEvent }
  | { kind: 'repeat_draw'; seq: number; event: RepeatDrawStepEvent }
  | { kind: 'achievement'; seq: number; notice: AchievementNoticeSummary };

export function createSequentialPopupBaseline(state: GameState): SequentialPopupBaseline {
  return {
    selfExecuteCount: state.selfExecuteEvents?.length ?? 0,
    repeatDrawCount: state.repeatDrawEvents?.length ?? 0,
    seenAchievementIds: collectAchievementIdSet(state),
  };
}

/**
 * Collects newly recorded Self-Execute, Repeat-Draw, and Achievement popups since `baseline`,
 * sorted in exact causal chronological order by engine sequence number.
 */
export function collectSequentialPopupEvents(
  baseline: SequentialPopupBaseline,
  nextState: GameState,
  options: {
    showOpponentMoves?: ShowOpponentMovesMode;
    showHumanOpponentMoves?: ShowOpponentMovesMode;
    achievementPopups?: boolean;
    showPlayerTurnPopups?: boolean;
    viewerId?: string;
    suppressPopups?: boolean;
  } = {}
): SequentialPopupEvent[] {
  const {
    showOpponentMoves = 'dogma',
    showHumanOpponentMoves,
    achievementPopups = true,
    showPlayerTurnPopups = true,
    viewerId,
    suppressPopups = false,
  } = options;
  if (suppressPopups) return [];

  const events: SequentialPopupEvent[] = [];

  const newSelfExecutes = (nextState.selfExecuteEvents ?? []).slice(baseline.selfExecuteCount);
  for (const ev of newSelfExecutes) {
    const actorIsAI = nextState.players.find((p) => p.id === ev.actorId)?.isAI ?? false;
    if (actorIsAI) {
      if (showOpponentMoves === 'off') continue;
    } else if (viewerId && ev.actorId !== viewerId) {
      const humanMode = showHumanOpponentMoves ?? showOpponentMoves;
      if (humanMode === 'off') continue;
    }
    events.push({ kind: 'self_execute', seq: ev.seq, event: ev });
  }

  const newRepeatDraws = (nextState.repeatDrawEvents ?? []).slice(baseline.repeatDrawCount);
  for (const ev of newRepeatDraws) {
    const actorIsAI = nextState.players.find((p) => p.id === ev.actorId)?.isAI ?? false;
    // Decision 1 (Option 1B): RepeatDrawModal appears exclusively on active human's own Player Turn.
    if (actorIsAI) continue;
    if (viewerId && ev.actorId !== viewerId) continue;
    if (!showPlayerTurnPopups) continue;
    events.push({
      kind: 'repeat_draw',
      seq: ev.seq ?? Number.MAX_SAFE_INTEGER,
      event: ev,
    });
  }

  const achNotices = collectAchievementNoticesFromSeenIds(
    baseline.seenAchievementIds,
    nextState,
    achievementPopups
  );
  for (const notice of achNotices) {
    events.push({
      kind: 'achievement',
      seq: nextState.achievementPopupSeqs?.[notice.id] ?? Number.MAX_SAFE_INTEGER,
      notice,
    });
  }

  events.sort((a, b) => a.seq - b.seq);
  return events;
}

export interface DogmaFailureNoticeDetail {
  id: string;
  actorId: string;
  actorName: string;
  isDemand: boolean;
  reason: string;
  line: string;
}

export interface DogmaFailureNoticeSummary {
  id: string;
  seq: number;
  kind?: 'failure' | 'info' | 'mixed';
  actionLabel?: string;
  isRecap?: boolean;
  parentLogId: string;
  activatingPlayerId: string;
  activatingPlayerName: string;
  cardDefId: string;
  cardName: string;
  hasDemandFailure: boolean;
  cards?: CardInstance[];
  details: DogmaFailureNoticeDetail[];
}

export interface CompletedDogmaNoticeGroup {
  key: string;
  parentLogId: string;
  activatingPlayerId: string;
  activatingPlayerName: string;
  cardDefId: string;
  cardName: string;
  actionLabel?: string;
  records: DogmaFailureRecord[];
}

/**
 * Claims newly completed notice groups once their activating Dogma has finished.
 */
export function claimCompletedDogmaNoticeGroups(
  state: GameState,
  emittedRecordIds: Set<string>
): CompletedDogmaNoticeGroup[] {
  const events = state.dogmaFailureEvents ?? [];
  if (events.length === 0) return [];

  const activeParentId = state.phase !== 'gameover' ? state.activeDogma?.parentLogId : undefined;
  const grouped = new Map<string, DogmaFailureRecord[]>();

  for (const ev of events) {
    if (emittedRecordIds.has(ev.id)) continue;
    if (activeParentId && ev.parentLogId === activeParentId) continue;
    const key = `${ev.activatingPlayerId}::${ev.parentLogId}`;
    const list = grouped.get(key) ?? [];
    list.push(ev);
    grouped.set(key, list);
  }

  const groups: CompletedDogmaNoticeGroup[] = [];
  for (const [key, records] of grouped.entries()) {
    for (const r of records) {
      emittedRecordIds.add(r.id);
    }
    const first = records[0];
    const activatingPlayer = state.players.find((p) => p.id === first.activatingPlayerId);
    groups.push({
      key,
      parentLogId: first.parentLogId,
      activatingPlayerId: first.activatingPlayerId,
      activatingPlayerName: activatingPlayer?.name ?? 'Player',
      cardDefId: first.cardDefId,
      cardName: first.cardName,
      ...(first.actionLabel ? { actionLabel: first.actionLabel } : {}),
      records,
    });
  }

  return groups;
}

/**
 * Projects a completed Dogma notice group down to a specific human viewer, respecting
 * hidden-information rules, post-prompt clarity, and opponent popup suppression.
 */
export function projectDogmaNoticeGroupForViewer(
  group: CompletedDogmaNoticeGroup,
  viewerId: string | null | undefined,
  options?: {
    includeDirectOpponentSteps?: boolean;
    onlyFailures?: boolean;
  }
): DogmaFailureNoticeSummary | null {
  const onlyFailures = Boolean(options?.onlyFailures);
  const includeDirectOpponentSteps = Boolean(options?.includeDirectOpponentSteps);

  const matched = group.records.filter((r) => {
    const rKind = r.kind ?? 'failure';
    if (onlyFailures && rKind === 'info') return false;
    if (!viewerId || viewerId === group.activatingPlayerId) {
      return rKind === 'info' || r.isDemand || r.stepActorId === group.activatingPlayerId;
    }
    return (
      r.stepActorId === viewerId &&
      (Boolean(r.afterPrompt) || includeDirectOpponentSteps)
    );
  });

  if (matched.length === 0) return null;

  const isActivator = !viewerId || viewerId === group.activatingPlayerId;
  const visibleCards: CardInstance[] = [];
  const seenCardIds = new Set<string>();
  const details: DogmaFailureNoticeDetail[] = [];

  for (const r of matched) {
    const baseText = (viewerId ? r.viewerMessages?.[viewerId] : undefined) ?? r.reason;
    const prefix =
      isActivator && r.stepActorId !== r.activatingPlayerId
        ? `${r.stepActorName}${r.isDemand ? '' : ' (Share)'}: `
        : '';
    details.push({
      id: r.id,
      actorId: r.stepActorId,
      actorName: r.stepActorName,
      isDemand: r.isDemand,
      reason: r.reason,
      line: `${prefix}${baseText}`,
    });

    for (const entry of r.cards ?? []) {
      if (seenCardIds.has(entry.card.instanceId)) continue;
      if (
        !entry.visibleToPlayerIds ||
        (viewerId && entry.visibleToPlayerIds.includes(viewerId))
      ) {
        seenCardIds.add(entry.card.instanceId);
        visibleCards.push(entry.card);
      }
    }
  }

  const seq = matched.reduce((min, r) => Math.min(min, r.seq), matched[0].seq);
  const hasFailure = matched.some((r) => (r.kind ?? 'failure') === 'failure');
  const hasInfo = matched.some((r) => (r.kind ?? 'failure') === 'info');
  const kind: DogmaFailureNoticeSummary['kind'] =
    hasFailure && hasInfo ? 'mixed' : hasInfo ? 'info' : 'failure';

  return {
    id: `notice_${group.key}_${viewerId ?? 'pub'}`,
    seq,
    kind,
    ...(group.actionLabel ? { actionLabel: group.actionLabel } : {}),
    parentLogId: group.parentLogId,
    activatingPlayerId: group.activatingPlayerId,
    activatingPlayerName: group.activatingPlayerName,
    cardDefId: group.cardDefId,
    cardName: group.cardName,
    hasDemandFailure: matched.some((r) => (r.kind ?? 'failure') === 'failure' && r.isDemand),
    ...(visibleCards.length > 0 ? { cards: visibleCards } : {}),
    details,
  };
}

/**
 * Collects un-emitted Dogma failure/no-op records once their activating Dogma
 * has finished, aggregating multiple records from one activation into a single summary.
 */
export function collectCompletedDogmaFailures(
  state: GameState,
  emittedFailureIds: Set<string>
): DogmaFailureNoticeSummary[] {
  const events = state.dogmaFailureEvents ?? [];
  if (events.length === 0) return [];

  const activeParentId = state.phase !== 'gameover' ? state.activeDogma?.parentLogId : undefined;
  const grouped = new Map<string, DogmaFailureRecord[]>();
  for (const ev of events) {
    if ((ev.kind ?? 'failure') === 'info') continue;
    if (emittedFailureIds.has(ev.id)) continue;
    if (activeParentId && ev.parentLogId === activeParentId) continue;
    const key = `${ev.activatingPlayerId}::${ev.parentLogId}`;
    const list = grouped.get(key) ?? [];
    list.push(ev);
    grouped.set(key, list);
  }

  const summaries: DogmaFailureNoticeSummary[] = [];
  for (const [key, records] of grouped.entries()) {
    for (const r of records) {
      emittedFailureIds.add(r.id);
    }
    const first = records[0];
    const activatingPlayer = state.players.find((p) => p.id === first.activatingPlayerId);
    const seq = records.reduce((max, r) => Math.max(max, r.seq), first.seq);
    summaries.push({
      id: `fail_${key}`,
      seq,
      kind: 'failure',
      ...(first.actionLabel ? { actionLabel: first.actionLabel } : {}),
      parentLogId: first.parentLogId,
      activatingPlayerId: first.activatingPlayerId,
      activatingPlayerName: activatingPlayer?.name ?? 'Player',
      cardDefId: first.cardDefId,
      cardName: first.cardName,
      hasDemandFailure: records.some((r) => r.isDemand),
      details: records.map((r) => ({
        id: r.id,
        actorId: r.stepActorId,
        actorName: r.stepActorName,
        isDemand: r.isDemand,
        reason: r.reason,
        line: r.stepActorId !== first.activatingPlayerId ? `${r.stepActorName}: ${r.reason}` : r.reason,
      })),
    });
  }

  summaries.sort((a, b) => a.seq - b.seq);
  return summaries;
}

/**
 * Collects completed informational + failure Card Action Notices for `viewerId`,
 * aggregating entries per Dogma activation cleanly in causal `seq` order.
 */
export function collectCompletedCardActionNotices(
  state: GameState,
  emittedRecordIds: Set<string>,
  viewerId: string | null | undefined,
  options?: {
    includeDirectOpponentSteps?: boolean;
  }
): DogmaFailureNoticeSummary[] {
  const groups = claimCompletedDogmaNoticeGroups(state, emittedRecordIds);
  const summaries: DogmaFailureNoticeSummary[] = [];
  for (const group of groups) {
    const projected = projectDogmaNoticeGroupForViewer(group, viewerId, options);
    if (projected) summaries.push(projected);
  }
  summaries.sort((a, b) => a.seq - b.seq);
  return summaries;
}

export interface DogmaParticipantStatus {
  playerId: string;
  playerName: string;
  iconCount: number;
  highlight: 'blue' | 'yellow' | 'red';
  shortStatus: string;
  statusLabel: string;
}

export interface DogmaParticipantInput {
  id: string;
  name: string;
  teamId: string;
  eliminated: boolean;
  visibleIcons: Record<FunctionalIcon, number>;
}

/**
 * Computes per-player Dogma participation & icon comparison boxes ordered clockwise from `actorId`.
 */
export function computeDogmaParticipantStatuses(
  players: ReadonlyArray<DogmaParticipantInput>,
  actorId: string,
  card: Pick<CardInstance, 'featuredIcon' | 'abilities'>,
  variant: GameVariant
): DogmaParticipantStatus[] {
  const actor = players.find((p) => p.id === actorId);
  if (!actor || card.abilities.length === 0) return [];

  const featuredIcon = card.featuredIcon;
  const actorCount = actor.visibleIcons[featuredIcon];
  const hasNonDemand = card.abilities.some((ab) => !ab.isDemand);
  const hasDemand = card.abilities.some((ab) => ab.isDemand);
  const is2v2 = variant === '2v2';
  const actorIdx = players.findIndex((p) => p.id === actorId);
  const orderedPlayers =
    actorIdx >= 0 ? [...players.slice(actorIdx), ...players.slice(0, actorIdx)] : [...players];

  return orderedPlayers.map((p) => {
    const iconCount = p.visibleIcons[featuredIcon];
    const highlight: DogmaParticipantStatus['highlight'] =
      p.id === actor.id || iconCount === actorCount
        ? 'yellow'
        : iconCount > actorCount
        ? 'blue'
        : 'red';

    if (p.id === actor.id) {
      return {
        playerId: p.id,
        playerName: p.name,
        iconCount,
        highlight,
        shortStatus: 'Active',
        statusLabel: 'Active',
      };
    }
    if (p.eliminated) {
      return {
        playerId: p.id,
        playerName: p.name,
        iconCount,
        highlight,
        shortStatus: 'Out',
        statusLabel: 'Eliminated',
      };
    }
    const isTeammate = is2v2 && p.teamId === actor.teamId;
    const willShare = hasNonDemand && iconCount >= actorCount;
    const isVulnerable = hasDemand && !isTeammate && iconCount < actorCount;
    if (willShare) {
      return {
        playerId: p.id,
        playerName: p.name,
        iconCount,
        highlight,
        shortStatus: 'Share',
        statusLabel: 'Shares effect',
      };
    }
    if (isVulnerable) {
      return {
        playerId: p.id,
        playerName: p.name,
        iconCount,
        highlight,
        shortStatus: 'Vuln',
        statusLabel: 'Vulnerable',
      };
    }
    if (hasDemand && isTeammate) {
      return {
        playerId: p.id,
        playerName: p.name,
        iconCount,
        highlight,
        shortStatus: 'Ally',
        statusLabel: 'Teammate (immune)',
      };
    }
    if (hasDemand && !hasNonDemand) {
      return {
        playerId: p.id,
        playerName: p.name,
        iconCount,
        highlight,
        shortStatus: 'Safe',
        statusLabel: 'Not vulnerable',
      };
    }
    return {
      playerId: p.id,
      playerName: p.name,
      iconCount,
      highlight,
      shortStatus: 'No share',
      statusLabel: 'Does not share',
    };
  });
}

export interface PendingDogmaNoticeTracker {
  parentLogId: string;
  actionLabel?: string;
  actorId: string;
  actorName: string;
  title: string;
  card: CardInstance;
  featuredIcon: FunctionalIcon;
  dogmaParticipants: DogmaParticipantStatus[];
  shownLogIds: Set<string>;
  hasEmittedInitialNotice?: boolean;
  popupBaseline?: SequentialPopupBaseline;
}

/**
 * Resolves whether an opponent Dogma popup should be emitted now or wait for AI prompts to finish,
 * returning unseen sub-entries tied to `tracker.parentLogId`.
 */
export function flushPendingDogmaNotice(
  tracker: PendingDogmaNoticeTracker,
  nextState: GameState,
  options?: {
    excludeSelfExecuteSubEntries?: boolean;
    skipEmitIfOnlyActorId?: string;
    viewerId?: string;
  }
): {
  details: string[] | null;
  done: boolean;
} {
  const nextPrompt = nextState.pendingPrompts[0] ?? null;
  const nextPromptIsHuman = Boolean(
    nextPrompt && !nextState.players.find((p) => p.id === nextPrompt.playerId)?.isAI
  );
  const readyToShow = nextState.activeDogma === null || nextPromptIsHuman;
  if (!readyToShow) {
    return { details: null, done: false };
  }

  const allSubEntries = nextState.log.filter(
    (e) => e.parentLogId === tracker.parentLogId && !tracker.shownLogIds.has(e.id) && !e.fullOnly
  );
  let visibleSubEntries = options?.excludeSelfExecuteSubEntries
    ? allSubEntries.filter((e) => !e.selfExecuteEventId)
    : allSubEntries;

  if (options?.skipEmitIfOnlyActorId && tracker.hasEmittedInitialNotice) {
    visibleSubEntries = visibleSubEntries.filter(
      (e) => e.actorId !== options.skipEmitIfOnlyActorId
    );
  }

  const isFirstEmission = !tracker.hasEmittedInitialNotice && tracker.shownLogIds.size === 0;
  const shouldEmit = isFirstEmission || visibleSubEntries.length > 0;

  for (const entry of allSubEntries) {
    tracker.shownLogIds.add(entry.id);
  }
  if (shouldEmit) {
    tracker.hasEmittedInitialNotice = true;
  }

  return {
    details: shouldEmit
      ? visibleSubEntries.map((e) =>
          (options?.viewerId ? e.viewerMessages?.[options.viewerId] : undefined) ?? e.message
        )
      : null,
    done: nextState.activeDogma === null,
  };
}

export interface PrivacyCurtainContext {
  needsCurtain: boolean;
  actorId: string | null;
  actorName: string;
  phaseLabel: string;
  teamLabel?: string;
  detailLabel?: string;
}

/**
 * Computes pass-and-play Privacy Curtain visibility and secret-free swap context
 * for games with 2+ human players.
 */
export function computePrivacyCurtainContext(
  state: GameState | null,
  revealedHumanId: string | null
): PrivacyCurtainContext {
  if (!state || state.phase === 'gameover') {
    return { needsCurtain: false, actorId: null, actorName: '', phaseLabel: '' };
  }
  const humanPlayers = state.players.filter((p) => !p.isAI);
  if (humanPlayers.length <= 1) {
    return { needsCurtain: false, actorId: null, actorName: '', phaseLabel: '' };
  }

  const activePrompt = state.pendingPrompts[0] ?? null;
  const actorId = activePrompt?.playerId ?? state.players[state.currentPlayerIndex]?.id ?? null;
  const actor = state.players.find((p) => p.id === actorId) ?? null;
  if (!actor || actor.isAI) {
    return { needsCurtain: false, actorId, actorName: actor?.name ?? '', phaseLabel: '' };
  }

  const teamLabel = state.variant === '2v2' ? `Team ${actor.teamId}` : undefined;

  let phaseLabel = `Turn ${state.turnNumber} · Your Turn`;
  let detailLabel: string | undefined;

  if (state.phase === 'setup') {
    phaseLabel = 'Starting Card Selection';
  } else if (activePrompt && state.activeDogma) {
    const activeDogma = state.activeDogma;
    const step = activeDogma.steps[activeDogma.currentStepIndex];
    if (actor.id === activeDogma.activatingPlayerId) {
      phaseLabel = `Turn ${state.turnNumber} · ${activeDogma.sourceCardName}`;
      detailLabel = 'Dogma decision required on your turn.';
    } else if (step?.isDemand) {
      phaseLabel = `Turn ${state.turnNumber} · Demand Decision (${activeDogma.sourceCardName})`;
      detailLabel = 'An opponent is demanding an action from you.';
    } else {
      phaseLabel = `Turn ${state.turnNumber} · Dogma Share (${activeDogma.sourceCardName})`;
      detailLabel = 'You qualify to share this Dogma effect.';
    }
  } else if (state.actionsRemaining === 0 && state.manualEndTurn) {
    phaseLabel = `Turn ${state.turnNumber} · Turn Complete`;
    detailLabel = 'Review outcomes and click End Turn when ready.';
  }

  return {
    needsCurtain: revealedHumanId !== actor.id,
    actorId: actor.id,
    actorName: actor.name,
    phaseLabel,
    teamLabel,
    detailLabel,
  };
}

/**
 * Returns other players ordered clockwise from `viewerId` for mobile Swipe carousel panes:
 * - 1v1: [Opponent #1]
 * - 3p FFA: [Opponent #1, Opponent #2]
 * - 2v2: [Opponent #1 (+1), Ally (+2), Opponent #2 (+3)]
 */
export function getSwipeModeOtherPlayers<T extends { id: string }>(
  players: ReadonlyArray<T>,
  viewerId: string
): T[] {
  const viewerIdx = players.findIndex((p) => p.id === viewerId);
  if (viewerIdx < 0) {
    return players.filter((p) => p.id !== viewerId);
  }
  const ordered: T[] = [];
  for (let offset = 1; offset < players.length; offset++) {
    ordered.push(players[(viewerIdx + offset) % players.length]);
  }
  return ordered;
}
