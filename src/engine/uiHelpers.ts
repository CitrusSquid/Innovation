import { SPECIAL_ACHIEVEMENTS } from './constants';
import type {
  ActionLogEntry,
  GameVariant,
  MatchChronologyEvent,
  PendingPrompt,
  PublicPlayerView,
  SpecialAchievementDef,
  SpecialAchievementId,
  SpecialAchievementStatus,
  SpecialAchievementStatusMap,
} from './types';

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
}): string {
  const { summary, reason, totalTurns, variant, seed, players, chronology, log } = params;
  const variantLabel = variant === '1v1v1' ? '3p FFA' : variant;
  const lines: string[] = [
    'Innovation 4th Edition - Match Chronicle',
    `Variant: ${variantLabel} | Turns: ${totalTurns}${seed !== undefined ? ` | Seed: ${seed}` : ''}`,
    `Result: ${summary} (${reason.replace(/_/g, ' ')})`,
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
      const text = ev.label.startsWith(ev.playerName)
        ? ev.label
        : `${ev.playerName} · ${ev.label}`;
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
        const msg = entry.message.replace(/\n+/g, ' ');
        lines.push(`  ${tag}${msg}`);
        for (const sub of subEntries) {
          const subTag = sub.actionTag ? `[${sub.actionTag}] ` : '';
          const subMsg = sub.message.replace(/\n+/g, ' ');
          lines.push(`    - ${subTag}${subMsg}`);
        }
      }
    }
  }

  return lines.join('\n') + '\n';
}
