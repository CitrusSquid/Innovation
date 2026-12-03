import assert from 'node:assert/strict';
import test from 'node:test';
import { BASE_CARD_DATABASE, instantiateCard } from '../data/cards/catalog';
import { CHANGELOG_ENTRIES, getLatestChangelogVersion, LATEST_VERSION } from '../data/changelog';
import {
  BOT_NAMES_BY_DIFFICULTY,
  pickInitialBotNamesForSeats,
  pickRandomBotName,
} from './botNames';
import { formatIconText, getIconLabels } from './constants';
import { debugTriggerEndGame } from './debug';
import {
  applyAction,
  createGame,
} from './engine';
import {
  claimSpecialAchievement,
  cloneGameState,
  meldCardInstance,
  scoreCardInstance,
} from './keywords';
import { projectPlayerView } from './playerView';
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from './settings';
import { clearUndoHistory, loadUndoHistory, saveUndoHistory } from './storage';
import { COLOR_SCHEME_OPTIONS, getColorSchemeOption } from './themes';
import type { ActionLogEntry, GameState, PendingPrompt, SpecialAchievementId } from './types';
import {
  collectAchievementNotices,
  collectSequentialPopupEvents,
  computeDogmaParticipantStatuses,
  createSequentialPopupBaseline,
  flushPendingDogmaNotice,
  formatMatchChronicleText,
  getSortedSpecialAchievements,
  getSwipeModeOtherPlayers,
  getZeroSelectionSkipLabels,
  groupLogEntries,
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

test('Metalworking emits sequential repeatDrawEvents per drawn card and skips during fastSimulation', () => {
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
  const events = after.repeatDrawEvents ?? [];
  assert.equal(events.length, 3);
  assert.equal(events[0].sourceCardDefId, 'B002');
  assert.equal(events[0].stepNumber, 1);
  assert.equal(events[0].card.defId, 'B001');
  assert.equal(events[0].repeats, true);

  assert.equal(events[1].stepNumber, 2);
  assert.equal(events[1].card.defId, 'B006');
  assert.equal(events[1].repeats, true);

  assert.equal(events[2].stepNumber, 3);
  assert.equal(events[2].card.defId, 'B012');
  assert.equal(events[2].repeats, false);

  // Verify fastSimulation suppresses repeatDrawEvents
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
  assert.equal(fastAfter.repeatDrawEvents?.length ?? 0, 0);
});

test('Colonialism emits sequential repeatDrawEvents for each tucked Age 3 card', () => {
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

  // B029 Compass has coin (repeats), B026 Alchemy has no coin (stops)
  state.decks[3] = [
    instantiateCard(getCardDefById('B029')),
    instantiateCard(getCardDefById('B026')),
    ...state.decks[3],
  ];

  const after = applyAction(state, { type: 'dogma', playerId: p0.id, color: 'red' });
  const events = after.repeatDrawEvents ?? [];
  assert.equal(events.length, 2);
  assert.equal(events[0].sourceCardDefId, 'B036');
  assert.equal(events[0].repeats, true);
  assert.equal(events[1].repeats, false);
});

test('Astronomy emits sequential repeatDrawEvents when drawing green/blue cards and stopping on other colors', () => {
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
  const events = after.repeatDrawEvents ?? [];
  assert.equal(events.length, 2);
  assert.equal(events[0].sourceCardDefId, 'B054');
  assert.equal(events[0].card.defId, 'B062');
  assert.equal(events[0].repeats, true);
  assert.equal(events[1].card.defId, 'B056');
  assert.equal(events[1].repeats, false);
});

test('cloneGameState keeps repeatDrawEvents immutable across consecutive Dogma actions', () => {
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
  const firstLen = afterFirst.repeatDrawEvents?.length ?? 0;
  assert.equal(firstLen, 1);

  const snapshot = cloneGameState(afterFirst);
  const afterSecond = applyAction(afterFirst, { type: 'dogma', playerId: p0.id, color: 'red' });
  assert.equal(afterFirst.repeatDrawEvents?.length, firstLen);
  assert.equal(snapshot.repeatDrawEvents?.length, firstLen);
  assert.equal(afterSecond.repeatDrawEvents?.length, firstLen + 1);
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
    ['l1b', 'l1a']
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
  assert.ok(BOT_NAMES_BY_DIFFICULTY.td_full.includes('Archivist'));
  assert.ok(BOT_NAMES_BY_DIFFICULTY.td_hard.includes('Strategist'));
  assert.ok(BOT_NAMES_BY_DIFFICULTY.td_medium.includes('Curator'));
  assert.ok(BOT_NAMES_BY_DIFFICULTY.td_easy.includes('Apprentice'));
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
  const baseIcons = { tower: 0, coin: 0, leaf: 0, lightbulb: 0, factory: 0, clock: 0, persona: 0 };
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
    coin: 'Prosperity',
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

  // Case B: Escapism self-executing Astronomy (B054) emits SelfExecute BEFORE RepeatDraw steps and Universe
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
  assert.equal(eventsB.length, 4);
  assert.equal(eventsB[0].kind, 'self_execute');
  assert.equal(eventsB[1].kind, 'repeat_draw');
  assert.equal(eventsB[2].kind, 'repeat_draw');
  assert.equal(eventsB[3].kind, 'achievement');
  if (eventsB[3].kind === 'achievement') {
    assert.equal(eventsB[3].notice.kind, 'special');
    assert.ok(eventsB[3].notice.title.includes('Universe'));
  }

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
    featuredIcon: 'coin',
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

test('v1.10 version bump and debugShowFullChronicle setting persistence', () => {
  assert.equal(LATEST_VERSION, '1.10');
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

  const coinCardDef = BASE_CARD_DATABASE.find(
    (c) => c.age === 1 && Object.values(c.icons).includes('coin')
  )!;
  const bobCoin = instantiateCard(coinCardDef, 'p2_coin');
  state.players[1].hand = [bobCoin];
  state.players[2].hand = [];
  const drawnAge1Def = BASE_CARD_DATABASE.find((c) => c.age === 1 && c.id !== coinCardDef.id)!;
  const secondAge1Def = BASE_CARD_DATABASE.find(
    (c) => c.age === 1 && c.id !== coinCardDef.id && c.id !== drawnAge1Def.id
  )!;
  state.decks[1] = [
    instantiateCard(drawnAge1Def, 'test_d1_a'),
    instantiateCard(secondAge1Def, 'test_d1_b'),
  ];

  // p1 activates Oars -> demands p2 (transfers bobCoin to p1 score + draws 1) and p3 (draws nothing)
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
  assert.ok(oarsStepP1.message.includes(coinCardDef.name));
  assert.ok(!oarsStepP1.message.includes(drawnAge1Def.name));

  // Third party p3 sees NEITHER the transferred card name NOR the drawn card name
  const p3Public = projectPlayerView(state, 'p3', { showFullChronicle: false });
  const oarsStepP3 = p3Public.log.find((e) => e.id === transferRawId);
  assert.ok(oarsStepP3, 'P3 should see Oars transfer entry');
  assert.ok(!oarsStepP3.message.includes(coinCardDef.name));
  assert.ok(!oarsStepP3.message.includes(drawnAge1Def.name));

  // Full Chronicle & End-of-game Export show BOTH transferred card name AND drawn card name
  const fullView = projectPlayerView(state, 'p3', { showFullChronicle: true });
  const oarsStepFull = fullView.log.find((e) => e.id === transferRawId);
  assert.ok(oarsStepFull);
  assert.ok(oarsStepFull.message.includes(coinCardDef.name));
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
  assert.ok(exported.includes(coinCardDef.name));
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
