import rawBotNamesJson from '../data/botNames.json';
import { normalizeAIBackend, type CanonicalAIBackend } from './tdWeights';
import type { AIBackend } from './types';

type BotNamesConfigShape = Partial<Record<CanonicalAIBackend, unknown>> & {
  expert?: unknown;
  full?: unknown;
  td_full?: unknown;
  hard?: unknown;
  medium?: unknown;
  easy?: unknown;
  very_easy?: unknown;
};

const FALLBACK_NAMES: Record<CanonicalAIBackend, readonly string[]> = {
  td_expert: ['Archivist', 'Oracle', 'Sovereign', 'Architect', 'Visionary', 'Grandmaster', 'Luminary'],
  td_hard: ['Strategist', 'Chancellor', 'Tactician', 'Magistrate', 'Alchemist', 'Cartographer', 'Consul', 'Regent'],
  td_medium: ['Scholar', 'Warden', 'Marshal', 'Governor', 'Artificer', 'Navigator', 'Herald', 'Treasurer'],
  td_easy: ['Curator', 'Scribe', 'Artisan', 'Merchant', 'Steward', 'Chronicler', 'Surveyor', 'Envoy'],
  td_very_easy: ['Apprentice', 'Novice', 'Tinker', 'Acolyte', 'Squire', 'Student', 'Initiate', 'Peddler'],
  heuristic: ['Automaton', 'Clockwork', 'Abacus', 'Relic', 'Pendulum', 'Sundial'],
};

function sanitizeNameList(raw: unknown, fallback: readonly string[]): string[] {
  if (!Array.isArray(raw)) return [...fallback];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(trimmed);
  }
  return cleaned.length > 0 ? cleaned : [...fallback];
}

function buildBotNamePools(config: BotNamesConfigShape): Record<CanonicalAIBackend, readonly string[]> {
  return {
    td_expert: sanitizeNameList(config.td_expert ?? config.expert ?? config.td_full ?? config.full, FALLBACK_NAMES.td_expert),
    td_hard: sanitizeNameList(config.td_hard ?? config.hard, FALLBACK_NAMES.td_hard),
    td_medium: sanitizeNameList(config.td_medium ?? config.medium, FALLBACK_NAMES.td_medium),
    td_easy: sanitizeNameList(config.td_easy ?? config.easy, FALLBACK_NAMES.td_easy),
    td_very_easy: sanitizeNameList(config.td_very_easy ?? config.very_easy, FALLBACK_NAMES.td_very_easy),
    heuristic: sanitizeNameList(config.heuristic, FALLBACK_NAMES.heuristic),
  };
}

export const BOT_NAMES_BY_DIFFICULTY: Readonly<Record<CanonicalAIBackend, readonly string[]>> =
  buildBotNamePools(rawBotNamesJson as BotNamesConfigShape);

export function getBotNamePool(backend?: AIBackend): readonly string[] {
  return BOT_NAMES_BY_DIFFICULTY[normalizeAIBackend(backend)];
}

export function pickRandomBotName(
  backend?: AIBackend,
  excludedNames: Iterable<string> = [],
  randomFn: () => number = Math.random
): string {
  const pool = getBotNamePool(backend);
  const excludedLower = new Set<string>();
  for (const n of excludedNames) {
    const trimmed = n.trim().toLowerCase();
    if (trimmed) excludedLower.add(trimmed);
  }

  const available = pool.filter((name) => !excludedLower.has(name.toLowerCase()));
  if (available.length > 0) {
    const idx = Math.min(available.length - 1, Math.floor(randomFn() * available.length));
    return available[idx];
  }

  // Graceful fallback if the JSON pool has fewer entries than active bots
  const basePool = pool.length > 0 ? pool : ['AI Bot'];
  const startIdx = Math.min(basePool.length - 1, Math.floor(randomFn() * basePool.length));
  for (let suffix = 2; suffix < 100; suffix++) {
    const candidate = `${basePool[startIdx]} ${suffix}`;
    if (!excludedLower.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `AI Bot ${excludedLower.size + 1}`;
}

export function pickInitialBotNamesForSeats(
  backends: readonly AIBackend[],
  isAI: readonly boolean[],
  humanDefaults: readonly string[],
  randomFn: () => number = Math.random
): [string, string, string, string] {
  const used: string[] = [];
  const names: string[] = [];

  for (let i = 0; i < 4; i++) {
    if (!isAI[i]) {
      const humanName = humanDefaults[i] ?? `Player ${i + 1}`;
      names.push(humanName);
      used.push(humanName);
    } else {
      const botName = pickRandomBotName(backends[i], used, randomFn);
      names.push(botName);
      used.push(botName);
    }
  }

  return names as [string, string, string, string];
}
