import assert from 'node:assert/strict';
import test from 'node:test';
import { allocateAbilityLineClamps } from '../components/CardView';
import { BASE_CARD_DATABASE, instantiateCard } from '../data/cards/catalog';
import { CHANGELOG_ENTRIES, getLatestChangelogVersion, LATEST_VERSION } from '../data/changelog';
import {
  BOT_NAMES_BY_DIFFICULTY,
  pickInitialBotNamesForSeats,
  pickRandomBotName,
} from './botNames';
import {
  formatAgeBadgesSummary,
  formatAgeNoticeSummary,
  formatIconText,
  getIconLabels,
  SPECIAL_ACHIEVEMENTS,
  tokenizeIconText,
} from './constants';
import {
  debugSwapHumanAndAI,
  debugTakeOverPlayer,
  debugTriggerEndGame,
  debugUpdateMatchSeats,
} from './debug';
import {
  applyAction,
  createGame,
  setGameAiAssistanceMode,
  setGameUndoMode,
} from './engine';
import { buildGraphAnnotations } from '../utils/matchGraphRenderer';
import {
  claimSpecialAchievement,
  cloneGameState,
  getCurrentActionLabel,
  meldCardInstance,
  scoreCardInstance,
} from './keywords';
import { projectPlayerView } from './playerView';
import {
  type ChronicleDirection,
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
  shouldShowPlayerTurnPopups,
} from './settings';
import {
  clearUndoHistory,
  deserializeGameState,
  loadLastMatchSetup,
  loadUndoHistory,
  saveLastMatchSetup,
  saveUndoHistory,
  serializeGameState,
} from './storage';
import { COLOR_SCHEME_OPTIONS, getColorSchemeOption } from './themes';
import type { ActionLogEntry, GameState, PendingPrompt, SpecialAchievementId } from './types';
import {
  claimCompletedDogmaNoticeGroups,
  collectAchievementNotices,
  collectCompletedCardActionNotices,
  collectCompletedDogmaFailures,
  collectSequentialPopupEvents,
  computeDogmaParticipantStatuses,
  computePrivacyCurtainContext,
  createSequentialPopupBaseline,
  flushPendingDogmaNotice,
  formatMatchChronicleText,
  formatSpecialAwardCardName,
  getChooseCardsOrderHint,
  getChooseOrderInstruction,
  getSortedSpecialAchievements,
  getSwipeModeOtherPlayers,
  getZeroSelectionSkipLabels,
  groupLogEntries,
  projectDogmaNoticeGroupForViewer,
  resolveChooseCardsOrderMode,
  resolveChooseOrderMode,
  sortCardsByAge,
  type PendingDogmaNoticeTracker,
} from './uiHelpers';
import { sanitizeStandaloneHtml } from '../utils/offlineExport';

function getCardDefById(id: string) {
  const def = BASE_CARD_DATABASE.find((c) => c.id === id);
  if (!def) throw new Error(`Card def not found: ${id}`);
  return def;
}

function makePlayingState(seed = 42, fastSimulation = false): GameState {
  const base = createGame({
    variant: '1v1',
    controlMode: 'vs_ai',
    playerNames: ['Alice', 'Bob'],
    seed,
  });
  const p0 = base.players[0];
  const p1 = base.players[1];
  const s1 = applyAction(base, {
    type: 'setup_meld',
    playerId: p0.id,
    cardInstanceId: p0.hand[0].instanceId,
  });
  const s2 = applyAction(s1, {
    type: 'setup_meld',
    playerId: p1.id,
    cardInstanceId: p1.hand[0].instanceId,
  });
  return {
    ...s2,
    currentPlayerIndex: 0,
    actionsRemaining: 2,
    fastSimulation,
  };
}

test('getSortedSpecialAchievements places available first and claimed/junked at bottom with alt cards', () => {
  const available: SpecialAchievementId[] = ['world', 'wonder'];
  const rows = getSortedSpecialAchievements(available, [
    {
      name: 'Alice',
      achievementBacks: [
        { id: 'a1', kind: 'special', specialId: 'monument' },
        { id: 'a2', kind: 'standard', age: 1 },
      ],
    },
    {
      name: 'Bob',
      achievementBacks: [{ id: 'a3', kind: 'special', specialId: 'empire' }],
    },
  ]);

  assert.equal(rows.length, 5);
  assert.deepEqual(
    rows.slice(0, 2).map((r) => r.def.id),
    ['world', 'wonder']
  );
  assert.equal(rows[0].available, true);
  assert.equal(rows[1].available, true);

  const unavailable = rows.slice(2);
  assert.ok(unavailable.every((r) => !r.available));
  assert.equal(unavailable.find((r) => r.def.id === 'monument')?.ownerName, 'Alice');
  assert.equal(unavailable.find((r) => r.def.id === 'monument')?.status.status, 'claimed');
  assert.equal(unavailable.find((r) => r.def.id === 'empire')?.ownerName, 'Bob');
  assert.equal(unavailable.find((r) => r.def.id === 'universe')?.ownerName, null);
  assert.equal(unavailable.find((r) => r.def.id === 'universe')?.status.status, 'junked');

  for (const row of rows) {
    assert.ok(row.def.altCardName.length > 0);
    assert.ok(row.def.altCardAge >= 1 && row.def.altCardAge <= 5);
  }
});

test('getZeroSelectionSkipLabels distinguishes Choose None vs Skip based on prompt multiplicity and wording', () => {
  const multiPrompt: Extract<PendingPrompt, { kind: 'choose_cards' }> = {
    id: 'p1',
    playerId: 'p0',
    kind: 'choose_cards',
    title: 'Pottery',
    subtitle: 'You may return up to three cards from your hand.',
    sourceLabel: 'Your Hand',
    candidates: [],
    min: 0,
    max: 3,
    allowSkip: true,
  };
  assert.deepEqual(getZeroSelectionSkipLabels(multiPrompt), {
    idleLabel: 'Choose None',
    confirmLabel: 'Confirm Choose None',
  });

  const singleOptionalPrompt: Extract<PendingPrompt, { kind: 'choose_cards' }> = {
    id: 'p2',
    playerId: 'p0',
    kind: 'choose_cards',
    title: 'Agriculture',
    subtitle: 'You may return a card from your hand.',
    sourceLabel: 'Your Hand',
    candidates: [],
    min: 0,
    max: 1,
    allowSkip: true,
  };
  assert.deepEqual(getZeroSelectionSkipLabels(singleOptionalPrompt), {
    idleLabel: 'Skip',
    confirmLabel: 'Confirm Skip',
  });

  const colorPrompt: Extract<PendingPrompt, { kind: 'choose_color' }> = {
    id: 'p3',
    playerId: 'p0',
    kind: 'choose_color',
    title: 'Philosophy',
    subtitle: 'You may splay left any one color of your cards.',
    options: ['red', 'blue'],
    allowSkip: true,
  };
  assert.deepEqual(getZeroSelectionSkipLabels(colorPrompt), {
    idleLabel: 'Skip',
    confirmLabel: 'Confirm Skip',
  });
});

test('Metalworking emits single summarized CardActionNotice and skips during fastSimulation', () => {
  const state = makePlayingState(101, false);
  const p0 = state.players[0];
  const p1 = state.players[1];

  // Clear opponent board so Bob does not share Metalworking
  for (const c of ['red', 'yellow', 'green', 'blue', 'purple'] as const) {
    p1.board[c] = { color: c, cards: [], splay: 'none' };
  }

  // Place Metalworking (B002, red, tower) on Alice's red stack
  const metalworking = instantiateCard(getCardDefById('B002'));
  p0.board.red = { color: 'red', cards: [metalworking], splay: 'none' };

  // Stack Age 1 deck so top draw has tower (Archery B001), second draw has tower (Masonry B006), third has no tower (Writing B012)
  state.decks[1] = [
    instantiateCard(getCardDefById('B001')),
    instantiateCard(getCardDefById('B006')),
    instantiateCard(getCardDefById('B012')),
    ...state.decks[1],
  ];

  const after = applyAction(state, { type: 'dogma', playerId: p0.id, color: 'red' });
  assert.equal(after.repeatDrawEvents?.length ?? 0, 0);
  const p0Notices = collectCompletedCardActionNotices(after, new Set(), p0.id);
  assert.equal(p0Notices.length, 1);
  assert.equal(p0Notices[0].cardDefId, 'B002');
  assert.ok(p0Notices[0].details[0].line.includes('ARCHERY [1]'));
  assert.ok(p0Notices[0].details[0].line.includes('MASONRY [1]'));
  assert.ok(p0Notices[0].details[0].line.includes('WRITING [1]'));

  const p1Notices = collectCompletedCardActionNotices(after, new Set(), p1.id);
  assert.equal(p1Notices.length, 0);
  const mwPublicLog = after.log.find((e) => e.message.includes('([1], [1])'));
  assert.ok(mwPublicLog);
  assert.ok(!mwPublicLog.message.includes('ARCHERY'));

  // Verify fastSimulation suppresses notice records
  const fastState = makePlayingState(101, true);
  for (const c of ['red', 'yellow', 'green', 'blue', 'purple'] as const) {
    fastState.players[1].board[c] = { color: c, cards: [], splay: 'none' };
  }
  fastState.players[0].board.red = {
    color: 'red',
    cards: [instantiateCard(getCardDefById('B002'))],
    splay: 'none',
  };
  fastState.decks[1] = [
    instantiateCard(getCardDefById('B001')),
    instantiateCard(getCardDefById('B012')),
  ];
  const fastAfter = applyAction(fastState, {
    type: 'dogma',
    playerId: fastState.players[0].id,
    color: 'red',
  });
  assert.equal(fastAfter.dogmaFailureEvents?.length ?? 0, 0);
});

test('Colonialism emits single summarized CardActionNotice for tucked Age 3 cards', () => {
  const state = makePlayingState(202, false);
  const p0 = state.players[0];
  const p1 = state.players[1];

  for (const c of ['red', 'yellow', 'green', 'blue', 'purple'] as const) {
    p1.board[c] = { color: c, cards: [], splay: 'none' };
  }

  p0.board.red = {
    color: 'red',
    cards: [instantiateCard(getCardDefById('B036'))],
    splay: 'none',
  };

  // B029 Medicine has crown (repeats), B026 Engineering has no crown (stops)
  state.decks[3] = [
    instantiateCard(getCardDefById('B029')),
    instantiateCard(getCardDefById('B026')),
    ...state.decks[3],
  ];

  const after = applyAction(state, { type: 'dogma', playerId: p0.id, color: 'red' });
  assert.equal(after.repeatDrawEvents?.length ?? 0, 0);
  const notices = collectCompletedCardActionNotices(after, new Set(), p0.id);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].cardDefId, 'B036');
  assert.ok(notices[0].details[0].line.includes('MEDICINE [3]'));
  assert.ok(notices[0].details[0].line.includes('ENGINEERING [3]'));
});

test('Astronomy emits single summarized CardActionNotice when drawing green/blue cards and stopping on other colors', () => {
  const state = makePlayingState(303, false);
  const p0 = state.players[0];
  const p1 = state.players[1];

  for (const c of ['red', 'yellow', 'green', 'blue', 'purple'] as const) {
    p1.board[c] = { color: c, cards: [], splay: 'none' };
  }

  p0.board.purple = {
    color: 'purple',
    cards: [instantiateCard(getCardDefById('B054'))],
    splay: 'none',
  };

  // Age 6: B062 Atomic Theory (blue -> repeats), B056 Industrialization (red -> stops)
  state.decks[6] = [
    instantiateCard(getCardDefById('B062')),
    instantiateCard(getCardDefById('B056')),
    ...state.decks[6],
  ];

  const after = applyAction(state, { type: 'dogma', playerId: p0.id, color: 'purple' });
  assert.equal(after.repeatDrawEvents?.length ?? 0, 0);
  const notices = collectCompletedCardActionNotices(after, new Set(), p0.id);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].cardDefId, 'B054');
  assert.ok(notices[0].details[0].line.includes('ATOMIC THEORY [6]'));
  assert.ok(notices[0].details[0].line.includes('INDUSTRIALIZATION [6]'));
});

test('cloneGameState keeps dogmaFailureEvents immutable across consecutive Dogma actions', () => {
  const state = makePlayingState(404, false);
  const p0 = state.players[0];
  const p1 = state.players[1];

  for (const c of ['red', 'yellow', 'green', 'blue', 'purple'] as const) {
    p1.board[c] = { color: c, cards: [], splay: 'none' };
  }
  p0.board.red = {
    color: 'red',
    cards: [instantiateCard(getCardDefById('B002'))],
    splay: 'none',
  };
  state.decks[1] = [
    instantiateCard(getCardDefById('B012')),
    instantiateCard(getCardDefById('B012')),
    ...state.decks[1],
  ];

  const afterFirst = applyAction(state, { type: 'dogma', playerId: p0.id, color: 'red' });
  const firstLen = afterFirst.dogmaFailureEvents?.length ?? 0;
  assert.equal(firstLen, 1);

  const snapshot = cloneGameState(afterFirst);
  const afterSecond = applyAction(afterFirst, { type: 'dogma', playerId: p0.id, color: 'red' });
  assert.equal(afterFirst.dogmaFailureEvents?.length, firstLen);
  assert.equal(snapshot.dogmaFailureEvents?.length, firstLen);
  assert.equal(afterSecond.dogmaFailureEvents?.length, firstLen + 1);
});

test('debugTriggerEndGame handles 2v2 teams cleanly for win and lose', () => {
  const base = createGame({
    variant: '2v2',
    controlMode: 'vs_ai',
    playerNames: ['P1', 'P2', 'P3', 'P4'],
    playerIsAI: [false, true, true, true],
    seed: 77,
  });

  const won = debugTriggerEndGame(base, 'p1', 'win');
  assert.equal(won.phase, 'gameover');
  assert.equal(won.victory?.winnerTeamId, 'A');
  assert.deepEqual(won.victory?.winnerPlayerIds, ['p1', 'p3']);

  const lost = debugTriggerEndGame(base, 'p1', 'lose');
  assert.equal(lost.phase, 'gameover');
  assert.equal(lost.victory?.winnerTeamId, 'B');
  assert.deepEqual(lost.victory?.winnerPlayerIds, ['p2', 'p4']);
});

test('DEFAULT_SETTINGS locks debug tools by default', () => {
  assert.equal(DEFAULT_SETTINGS.debugUnlocked, false);
});

test('groupLogEntries supports newest-first and oldest-first ordering across turns, entries, and sub-entries', () => {
  const log: ActionLogEntry[] = [
    { id: 'l0', turn: 0, actorId: 'system', actorName: 'System', message: 'Setup' },
    { id: 'l1', turn: 1, actorId: 'p1', actorName: 'Alice', message: 'Dogma Oars' },
    { id: 'l1a', turn: 1, actorId: 'p2', actorName: 'Bob', message: 'Bob drew', parentLogId: 'l1' },
    { id: 'l1b', turn: 1, actorId: 'p1', actorName: 'Alice', message: 'Alice drew', parentLogId: 'l1' },
    { id: 'l2', turn: 1, actorId: 'p1', actorName: 'Alice', message: 'Draw [1]' },
    { id: 'l3', turn: 2, actorId: 'p2', actorName: 'Bob', message: 'Meld Wheel' },
  ];

  const newest = groupLogEntries(log, true);
  assert.deepEqual(
    newest.map((t) => t.turn),
    [2, 1, 0]
  );
  assert.deepEqual(
    newest[1].players[0].entries.map((e) => e.entry.id),
    ['l2', 'l1']
  );
  assert.deepEqual(
    newest[1].players[0].entries[1].subEntries.map((s) => s.id),
    ['l1a', 'l1b']
  );

  const oldest = groupLogEntries(log, false);
  assert.deepEqual(
    oldest.map((t) => t.turn),
    [0, 1, 2]
  );
  assert.deepEqual(
    oldest[1].players[0].entries.map((e) => e.entry.id),
    ['l1', 'l2']
  );
  assert.deepEqual(
    oldest[1].players[0].entries[0].subEntries.map((s) => s.id),
    ['l1a', 'l1b']
  );
});

test('sanitizeStandaloneHtml removes manifest and apple-touch-icon links while keeping inline favicon', () => {
  const html = [
    '<!doctype html><html><head>',
    '<link rel="manifest" href="./manifest.webmanifest" />',
    '<link rel="apple-touch-icon" href="./icons/apple-touch-icon.png" />',
    '<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%3E%3C/svg%3E" />',
    '</head><body></body></html>',
  ].join('\n');

  const cleaned = sanitizeStandaloneHtml(html);
  assert.equal(cleaned.includes('manifest.webmanifest'), false);
  assert.equal(cleaned.includes('apple-touch-icon'), false);
  assert.equal(cleaned.includes('data:image/svg+xml'), true);
});

test('LATEST_VERSION reads dynamically from the first changelog entry', () => {
  assert.ok(CHANGELOG_ENTRIES.length > 0);
  assert.equal(LATEST_VERSION, CHANGELOG_ENTRIES[0].version);
  assert.equal(
    getLatestChangelogVersion([
      { version: 'v2.0.1', summary: 'Next' },
      { version: '1.8.1', summary: 'Prev' },
    ]),
    'v2.0.1'
  );
});

test('botNames assigns difficulty-specific pools and unique names for multiple bots', () => {
  assert.ok(BOT_NAMES_BY_DIFFICULTY.td_expert.includes('Archivist'));
  assert.ok(BOT_NAMES_BY_DIFFICULTY.td_hard.includes('Strategist'));
  assert.ok(BOT_NAMES_BY_DIFFICULTY.td_medium.includes('Scholar'));
  assert.ok(BOT_NAMES_BY_DIFFICULTY.td_easy.includes('Curator'));
  assert.ok(BOT_NAMES_BY_DIFFICULTY.td_very_easy.includes('Apprentice'));
  assert.ok(BOT_NAMES_BY_DIFFICULTY.heuristic.includes('Automaton'));

  const picked = pickInitialBotNamesForSeats(
    ['td_hard', 'td_hard', 'td_hard', 'td_hard'],
    [true, true, true, true],
    ['Player 1', 'Player 2', 'Player 3', 'Player 4'],
    () => 0
  );
  assert.equal(new Set(picked).size, 4);
  for (const name of picked) {
    assert.ok(BOT_NAMES_BY_DIFFICULTY.td_hard.includes(name));
  }

  const allHeuristicExcluded = [...BOT_NAMES_BY_DIFFICULTY.heuristic];
  const fallbackName = pickRandomBotName('heuristic', allHeuristicExcluded, () => 0);
  assert.ok(!allHeuristicExcluded.includes(fallbackName));
});

test('formatMatchChronicleText formats standings, milestones, and chronological log entries', () => {
  const txt = formatMatchChronicleText({
    summary: 'Player 1 wins with 6 achievements!',
    reason: 'achievements',
    totalTurns: 12,
    variant: '1v1',
    seed: 12345,
    players: [
      { id: 'p1', name: 'Player 1', score: 24, achievements: 6, highestTopAge: 6, isWinner: true },
      { id: 'p2', name: 'Strategist', score: 15, achievements: 4, highestTopAge: 5, isWinner: false },
    ],
    chronology: [
      {
        id: 'c1',
        turn: 5,
        kind: 'achievement',
        playerId: 'p1',
        playerName: 'Player 1',
        label: 'Claimed Standard Age 1',
        scoresByPlayer: { p1: 5, p2: 2 },
        achievementsByPlayer: { p1: 1, p2: 0 },
      },
    ],
    log: [
      { id: 'l0', turn: 0, actorId: 'system', actorName: 'System', message: 'Match started' },
      { id: 'l1', turn: 1, actorId: 'p1', actorName: 'Player 1', actionTag: 'Meld', message: 'Melded Archery' },
      { id: 'l2', turn: 2, actorId: 'p2', actorName: 'Strategist', actionTag: 'Draw', message: 'Drew [1]' },
    ],
  });

  assert.ok(txt.includes('Seed: 12345'));
  assert.ok(txt.includes('Player 1 (Winner): 6 Ach, 24 Pts'));
  assert.ok(txt.includes('[Turn 5] Player 1 · Claimed Standard Age 1'));
  assert.ok(txt.indexOf('=== Turn 1 ===') < txt.indexOf('=== Turn 2 ==='));
  assert.ok(txt.includes('[Meld] Melded Archery'));
});

test('sortCardsByAge sorts cards deterministically descending or ascending', () => {
  const c1 = instantiateCard(getCardDefById('B001'), 'c1'); // Age 1 red
  const c2 = instantiateCard(getCardDefById('B004'), 'c2'); // Age 1 yellow
  const c3 = instantiateCard(getCardDefById('B036'), 'c3'); // Age 4 red
  const c4 = instantiateCard(getCardDefById('B066'), 'c4'); // Age 7 yellow

  assert.deepEqual(
    sortCardsByAge([c2, c3, c1, c4], 'desc').map((c) => c.instanceId),
    ['B066_c4', 'B036_c3', 'B001_c1', 'B004_c2']
  );
  assert.deepEqual(
    sortCardsByAge([c4, c2, c3, c1], 'asc').map((c) => c.instanceId),
    ['B001_c1', 'B004_c2', 'B036_c3', 'B066_c4']
  );
});

test('collectAchievementNotices respects toggle and still emits special achievements on gameover when enabled', () => {
  const prev = makePlayingState(5101);
  const next = cloneGameState(prev);
  next.players[0].achievements.push({
    id: 'std_1',
    kind: 'standard',
    age: 1,
  });
  claimSpecialAchievement(next, 'p2', 'empire');
  next.phase = 'gameover';

  const noticesDisabled = collectAchievementNotices(prev, next, false);
  assert.equal(noticesDisabled.length, 0);

  const noticesEnabledOnGameover = collectAchievementNotices(prev, next, true);
  assert.equal(noticesEnabledOnGameover.length, 1);
  assert.equal(noticesEnabledOnGameover[0].kind, 'special');
  assert.equal(noticesEnabledOnGameover[0].playerName, 'Bob');

  next.phase = 'playing';
  const noticesEnabledDuringPlay = collectAchievementNotices(prev, next, true);
  assert.equal(noticesEnabledDuringPlay.length, 2);
});

test('flushPendingDogmaNotice defers AI Dogma details until prompts settle then emits full subtext', () => {
  const base = createGame({
    variant: '1v1',
    controlMode: 'vs_ai',
    playerNames: ['Human', 'AI Bot'],
    seed: 5102,
  });
  base.phase = 'playing';
  base.pendingPrompts = [];
  base.currentPlayerIndex = 1;
  base.actionsRemaining = 2;
  meldCardInstance(base, 'p2', instantiateCard(getCardDefById('B012'), 'ai_wri'));
  const atomCard = instantiateCard(getCardDefById('B062'), 'ai_atom');
  meldCardInstance(base, 'p2', atomCard);

  const afterDogma = applyAction(base, { type: 'dogma', playerId: 'p2', color: 'blue' });
  assert.ok(afterDogma.pendingPrompts.length === 1);
  const parentEntry = afterDogma.log.find(
    (e) => e.actorId === 'p2' && e.message.startsWith('Activated Dogma on')
  );
  assert.ok(parentEntry);

  const tracker: PendingDogmaNoticeTracker = {
    parentLogId: parentEntry.id,
    actorId: 'p2',
    actorName: 'AI Bot',
    title: 'Dogma: Atomic Theory',
    card: atomCard,
    featuredIcon: 'lightbulb',
    dogmaParticipants: [],
    shownLogIds: new Set<string>(),
  };

  // Still awaiting AI's own splay prompt -> must wait before showing opponent popup
  const mid = flushPendingDogmaNotice(tracker, afterDogma);
  assert.equal(mid.details, null);
  assert.equal(mid.done, false);

  // Answer AI prompt -> Dogma completes and emits both splay & draw/meld sub-entries
  const afterPrompt = applyAction(afterDogma, {
    type: 'answer_prompt',
    playerId: 'p2',
    promptId: afterDogma.pendingPrompts[0].id,
    selectedColor: 'blue',
  });
  const end = flushPendingDogmaNotice(tracker, afterPrompt);
  assert.equal(end.done, true);
  assert.ok(end.details && end.details.some((d) => d.includes('Splayed blue right')));
  assert.ok(end.details && end.details.some((d) => d.includes('Drew & melded')));
});

test('computeDogmaParticipantStatuses handles non-demand, demand, mixed, and 2v2 allies consistently', () => {
  const baseIcons = { tower: 0, crown: 0, leaf: 0, lightbulb: 0, factory: 0, clock: 0, persona: 0 };
  const players = [
    { id: 'p1', name: 'P1', teamId: 't1', eliminated: false, visibleIcons: { ...baseIcons, tower: 3 } },
    { id: 'p2', name: 'OppHigh', teamId: 't2', eliminated: false, visibleIcons: { ...baseIcons, tower: 4 } },
    { id: 'p3', name: 'AllyLow', teamId: 't1', eliminated: false, visibleIcons: { ...baseIcons, tower: 1 } },
    { id: 'p4', name: 'OppLow', teamId: 't2', eliminated: false, visibleIcons: { ...baseIcons, tower: 2 } },
  ];

  const mixedCard = instantiateCard(getCardDefById('B024'), 'mix'); // Monotheism: Demand + Non-Demand (tower)
  const mixedStatuses = computeDogmaParticipantStatuses(players, 'p1', mixedCard, '2v2');
  assert.deepEqual(
    mixedStatuses.map((s) => [s.playerName, s.highlight, s.shortStatus, s.statusLabel]),
    [
      ['P1', 'yellow', 'Active', 'Active'],
      ['OppHigh', 'blue', 'Share', 'Shares effect'],
      ['AllyLow', 'red', 'Ally', 'Teammate (immune)'],
      ['OppLow', 'red', 'Vuln', 'Vulnerable'],
    ]
  );

  const demandOnlyCard = instantiateCard(getCardDefById('B001'), 'dem'); // Archery: Demand-only? Wait: B001 has ability 1 demand + ability 2 non-demand; verify safe vs non-demand!
  const pureNonDemand = {
    featuredIcon: 'tower' as const,
    abilities: [{ index: 1, icon: 'tower' as const, isDemand: false, text: 'Draw.' }],
  };
  assert.deepEqual(
    computeDogmaParticipantStatuses(players, 'p1', pureNonDemand, '2v2').map((s) => s.statusLabel),
    ['Active', 'Shares effect', 'Does not share', 'Does not share']
  );

  const pureDemand = {
    featuredIcon: 'tower' as const,
    abilities: [{ index: 1, icon: 'tower' as const, isDemand: true, text: 'I DEMAND ...' }],
  };
  assert.deepEqual(
    computeDogmaParticipantStatuses(players, 'p1', pureDemand, '2v2').map((s) => s.statusLabel),
    ['Active', 'Not vulnerable', 'Teammate (immune)', 'Vulnerable']
  );
  assert.ok(demandOnlyCard);
});

test('formatIconText and getIconLabels map all official names while preserving Persona and non-icon substrings', () => {
  const official = getIconLabels(true);
  assert.deepEqual(official, {
    tower: 'Authority',
    crown: 'Prosperity',
    leaf: 'Health',
    lightbulb: 'Concept',
    factory: 'Industry',
    clock: 'Efficiency',
    persona: 'Persona',
  });

  const sample =
    'Clockwise: check Tower, tower, Coin, Crown, Leaf, Lightbulb, Factory, Clock, and Persona.';
  assert.equal(formatIconText(sample, false), sample);
  assert.equal(
    formatIconText(sample, true),
    'Clockwise: check Authority, authority, Prosperity, Prosperity, Health, Concept, Industry, Efficiency, and Persona.'
  );
});

test('Escapism -> Near-Field Comm -> Fusion emits ordered selfExecuteEvents, Chain Achievement, and details', () => {
  const state = makePlayingState(6101, false);
  const p0 = state.players[0];
  const p1 = state.players[1];

  for (const c of ['red', 'yellow', 'green', 'blue', 'purple'] as const) {
    p0.board[c] = { color: c, cards: [], splay: 'none' };
    p1.board[c] = { color: c, cards: [], splay: 'none' };
  }

  meldCardInstance(state, p0.id, instantiateCard(getCardDefById('B114'), 'p0_esc')); // Escapism [11]
  const nfcHand = instantiateCard(getCardDefById('B108'), 'p0_nfc'); // Near-Field Comm [11]
  const solarHand = instantiateCard(getCardDefById('B113'), 'p0_sol'); // Solar Sailing [11]
  p0.hand = [nfcHand, solarHand];
  scoreCardInstance(state, p0.id, instantiateCard(getCardDefById('B107'), 'p0_fus_score')); // Fusion [11]

  const beforePick = applyAction(state, { type: 'dogma', playerId: p0.id, color: 'purple' });
  assert.equal(beforePick.pendingPrompts[0]?.kind, 'choose_cards');
  assert.equal(beforePick.selfExecuteEvents?.length ?? 0, 0);

  const baseline = createSequentialPopupBaseline(beforePick);
  const afterPick = applyAction(beforePick, {
    type: 'answer_prompt',
    playerId: p0.id,
    promptId: beforePick.pendingPrompts[0].id,
    selectedCardIds: [nfcHand.instanceId],
  });

  // Fusion paused on choosing next value (10 or 9) after auto-scoring Escapism [11]
  assert.equal(afterPick.pendingPrompts[0]?.kind, 'choose_value');
  assert.ok(afterPick.pendingPrompts[0]?.title.includes('FUSION'));

  const seqEvents = collectSequentialPopupEvents(baseline, afterPick, {
    showOpponentMoves: 'dogma',
    achievementPopups: true,
  });
  assert.equal(seqEvents.length, 3);

  assert.equal(seqEvents[0].kind, 'self_execute');
  if (seqEvents[0].kind === 'self_execute') {
    assert.equal(seqEvents[0].event.card.defId, 'B108');
    assert.equal(seqEvents[0].event.sourceCardName, 'ESCAPISM');
    assert.equal(seqEvents[0].event.depth, 1);
    assert.equal(seqEvents[0].event.chainTriggered, false);
    assert.equal(seqEvents[0].event.hasNonDemandAbilities, true);
    assert.ok(seqEvents[0].event.details.some((d) => d.includes('FUSION')));
  }

  assert.equal(seqEvents[1].kind, 'achievement');
  if (seqEvents[1].kind === 'achievement') {
    assert.equal(seqEvents[1].notice.kind, 'chain');
    assert.equal(seqEvents[1].notice.title, 'Chain Achievement · Age 11');
  }

  assert.equal(seqEvents[2].kind, 'self_execute');
  if (seqEvents[2].kind === 'self_execute') {
    assert.equal(seqEvents[2].event.card.defId, 'B107');
    assert.equal(seqEvents[2].event.sourceCardName, 'NEAR-FIELD COMM');
    assert.equal(seqEvents[2].event.depth, 2);
    assert.equal(seqEvents[2].event.chainTriggered, true);
    assert.ok(seqEvents[2].event.details.some((d) => d.includes('Scored top ESCAPISM [11]')));
  }
});

test('Self-execute handles demand-only cards and repeat-draw cards in causal order, and respects fastSimulation', () => {
  // Case A: Demand-only card (Whataboutism B115) via Escapism with 1 card in hand
  const sDemandOnly = makePlayingState(6201, false);
  for (const c of ['red', 'yellow', 'green', 'blue', 'purple'] as const) {
    sDemandOnly.players[0].board[c] = { color: c, cards: [], splay: 'none' };
    sDemandOnly.players[1].board[c] = { color: c, cards: [], splay: 'none' };
  }
  meldCardInstance(sDemandOnly, 'p1', instantiateCard(getCardDefById('B114'), 'esc'));
  sDemandOnly.players[0].hand = [instantiateCard(getCardDefById('B115'), 'what_only')];
  const baseA = createSequentialPopupBaseline(sDemandOnly);
  const afterA = applyAction(sDemandOnly, { type: 'dogma', playerId: 'p1', color: 'purple' });
  const eventsA = collectSequentialPopupEvents(baseA, afterA);
  assert.equal(eventsA.length, 1);
  assert.equal(eventsA[0].kind, 'self_execute');
  if (eventsA[0].kind === 'self_execute') {
    assert.equal(eventsA[0].event.card.defId, 'B115');
    assert.equal(eventsA[0].event.hasNonDemandAbilities, false);
    assert.ok(eventsA[0].event.details.some((d) => d.includes('No non-demand abilities')));
  }

  // Case B: Escapism self-executing Astronomy (B054) emits SelfExecute + Universe without spawning RepeatDraw or duplicating ESCAPISM notice
  const sRepeat = makePlayingState(6202, false);
  for (const c of ['red', 'yellow', 'green', 'blue', 'purple'] as const) {
    sRepeat.players[0].board[c] = { color: c, cards: [], splay: 'none' };
    sRepeat.players[1].board[c] = { color: c, cards: [], splay: 'none' };
  }
  meldCardInstance(sRepeat, 'p1', instantiateCard(getCardDefById('B114'), 'esc_rep'));
  sRepeat.players[0].hand = [instantiateCard(getCardDefById('B054'), 'astro_hand')];
  sRepeat.decks[6] = [
    instantiateCard(getCardDefById('B062'), 'd6_blue'), // Atomic Theory (blue -> repeats)
    instantiateCard(getCardDefById('B056'), 'd6_red'), // Industrialization (red -> stops)
    ...sRepeat.decks[6],
  ];
  const baseB = createSequentialPopupBaseline(sRepeat);
  const afterB = applyAction(sRepeat, { type: 'dogma', playerId: 'p1', color: 'purple' });
  const eventsB = collectSequentialPopupEvents(baseB, afterB);
  assert.equal(eventsB.length, 2);
  assert.equal(eventsB[0].kind, 'self_execute');
  if (eventsB[0].kind === 'self_execute') {
    assert.equal(eventsB[0].event.card.defId, 'B054');
    assert.ok(eventsB[0].event.details.some((d) => d.includes('ATOMIC THEORY [6]') && d.includes('INDUSTRIALIZATION [6]')));
  }
  assert.equal(eventsB[1].kind, 'achievement');
  if (eventsB[1].kind === 'achievement') {
    assert.equal(eventsB[1].notice.kind, 'special');
    assert.ok(eventsB[1].notice.title.includes('Universe'));
  }
  const parentNoticesB = collectCompletedCardActionNotices(afterB, new Set(), 'p1');
  assert.equal(parentNoticesB.length, 1);
  assert.equal(parentNoticesB[0].cardDefId, 'B114');
  assert.ok(parentNoticesB[0].details.every((d) => !d.line.includes('ATOMIC THEORY')));

  // Case C: fastSimulation skips selfExecuteEvents and popup seq metadata, and cloneGameState stays immutable
  const sFast = makePlayingState(6203, true);
  for (const c of ['red', 'yellow', 'green', 'blue', 'purple'] as const) {
    sFast.players[0].board[c] = { color: c, cards: [], splay: 'none' };
    sFast.players[1].board[c] = { color: c, cards: [], splay: 'none' };
  }
  meldCardInstance(sFast, 'p1', instantiateCard(getCardDefById('B114'), 'esc_fast'));
  sFast.players[0].hand = [instantiateCard(getCardDefById('B115'), 'what_fast')];
  const afterFast = applyAction(sFast, { type: 'dogma', playerId: 'p1', color: 'purple' });
  assert.equal(afterFast.selfExecuteEvents?.length ?? 0, 0);
  assert.equal(afterFast.popupSeqCounter, undefined);

  const snapA = cloneGameState(afterA);
  if (afterA.selfExecuteEvents && afterA.selfExecuteEvents[0]) {
    afterA.selfExecuteEvents[0].details.push('mutated');
  }
  assert.equal(snapA.selfExecuteEvents?.[0].details.includes('mutated'), false);
});

test('AI self-execute buffers behind OpponentMoveModal, excludes child sub-logs, and respects showOpponentMoves off', () => {
  const base = createGame({
    variant: '1v1',
    controlMode: 'vs_ai',
    playerNames: ['Human', 'AI Bot'],
    seed: 6301,
  });
  base.phase = 'playing';
  base.pendingPrompts = [];
  base.currentPlayerIndex = 1;
  base.actionsRemaining = 2;
  for (const c of ['red', 'yellow', 'green', 'blue', 'purple'] as const) {
    base.players[0].board[c] = { color: c, cards: [], splay: 'none' };
    base.players[1].board[c] = { color: c, cards: [], splay: 'none' };
  }

  // Ensure Human has 1 achievement so Self Service Ability 1 doesn't win immediately (0 >= 2*0)
  base.players[0].achievements = [{ id: 'h_ach_1', kind: 'standard', age: 1 }];
  // AI Bot has Self Service (B101, green) + Computers (B092, blue) on board, plus 2 red cards so Computers prompts splay
  const selfSrv = instantiateCard(getCardDefById('B101'), 'ai_ss');
  meldCardInstance(base, 'p2', selfSrv);
  meldCardInstance(base, 'p2', instantiateCard(getCardDefById('B092'), 'ai_comp')); // Blue
  meldCardInstance(base, 'p2', instantiateCard(getCardDefById('B001'), 'ai_r1'));
  meldCardInstance(base, 'p2', instantiateCard(getCardDefById('B002'), 'ai_r2'));
  base.decks[10] = [instantiateCard(getCardDefById('B097'), 'd10_rob'), ...base.decks[10]]; // Robotics (has factory -> self-executes!)
  base.decks[10].splice(1, 0, instantiateCard(getCardDefById('B099'), 'd10_stem')); // Stem Cells (no factory/clock)

  const baseline = createSequentialPopupBaseline(base);
  const afterDogma = applyAction(base, { type: 'dogma', playerId: 'p2', color: 'green' });
  const parentEntry = afterDogma.log.find(
    (e) => e.actorId === 'p2' && e.message.startsWith('Activated Dogma on')
  )!;
  const tracker: PendingDogmaNoticeTracker = {
    parentLogId: parentEntry.id,
    actorId: 'p2',
    actorName: 'AI Bot',
    title: 'Dogma - SELF SERVICE',
    card: selfSrv,
    featuredIcon: 'crown',
    dogmaParticipants: [],
    shownLogIds: new Set<string>(),
    popupBaseline: baseline,
  };

  // Self Service prompts AI to pick between Computers (blue) and Red top card -> OpponentMoveModal waits
  assert.equal(afterDogma.pendingPrompts[0]?.playerId, 'p2');
  const mid = flushPendingDogmaNotice(tracker, afterDogma, { excludeSelfExecuteSubEntries: true });
  assert.equal(mid.details, null);
  assert.equal(mid.done, false);

  const compId = afterDogma.players[1].board.blue.cards[0].instanceId;
  const afterPickComp = applyAction(afterDogma, {
    type: 'answer_prompt',
    playerId: 'p2',
    promptId: afterDogma.pendingPrompts[0].id,
    selectedCardIds: [compId],
  });
  // Computers pauses on splay red up prompt -> OpponentMoveModal still waits
  assert.equal(afterPickComp.pendingPrompts[0]?.playerId, 'p2');
  const mid2 = flushPendingDogmaNotice(tracker, afterPickComp, {
    excludeSelfExecuteSubEntries: true,
  });
  assert.equal(mid2.details, null);
  assert.equal(mid2.done, false);

  const afterPrompt = applyAction(afterPickComp, {
    type: 'answer_prompt',
    playerId: 'p2',
    promptId: afterPickComp.pendingPrompts[0].id,
    selectedColor: 'red',
  });

  const end = flushPendingDogmaNotice(tracker, afterPrompt, { excludeSelfExecuteSubEntries: true });
  assert.equal(end.done, true);
  assert.ok(end.details);
  // Dogma - SELF SERVICE shows Self Service's own log, NOT Computers/Robotics child logs
  assert.ok(end.details.some((d) => d.includes('Selected COMPUTERS')));
  assert.equal(
    end.details.some((d) => d.includes('Splayed red up')),
    false
  );

  // When Opponent Move Popups != 'off', both AI self-executes and Chain Achievement appear in order
  const seqDefault = collectSequentialPopupEvents(baseline, afterPrompt, {
    showOpponentMoves: 'dogma',
    achievementPopups: true,
  });
  assert.equal(seqDefault.length, 3);
  assert.equal(seqDefault[0].kind, 'self_execute');
  if (seqDefault[0].kind === 'self_execute') {
    assert.equal(seqDefault[0].event.card.defId, 'B092');
    assert.ok(seqDefault[0].event.details.some((d) => d.includes('Splayed red up')));
  }
  assert.equal(seqDefault[1].kind, 'achievement');
  assert.equal(seqDefault[2].kind, 'self_execute');
  if (seqDefault[2].kind === 'self_execute') {
    assert.equal(seqDefault[2].event.card.defId, 'B097');
    assert.ok(seqDefault[2].event.details.some((d) => d.includes('Scored top')));
  }

  // When Opponent Move Popups === 'off', AI self-executes are suppressed
  const seqOff = collectSequentialPopupEvents(baseline, afterPrompt, {
    showOpponentMoves: 'off',
    achievementPopups: true,
  });
  assert.equal(seqOff.some((e) => e.kind === 'self_execute'), false);
});

test('colorScheme defaults to classic, lists all schemes, and validates persisted settings', () => {
  assert.equal(DEFAULT_SETTINGS.colorScheme, 'classic');
  assert.equal(COLOR_SCHEME_OPTIONS[0].id, 'classic');
  assert.equal(COLOR_SCHEME_OPTIONS[0].label, 'Classic');
  assert.deepEqual(
    COLOR_SCHEME_OPTIONS.map((o) => o.id),
    ['classic', 'obsidian', 'graphite', 'slate', 'stone', 'amethyst']
  );
  assert.equal(getColorSchemeOption('amethyst').label, 'Amethyst');

  const prevWindow = (globalThis as { window?: unknown }).window;
  const store = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    },
  };
  try {
    saveSettings({ ...DEFAULT_SETTINGS, colorScheme: 'slate' });
    assert.equal(loadSettings().colorScheme, 'slate');

    store.set('innovation_4e_settings_v1', JSON.stringify({ colorScheme: 'unknown_theme' }));
    assert.equal(loadSettings().colorScheme, 'classic');
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

test('textSize and cardSize persist independently and legacy cardSize migrates textSize', () => {
  assert.equal(DEFAULT_SETTINGS.textSize, 'small');
  assert.equal(DEFAULT_SETTINGS.cardSize, 'small');

  const prevWindow = (globalThis as { window?: unknown }).window;
  const store = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    },
  };
  try {
    saveSettings({ ...DEFAULT_SETTINGS, textSize: 'large', cardSize: 'small' });
    const loaded = loadSettings();
    assert.equal(loaded.textSize, 'large');
    assert.equal(loaded.cardSize, 'small');

    // Legacy settings without textSize inherit saved cardSize
    store.set('innovation_4e_settings_v1', JSON.stringify({ cardSize: 'medium' }));
    const migrated = loadSettings();
    assert.equal(migrated.cardSize, 'medium');
    assert.equal(migrated.textSize, 'medium');

    // Invalid explicit textSize falls back to default
    store.set(
      'innovation_4e_settings_v1',
      JSON.stringify({ cardSize: 'large', textSize: 'huge' })
    );
    const invalidFallback = loadSettings();
    assert.equal(invalidFallback.cardSize, 'large');
    assert.equal(invalidFallback.textSize, 'small');
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

test('getSwipeModeOtherPlayers orders clockwise: Opponent 1, Ally (2v2), Opponent 2', () => {
  assert.deepEqual(
    getSwipeModeOtherPlayers([{ id: 'p0' }, { id: 'p1' }], 'p0').map((p) => p.id),
    ['p1']
  );
  assert.deepEqual(
    getSwipeModeOtherPlayers([{ id: 'p0' }, { id: 'p1' }, { id: 'p2' }], 'p0').map((p) => p.id),
    ['p1', 'p2']
  );
  // 2v2: p0 + p2 vs p1 + p3 -> clockwise from p0 is Opp #1 (p1), Ally (p2), Opp #2 (p3)
  assert.deepEqual(
    getSwipeModeOtherPlayers(
      [{ id: 'p0' }, { id: 'p1' }, { id: 'p2' }, { id: 'p3' }],
      'p0'
    ).map((p) => p.id),
    ['p1', 'p2', 'p3']
  );
  assert.deepEqual(
    getSwipeModeOtherPlayers(
      [{ id: 'p0' }, { id: 'p1' }, { id: 'p2' }, { id: 'p3' }],
      'p2'
    ).map((p) => p.id),
    ['p3', 'p0', 'p1']
  );
});

test('v1.10 debugShowFullChronicle and v1.13 version bump setting persistence', () => {
  assert.equal(LATEST_VERSION, '1.13');
  assert.equal(CHANGELOG_ENTRIES[0].version, '1.13');
  assert.equal(DEFAULT_SETTINGS.debugShowFullChronicle, false);

  const prevWindow = (globalThis as { window?: unknown }).window;
  const store = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  try {
    saveSettings({ ...DEFAULT_SETTINGS, debugShowFullChronicle: true });
    assert.equal(loadSettings().debugShowFullChronicle, true);

    store.set('innovation_4e_settings_v1', JSON.stringify({ debugShowFullChronicle: 'yes' }));
    assert.equal(loadSettings().debugShowFullChronicle, false);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

test('two-mode Chronicle hides hidden card names mid-game and exports Full Chronicle with seed and draws', () => {
  let state = createGame({
    variant: '1v1v1',
    playerNames: ['Alice', 'Bob', 'Carol'],
    playerIsAI: [false, true, true],
    undoMode: 'fair',
    seed: 4242,
  });

  // Public view hides starting hands, seed setup detail, and strips full-only metadata
  const midPublicView = projectPlayerView(state, 'p1', { showFullChronicle: false });
  assert.equal(midPublicView.undoMode, 'fair');
  assert.ok(midPublicView.log.some((e) => e.message.includes('New 1v1v1 match started')));
  assert.ok(!midPublicView.log.some((e) => e.message.includes('Seed: 4242')));
  assert.ok(!midPublicView.log.some((e) => e.message.includes('Drew starting hand:')));
  assert.ok(midPublicView.log.every((e) => e.fullMessage === undefined && e.viewerMessages === undefined && e.fullOnly === undefined));

  // Debug Full Chronicle view includes seed, setup details, and starting hands
  const midFullView = projectPlayerView(state, 'p1', { showFullChronicle: true });
  assert.ok(midFullView.log.some((e) => e.message.includes('Seed: 4242') && e.message.includes('Undo: fair')));
  assert.ok(midFullView.log.some((e) => e.message.includes('Drew starting hand:')));

  // Finish setup melds
  for (const p of state.players) {
    state = applyAction(state, {
      type: 'setup_meld',
      playerId: p.id,
      cardInstanceId: p.hand[0].instanceId,
    });
  }

  // Test opponent draw hiding vs Full Chronicle, and 3-player transfer visibility (Oars demand)
  state.phase = 'playing';
  state.pendingPrompts = [];
  state.currentPlayerIndex = 0;
  state.actionsRemaining = 2;
  for (const p of state.players) {
    for (const col of ['red', 'yellow', 'green', 'blue', 'purple'] as const) {
      p.board[col] = { color: col, cards: [], splay: 'none' };
    }
  }
  const oars = instantiateCard(getCardDefById('B003'), 'p1_oars');
  meldCardInstance(state, 'p1', oars);

  const crownCardDef = BASE_CARD_DATABASE.find(
    (c) => c.age === 1 && Object.values(c.icons).includes('crown')
  )!;
  const bobCrown = instantiateCard(crownCardDef, 'p2_crown');
  state.players[1].hand = [bobCrown];
  state.players[2].hand = [];
  const drawnAge1Def = BASE_CARD_DATABASE.find((c) => c.age === 1 && c.id !== crownCardDef.id)!;
  const secondAge1Def = BASE_CARD_DATABASE.find(
    (c) => c.age === 1 && c.id !== crownCardDef.id && c.id !== drawnAge1Def.id
  )!;
  state.decks[1] = [
    instantiateCard(drawnAge1Def, 'test_d1_a'),
    instantiateCard(secondAge1Def, 'test_d1_b'),
  ];

  // p1 activates Oars -> demands p2 (transfers bobCrown to p1 score + draws 1) and p3 (draws nothing)
  const beforeOarsId = state.log[state.log.length - 1]?.id;
  state = applyAction(state, { type: 'dogma', playerId: 'p1', color: 'red' });
  const afterOarsEntries = beforeOarsId
    ? state.log.slice(state.log.findIndex((e) => e.id === beforeOarsId) + 1)
    : state.log;
  const transferRawId = afterOarsEntries.find((e) => e.message.includes('Transferred'))!.id;

  // Mid-game viewer p1 (participant in transfer) sees transferred card name, NOT what p2 drew
  const p1Public = projectPlayerView(state, 'p1', { showFullChronicle: false });
  const oarsStepP1 = p1Public.log.find((e) => e.id === transferRawId);
  assert.ok(oarsStepP1, 'P1 should see Oars transfer entry');
  assert.ok(oarsStepP1.message.includes(crownCardDef.name));
  assert.ok(!oarsStepP1.message.includes(drawnAge1Def.name));

  // Third party p3 sees NEITHER the transferred card name NOR the drawn card name
  const p3Public = projectPlayerView(state, 'p3', { showFullChronicle: false });
  const oarsStepP3 = p3Public.log.find((e) => e.id === transferRawId);
  assert.ok(oarsStepP3, 'P3 should see Oars transfer entry');
  assert.ok(!oarsStepP3.message.includes(crownCardDef.name));
  assert.ok(!oarsStepP3.message.includes(drawnAge1Def.name));

  // Full Chronicle & End-of-game Export show BOTH transferred card name AND drawn card name
  const fullView = projectPlayerView(state, 'p3', { showFullChronicle: true });
  const oarsStepFull = fullView.log.find((e) => e.id === transferRawId);
  assert.ok(oarsStepFull);
  assert.ok(oarsStepFull.message.includes(crownCardDef.name));
  assert.ok(oarsStepFull.message.includes(drawnAge1Def.name));

  // Also check regular opponent draw: Bob draws a card -> public hides card name, full reveals it
  state.actionsRemaining = 2;
  state.currentPlayerIndex = 1;
  const preDrawLen = state.log.length;
  const expectedBobDraw = state.decks[1][0];
  state = applyAction(state, { type: 'draw', playerId: 'p2' });
  const rawDrawEntry = state.log[preDrawLen];
  const carolPublicAfterDraw = projectPlayerView(state, 'p3', { showFullChronicle: false });
  const drawPublicEntry = carolPublicAfterDraw.log.find((e) => e.id === rawDrawEntry.id);
  assert.ok(drawPublicEntry);
  assert.ok(!drawPublicEntry.message.includes(expectedBobDraw.name));

  const ended = debugTriggerEndGame(state, 'p1', 'win');
  const exported = formatMatchChronicleText({
    summary: ended.victory!.summary,
    reason: ended.victory!.reason,
    totalTurns: ended.turnNumber,
    variant: ended.variant,
    seed: ended.seed,
    players: ended.players.map((p) => ({
      id: p.id,
      name: p.name,
      teamId: p.teamId,
      score: p.scorePile.reduce((s, c) => s + c.age, 0),
      achievements: p.achievements.length,
      highestTopAge: 1,
      isWinner: p.id === 'p1',
    })),
    chronology: ended.chronologyEvents ?? [],
    log: ended.log,
  });
  assert.ok(exported.includes('Seed: 4242'));
  assert.ok(exported.includes('Drew starting hand:'));
  assert.ok(exported.includes(crownCardDef.name));
  assert.ok(exported.includes(drawnAge1Def.name));
  assert.ok(exported.includes(expectedBobDraw.name));
});

test('flushPendingDogmaNotice skips fullOnly entries and respects viewerId for viewerMessages', () => {
  const s = createGame({
    variant: '1v1',
    playerNames: ['Human', 'AI'],
    playerIsAI: [false, true],
    seed: 101,
  });
  s.activeDogma = null;
  s.pendingPrompts = [];
  const parentId = 'log_parent';
  s.log.push(
    {
      id: 'sub_full_only',
      parentLogId: parentId,
      turn: 1,
      actorId: 'p2',
      actorName: 'AI',
      message: 'Internal setup note',
      fullOnly: true,
    },
    {
      id: 'sub_transfer',
      parentLogId: parentId,
      turn: 1,
      actorId: 'p2',
      actorName: 'AI',
      message: 'AI: Transferred [2] to Human.',
      fullMessage: 'AI: Transferred MAPMAKING [2] to Human.',
      viewerMessages: {
        p1: 'AI: Transferred MAPMAKING [2] to Human.',
      },
    }
  );

  const sampleCard = instantiateCard(getCardDefById('B001'), 'c_sample');
  const tracker1: PendingDogmaNoticeTracker = {
    parentLogId: parentId,
    actorId: 'p2',
    actorName: 'AI',
    title: 'Dogma',
    card: sampleCard,
    featuredIcon: 'tower',
    dogmaParticipants: [],
    shownLogIds: new Set<string>(),
  };
  const resForHuman = flushPendingDogmaNotice(tracker1, s, { viewerId: 'p1' });
  assert.deepEqual(resForHuman.details, ['AI: Transferred MAPMAKING [2] to Human.']);

  const tracker2: PendingDogmaNoticeTracker = {
    parentLogId: parentId,
    actorId: 'p2',
    actorName: 'AI',
    title: 'Dogma',
    card: sampleCard,
    featuredIcon: 'tower',
    dogmaParticipants: [],
    shownLogIds: new Set<string>(),
  };
  const resForThirdParty = flushPendingDogmaNotice(tracker2, s, { viewerId: 'p3' });
  assert.deepEqual(resForThirdParty.details, ['AI: Transferred [2] to Human.']);
});

test('saveUndoHistory / loadUndoHistory / clearUndoHistory validate seed and undoMode', () => {
  const s = createGame({
    variant: '1v1',
    playerNames: ['Human', 'AI'],
    playerIsAI: [false, true],
    undoMode: 'full',
    seed: 9191,
  });

  const prevWindow = (globalThis as { window?: unknown }).window;
  const store = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  try {
    saveUndoHistory({ seed: s.seed, undoMode: 'full', undoStack: [s], redoStack: [] });
    const loaded = loadUndoHistory(9191, 'full');
    assert.ok(loaded);
    assert.equal(loaded.undoStack.length, 1);
    assert.equal(loaded.undoStack[0].seed, 9191);

    assert.equal(loadUndoHistory(9999, 'full'), null);
    assert.equal(loadUndoHistory(9191, 'fair'), null);

    clearUndoHistory();
    assert.equal(loadUndoHistory(9191, 'full'), null);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

test('deserializeGameState upgrades legacy coin icon slots to crown across state and cards', () => {
  const s = createGame({
    variant: '1v1',
    playerNames: ['Alice', 'Bob'],
    playerIsAI: [false, true],
    seed: 1234,
  });
  const card = instantiateCard(getCardDefById('B003'), 'legacy_oars');
  const legacyCard = {
    ...card,
    featuredIcon: 'coin',
    icons: { tl: 'coin', bl: 'coin', bc: 'hex', br: 'coin' },
  };
  s.players[0].hand = [legacyCard as never];
  s.decks[1] = [legacyCard as never];
  s.selfExecuteEvents = [
    {
      id: 'se_legacy',
      seq: 1,
      turn: 1,
      actorId: 'p1',
      actorName: 'Alice',
      isSharing: false,
      sourceCardDefId: 'B003',
      sourceCardName: 'OARS',
      card: legacyCard as never,
      depth: 1,
      chainTriggered: false,
      hasNonDemandAbilities: true,
      details: [],
    },
  ];

  const legacyJson = serializeGameState(s).replace(/"crown"/g, '"coin"');
  const upgraded = deserializeGameState(legacyJson);

  assert.equal(upgraded.players[0].hand[0].featuredIcon, 'crown');
  assert.equal(upgraded.players[0].hand[0].icons.tl, 'crown');
  assert.equal(upgraded.decks[1][0].featuredIcon, 'crown');
  assert.equal(upgraded.selfExecuteEvents?.[0].card.featuredIcon, 'crown');
});

test('v1.11 IconNamesMode, tokenization, card database hygiene, and Player turn popups settings', () => {
  assert.equal(DEFAULT_SETTINGS.iconNamesMode, 'icons');
  assert.equal(DEFAULT_SETTINGS.showHumanOpponentMoves, 'dogma');
  assert.equal(DEFAULT_SETTINGS.playerTurnPopups, 'vertical');

  assert.deepEqual(tokenizeIconText('Has {{crown}} and {{persona}}!'), [
    { kind: 'text', text: 'Has ' },
    { kind: 'icon', icon: 'crown' },
    { kind: 'text', text: ' and ' },
    { kind: 'icon', icon: 'persona' },
    { kind: 'text', text: '!' },
  ]);
  assert.equal(formatIconText('Has {{crown}} & {{persona}}', 'descriptors'), 'Has Crown & Persona');
  assert.equal(formatIconText('Has {{crown}} & {{persona}}', 'official'), 'Has Prosperity & Persona');
  assert.equal(getIconLabels('descriptors').persona, 'Persona');
  assert.equal(getIconLabels('official').crown, 'Prosperity');

  // Verify every card in the database uses crown (never coin) and has no raw un-tokenized icon nouns.
  const rawIconWordRegex = /\b(coin|coins|crown|crowns|leaf|leaves|lightbulb|lightbulbs|tower|towers|factory|factories|clock|clocks|persona|personas)\b/i;
  for (const card of BASE_CARD_DATABASE) {
    assert.notEqual(card.featuredIcon as string, 'coin', `${card.id} featuredIcon still coin`);
    for (const slot of Object.values(card.icons)) {
      assert.notEqual(slot as string, 'coin', `${card.id} icon slot still coin`);
    }
    for (const ab of card.abilities) {
      const stripped = ab.text.replace(/\{\{[^}]+\}\}/g, '');
      assert.equal(
        rawIconWordRegex.test(stripped),
        false,
        `${card.id} ability contains untokenized icon word: ${ab.text}`
      );
    }
  }

  assert.equal(shouldShowPlayerTurnPopups('off', false), false);
  assert.equal(shouldShowPlayerTurnPopups('off', true), false);
  assert.equal(shouldShowPlayerTurnPopups('vertical', false), true);
  assert.equal(shouldShowPlayerTurnPopups('vertical', true), false);
  assert.equal(shouldShowPlayerTurnPopups('on', false), true);
  assert.equal(shouldShowPlayerTurnPopups('on', true), true);

  // Text export formats {{tokens}} as Descriptors when 'icons' is selected, or Official when 'official' is selected.
  const logEntry: ActionLogEntry = {
    id: 'l_tok',
    turn: 1,
    actorId: 'p1',
    actorName: 'Alice',
    message: 'No card with {{tower}} in hand.',
  };
  const txtDesc = formatMatchChronicleText({
    summary: 'Alice wins!',
    reason: 'Achievements',
    totalTurns: 1,
    variant: '1v1',
    seed: 2222,
    players: [],
    chronology: [],
    log: [logEntry],
    iconNamesMode: 'icons',
  });
  const txtOfficial = formatMatchChronicleText({
    summary: 'Alice wins!',
    reason: 'Achievements',
    totalTurns: 1,
    variant: '1v1',
    seed: 2222,
    players: [],
    chronology: [],
    log: [logEntry],
    iconNamesMode: 'official',
  });
  assert.ok(txtDesc.includes('No card with Tower in hand.'));
  assert.ok(txtOfficial.includes('No card with Authority in hand.'));

  const prevWindow = (globalThis as { window?: unknown }).window;
  const store = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  try {
    store.set('innovation_4e_settings_v1', JSON.stringify({ useOfficialIconNames: true }));
    assert.equal(loadSettings().iconNamesMode, 'official');

    saveSettings({
      ...DEFAULT_SETTINGS,
      iconNamesMode: 'descriptors',
      showHumanOpponentMoves: 'full',
      playerTurnPopups: 'on',
    });
    const loaded = loadSettings();
    assert.equal(loaded.iconNamesMode, 'descriptors');
    assert.equal(loaded.showHumanOpponentMoves, 'full');
    assert.equal(loaded.playerTurnPopups, 'on');
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

test('computePrivacyCurtainContext and maskViewerSecrets handle setup-to-turn1, mid-Dogma swaps, and mixed AI turns', () => {
  const s = createGame({
    variant: '2v2',
    controlMode: 'pass_and_play',
    playerNames: ['Alice', 'Bot1', 'Bob', 'Bot2'],
    playerIsAI: [false, true, false, true],
    seed: 3333,
  });

  // In setup, Alice (p1) is active until she picks her starting card.
  const curtainAliceSetup = computePrivacyCurtainContext(s, null);
  assert.equal(curtainAliceSetup.needsCurtain, true);
  assert.equal(curtainAliceSetup.actorId, 'p1');
  assert.equal(curtainAliceSetup.phaseLabel, 'Starting Card Selection');
  assert.equal(curtainAliceSetup.teamLabel, 'Team A');

  // Right after Alice picks in setup, Bot1 (AI) acts next on clockwise order — no privacy curtain on AI turn.
  let cur = applyAction(s, { type: 'setup_meld', playerId: 'p1', cardInstanceId: s.players[0].hand[0].instanceId });
  assert.equal(computePrivacyCurtainContext(cur, 'p1').needsCurtain, false);
  // Once Bot1 chooses in setup, control goes to Bob (Human 2, Seat 3 / Team A ally in 2v2), raising the Privacy Curtain.
  cur = applyAction(cur, { type: 'setup_meld', playerId: 'p2', cardInstanceId: cur.players[1].hand[0].instanceId });
  const curtainBobSetup = computePrivacyCurtainContext(cur, 'p1');
  assert.equal(curtainBobSetup.needsCurtain, true);
  assert.equal(curtainBobSetup.actorId, 'p3');
  assert.equal(curtainBobSetup.teamLabel, 'Team A');

  // If Bob finished setup and Turn 1 immediately goes to Bob with revealedHumanId === 'p3', skip redundant lock.
  const hvh = createGame({
    variant: '1v1',
    controlMode: 'pass_and_play',
    playerNames: ['Alice', 'Bob'],
    playerIsAI: [false, false],
    seed: 4444,
  });
  let afterSetup = applyAction(hvh, {
    type: 'setup_meld',
    playerId: 'p1',
    cardInstanceId: hvh.players[0].hand[0].instanceId,
  });
  afterSetup = applyAction(afterSetup, {
    type: 'setup_meld',
    playerId: 'p2',
    cardInstanceId: afterSetup.players[1].hand[0].instanceId,
  });
  const firstTurnPlayerId = afterSetup.players[afterSetup.currentPlayerIndex].id;
  assert.equal(computePrivacyCurtainContext(afterSetup, firstTurnPlayerId).needsCurtain, false);

  // Mid-Dogma Demand targeting other human raises Privacy Curtain with Demand label.
  const withDemandPrompt = cloneGameState(afterSetup);
  const oppId = firstTurnPlayerId === 'p1' ? 'p2' : 'p1';
  withDemandPrompt.pendingPrompts = [
    {
      id: 'p_dem',
      kind: 'choose_cards',
      playerId: oppId,
      title: 'Demand (OARS)',
      subtitle: 'Transfer',
      min: 1,
      max: 1,
      candidates: [],
      sourceLabel: 'Hand',
      allowSkip: false,
    },
  ];
  withDemandPrompt.activeDogma = {
    activatingPlayerId: firstTurnPlayerId,
    sourceCardDefId: 'B003',
    sourceCardName: 'OARS',
    featuredIcon: 'crown',
    lockedAbilities: [{ index: 1, icon: 'crown', isDemand: true, text: 'I demand...' }],
    eligibleToShareIds: [],
    vulnerableToDemandIds: [oppId],
    steps: [{ abilityIndex: 1, isDemand: true, executingPlayerId: oppId }],
    currentStepIndex: 0,
    anyOpponentSharedCardChange: false,
    selfExecuteDepth: 0,
  };
  const demandCurtain = computePrivacyCurtainContext(withDemandPrompt, firstTurnPlayerId);
  assert.equal(demandCurtain.needsCurtain, true);
  assert.ok(demandCurtain.phaseLabel.includes('Demand Decision'));

  // Mixed AI turn hides curtain and maskViewerSecrets masks viewer hand/score/private logs.
  cur = applyAction(cur, { type: 'setup_meld', playerId: 'p3', cardInstanceId: cur.players[2].hand[0].instanceId });
  cur = applyAction(cur, { type: 'setup_meld', playerId: 'p4', cardInstanceId: cur.players[3].hand[0].instanceId });
  const aiTurnState = cloneGameState(cur);
  aiTurnState.currentPlayerIndex = 1; // Bot1 (isAI: true)
  aiTurnState.log.push({
    id: 'priv_entry',
    turn: 1,
    actorId: 'p1',
    actorName: 'Alice',
    message: 'Drew a [1].',
    viewerMessages: { p1: 'Drew Archery [1].' },
  });
  assert.equal(computePrivacyCurtainContext(aiTurnState, null).needsCurtain, false);
  const masked = projectPlayerView(aiTurnState, 'p1', { maskViewerSecrets: true });
  assert.equal(masked.viewerMasked, true);
  assert.equal(masked.viewer.hand.length, 0);
  assert.equal(masked.viewer.scorePile.length, 0);
  assert.equal(masked.pendingPromptForViewer, null);
  const projEntry = masked.log.find((e) => e.id === 'priv_entry');
  assert.equal(projEntry?.message, 'Drew a [1].');
});

test('collectCompletedDogmaFailures reports 0-target Demands, empty hands, delayed multi-step aggregation, and skips win checks', () => {
  const s = createGame({
    variant: '1v1',
    playerNames: ['Alice', 'Bob'],
    playerIsAI: [false, true],
    seed: 5555,
  });
  s.phase = 'playing';
  s.currentPlayerIndex = 0;
  s.actionsRemaining = 2;
  s.pendingPrompts = [];
  s.players[0].hand = [];
  s.players[1].hand = [];
  s.players[0].board.purple.cards = [instantiateCard(getCardDefById('B035'), 'feud_p1')]; // Feudalism (tower demand)
  // Give Alice more towers so Bob is vulnerable to Feudalism Demand:
  s.players[0].board.red.cards = [instantiateCard(getCardDefById('B001'), 'arch_p1')];
  s.players[1].board.red.cards = [];
  s.players[1].hand = [instantiateCard(getCardDefById('B007'), 'cloth_b')]; // Clothing (no tower!)

  const emitted = new Set<string>();
  const afterFeudalism = applyAction(s, { type: 'dogma', playerId: 'p1', color: 'purple' });
  const feudNotices = collectCompletedDogmaFailures(afterFeudalism, emitted);
  assert.equal(feudNotices.length, 1);
  assert.equal(feudNotices[0].cardName, 'FEUDALISM');
  assert.equal(feudNotices[0].details.length, 2);
  assert.equal(feudNotices[0].details[0].line, 'Bob: No card with {{tower}} in hand.');
  assert.equal(feudNotices[0].details[1].line, 'No eligible stack to splay left.');
  assert.equal(collectCompletedDogmaFailures(afterFeudalism, emitted).length, 0);

  // Oars where Bob has fewer Crowns than Alice and lacks Crown in hand: records failure and Alice draws [1].
  const oarsState = cloneGameState(s);
  oarsState.players[0].board.red.cards = [instantiateCard(getCardDefById('B003'), 'oars_p1')]; // 3 crowns on Oars
  oarsState.players[0].board.purple.cards = [];
  oarsState.players[1].hand = [instantiateCard(getCardDefById('B001'), 'arch_b_h')]; // tower/leaf, NO crown
  const afterOars = applyAction(oarsState, { type: 'dogma', playerId: 'p1', color: 'red' });
  const oarsNotices = collectCompletedDogmaFailures(afterOars, new Set());
  assert.equal(oarsNotices.length, 1);
  assert.equal(oarsNotices[0].cardName, 'OARS');
  assert.equal(oarsNotices[0].details[0].line, 'Bob: No card with {{crown}} in hand.');
  assert.equal(afterOars.players[0].hand.length, 1);

  // Zero-vulnerable Demand (give Bob lots of towers via Masonry + Archery + City States):
  const zeroVulnState = cloneGameState(s);
  zeroVulnState.players[1].board.yellow.cards = [instantiateCard(getCardDefById('B006'), 'mas_b')];
  zeroVulnState.players[1].board.red.cards = [instantiateCard(getCardDefById('B001'), 'arch_b')];
  zeroVulnState.players[1].board.purple.cards = [instantiateCard(getCardDefById('B013'), 'cs_b')];
  const emittedZero = new Set<string>();
  const afterZeroVuln = applyAction(zeroVulnState, { type: 'dogma', playerId: 'p1', color: 'purple' });
  const zeroNotices = collectCompletedDogmaFailures(afterZeroVuln, emittedZero);
  assert.equal(zeroNotices.length, 1);
  assert.ok(zeroNotices[0].details[0].line.includes('No opponent has fewer {{tower}} icons'));

  // Statistics 0-match: choosing a value missing from opponent's score pile records failure.
  const statsState = createGame({
    variant: '1v1',
    playerNames: ['Alice', 'Bob'],
    playerIsAI: [false, true],
    seed: 5566,
  });
  statsState.phase = 'playing';
  statsState.currentPlayerIndex = 0;
  statsState.actionsRemaining = 2;
  statsState.pendingPrompts = [];
  statsState.players[0].board.yellow.cards = [instantiateCard(getCardDefById('B048'), 'stat_p1')]; // Statistics (2 leaf + bulb)
  statsState.players[0].board.green.cards = [instantiateCard(getCardDefById('B019'), 'ferm_p1')]; // extra leaves so Bob vulnerable
  statsState.players[1].scorePile = [instantiateCard(getCardDefById('B001'), 'sc1')]; // only age [1]
  const pausedStats = applyAction(statsState, { type: 'dogma', playerId: 'p1', color: 'yellow' });
  const statPrompt = pausedStats.pendingPrompts[0];
  const afterStats = applyAction(pausedStats, {
    type: 'answer_prompt',
    playerId: 'p1',
    promptId: statPrompt.id,
    selectedValue: 9,
  });
  const statsNotices = collectCompletedDogmaFailures(afterStats, new Set());
  assert.equal(statsNotices.length, 1);
  assert.equal(statsNotices[0].cardName, 'STATISTICS');
  assert.equal(statsNotices[0].details[0].line, 'Bob: No cards of value [9] in score pile (0 transferred).');

  // 1v1v1 delayed aggregation: Opp1 (Bob) has 0 towers (fails), Opp2 (Carol) has 2 cards with towers (prompts Carol).
  // Failure must wait until activeDogma completes!
  const threeP = createGame({
    variant: '1v1v1',
    playerNames: ['Alice', 'Bob', 'Carol'],
    playerIsAI: [false, true, true],
    seed: 6666,
  });
  threeP.phase = 'playing';
  threeP.currentPlayerIndex = 0;
  threeP.actionsRemaining = 2;
  threeP.pendingPrompts = [];
  threeP.players[0].board.purple.cards = [instantiateCard(getCardDefById('B035'), 'feud_3p')];
  threeP.players[0].board.red.cards = [instantiateCard(getCardDefById('B001'), 'arch_3p')];
  threeP.players[1].hand = [instantiateCard(getCardDefById('B007'), 'cloth_3p')]; // no tower -> fails
  threeP.players[2].hand = [
    instantiateCard(getCardDefById('B001'), 'c_tower1'),
    instantiateCard(getCardDefById('B002'), 'c_tower2'),
  ]; // prompts Carol!
  const paused3p = applyAction(threeP, { type: 'dogma', playerId: 'p1', color: 'purple' });
  assert.ok(paused3p.activeDogma !== null);
  const emitted3p = new Set<string>();
  assert.equal(collectCompletedDogmaFailures(paused3p, emitted3p).length, 0);

  const carolPrompt = paused3p.pendingPrompts[0];
  assert.equal(carolPrompt.kind, 'choose_cards');
  assert.equal(carolPrompt.playerId, 'p3');
  const resumed3p = applyAction(paused3p, {
    type: 'answer_prompt',
    playerId: 'p3',
    promptId: carolPrompt.id,
    selectedCardIds: [carolPrompt.candidates[0].instanceId],
  });
  assert.equal(resumed3p.activeDogma, null);
  const final3pNotices = collectCompletedDogmaFailures(resumed3p, emitted3p);
  assert.equal(final3pNotices.length, 1);
  assert.equal(final3pNotices[0].details[0].line, 'Bob: No card with {{tower}} in hand.');

  // Win condition check (Empiricism with < 20 bulbs) must NOT emit a failure notice.
  const empState = createGame({
    variant: '1v1',
    playerNames: ['Alice', 'Bob'],
    playerIsAI: [false, true],
    seed: 7777,
  });
  empState.phase = 'playing';
  empState.currentPlayerIndex = 0;
  empState.actionsRemaining = 2;
  empState.pendingPrompts = [];
  empState.players[0].board.purple.cards = [instantiateCard(getCardDefById('B084'), 'emp_p1')];
  let afterEmp = applyAction(empState, { type: 'dogma', playerId: 'p1', color: 'purple' });
  const c1 = afterEmp.pendingPrompts[0];
  afterEmp = applyAction(afterEmp, {
    type: 'answer_prompt',
    playerId: 'p1',
    promptId: c1.id,
    selectedColor: 'red',
  });
  const c2 = afterEmp.pendingPrompts[0];
  afterEmp = applyAction(afterEmp, {
    type: 'answer_prompt',
    playerId: 'p1',
    promptId: c2.id,
    selectedColor: 'blue',
  });
  assert.equal(collectCompletedDogmaFailures(afterEmp, new Set()).length, 0);
});

test('chronicleDirection settings default to turns_up_actions_down (Inverse) and persist all three modes', () => {
  assert.equal(DEFAULT_SETTINGS.chronicleDirection, 'turns_up_actions_down');

  const store = new Map<string, string>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    },
  };
  try {
    for (const mode of ['chronological', 'reverse', 'turns_up_actions_down'] as ChronicleDirection[]) {
      saveSettings({ ...DEFAULT_SETTINGS, chronicleDirection: mode });
      assert.equal(loadSettings().chronicleDirection, mode);
    }
    store.set('innovation_4e_settings_v1', JSON.stringify({ chronicleDirection: 'bogus_mode' }));
    assert.equal(loadSettings().chronicleDirection, 'turns_up_actions_down');
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

test('groupLogEntries orders turns and actions accurately across all three chronicleDirection modes', () => {
  const entries: ActionLogEntry[] = [
    { id: 't1_a1', turn: 1, actorId: 'p1', actorName: 'Alice', message: 'Action 1 — Alice draws a [1].' },
    { id: 't1_a1_s1', parentLogId: 't1_a1', turn: 1, actorId: 'p1', actorName: 'Alice', message: 'Sub 1a' },
    { id: 't1_a1_s2', parentLogId: 't1_a1', turn: 1, actorId: 'p1', actorName: 'Alice', message: 'Sub 1b' },
    { id: 't1_a2', turn: 1, actorId: 'p1', actorName: 'Alice', message: 'Action 2 — Alice melds.' },
    { id: 't2_a1', turn: 2, actorId: 'p2', actorName: 'Bob', message: 'Action 1 — Bob draws a [1].' },
    { id: 't2_a2', turn: 2, actorId: 'p2', actorName: 'Bob', message: 'Action 2 — Bob achieves.' },
  ];

  const chrono = groupLogEntries(entries, 'chronological');
  assert.deepEqual(chrono.map((t) => t.turn), [1, 2]);
  assert.deepEqual(chrono[0].players[0].entries.map((i) => i.entry.id), ['t1_a1', 't1_a2']);
  assert.deepEqual(chrono[0].players[0].entries[0].subEntries.map((s) => s.id), ['t1_a1_s1', 't1_a1_s2']);

  const rev = groupLogEntries(entries, 'reverse');
  assert.deepEqual(rev.map((t) => t.turn), [2, 1]);
  assert.deepEqual(rev[0].players[0].entries.map((i) => i.entry.id), ['t2_a2', 't2_a1']);
  assert.deepEqual(rev[1].players[0].entries.map((i) => i.entry.id), ['t1_a2', 't1_a1']);
  assert.deepEqual(rev[1].players[0].entries[1].subEntries.map((s) => s.id), ['t1_a1_s1', 't1_a1_s2']);

  const mixed = groupLogEntries(entries, 'turns_up_actions_down');
  assert.deepEqual(mixed.map((t) => t.turn), [2, 1]);
  assert.deepEqual(mixed[0].players[0].entries.map((i) => i.entry.id), ['t2_a1', 't2_a2']);
  assert.deepEqual(mixed[1].players[0].entries.map((i) => i.entry.id), ['t1_a1', 't1_a2']);
  assert.deepEqual(mixed[1].players[0].entries[0].subEntries.map((s) => s.id), ['t1_a1_s1', 't1_a1_s2']);
});

test('SPECIAL_ACHIEVEMENTS wording, dogma award card formatting, PlayerView, and notices work across all five specials', () => {
  assert.equal(
    SPECIAL_ACHIEVEMENTS.empire.description,
    'Claim this special achievement at the end of any action if you have at least three icons on your board of each of these six types: {{tower}}, {{lightbulb}}, {{leaf}}, {{factory}}, {{clock}}, {{crown}}.'
  );
  assert.equal(
    SPECIAL_ACHIEVEMENTS.wonder.description,
    'Claim this special achievement at the end of any action if you have five colors splayed on your board, and each is splayed either right, up, or aslant.'
  );
  assert.equal(
    SPECIAL_ACHIEVEMENTS.universe.description,
    'Claim this special achievement at the end of any action if you have five top cards, and each is of value at least 8.'
  );
  assert.equal(
    SPECIAL_ACHIEVEMENTS.monument.description,
    'Claim this special achievement at the end of any action if you have at least four top cards with a DEMAND effect.'
  );
  assert.equal(
    SPECIAL_ACHIEVEMENTS.world.description,
    'Claim this special achievement at the end of any action if you have at least twelve {{clock}} on your board.'
  );
  assert.ok(
    formatIconText(SPECIAL_ACHIEVEMENTS.empire.description, 'descriptors').includes(
      'Tower, Lightbulb, Leaf, Factory, Clock, Crown'
    )
  );
  assert.ok(
    formatIconText(SPECIAL_ACHIEVEMENTS.empire.description, 'official').includes(
      'Authority, Concept, Health, Industry, Efficiency, Prosperity'
    )
  );
  assert.ok(formatIconText(SPECIAL_ACHIEVEMENTS.world.description, 'descriptors').includes('twelve Clock'));
  assert.ok(formatIconText(SPECIAL_ACHIEVEMENTS.world.description, 'official').includes('twelve Efficiency'));

  assert.equal(formatSpecialAwardCardName('MASONRY', 'monument'), 'Masonry');
  assert.equal(formatSpecialAwardCardName('CONSTRUCTION', 'empire'), 'Construction');
  assert.equal(formatSpecialAwardCardName('TRANSLATION', 'world'), 'Translation');
  assert.equal(formatSpecialAwardCardName('INVENTION', 'wonder'), 'Invention');
  assert.equal(formatSpecialAwardCardName('ASTRONOMY', 'universe'), 'Astronomy');

  const before = makePlayingState(101);
  const after = cloneGameState(before);
  claimSpecialAchievement(after, 'p1', 'monument', { viaCardName: 'MASONRY' });
  claimSpecialAchievement(after, 'p2', 'world');

  const view = projectPlayerView(after, 'p1');
  const p1Mon = view.players[0].achievementBacks.find((a) => a.specialId === 'monument');
  const p2World = view.players[1].achievementBacks.find((a) => a.specialId === 'world');
  assert.equal(p1Mon?.viaCardName, 'MASONRY');
  assert.equal(p2World?.viaCardName, undefined);

  const sorted = getSortedSpecialAchievements(
    after.availableSpecialAchievements,
    view.players,
    after.specialAchievementStatus
  );
  assert.equal(sorted.find((r) => r.def.id === 'monument')?.viaCardName, 'Masonry');
  assert.equal(sorted.find((r) => r.def.id === 'world')?.viaCardName, null);

  const notices = collectAchievementNotices(before, after, true);
  assert.equal(notices.find((n) => n.playerName === 'Alice')?.viaCardName, 'Masonry');
  assert.equal(notices.find((n) => n.playerName === 'Bob')?.viaCardName, undefined);
});

test('getCurrentActionLabel, actionLabel tags, and duplicate lastTurnActionsByPlayer highlights track Action 1 and Action 2', () => {
  const s = createGame({
    variant: '1v1',
    controlMode: 'vs_ai',
    playerNames: ['Alice', 'Bob'],
    seed: 202,
  });
  const sSetup1 = applyAction(s, {
    type: 'setup_meld',
    playerId: 'p1',
    cardInstanceId: s.players[0].hand[0].instanceId,
  });
  const sTurn1 = applyAction(sSetup1, {
    type: 'setup_meld',
    playerId: 'p2',
    cardInstanceId: sSetup1.players[1].hand[0].instanceId,
  });
  // Turn 1 of 1v1 is 1-action turn -> Action 1.
  assert.equal(sTurn1.actionsTotalThisTurn, 1);
  assert.equal(getCurrentActionLabel(sTurn1), 'Action 1');

  // Switch to a standard 2-action turn for Action 1 vs Action 2 checks.
  const turn2Start = cloneGameState(sTurn1);
  turn2Start.currentPlayerIndex = 0;
  turn2Start.actionsRemaining = 2;
  turn2Start.actionsTotalThisTurn = 2;
  turn2Start.lastTurnActionsByPlayer = {};
  assert.equal(getCurrentActionLabel(turn2Start), 'Action 1');

  const afterDraw1 = applyAction(turn2Start, { type: 'draw', playerId: 'p1' });
  assert.equal(afterDraw1.actionsRemaining, 1);
  assert.equal(getCurrentActionLabel(afterDraw1), 'Action 2');

  const afterDraw2 = applyAction(afterDraw1, { type: 'draw', playerId: 'p1' });
  assert.deepEqual(
    afterDraw2.lastTurnActionsByPlayer?.p1,
    [{ kind: 'draw' }, { kind: 'draw' }]
  );
  // Turn passed to p2; p2's highlights reset cleanly while p1 retains 2x draw highlight until p1's next turn.
  assert.deepEqual(afterDraw2.lastTurnActionsByPlayer?.p2, []);

  // Verify 2x meld on the same stack color records two identical meld highlights, and Action 2 dogma failures/repeat draws get 'Action 2'.
  const repeatState = makePlayingState(303);
  repeatState.actionsTotalThisTurn = 2;
  repeatState.actionsRemaining = 2;
  const aliceRed1 = instantiateCard(getCardDefById('B001'), 'r_meld_1');
  const aliceRed2 = instantiateCard(getCardDefById('B003'), 'r_meld_2');
  repeatState.players[0].hand = [aliceRed1, aliceRed2];
  const afterMeld1 = applyAction(repeatState, {
    type: 'meld',
    playerId: 'p1',
    cardInstanceId: aliceRed1.instanceId,
  });
  const afterMeld2 = applyAction(afterMeld1, {
    type: 'meld',
    playerId: 'p1',
    cardInstanceId: aliceRed2.instanceId,
  });
  assert.deepEqual(afterMeld2.lastTurnActionsByPlayer?.p1, [
    { kind: 'meld', color: 'red' },
    { kind: 'meld', color: 'red' },
  ]);

  // Action 2 failure & repeat draw actionLabel verification:
  const dogmaTurn = makePlayingState(404);
  dogmaTurn.actionsTotalThisTurn = 2;
  dogmaTurn.actionsRemaining = 2;
  dogmaTurn.players[0].board.red.cards = [instantiateCard(getCardDefById('B002'), 'mw_top')];
  dogmaTurn.players[0].board.red.splay = 'none';
  // Perform Action 1 (draw), leaving Action 2 for Dogma.
  const action2Ready = applyAction(dogmaTurn, { type: 'draw', playerId: 'p1' });
  assert.equal(getCurrentActionLabel(action2Ready), 'Action 2');
  // Put a tower card on top of Age 1 deck so Metalworking repeats and draws a non-tower card second.
  action2Ready.decks[1].unshift(instantiateCard(getCardDefById('B004'), 'ag_stop'));
  action2Ready.decks[1].unshift(instantiateCard(getCardDefById('B001'), 'arch_hit'));
  const afterAction2Mw = applyAction(action2Ready, { type: 'dogma', playerId: 'p1', color: 'red' });
  const mwNotices = collectCompletedCardActionNotices(afterAction2Mw, new Set(), 'p1');
  assert.equal(mwNotices.length, 1);
  assert.equal(mwNotices[0].cardDefId, 'B002');
  assert.equal(mwNotices[0].actionLabel, 'Action 2');

  // Failure notice on Action 1 vs Action 2:
  const failTurn = makePlayingState(505);
  failTurn.actionsTotalThisTurn = 2;
  failTurn.actionsRemaining = 2;
  failTurn.players[0].board.red.cards = [instantiateCard(getCardDefById('B002'), 'mw_fail')];
  failTurn.players[0].board.red.splay = 'none';
  failTurn.players[0].board.purple.cards = [];
  // Force empty Age 1 and Age 2+ decks? Use Archery B001 against Bob with empty hand & board so opponent gets empty hand notice, OR use Masonry with no towers in hand!
  failTurn.players[0].board.yellow.cards = [instantiateCard(getCardDefById('B006'), 'mas_fail')];
  failTurn.players[0].board.yellow.splay = 'none';
  failTurn.players[0].hand = [];
  failTurn.players[1].board.red.cards = [];
  failTurn.players[1].board.yellow.cards = [];
  const afterFailAct1 = applyAction(failTurn, { type: 'dogma', playerId: 'p1', color: 'yellow' });
  const failures = collectCompletedDogmaFailures(afterFailAct1, new Set());
  assert.equal(failures.length, 1);
  assert.equal(failures[0].actionLabel, 'Action 1');
});

test('Dogma order: dogma actions (including Masonry Monument) -> sharing free draw -> multiple end-of-action special achievements', () => {
  const s = makePlayingState(606);
  s.actionsTotalThisTurn = 2;
  s.actionsRemaining = 2;
  s.manualEndTurn = true;
  s.players[0].achievements = [];
  s.players[0].hand = []; // Ensures Masonry Ability 1 records a dogma notice for Alice and needs no prompt for Alice.

  // Alice board:
  // - Yellow (right): [Agriculture, Masonry] -> Masonry top has 3 towers; Agriculture has 0 towers.
  // - Red (up, 3 cards exact for Monument!): [Flight, Mobility, Fission] -> 5 clocks.
  // - Blue (up): [Quantum Theory, Bioengineering, Rocketry] -> 7 clocks (5 + 7 = 12 clocks).
  // - Green (right): [Sailing, Databases] -> 3 more clocks (total 15 clocks >= 12 for World).
  // - Purple (right): [City States, A.I] -> all 5 colors splayed right/up -> Wonder!
  s.players[0].board = {
    red: {
      color: 'red',
      cards: [
        instantiateCard(getCardDefById('B076'), 'a_r1'),
        instantiateCard(getCardDefById('B077'), 'a_r2'),
        instantiateCard(getCardDefById('B087'), 'a_r3'),
      ],
      splay: 'up',
    },
    yellow: {
      color: 'yellow',
      cards: [
        instantiateCard(getCardDefById('B004'), 'a_y1'),
        instantiateCard(getCardDefById('B006'), 'a_y2'),
      ],
      splay: 'right',
    },
    green: {
      color: 'green',
      cards: [
        instantiateCard(getCardDefById('B008'), 'a_g1'),
        instantiateCard(getCardDefById('B100'), 'a_g2'),
      ],
      splay: 'right',
    },
    blue: {
      color: 'blue',
      cards: [
        instantiateCard(getCardDefById('B082'), 'a_b1'),
        instantiateCard(getCardDefById('B102'), 'a_b2'),
        instantiateCard(getCardDefById('B083'), 'a_b3'),
      ],
      splay: 'up',
    },
    purple: {
      color: 'purple',
      cards: [
        instantiateCard(getCardDefById('B013'), 'a_p1'),
        instantiateCard(getCardDefById('B104'), 'a_p2'),
      ],
      splay: 'right',
    },
  };

  // Bob board has >= 5 towers (Metalworking 3 + Domestication 2 = 5 towers >= Alice's towers) so Bob shares Masonry,
  // and holds Archery (has tower) in hand so sharing melds it and triggers Alice's sharing free draw bonus.
  const bHandTower = instantiateCard(getCardDefById('B001'), 'b_hand_tower');
  s.players[1].board.red = { color: 'red', cards: [instantiateCard(getCardDefById('B002'), 'b_r1')], splay: 'none' };
  s.players[1].board.yellow = { color: 'yellow', cards: [instantiateCard(getCardDefById('B005'), 'b_y1')], splay: 'none' };
  s.players[1].hand = [bHandTower];
  s.players[1].achievements = [];

  const logStart = s.log.length;
  const handStart = s.players[0].hand.length;

  let afterDogma = applyAction(s, { type: 'dogma', playerId: 'p1', color: 'yellow' });
  assert.equal(afterDogma.pendingPrompts.length, 1);
  const bobPrompt = afterDogma.pendingPrompts[0];
  assert.equal(bobPrompt.playerId, 'p2');
  assert.equal(bobPrompt.kind, 'choose_cards');

  // Bob melds Archery while sharing Ability 1 -> triggers Sharing Free Draw, while Ability 2 awards Monument to Alice,
  // and end-of-action checks award both World and Wonder in the same action.
  afterDogma = applyAction(afterDogma, {
    type: 'answer_prompt',
    playerId: 'p2',
    promptId: bobPrompt.id,
    selectedCardIds: [bHandTower.instanceId],
  });
  assert.equal(afterDogma.pendingPrompts.length, 0);

  // Sharing bonus free draw gave Alice 1 card.
  assert.equal(afterDogma.players[0].hand.length, handStart + 1);

  const aliceSpecials = afterDogma.players[0].achievements.filter((a) => a.kind === 'special');
  assert.deepEqual(
    aliceSpecials.map((a) => a.specialId).sort(),
    ['monument', 'wonder', 'world']
  );
  assert.equal(aliceSpecials.find((a) => a.specialId === 'monument')?.viaCardName, 'MASONRY');
  assert.equal(aliceSpecials.find((a) => a.specialId === 'world')?.viaCardName, undefined);
  assert.equal(aliceSpecials.find((a) => a.specialId === 'wonder')?.viaCardName, undefined);

  const actionLogs = afterDogma.log.slice(logStart);
  const monLogIdx = actionLogs.findIndex((e) => e.message.includes('Claimed Special Achievement: Monument (via MASONRY)'));
  const shareLogIdx = actionLogs.findIndex((e) => e.message.includes('(sharing bonus)'));
  const worldLogIdx = actionLogs.findIndex((e) => e.message.includes('Claimed Special Achievement: World'));
  const wonderLogIdx = actionLogs.findIndex((e) => e.message.includes('Claimed Special Achievement: Wonder'));
  assert.ok(monLogIdx >= 0 && shareLogIdx >= 0 && worldLogIdx >= 0 && wonderLogIdx >= 0);
  assert.ok(monLogIdx < shareLogIdx, 'Dogma-awarded Monument must execute before Sharing free draw');
  assert.ok(shareLogIdx < worldLogIdx && shareLogIdx < wonderLogIdx, 'End-of-action special achievements must trigger after Sharing free draw');

  const notices = collectAchievementNotices(s, afterDogma, true);
  assert.equal(notices.length, 3);
  assert.ok(notices.every((n) => n.actionLabel === 'Action 1'));
  assert.equal(notices.find((n) => n.title.includes('Monument'))?.viaCardName, 'Masonry');
  assert.equal(notices.find((n) => n.title.includes('World'))?.viaCardName, undefined);
  assert.equal(notices.find((n) => n.title.includes('Wonder'))?.viaCardName, undefined);
});

test('Mysticism (B015) hit and miss both emit informational CardActionNotice with CardTile preview', () => {
  const sHit = makePlayingState(42, false);
  const myst = instantiateCard(getCardDefById('B015'), 'p1_myst_hit');
  const purpleHit = instantiateCard(getCardDefById('B014'), 'deck_hit_purple');
  const bonusCard = instantiateCard(getCardDefById('B009'), 'deck_hit_bonus');
  sHit.players[0].board.purple = { color: 'purple', cards: [myst], splay: 'none' };
  sHit.players[0].board.red = { color: 'red', cards: [], splay: 'none' };
  sHit.players[0].board.yellow = { color: 'yellow', cards: [], splay: 'none' };
  sHit.players[0].board.green = { color: 'green', cards: [], splay: 'none' };
  sHit.players[0].board.blue = { color: 'blue', cards: [], splay: 'none' };
  sHit.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sHit.decks[1] = [purpleHit, bonusCard, ...sHit.decks[1]];

  const afterHit = applyAction(sHit, { type: 'dogma', playerId: 'p1', color: 'purple' });
  assert.equal(collectCompletedDogmaFailures(afterHit, new Set()).length, 0);
  const hitNotices = collectCompletedCardActionNotices(afterHit, new Set(), 'p1');
  assert.equal(hitNotices.length, 1);
  assert.equal(hitNotices[0].kind, 'info');
  assert.ok(hitNotices[0].details.some((d) => d.line.includes('CODE OF LAWS') && d.line.includes('matched')));
  assert.ok(hitNotices[0].cards?.some((c) => c.defId === 'B014'));
  assert.ok(hitNotices[0].cards?.some((c) => c.defId === 'B009'));

  const sMiss = makePlayingState(42, false);
  sMiss.players[0].board.purple = { color: 'purple', cards: [instantiateCard(getCardDefById('B015'), 'p1_myst_miss')], splay: 'none' };
  sMiss.players[0].board.red = { color: 'red', cards: [], splay: 'none' };
  sMiss.players[0].board.yellow = { color: 'yellow', cards: [], splay: 'none' };
  sMiss.players[0].board.green = { color: 'green', cards: [], splay: 'none' };
  sMiss.players[0].board.blue = { color: 'blue', cards: [], splay: 'none' };
  sMiss.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  const redMiss = instantiateCard(getCardDefById('B001'), 'deck_miss_red');
  sMiss.decks[1] = [redMiss, ...sMiss.decks[1]];

  const afterMiss = applyAction(sMiss, { type: 'dogma', playerId: 'p1', color: 'purple' });
  assert.equal(collectCompletedDogmaFailures(afterMiss, new Set()).length, 0);
  const missNotices = collectCompletedCardActionNotices(afterMiss, new Set(), 'p1');
  assert.equal(missNotices.length, 1);
  assert.equal(missNotices[0].kind, 'info');
  assert.ok(missNotices[0].details.some((d) => d.line.includes('ARCHERY') && d.line.includes('not on board')));
  assert.ok(missNotices[0].cards?.some((c) => c.defId === 'B001'));
});

test('Oars (B003) loop-end stays clean after 1+ transfer while initial 0-crown emits failure', () => {
  const sLoop = makePlayingState(42, false);
  sLoop.players[0].board.red = { color: 'red', cards: [instantiateCard(getCardDefById('B003'), 'p1_oars')], splay: 'none' };
  sLoop.players[0].board.yellow = { color: 'yellow', cards: [], splay: 'none' };
  sLoop.players[0].board.green = { color: 'green', cards: [], splay: 'none' };
  sLoop.players[0].board.blue = { color: 'blue', cards: [], splay: 'none' };
  sLoop.players[0].board.purple = { color: 'purple', cards: [], splay: 'none' };
  sLoop.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sLoop.players[1].hand = [instantiateCard(getCardDefById('B005'), 'p2_crown_hand')];
  sLoop.decks[1] = [instantiateCard(getCardDefById('B004'), 'deck_no_crown'), ...sLoop.decks[1]];

  const afterLoop = applyAction(sLoop, { type: 'dogma', playerId: 'p1', color: 'red' });
  assert.equal(collectCompletedDogmaFailures(afterLoop, new Set()).length, 0);
  const loopNotices = collectCompletedCardActionNotices(afterLoop, new Set(), 'p1');
  assert.equal(loopNotices.length, 1);
  assert.equal(loopNotices[0].kind, 'info');
  assert.ok(loopNotices[0].cards?.some((c) => c.defId === 'B005'));

  const sZero = makePlayingState(42, false);
  sZero.players[0].board.red = { color: 'red', cards: [instantiateCard(getCardDefById('B003'), 'p1_oars_zero')], splay: 'none' };
  sZero.players[0].board.yellow = { color: 'yellow', cards: [], splay: 'none' };
  sZero.players[0].board.green = { color: 'green', cards: [], splay: 'none' };
  sZero.players[0].board.blue = { color: 'blue', cards: [], splay: 'none' };
  sZero.players[0].board.purple = { color: 'purple', cards: [], splay: 'none' };
  sZero.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sZero.players[1].hand = [instantiateCard(getCardDefById('B004'), 'p2_nocrown_hand')];
  sZero.decks[1] = [instantiateCard(getCardDefById('B009'), 'deck_oars_ab2'), ...sZero.decks[1]];

  const afterZero = applyAction(sZero, { type: 'dogma', playerId: 'p1', color: 'red' });
  const failuresZero = collectCompletedDogmaFailures(afterZero, new Set());
  assert.equal(failuresZero.length, 1);
  assert.equal(failuresZero[0].hasDemandFailure, true);
  assert.ok(failuresZero[0].details.some((d) => d.line.includes('crown')));
  const noticesZero = collectCompletedCardActionNotices(afterZero, new Set(), 'p1');
  assert.equal(noticesZero.length, 1);
  assert.equal(noticesZero[0].kind, 'mixed');
  assert.ok(noticesZero[0].cards?.some((c) => c.defId === 'B009'));
});

test('Translation (B033) keeps unmet World silent and emits failure when met and World is unavailable', () => {
  const sUnmet = makePlayingState(42, false);
  sUnmet.players[0].board.blue = { color: 'blue', cards: [instantiateCard(getCardDefById('B033'), 'p1_trans')], splay: 'none' };
  sUnmet.players[0].board.yellow = { color: 'yellow', cards: [instantiateCard(getCardDefById('B004'), 'p1_agri_nocrown')], splay: 'none' };
  sUnmet.players[0].board.red = { color: 'red', cards: [], splay: 'none' };
  sUnmet.players[0].board.green = { color: 'green', cards: [], splay: 'none' };
  sUnmet.players[0].board.purple = { color: 'purple', cards: [], splay: 'none' };
  sUnmet.players[0].scorePile = [instantiateCard(getCardDefById('B004'), 'p1_trans_sc1')];
  sUnmet.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  let afterUnmet = applyAction(sUnmet, { type: 'dogma', playerId: 'p1', color: 'blue' });
  afterUnmet = applyAction(afterUnmet, {
    type: 'answer_prompt',
    playerId: 'p1',
    promptId: afterUnmet.pendingPrompts[0].id,
    confirmed: false,
  });
  assert.equal(collectCompletedDogmaFailures(afterUnmet, new Set()).length, 0);

  const sAvail = makePlayingState(42, false);
  sAvail.players[0].board.blue = { color: 'blue', cards: [instantiateCard(getCardDefById('B033'), 'p1_trans2')], splay: 'none' };
  sAvail.players[0].board.red = { color: 'red', cards: [], splay: 'none' };
  sAvail.players[0].board.yellow = { color: 'yellow', cards: [], splay: 'none' };
  sAvail.players[0].board.green = { color: 'green', cards: [], splay: 'none' };
  sAvail.players[0].board.purple = { color: 'purple', cards: [], splay: 'none' };
  sAvail.players[0].scorePile = [instantiateCard(getCardDefById('B005'), 'p1_trans_sc2')];
  sAvail.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  claimSpecialAchievement(sAvail, 'p2', 'world');
  let afterUnavail = applyAction(sAvail, { type: 'dogma', playerId: 'p1', color: 'blue' });
  afterUnavail = applyAction(afterUnavail, {
    type: 'answer_prompt',
    playerId: 'p1',
    promptId: afterUnavail.pendingPrompts[0].id,
    confirmed: false,
  });
  const failuresUnavail = collectCompletedDogmaFailures(afterUnavail, new Set());
  assert.equal(failuresUnavail.length, 1);
  assert.ok(failuresUnavail[0].details.some((d) => d.line.includes('World unavailable: Already claimed')));
});

test('Previously silent failure paths and Classification 0-steal emit expected notices', () => {
  // B068 Refrigeration Ab2 empty hand
  const sRefrig = makePlayingState(42, false);
  sRefrig.players[0].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [instantiateCard(getCardDefById('B068'), 'p1_refrig')], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sRefrig.players[0].hand = [];
  sRefrig.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sRefrig.players[1].hand = [instantiateCard(getCardDefById('B001'), 'p2_refrig_h1')];
  const afterRefrig = applyAction(sRefrig, { type: 'dogma', playerId: 'p1', color: 'yellow' });
  assert.ok(collectCompletedDogmaFailures(afterRefrig, new Set()).some((f) => f.details.some((d) => d.line.includes('Hand empty (no card to score)'))));

  // B069 Sanitation empty hands & empty [7]/[8] decks
  const sSanit = makePlayingState(42, false);
  sSanit.players[0].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [instantiateCard(getCardDefById('B069'), 'p1_sanit')], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sSanit.players[0].hand = [];
  sSanit.players[1].hand = [];
  sSanit.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sSanit.decks[7] = [];
  sSanit.decks[8] = [];
  const afterSanit = applyAction(sSanit, { type: 'dogma', playerId: 'p1', color: 'yellow' });
  const sanitFailures = collectCompletedDogmaFailures(afterSanit, new Set());
  assert.equal(sanitFailures.length, 1);
  assert.ok(sanitFailures[0].details.some((d) => d.line.includes('Both hands empty')));
  assert.ok(sanitFailures[0].details.some((d) => d.line.includes('Both [7] and [8] decks already empty')));

  // B018 Canal Building junk3 empty deck
  const sCanal = makePlayingState(42, false);
  sCanal.players[0].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [instantiateCard(getCardDefById('B018'), 'p1_canal')], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sCanal.players[0].hand = [];
  sCanal.players[0].scorePile = [];
  sCanal.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sCanal.decks[3] = [];
  let afterCanal = applyAction(sCanal, { type: 'dogma', playerId: 'p1', color: 'yellow' });
  assert.equal(afterCanal.pendingPrompts.length, 1);
  afterCanal = applyAction(afterCanal, {
    type: 'answer_prompt',
    playerId: 'p1',
    promptId: afterCanal.pendingPrompts[0].id,
    selectedOptionId: 'junk3',
  });
  const canalFailures = collectCompletedDogmaFailures(afterCanal, new Set());
  assert.ok(canalFailures.some((f) => f.details.some((d) => d.line.includes('[3] deck already empty'))));

  // B016 Construction 0-hand failure
  const sConst = makePlayingState(42, false);
  sConst.players[0].board.red = { color: 'red', cards: [instantiateCard(getCardDefById('B016'), 'p1_const')], splay: 'none' };
  sConst.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sConst.players[1].hand = [];
  const afterConst = applyAction(sConst, { type: 'dogma', playerId: 'p1', color: 'red' });
  const constFailures = collectCompletedDogmaFailures(afterConst, new Set());
  assert.ok(constFailures.some((f) => f.hasDemandFailure && f.details.some((d) => d.line.includes('Hand empty'))));

  // B045 Reformation Ab2 maxTuck === 0 when no splayed colors exist
  const sRef = makePlayingState(42, false);
  sRef.players[0].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [instantiateCard(getCardDefById('B045'), 'p1_ref')], splay: 'none' },
  };
  sRef.players[0].hand = [instantiateCard(getCardDefById('B001'), 'p1_ref_h1')];
  sRef.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  const afterRef = applyAction(sRef, { type: 'dogma', playerId: 'p1', color: 'purple' });
  assert.ok(collectCompletedDogmaFailures(afterRef, new Set()).some((f) => f.details.some((d) => d.line.includes('No splayed colors on board.'))));

  // B060 Classification 0-steal informational notice with revealed card preview
  const sClass = makePlayingState(42, false);
  sClass.players[0].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [instantiateCard(getCardDefById('B060'), 'p1_class')], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sClass.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  const greenHand = instantiateCard(getCardDefById('B008'), 'p1_green_rev');
  sClass.players[0].hand = [greenHand];
  sClass.players[1].hand = [instantiateCard(getCardDefById('B001'), 'p2_red_only')];
  const afterClass = applyAction(sClass, { type: 'dogma', playerId: 'p1', color: 'green' });
  assert.equal(collectCompletedDogmaFailures(afterClass, new Set()).length, 0);
  const classNotices = collectCompletedCardActionNotices(afterClass, new Set(), 'p1');
  assert.equal(classNotices.length, 1);
  assert.equal(classNotices[0].kind, 'info');
  assert.ok(classNotices[0].details.some((d) => d.line.includes('transferred 0 green card(s)')));
  assert.ok(classNotices[0].cards?.some((c) => c.defId === 'B008'));
});

test('Choice 3A: collectSequentialPopupEvents never emits legacy repeat_draw popups and respects Recap self_execute off', () => {
  const base = createGame({
    variant: '1v1',
    controlMode: 'pass_and_play',
    playerNames: ['Alice', 'Bob'],
    seed: 99,
  });
  const baseline = createSequentialPopupBaseline(base);
  const metalCard = instantiateCard(getCardDefById('B002'), 'rd_card');
  const nextState: GameState = {
    ...cloneGameState(base),
    repeatDrawEvents: [
      {
        id: 'rd_human',
        seq: 10,
        turn: 1,
        actorId: 'p1',
        actorName: 'Alice',
        sourceCardDefId: 'B002',
        sourceCardName: 'METALWORKING',
        stepNumber: 1,
        card: metalCard,
        repeats: false,
        badge: 'Stop',
        outcomeText: 'Kept in hand.',
      },
      {
        id: 'rd_ai',
        seq: 11,
        turn: 1,
        actorId: 'p2',
        actorName: 'Bob',
        sourceCardDefId: 'B002',
        sourceCardName: 'METALWORKING',
        stepNumber: 1,
        card: instantiateCard(getCardDefById('B001'), 'rd_ai_card'),
        repeats: false,
        badge: 'Stop',
        outcomeText: 'AI repeat.',
      },
    ],
    selfExecuteEvents: [
      {
        id: 'se_human',
        seq: 12,
        turn: 1,
        actorId: 'p1',
        actorName: 'Alice',
        isSharing: false,
        sourceCardDefId: 'B114',
        sourceCardName: 'ESCAPISM',
        card: metalCard,
        depth: 1,
        chainTriggered: false,
        hasNonDemandAbilities: true,
        details: ['Self-executed.'],
      },
    ],
  };
  nextState.players[1].isAI = true;

  // Player Turn for p1 with playerTurnPopups ON: skips repeat_draw completely, keeps self_execute
  const p1Turn = collectSequentialPopupEvents(baseline, nextState, {
    viewerId: 'p1',
    showOpponentMoves: 'full',
    showHumanOpponentMoves: 'full',
    showPlayerTurnPopups: true,
  });
  assert.deepEqual(p1Turn.map((e) => e.kind), ['self_execute']);

  // Player Turn for p1 with playerTurnPopups OFF: keeps mandatory/trigger self_execute
  const p1NoTurnPopups = collectSequentialPopupEvents(baseline, nextState, {
    viewerId: 'p1',
    showOpponentMoves: 'full',
    showHumanOpponentMoves: 'full',
    showPlayerTurnPopups: false,
  });
  assert.deepEqual(p1NoTurnPopups.map((e) => e.kind), ['self_execute']);

  // Recap for p2: skips repeat_draw and respects showHumanOpponentMoves === 'off'
  const p2RecapDetailed = collectSequentialPopupEvents(baseline, nextState, {
    viewerId: 'p2',
    showOpponentMoves: 'full',
    showHumanOpponentMoves: 'full',
    showPlayerTurnPopups: true,
  });
  assert.deepEqual(p2RecapDetailed.map((e) => e.kind), ['self_execute']);

  const p2RecapOff = collectSequentialPopupEvents(baseline, nextState, {
    viewerId: 'p2',
    showOpponentMoves: 'full',
    showHumanOpponentMoves: 'off',
    showPlayerTurnPopups: true,
  });
  assert.equal(p2RecapOff.length, 0);
});

test('Writing pure hand draw, Sharing Free Draw aggregation, secrecy projection, and post-prompt afterPrompt attribution', () => {
  // 1. Pure hand draw (Writing) + Sharing Free Draw + secrecy projection
  const sWrite = createGame({
    variant: '1v1',
    controlMode: 'pass_and_play',
    playerNames: ['Alice', 'Bob'],
    seed: 55,
  });
  let st = applyAction(sWrite, { type: 'setup_meld', playerId: 'p1', cardInstanceId: sWrite.players[0].hand[0].instanceId });
  st = applyAction(st, { type: 'setup_meld', playerId: 'p2', cardInstanceId: sWrite.players[1].hand[0].instanceId });
  st.currentPlayerIndex = 0;
  st.actionsRemaining = 2;
  st.players[0].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [instantiateCard(getCardDefById('B012'), 'p1_writing')], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  st.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [instantiateCard(getCardDefById('B012'), 'p2_writing')], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  const bobShareDraw = instantiateCard(getCardDefById('B018'), 'bob_share_2');
  const aliceDogmaDraw = instantiateCard(getCardDefById('B019'), 'alice_dogma_2');
  const aliceFreeBonus = instantiateCard(getCardDefById('B001'), 'alice_free_1');
  st.decks[2] = [bobShareDraw, aliceDogmaDraw, ...st.decks[2]];
  st.decks[1] = [aliceFreeBonus, ...st.decks[1]];

  const afterWrite = applyAction(st, { type: 'dogma', playerId: 'p1', color: 'blue' });
  const groups = claimCompletedDogmaNoticeGroups(afterWrite, new Set());
  assert.equal(groups.length, 1);
  assert.equal(groups[0].records.filter((r) => r.isFreeDraw).length, 1);

  const p1Summary = projectDogmaNoticeGroupForViewer(groups[0], 'p1');
  assert.ok(p1Summary);
  assert.equal(p1Summary.kind, 'info');
  assert.ok(p1Summary.details.some((d) => d.line.includes('Bob (Share): Drew [2].') && !d.line.includes('CANAL BUILDING')));
  assert.ok(p1Summary.details.some((d) => d.line.includes('FERMENTING')));
  assert.ok(p1Summary.details.some((d) => d.line.includes('sharing bonus): Drew ARCHERY [1]')));
  assert.ok(p1Summary.cards?.some((c) => c.defId === 'B019'));
  assert.ok(p1Summary.cards?.some((c) => c.defId === 'B001'));
  assert.ok(!p1Summary.cards?.some((c) => c.defId === 'B018'));

  const p2RecapSummary = projectDogmaNoticeGroupForViewer(groups[0], 'p2', { includeDirectOpponentSteps: true });
  assert.ok(p2RecapSummary);
  assert.equal(p2RecapSummary.details.length, 1);
  assert.ok(p2RecapSummary.details[0].line.includes('CANAL BUILDING'));
  assert.deepEqual(p2RecapSummary.cards?.map((c) => c.defId), ['B018']);

  // 2. Post-prompt attribution (afterPrompt: true) when Bob answers Agriculture prompt during Pass & Play
  const sAgri = createGame({
    variant: '1v1',
    controlMode: 'pass_and_play',
    playerNames: ['Alice', 'Bob'],
    seed: 77,
  });
  let sa = applyAction(sAgri, { type: 'setup_meld', playerId: 'p1', cardInstanceId: sAgri.players[0].hand[0].instanceId });
  sa = applyAction(sa, { type: 'setup_meld', playerId: 'p2', cardInstanceId: sa.players[1].hand[0].instanceId });
  sa.currentPlayerIndex = 0;
  sa.actionsRemaining = 2;
  sa.players[0].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [instantiateCard(getCardDefById('B004'), 'p1_agri')], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sa.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [instantiateCard(getCardDefById('B004'), 'p2_agri')], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  const bobRet = instantiateCard(getCardDefById('B001'), 'bob_ret_1');
  const bobScored2 = instantiateCard(getCardDefById('B020'), 'bob_sc_2');
  const aliceHandCard = instantiateCard(getCardDefById('B002'), 'alice_h_1');
  sa.players[1].hand = [bobRet];
  sa.players[0].hand = [aliceHandCard];
  sa.decks[2] = [bobScored2, ...sa.decks[2]];

  let afterAgri = applyAction(sa, { type: 'dogma', playerId: 'p1', color: 'yellow' });
  assert.equal(afterAgri.pendingPrompts[0]?.playerId, 'p2');
  afterAgri = applyAction(afterAgri, {
    type: 'answer_prompt',
    playerId: 'p2',
    promptId: afterAgri.pendingPrompts[0].id,
    selectedCardIds: [bobRet.instanceId],
  });
  // Alice still has her prompt pending, while Bob's post-prompt notice record uses compact Text + Age Summary
  const bobRecords = (afterAgri.dogmaFailureEvents ?? []).filter((r) => r.stepActorId === 'p2');
  assert.equal(bobRecords.length, 1);
  assert.equal(bobRecords[0].afterPrompt, true);
  assert.equal(bobRecords[0].kind, 'info');
  assert.equal(bobRecords[0].cards, undefined);

  // Complete Alice's prompt too, then project for Bob with includeDirectOpponentSteps: false -> still shows Bob's afterPrompt step with exact card names
  afterAgri = applyAction(afterAgri, {
    type: 'answer_prompt',
    playerId: 'p1',
    promptId: afterAgri.pendingPrompts[0].id,
    selectedCardIds: [],
  });
  const agriGroups = claimCompletedDogmaNoticeGroups(afterAgri, new Set());
  assert.equal(agriGroups.length, 1);
  const bobPostPrompt = projectDogmaNoticeGroupForViewer(agriGroups[0], 'p2', { includeDirectOpponentSteps: false });
  assert.ok(bobPostPrompt);
  assert.equal(bobPostPrompt.cards, undefined);
  assert.ok(bobPostPrompt.details.some((d) => d.line === 'Returned ARCHERY [1] and scored CURRENCY [2].'));
  assert.ok(afterAgri.log.some((e) => e.viewerMessages?.p2?.includes('CURRENCY [2]')));
});

test('deserializeGameState hydrates legacy untokenized card ability texts across hand, prompts, and activeDogma', () => {
  const s = createGame({
    variant: '1v1',
    playerNames: ['Alice', 'Bob'],
    playerIsAI: [false, true],
    seed: 5511,
  });
  const eng = instantiateCard(getCardDefById('B026'), 'legacy_eng');
  const legacyEng = {
    ...eng,
    abilities: [
      {
        index: 1,
        icon: 'tower' as const,
        isDemand: true,
        text: 'I DEMAND you transfer a top card with tower of each color from your board to my score pile!',
      },
      eng.abilities[1],
    ],
  };
  const oars = instantiateCard(getCardDefById('B003'), 'legacy_oars_txt');
  const legacyOars = {
    ...oars,
    featuredIcon: 'coin' as never,
    abilities: [
      {
        index: 1,
        icon: 'tower' as const,
        isDemand: true,
        text: 'I DEMAND you transfer a card with coin from your hand to my score pile! If you do, draw a [1], and repeat this effect!',
      },
      oars.abilities[1],
    ],
  };

  s.players[0].hand = [legacyEng];
  s.pendingPrompts = [
    {
      id: 'p_setup',
      kind: 'setup_meld',
      playerId: 'p1',
      title: 'Setup',
      options: [legacyOars],
    },
  ];
  s.activeDogma = {
    activatingPlayerId: 'p1',
    sourceCardDefId: 'B026',
    sourceCardName: 'ENGINEERING',
    featuredIcon: 'tower',
    lockedAbilities: legacyEng.abilities,
    eligibleToShareIds: [],
    vulnerableToDemandIds: ['p2'],
    steps: [
      {
        abilityIndex: 1,
        executingPlayerId: 'p2',
        isDemand: true,
        sourceCardDefId: 'B026',
        sourceCardName: 'ENGINEERING',
        sourceAbility: legacyEng.abilities[0],
      },
    ],
    currentStepIndex: 0,
    anyOpponentSharedCardChange: false,
    selfExecuteDepth: 0,
  };

  const upgraded = deserializeGameState(serializeGameState(s));
  assert.ok(upgraded.players[0].hand[0].abilities[0].text.includes('with {{tower}} of'));
  assert.equal(upgraded.players[0].hand[0].abilities[0].isDemand, true);
  assert.ok(
    upgraded.pendingPrompts[0].kind === 'setup_meld' &&
      upgraded.pendingPrompts[0].options[0].abilities[0].text.includes('with {{crown}} from')
  );
  assert.ok(upgraded.activeDogma?.lockedAbilities[0].text.includes('with {{tower}} of'));
  assert.ok(upgraded.activeDogma?.steps[0].sourceAbility?.text.includes('with {{tower}} of'));
});

test('allocateAbilityLineClamps distributes vertical space sensibly across 1, 2, and 3 abilities', () => {
  const mkRow = (naturalLines: number, lineHeight = 14, padBorderY = 4, iconOuterHeight = 14) => ({
    naturalHeight: padBorderY + Math.max(iconOuterHeight, naturalLines * lineHeight),
    naturalLines,
    padBorderY,
    iconOuterHeight,
    lineHeight,
  });

  // 1 ability: uses full available vertical space
  assert.deepEqual(allocateAbilityLineClamps(130, 2, [mkRow(8)]), [null]);
  assert.deepEqual(allocateAbilityLineClamps(130, 2, [mkRow(12)]), [9]); // 4 + 9*14 = 130

  // 2 abilities that fit within available space (e.g. Engineering 4 + 2 lines in 8-line box) -> no clamp
  assert.deepEqual(allocateAbilityLineClamps(120, 2, [mkRow(4), mkRow(2)]), [null, null]);

  // 2 abilities: long first + short second overflowing 5-line box -> short takes 1, long gets 4 (not capped at 3)
  // 5 lines budget across 2 rows: (4 + 4*14) + 2 + (4 + 14) = 80px
  assert.deepEqual(allocateAbilityLineClamps(80, 2, [mkRow(6), mkRow(1)]), [4, null]);

  // 2 abilities: short first + long second overflowing 5-line box -> short takes 2, long gets 3
  // (4 + 2*14) + 2 + (4 + 3*14) = 80px
  assert.deepEqual(allocateAbilityLineClamps(80, 2, [mkRow(2), mkRow(5)]), [null, 3]);

  // 2 abilities: both long in 5-line box -> balanced water-filling split [3, 2]
  assert.deepEqual(allocateAbilityLineClamps(80, 2, [mkRow(4), mkRow(4)]), [3, 2]);

  // 3 abilities: short ones finish and donate unused lines to the longer one
  // Budget for [2, 1, 3] = 6 lines: (4+28) + 2 + (4+14) + 2 + (4+42) = 100px
  assert.deepEqual(allocateAbilityLineClamps(100, 2, [mkRow(2), mkRow(1), mkRow(5)]), [
    null,
    null,
    3,
  ]);

  // Tall icon on 1-line row (iconOuterHeight 20 > lineHeight 14) still allocates accurately
  assert.deepEqual(
    allocateAbilityLineClamps(
      86,
      2,
      [mkRow(5, 14, 4, 20), mkRow(1, 14, 4, 20)]
    ),
    [4, null]
  );
});

test('choose_order and multi-select choose_cards prompts resolve unambiguous orderMode and instructions', () => {
  // 1. Encyclopedia (B063): choose_order for melding same-color cards -> orderMode 'meld', no contradictory subtitle
  const sEnc = makePlayingState(701);
  sEnc.players[0].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [instantiateCard(getCardDefById('B063'), 'enc_top')], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sEnc.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sEnc.players[0].scorePile = [
    instantiateCard(getCardDefById('B014'), 'enc_p1'), // Code of Laws [1] purple
    instantiateCard(getCardDefById('B015'), 'enc_p2'), // Mysticism [1] purple
  ];
  let rEnc = applyAction(sEnc, { type: 'dogma', playerId: 'p1', color: 'blue' });
  assert.equal(rEnc.pendingPrompts[0]?.kind, 'choose_option');
  rEnc = applyAction(rEnc, {
    type: 'answer_prompt',
    playerId: 'p1',
    promptId: rEnc.pendingPrompts[0].id,
    selectedOptionId: 'age_1',
  });
  const encOrderPrompt = rEnc.pendingPrompts[0];
  assert.equal(encOrderPrompt?.kind, 'choose_order');
  if (encOrderPrompt?.kind === 'choose_order') {
    assert.equal(encOrderPrompt.orderMode, 'meld');
    assert.equal(resolveChooseOrderMode(encOrderPrompt), 'meld');
    assert.ok(!/Click cards in order/i.test(encOrderPrompt.subtitle ?? ''));
    const inst = getChooseOrderInstruction('meld', encOrderPrompt.cards.length);
    assert.ok(inst.includes('melded first (goes under)'));
    assert.ok(inst.includes('#2 = melded last (ends on top)'));
  }

  // 2. Reformation (B045): choose_cards pick is unordered ('none'), then choose_order is 'tuck'
  const sRef = makePlayingState(702);
  sRef.players[0].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: {
      color: 'yellow',
      cards: [instantiateCard(getCardDefById('B004'), 'ref_y0'), instantiateCard(getCardDefById('B005'), 'ref_y1')],
      splay: 'left',
    },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: {
      color: 'purple',
      cards: [instantiateCard(getCardDefById('B014'), 'ref_p0'), instantiateCard(getCardDefById('B045'), 'ref_top')],
      splay: 'left',
    },
  };
  sRef.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sRef.players[0].hand = [
    instantiateCard(getCardDefById('B001'), 'ref_r1'),
    instantiateCard(getCardDefById('B002'), 'ref_r2'),
  ];
  let rRef = applyAction(sRef, { type: 'dogma', playerId: 'p1', color: 'purple' });
  rRef = applyAction(rRef, {
    type: 'answer_prompt',
    playerId: 'p1',
    promptId: rRef.pendingPrompts[0].id,
    selectedColor: 'purple',
  });
  const refPickPrompt = rRef.pendingPrompts[0];
  assert.equal(refPickPrompt?.kind, 'choose_cards');
  if (refPickPrompt?.kind === 'choose_cards') {
    assert.equal(refPickPrompt.orderMode, 'none');
    assert.equal(resolveChooseCardsOrderMode(refPickPrompt), 'none');
  }
  rRef = applyAction(rRef, {
    type: 'answer_prompt',
    playerId: 'p1',
    promptId: rRef.pendingPrompts[0].id,
    selectedCardIds: refPickPrompt?.kind === 'choose_cards' ? refPickPrompt.candidates.map((c) => c.instanceId) : [],
  });
  const refOrderPrompt = rRef.pendingPrompts[0];
  assert.equal(refOrderPrompt?.kind, 'choose_order');
  if (refOrderPrompt?.kind === 'choose_order') {
    assert.equal(refOrderPrompt.orderMode, 'tuck');
    assert.equal(resolveChooseOrderMode(refOrderPrompt), 'tuck');
    assert.ok(!/Click cards in order/i.test(refOrderPrompt.subtitle ?? ''));
    const inst = getChooseOrderInstruction('tuck', refOrderPrompt.cards.length);
    assert.ok(inst.includes('tucked first (higher in stack)'));
    assert.ok(inst.includes('#2 = tucked last (at bottom)'));
  }

  // 3. Alchemy (B032): choose_order for returning same-age cards -> orderMode 'return'
  const sAlch = makePlayingState(703);
  sAlch.players[0].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [instantiateCard(getCardDefById('B032'), 'alch_top')], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sAlch.players[0].hand = [
    instantiateCard(getCardDefById('B004'), 'alch_h1'),
    instantiateCard(getCardDefById('B008'), 'alch_h2'),
  ];
  sAlch.decks[4].unshift(instantiateCard(getCardDefById('B036'), 'alch_red4'));
  const rAlch = applyAction(sAlch, { type: 'dogma', playerId: 'p1', color: 'blue' });
  const alchOrderPrompt = rAlch.pendingPrompts[0];
  assert.equal(alchOrderPrompt?.kind, 'choose_order');
  if (alchOrderPrompt?.kind === 'choose_order') {
    assert.equal(alchOrderPrompt.orderMode, 'return');
    assert.equal(resolveChooseOrderMode(alchOrderPrompt), 'return');
    assert.ok(!/#1 =/.test(alchOrderPrompt.subtitle ?? ''));
    const inst = getChooseOrderInstruction('return', alchOrderPrompt.cards.length);
    assert.ok(inst.includes('higher in deck, drawn sooner'));
    assert.ok(inst.includes('#2 = returned last (at bottom)'));
  }

  // 4. choose_cards multi-select orderMode checks: Masonry ('meld'), Road Building ('meld'),
  // Lighting ('tuck'), Currency ('return'), Construction ('none')
  const sMas = makePlayingState(704);
  sMas.players[0].board.yellow = {
    color: 'yellow',
    cards: [instantiateCard(getCardDefById('B006'), 'mas_top')],
    splay: 'none',
  };
  sMas.players[0].hand = [
    instantiateCard(getCardDefById('B001'), 'mas_h1'),
    instantiateCard(getCardDefById('B002'), 'mas_h2'),
  ];
  const rMas = applyAction(sMas, { type: 'dogma', playerId: 'p1', color: 'yellow' });
  const masPrompt = rMas.pendingPrompts[0];
  assert.equal(masPrompt?.kind, 'choose_cards');
  if (masPrompt?.kind === 'choose_cards') {
    assert.equal(masPrompt.orderMode, 'meld');
    assert.equal(resolveChooseCardsOrderMode(masPrompt), 'meld');
    assert.ok(!/click order/i.test(masPrompt.sourceLabel));
    assert.ok(getChooseCardsOrderHint('meld').includes('melded first / goes under'));
    assert.ok(getChooseCardsOrderHint('meld').includes('ends on top'));
  }

  const sRoad = makePlayingState(705);
  sRoad.players[0].board.red = {
    color: 'red',
    cards: [instantiateCard(getCardDefById('B017'), 'road_top')],
    splay: 'none',
  };
  sRoad.players[0].hand = [
    instantiateCard(getCardDefById('B004'), 'road_h1'),
    instantiateCard(getCardDefById('B008'), 'road_h2'),
  ];
  const rRoad = applyAction(sRoad, { type: 'dogma', playerId: 'p1', color: 'red' });
  assert.equal(
    rRoad.pendingPrompts[0]?.kind === 'choose_cards' && resolveChooseCardsOrderMode(rRoad.pendingPrompts[0]),
    'meld'
  );

  const sLight = makePlayingState(706);
  sLight.players[0].board.purple = {
    color: 'purple',
    cards: [instantiateCard(getCardDefById('B074'), 'light_top')],
    splay: 'none',
  };
  sLight.players[0].hand = [
    instantiateCard(getCardDefById('B004'), 'light_h1'),
    instantiateCard(getCardDefById('B008'), 'light_h2'),
  ];
  const rLight = applyAction(sLight, { type: 'dogma', playerId: 'p1', color: 'purple' });
  assert.equal(
    rLight.pendingPrompts[0]?.kind === 'choose_cards' && resolveChooseCardsOrderMode(rLight.pendingPrompts[0]),
    'tuck'
  );
  assert.ok(getChooseCardsOrderHint('tuck').includes('tucked first / higher in stack → last = at bottom'));

  const sCurr = makePlayingState(707);
  sCurr.players[0].board.green = {
    color: 'green',
    cards: [instantiateCard(getCardDefById('B020'), 'curr_top')],
    splay: 'none',
  };
  sCurr.players[0].hand = [
    instantiateCard(getCardDefById('B004'), 'curr_h1'),
    instantiateCard(getCardDefById('B008'), 'curr_h2'),
  ];
  const rCurr = applyAction(sCurr, { type: 'dogma', playerId: 'p1', color: 'green' });
  assert.equal(
    rCurr.pendingPrompts[0]?.kind === 'choose_cards' && resolveChooseCardsOrderMode(rCurr.pendingPrompts[0]),
    'return'
  );
  assert.ok(getChooseCardsOrderHint('return').includes('returned first / higher in deck → last = at bottom'));

  const sCon = makePlayingState(708);
  sCon.players[0].board.red = {
    color: 'red',
    cards: [instantiateCard(getCardDefById('B016'), 'con_top')],
    splay: 'none',
  };
  sCon.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sCon.players[1].hand = [
    instantiateCard(getCardDefById('B001'), 'con_h1'),
    instantiateCard(getCardDefById('B004'), 'con_h2'),
    instantiateCard(getCardDefById('B008'), 'con_h3'),
  ];
  const rCon = applyAction(sCon, { type: 'dogma', playerId: 'p1', color: 'red' });
  assert.equal(
    rCon.pendingPrompts[0]?.kind === 'choose_cards' && resolveChooseCardsOrderMode(rCon.pendingPrompts[0]),
    'none'
  );

  // 5. Legacy prompt fallback (missing orderMode) + single-candidate choose_cards suppression
  const legacyOrderMeld: Extract<PendingPrompt, { kind: 'choose_order' }> = {
    id: 'leg_1',
    kind: 'choose_order',
    playerId: 'p1',
    title: 'Dogma (ENCYCLOPEDIA): Order purple Cards to Meld',
    cards: [instantiateCard(getCardDefById('B014'), 'l1'), instantiateCard(getCardDefById('B015'), 'l2')],
  };
  assert.equal(resolveChooseOrderMode(legacyOrderMeld), 'meld');

  const legacyOrderTuck: Extract<PendingPrompt, { kind: 'choose_order' }> = {
    id: 'leg_2',
    kind: 'choose_order',
    playerId: 'p1',
    title: 'Dogma (REFORMATION): Order red Cards to Tuck',
    cards: [instantiateCard(getCardDefById('B001'), 'l3'), instantiateCard(getCardDefById('B002'), 'l4')],
  };
  assert.equal(resolveChooseOrderMode(legacyOrderTuck), 'tuck');

  const legacyOrderReturn: Extract<PendingPrompt, { kind: 'choose_order' }> = {
    id: 'leg_3',
    kind: 'choose_order',
    playerId: 'p1',
    title: 'Dogma (ALCHEMY): Return Age 1 Cards in Order',
    cards: [instantiateCard(getCardDefById('B004'), 'l5'), instantiateCard(getCardDefById('B008'), 'l6')],
  };
  assert.equal(resolveChooseOrderMode(legacyOrderReturn), 'return');

  const singleCandidateMasonry: Extract<PendingPrompt, { kind: 'choose_cards' }> = {
    id: 'single_mas',
    kind: 'choose_cards',
    playerId: 'p1',
    title: 'Dogma (MASONRY)',
    min: 0,
    max: 3,
    candidates: [instantiateCard(getCardDefById('B001'), 's1')],
    sourceLabel: 'Hand cards with {{tower}}',
    orderMode: 'meld',
  };
  assert.equal(resolveChooseCardsOrderMode(singleCandidateMasonry), 'none');
});

test('Unified Dogma notices keep exact viewer card names across score, return, transfer, and repeat-draw outcomes while preserving third-party secrecy', () => {
  // 1. formatAgeNoticeSummary / formatAgeBadgesSummary helpers remain functional
  const oneCard = [instantiateCard(getCardDefById('B001'), 'a1')];
  const threeSame = [
    instantiateCard(getCardDefById('B001'), 's1'),
    instantiateCard(getCardDefById('B002'), 's2'),
    instantiateCard(getCardDefById('B003'), 's3'),
  ];
  const threeMixed = [
    instantiateCard(getCardDefById('B001'), 'm1'),
    instantiateCard(getCardDefById('B020'), 'm2'),
    instantiateCard(getCardDefById('B099'), 'm3'),
  ];
  assert.equal(formatAgeNoticeSummary([]), '0 card(s)');
  assert.equal(formatAgeNoticeSummary(oneCard), '[1]');
  assert.equal(formatAgeNoticeSummary(threeSame), '3 [1]');
  assert.equal(formatAgeNoticeSummary(threeMixed), '3 card(s) ([10]×1 · [2]×1 · [1]×1)');
  assert.equal(formatAgeBadgesSummary(threeSame), '3 [1]');
  assert.equal(formatAgeBadgesSummary(threeMixed), '[10]×1 · [2]×1 · [1]×1');

  // 2. Clothing (B007 Ab2): 3 exclusive colors -> viewer notice lists exact drawn & scored card names; opponent sees redacted 3 [1]
  const sCloth = makePlayingState(801, false);
  sCloth.players[0].board = {
    red: { color: 'red', cards: [instantiateCard(getCardDefById('B001'), 'p1_r')], splay: 'none' },
    yellow: { color: 'yellow', cards: [instantiateCard(getCardDefById('B004'), 'p1_y')], splay: 'none' },
    green: { color: 'green', cards: [instantiateCard(getCardDefById('B007'), 'p1_g')], splay: 'none' },
    blue: { color: 'blue', cards: [instantiateCard(getCardDefById('B010'), 'p1_b')], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sCloth.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [instantiateCard(getCardDefById('B008'), 'p2_g')], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sCloth.players[0].hand = [instantiateCard(getCardDefById('B009'), 'p1_h_cloth')]; // B009 green already on board -> skips Ab1 meld
  sCloth.decks[1] = [
    instantiateCard(getCardDefById('B002'), 'd_cloth1'),
    instantiateCard(getCardDefById('B005'), 'd_cloth2'),
    instantiateCard(getCardDefById('B006'), 'd_cloth3'),
    ...sCloth.decks[1],
  ];
  const afterCloth = applyAction(sCloth, { type: 'dogma', playerId: 'p1', color: 'green' });
  const clothNotices = collectCompletedCardActionNotices(afterCloth, new Set(), 'p1');
  assert.equal(clothNotices.length, 1);
  assert.equal(clothNotices[0].cardDefId, 'B007');
  assert.ok(clothNotices[0].details.some((d) => d.line.includes('METALWORKING [1]')));
  assert.ok(clothNotices[0].details.some((d) => d.line.includes('DOMESTICATION [1]')));
  assert.ok(clothNotices[0].details.some((d) => d.line.includes('MASONRY [1]')));
  assert.equal(collectCompletedCardActionNotices(afterCloth, new Set(), 'p2').length, 0);
  assert.ok(afterCloth.log.some((e) => e.message.includes('([1], [1], [1])') && !e.message.includes('METALWORKING')));

  // 3. Pottery (B010): Ab1 return + score and Ab2 hand draw both list exact card names under B010
  const sPot = makePlayingState(802, false);
  sPot.players[0].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [instantiateCard(getCardDefById('B010'), 'p1_pot')], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sPot.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  const potH1 = instantiateCard(getCardDefById('B001'), 'pot_h1');
  const potH2 = instantiateCard(getCardDefById('B002'), 'pot_h2');
  sPot.players[0].hand = [potH1, potH2];
  sPot.decks[2].unshift(instantiateCard(getCardDefById('B018'), 'pot_sc2'));
  sPot.decks[1].unshift(instantiateCard(getCardDefById('B005'), 'pot_hand1'));
  let afterPot = applyAction(sPot, { type: 'dogma', playerId: 'p1', color: 'blue' });
  afterPot = applyAction(afterPot, {
    type: 'answer_prompt',
    playerId: 'p1',
    promptId: afterPot.pendingPrompts[0].id,
    selectedCardIds: [potH1.instanceId, potH2.instanceId],
  });
  const potNotices = collectCompletedCardActionNotices(afterPot, new Set(), 'p1');
  assert.equal(potNotices.length, 1);
  assert.equal(potNotices[0].cardDefId, 'B010');
  assert.ok(potNotices[0].details.some((d) => d.line.includes('ARCHERY [1]') && d.line.includes('CANAL BUILDING [2]')));
  assert.ok(potNotices[0].details.some((d) => d.line.includes('DOMESTICATION [1]')));

  // 4. Whataboutism (B115): Demand lists transferred board card and exact exchanged score pile card names for participants
  const sWhat = makePlayingState(803, false);
  sWhat.players[0].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [instantiateCard(getCardDefById('B115'), 'p1_what')], splay: 'none' },
  };
  const oppRedTop = instantiateCard(getCardDefById('B001'), 'p2_arch_top');
  sWhat.players[1].board = {
    red: { color: 'red', cards: [oppRedTop], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sWhat.players[0].scorePile = [instantiateCard(getCardDefById('B020'), 'p1_sc2')];
  sWhat.players[1].scorePile = [
    instantiateCard(getCardDefById('B004'), 'p2_sc1'),
    instantiateCard(getCardDefById('B026'), 'p2_sc3'),
  ];
  const afterWhat = applyAction(sWhat, { type: 'dogma', playerId: 'p1', color: 'purple' });
  const whatNoticesP1 = collectCompletedCardActionNotices(afterWhat, new Set(), 'p1');
  assert.equal(whatNoticesP1.length, 1);
  assert.equal(whatNoticesP1[0].cardDefId, 'B115');
  assert.ok(whatNoticesP1[0].details[0].line.includes('ARCHERY'));
  assert.ok(whatNoticesP1[0].details[0].line.includes('AGRICULTURE [1]'));
  assert.ok(whatNoticesP1[0].details[0].line.includes('ENGINEERING [3]'));
  assert.ok(whatNoticesP1[0].details[0].line.includes('CURRENCY [2]'));

  // 5. Genetics (B093): Lists exact melded [11] and buried scored card names
  const sGen = makePlayingState(804, false);
  sGen.players[0].board = {
    red: {
      color: 'red',
      cards: [
        instantiateCard(getCardDefById('B001'), 'g_buried1'),
        instantiateCard(getCardDefById('B016'), 'g_buried2'),
      ],
      splay: 'none',
    },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [instantiateCard(getCardDefById('B093'), 'p1_gen')], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sGen.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sGen.decks[11].unshift(instantiateCard(getCardDefById('B107'), 'gen_red11')); // Fusion (red)
  const afterGen = applyAction(sGen, { type: 'dogma', playerId: 'p1', color: 'blue' });
  const genNotices = collectCompletedCardActionNotices(afterGen, new Set(), 'p1');
  assert.equal(genNotices.length, 1);
  assert.equal(genNotices[0].cardDefId, 'B093');
  assert.ok(genNotices[0].details[0].line.includes('FUSION [11]'));
  assert.ok(genNotices[0].details[0].line.includes('ARCHERY [1]'));
  assert.ok(genNotices[0].details[0].line.includes('CONSTRUCTION [2]'));

  // 6. Reclamation (B109): Emits single CardActionNotice with returned & melded card names, zero repeatDrawEvents
  const sRec = makePlayingState(805, false);
  sRec.players[0].board = {
    red: { color: 'red', cards: [instantiateCard(getCardDefById('B001'), 'rec_r1')], splay: 'none' },
    yellow: { color: 'yellow', cards: [instantiateCard(getCardDefById('B109'), 'p1_rec')], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sRec.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sRec.decks[1].unshift(instantiateCard(getCardDefById('B004'), 'rec_meld1'));
  const afterRec = applyAction(sRec, { type: 'dogma', playerId: 'p1', color: 'yellow' });
  assert.equal(afterRec.repeatDrawEvents?.length ?? 0, 0);
  const recNotices = collectCompletedCardActionNotices(afterRec, new Set(), 'p1');
  assert.equal(recNotices.length, 1);
  assert.equal(recNotices[0].cardDefId, 'B109');
  assert.ok(recNotices[0].details[0].line.includes('ARCHERY [1]'));
  assert.ok(recNotices[0].details[0].line.includes('AGRICULTURE [1]'));

  // 7. Space Traffic (B111): Emits single CardActionNotice with tucked card name, zero repeatDrawEvents
  const sSt = makePlayingState(806, false);
  sSt.players[0].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [instantiateCard(getCardDefById('B111'), 'p1_st')], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sSt.players[1].board = {
    red: { color: 'red', cards: [], splay: 'none' },
    yellow: { color: 'yellow', cards: [], splay: 'none' },
    green: { color: 'green', cards: [], splay: 'none' },
    blue: { color: 'blue', cards: [], splay: 'none' },
    purple: { color: 'purple', cards: [], splay: 'none' },
  };
  sSt.players[0].scorePile = [instantiateCard(getCardDefById('B107'), 'st_sc11')]; // score >= opp so 1 iteration
  sSt.decks[11].unshift(instantiateCard(getCardDefById('B108'), 'st_tuck')); // Near-Field Comm [11] yellow
  const afterSt = applyAction(sSt, { type: 'dogma', playerId: 'p1', color: 'green' });
  assert.equal(afterSt.repeatDrawEvents?.length ?? 0, 0);
  const stNotices = collectCompletedCardActionNotices(afterSt, new Set(), 'p1');
  assert.equal(stNotices.length, 1);
  assert.equal(stNotices[0].cardDefId, 'B111');
  assert.ok(stNotices[0].details[0].line.includes('NEAR-FIELD COMM [11]'));
});

test('mid-game debug overrides (Undo, AI Assistance, Take Over Play, Swap Player, Match Setup), turnSnapshots, annotations, log formatting, and tdEval gating', () => {
  // 1. Mid-game Undo & AI Assistance mode mutators + PlayerView projection
  let s = createGame({
    variant: '1v1',
    playerNames: ['Bot A', 'Bot B'],
    playerIsAI: [true, true],
    playerAIBackends: ['td_hard', 'td_hard'],
    undoMode: 'off',
    aiAssistanceMode: 'full',
    seed: 7171,
  });
  assert.equal(s.aiAssistanceMode, 'full');
  s = setGameUndoMode(s, 'full');
  s = setGameAiAssistanceMode(s, 'on');
  assert.equal(s.undoMode, 'full');
  assert.equal(s.aiAssistanceMode, 'on');
  assert.equal(projectPlayerView(s, 'p1').aiAssistanceMode, 'on');

  // 2. Take Over Play (AI vs AI -> human controls chosen seat, including opposing seat)
  const takenOver = debugTakeOverPlayer(s, 'p2');
  assert.equal(takenOver.players[1].isAI, false);
  assert.equal(takenOver.players[1].aiBackend, undefined);
  assert.equal(takenOver.players[0].isAI, true);
  assert.equal(takenOver.controlMode, 'vs_ai');

  // 3. Swap Player (AI vs Human -> swaps AI/Human role & names)
  const swapped = debugSwapHumanAndAI(takenOver, 'p2', 'p1');
  assert.equal(swapped.players[0].isAI, false);
  assert.equal(swapped.players[0].name, 'Bot B');
  assert.equal(swapped.players[1].isAI, true);
  assert.equal(swapped.players[1].name, 'Bot A');

  // 3b. Match Setup override updates seats, names, AI backends, controlMode, and replay step
  const updatedSeats = debugUpdateMatchSeats(swapped, [
    { id: 'p1', name: 'Alice', isAI: false },
    { id: 'p2', name: 'ExpertBot', isAI: true, aiBackend: 'td_expert' },
  ]);
  assert.equal(updatedSeats.players[0].name, 'Alice');
  assert.equal(updatedSeats.players[0].isAI, false);
  assert.equal(updatedSeats.players[1].name, 'ExpertBot');
  assert.equal(updatedSeats.players[1].isAI, true);
  assert.equal(updatedSeats.players[1].aiBackend, 'td_expert');
  assert.equal(updatedSeats.controlMode, 'vs_ai');
  assert.ok(
    updatedSeats.matchHistory?.steps.some((st) => st.kind === 'debug_update_seats')
  );

  // 4. turnSnapshots records Turn 0 and turn-end scores aligned with turns
  let g = createGame({
    variant: '1v1',
    playerNames: ['P1', 'P2'],
    playerIsAI: [false, false],
    seed: 8181,
  });
  g = applyAction(g, { type: 'setup_meld', playerId: 'p1', cardInstanceId: g.players[0].hand[0].instanceId });
  g = applyAction(g, { type: 'setup_meld', playerId: 'p2', cardInstanceId: g.players[1].hand[0].instanceId });
  assert.ok(g.turnSnapshots && g.turnSnapshots.some((snap) => snap.turn === 0));
  const actor1 = g.players[g.currentPlayerIndex].id;
  g = applyAction(g, { type: 'draw', playerId: actor1 });
  assert.ok(g.turnSnapshots!.some((snap) => snap.turn === 1));

  // 4b. Log formatting: Meld and visible Draw include [age], Dogma excludes [age]
  const setupMeldLog = g.log.find((e) => e.actionTag === 'Setup' && e.message.startsWith('Melded'));
  assert.ok(
    setupMeldLog && /\[\d+\]\./.test(setupMeldLog.message),
    `Expected [age] on setup meld log: ${setupMeldLog?.message}`
  );
  const drawLog = g.log.find(
    (e) => e.turn === 1 && e.actorId === actor1 && e.message.startsWith('Drew 1 card')
  );
  assert.ok(drawLog?.viewerMessages?.[actor1] && /\[\d+\]/.test(drawLog.viewerMessages[actor1]));
  const dogmaCheck = makePlayingState(9090, false);
  const handMeldCard = instantiateCard(getCardDefById('B001'), 'dc_arch');
  dogmaCheck.players[0].hand = [handMeldCard];
  const afterMeld = applyAction(dogmaCheck, {
    type: 'meld',
    playerId: 'p1',
    cardInstanceId: handMeldCard.instanceId,
  });
  const meldLog = afterMeld.log.find(
    (e) => e.turn >= 1 && e.actorId === 'p1' && e.message.startsWith('Melded ')
  );
  assert.equal(meldLog?.message, 'Melded ARCHERY [1].');
  const afterDogma = applyAction(afterMeld, { type: 'dogma', playerId: 'p1', color: 'red' });
  const dogmaLog = afterDogma.log.find(
    (e) => e.turn >= 1 && e.actorId === 'p1' && e.message.startsWith('Activated Dogma')
  );
  assert.equal(dogmaLog?.message, 'Activated Dogma on ARCHERY.');

  // 4c. tdEval visibility gated by showAiDecisions
  const withTdEval = {
    ...g,
    log: [
      ...g.log,
      {
        id: 'td_test_entry',
        turn: 1,
        actorId: 'p2',
        actorName: 'P2',
        actionTag: 'Draw' as const,
        message: 'Drew card.',
        tdEval: { winProb: 0.62, delta: 0.04 },
      },
    ],
  };
  assert.equal(
    projectPlayerView(withTdEval, 'p1', { showAiDecisions: false }).log.find((e) => e.id === 'td_test_entry')?.tdEval,
    undefined
  );
  assert.deepEqual(
    projectPlayerView(withTdEval, 'p1', { showAiDecisions: true }).log.find((e) => e.id === 'td_test_entry')?.tdEval,
    { winProb: 0.62, delta: 0.04 }
  );

  // 5. Graph annotations: single 'I' badge, Ach N shorthand, and same-turn merging ('Ach 2,3', 'Ach 2, Universe')
  const annotations = buildGraphAnnotations(
    [
      {
        id: 'c1',
        turn: 2,
        kind: 'age_milestone',
        playerId: 'p1',
        playerName: 'P1',
        label: 'Reached Top Card Age 2',
        age: 2,
        scoresByPlayer: { p1: 3, p2: 0 },
        achievementsByPlayer: { p1: 0, p2: 0 },
      },
      {
        id: 'c2',
        turn: 4,
        kind: 'age_milestone',
        playerId: 'p1',
        playerName: 'P1',
        label: 'Reached Top Card Age 2',
        age: 2,
        scoresByPlayer: { p1: 5, p2: 2 },
        achievementsByPlayer: { p1: 0, p2: 0 },
      },
      {
        id: 'c3',
        turn: 5,
        kind: 'achievement',
        playerId: 'p1',
        playerName: 'P1',
        label: 'Standard Achievement [1]',
        age: 1,
        scoresByPlayer: { p1: 5, p2: 2 },
        achievementsByPlayer: { p1: 1, p2: 0 },
      },
      {
        id: 'c4',
        turn: 7,
        kind: 'achievement',
        playerId: 'p1',
        playerName: 'P1',
        label: 'Standard Achievement [2]',
        age: 2,
        scoresByPlayer: { p1: 10, p2: 4 },
        achievementsByPlayer: { p1: 2, p2: 0 },
      },
      {
        id: 'c5',
        turn: 7,
        kind: 'achievement',
        playerId: 'p1',
        playerName: 'P1',
        label: 'Standard Achievement [3]',
        age: 3,
        scoresByPlayer: { p1: 10, p2: 4 },
        achievementsByPlayer: { p1: 3, p2: 0 },
      },
      {
        id: 'c6',
        turn: 9,
        kind: 'achievement',
        playerId: 'p2',
        playerName: 'P2',
        label: 'Standard Achievement [2]',
        age: 2,
        scoresByPlayer: { p1: 10, p2: 8 },
        achievementsByPlayer: { p1: 3, p2: 1 },
      },
      {
        id: 'c7',
        turn: 9,
        kind: 'achievement',
        playerId: 'p2',
        playerName: 'P2',
        label: 'Universe',
        scoresByPlayer: { p1: 10, p2: 8 },
        achievementsByPlayer: { p1: 3, p2: 2 },
      },
    ],
    [
      { id: 'p1', name: 'P1', score: 10, achievements: 3, isWinner: true },
      { id: 'p2', name: 'P2', score: 8, achievements: 2, isWinner: false },
    ],
    9
  );
  assert.equal(annotations.filter((a) => a.kind === 'age' && a.label === 'I').length, 1);
  assert.equal(annotations.filter((a) => a.kind === 'age' && a.label === 'II').length, 1);
  assert.equal(annotations.find((a) => a.kind === 'achievement' && a.turn === 5)?.label, 'Ach 1');
  assert.equal(annotations.find((a) => a.kind === 'achievement' && a.turn === 7)?.label, 'Ach 2,3');
  assert.equal(
    annotations.find((a) => a.kind === 'achievement' && a.turn === 9)?.label,
    'Ach 2, Universe'
  );

  // 7. Match setup persistence includes aiAssistanceEnabled
  const prevWindow = (globalThis as { window?: unknown }).window;
  const store = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  try {
    saveLastMatchSetup({
      undoMode: 'fair',
      aiAssistanceEnabled: true,
      playerAIBackends: ['td_hard', 'td_hard', 'td_hard', 'td_hard'],
    });
    const loadedSetup = loadLastMatchSetup();
    assert.equal(loadedSetup?.aiAssistanceEnabled, true);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});
