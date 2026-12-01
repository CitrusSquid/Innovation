import { AGE_NAMES, ALL_COLORS, formatIconText, SPECIAL_ACHIEVEMENTS } from './constants';
import type {
  ActionLogEntry,
  Age,
  CardColor,
  CardInstance,
  FunctionalIcon,
  GameState,
  GameVariant,
  MatchChronologyEvent,
  PendingPrompt,
  PublicPlayerView,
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
  const ownerBySpecial = new Map<SpecialAchievementId, { playerId: string; playerName: string }>();
  for (const p of players) {
    for (const a of p.achievementBacks) {
      if (a.kind === 'special' && a.specialId) {
        ownerBySpecial.set(a.specialId, { playerId: p.id ?? '', playerName: p.name });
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

export function groupLogEntries(
  log: ReadonlyArray<ActionLogEntry>,
  newestFirst = true
): TurnLogGroup[] {
  const byParent = new Map<string, ActionLogEntry[]>();
  const topLevelEntries: ActionLogEntry[] = [];

  for (const entry of log) {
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

  const turns = Array.from(byTurn.keys()).sort((a, b) => (newestFirst ? b - a : a - b));
  return turns.map((turn) => {
    const turnEntries = byTurn.get(turn) ?? [];
    const orderedEntries = newestFirst ? [...turnEntries].reverse() : turnEntries;
    const playerGroups: PlayerLogGroup[] = [];
    for (const entry of orderedEntries) {
      const rawSubs = byParent.get(entry.id) ?? [];
      const groupedItem: GroupedLogItem = {
        entry,
        subEntries: newestFirst ? [...rawSubs].reverse() : [...rawSubs],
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
  useOfficialIconNames?: boolean;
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
    useOfficialIconNames = false,
  } = params;
  const variantLabel = variant === '1v1v1' ? '3p FFA' : variant;
  const lines: string[] = [
    'Innovation 4th Edition - Match Chronicle',
    `Variant: ${variantLabel} | Turns: ${totalTurns}${seed !== undefined ? ` | Seed: ${seed}` : ''}`,
    `Result: ${formatIconText(summary, useOfficialIconNames)} (${reason.replace(/_/g, ' ')})`,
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
      const label = formatIconText(ev.label, useOfficialIconNames);
      const text = label.startsWith(ev.playerName)
        ? label
        : `${ev.playerName} · ${label}`;
      lines.push(`- [Turn ${ev.turn}] ${text}`);
    }
  }

  lines.push('', 'Turn-by-Turn Chronicle:');
  const turnGroups = groupLogEntries(log, false);
  for (const tg of turnGroups) {
    lines.push('');
    lines.push(tg.turn === 0 ? '=== Setup ===' : `=== Turn ${tg.turn} ===`);
    for (const pg of tg.players) {
      if (pg.actorId !== 'system') {
        lines.push(`${pg.actorName}:`);
      }
      for (const { entry, subEntries } of pg.entries) {
        const tag = entry.actionTag ? `[${entry.actionTag}] ` : '';
        const msg = formatIconText(entry.message.replace(/\n+/g, ' '), useOfficialIconNames);
        lines.push(`  ${tag}${msg}`);
        for (const sub of subEntries) {
          const subTag = sub.actionTag ? `[${sub.actionTag}] ` : '';
          const subMsg = formatIconText(sub.message.replace(/\n+/g, ' '), useOfficialIconNames);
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
  const prevIds = new Set<string>();
  for (const p of prevState.players) {
    for (const a of p.achievements) prevIds.add(a.id);
  }
  const notices: AchievementNoticeSummary[] = [];
  for (const p of nextState.players) {
    for (const a of p.achievements) {
      if (prevIds.has(a.id)) continue;
      if (a.kind === 'special' && a.specialId) {
        const meta = SPECIAL_ACHIEVEMENTS[a.specialId];
        notices.push({
          id: a.id,
          playerName: p.name,
          kind: 'special',
          title: `Special Achievement: ${meta.name}`,
          subtitle: meta.description,
        });
      } else if (nextState.phase !== 'gameover') {
        if (a.kind === 'chain' && a.age !== undefined) {
          notices.push({
            id: a.id,
            playerName: p.name,
            kind: 'chain',
            title: `Chain Achievement · Age ${a.age}`,
            subtitle: AGE_NAMES[a.age],
          });
        } else if (a.age !== undefined) {
          notices.push({
            id: a.id,
            playerName: p.name,
            kind: 'standard',
            title: `Standard Achievement · Age ${a.age}`,
            subtitle: AGE_NAMES[a.age],
          });
        }
      }
    }
  }
  return notices;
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
  actorId: string;
  actorName: string;
  title: string;
  card: CardInstance;
  featuredIcon: FunctionalIcon;
  dogmaParticipants: DogmaParticipantStatus[];
  shownLogIds: Set<string>;
}

/**
 * Resolves whether an opponent Dogma popup should be emitted now or wait for AI prompts to finish,
 * returning unseen sub-entries tied to `tracker.parentLogId`.
 */
export function flushPendingDogmaNotice(
  tracker: PendingDogmaNoticeTracker,
  nextState: GameState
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

  const subEntries = nextState.log.filter(
    (e) => e.parentLogId === tracker.parentLogId && !tracker.shownLogIds.has(e.id)
  );
  const shouldEmit = tracker.shownLogIds.size === 0 || subEntries.length > 0;
  for (const entry of subEntries) {
    tracker.shownLogIds.add(entry.id);
  }

  return {
    details: shouldEmit ? subEntries.map((e) => e.message) : null,
    done: nextState.activeDogma === null,
  };
}
