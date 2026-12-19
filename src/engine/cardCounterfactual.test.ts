import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  appendCheckpointRecords,
  getDefaultCheckpointPath,
  initCheckpointFile,
  loadCheckpointFile,
  repairCheckpointTrailingLine,
  validateCheckpointCompatibility,
  type CheckpointConfig,
} from '../../scripts/lib/cardRankingCheckpoint';
import {
  extractEmbeddedReportBundle,
  renderCardRankingHtml,
} from '../../scripts/lib/cardRankingHtml';
import { BASE_CARD_DATABASE } from '../data/cards/catalog';
import {
  aggregateCounterfactualStats,
  buildPairedSwapStates,
  buildTemperatureOverrides,
  createSetupSnapshot,
  harvestDrawSnapshotsFromMatch,
  makeSeededRng,
  runPairedCounterfactualRollout,
  scheduleBalancedPairsForAge,
  type CounterfactualSnapshot,
  type PairedSwapOutcome,
} from './cardCounterfactual';
import { ALL_AGES, ALL_COLORS } from './constants';
import { projectPlayerView } from './playerView';
import { chooseActionWithOptionalModel } from './tdProfiles';
import { getActiveTDModel } from './tdWeights';
import type { CardInstance, GameState } from './types';

function collectAllCards(state: GameState): Array<{ zone: string; card: CardInstance }> {
  const items: Array<{ zone: string; card: CardInstance }> = [];
  for (const age of ALL_AGES) {
    state.decks[age].forEach((card, idx) => items.push({ zone: `deck:${age}:${idx}`, card }));
  }
  state.standardAchievements.forEach((card, idx) =>
    items.push({ zone: `stdAch:${idx}`, card })
  );
  state.junk.forEach((card, idx) => items.push({ zone: `junk:${idx}`, card }));
  for (const p of state.players) {
    p.hand.forEach((card, idx) => items.push({ zone: `${p.id}:hand:${idx}`, card }));
    p.scorePile.forEach((card, idx) => items.push({ zone: `${p.id}:score:${idx}`, card }));
    p.achievements.forEach((ach, idx) => {
      if (ach.card) items.push({ zone: `${p.id}:ach:${idx}`, card: ach.card });
    });
    for (const color of ALL_COLORS) {
      p.board[color].cards.forEach((card, idx) =>
        items.push({ zone: `${p.id}:board:${color}:${idx}`, card })
      );
    }
  }
  return items;
}

function assertExactConservation(state: GameState): void {
  const all = collectAllCards(state);
  const instanceIds = new Set(all.map((x) => x.card.instanceId));
  const defIds = new Set(all.map((x) => x.card.defId));
  assert.equal(all.length, BASE_CARD_DATABASE.length);
  assert.equal(instanceIds.size, BASE_CARD_DATABASE.length);
  assert.equal(defIds.size, BASE_CARD_DATABASE.length);
}

test('buildPairedSwapStates preserves exact conservation and symmetry for draw snapshots across all 3 index cases', () => {
  const baseSnap = createSetupSnapshot({
    snapshotId: 1,
    variant: '1v1',
    aiBackend: 'heuristic',
    seed: 4242,
  });

  // Convert a clone into a synthetic draw snapshot at Age 1 so we can test all 3 deck index cases
  const drawState = baseSnap.state;
  const deck = drawState.decks[1];
  assert.ok(deck.length >= 6);

  const drawSnap: CounterfactualSnapshot = {
    snapshotId: 10,
    age: 1,
    source: 'draw',
    focalPlayerId: 'p1',
    focalTeamId: 'T1',
    turnNumber: 4,
    harvestSeed: 4242,
    eligibleDefIds: deck.map((c) => c.defId),
    state: drawState,
  };

  const cases: Array<[number, number]> = [
    [0, 3], // idxA === 0
    [4, 0], // idxB === 0
    [2, 5], // both > 0
  ];

  for (const [idxA, idxB] of cases) {
    const defA = deck[idxA].defId;
    const defB = deck[idxB].defId;
    const { stateA, stateB, targetInstanceIdA, targetInstanceIdB } =
      buildPairedSwapStates(drawSnap, defA, defB);

    assertExactConservation(stateA);
    assertExactConservation(stateB);

    assert.equal(stateA.decks[1][0].defId, defA);
    assert.equal(stateB.decks[1][0].defId, defB);
    assert.equal(stateA.decks[1][0].instanceId, targetInstanceIdA);
    assert.equal(stateB.decks[1][0].instanceId, targetInstanceIdB);

    // Every slot outside {0, idxA, idxB} must have identical defId in both branches
    for (let k = 0; k < deck.length; k++) {
      if (k !== 0 && k !== idxA && k !== idxB) {
        assert.equal(stateA.decks[1][k].defId, deck[k].defId);
        assert.equal(stateB.decks[1][k].defId, deck[k].defId);
      }
    }
    // Original snapshot must remain untouched
    assert.equal(drawSnap.state.decks[1][idxA].defId, defA);
    assert.equal(drawSnap.state.decks[1][idxB].defId, defB);
  }
});

test('buildPairedSwapStates for setup snapshots updates focal hand[0] and setup_meld prompt options symmetrically', () => {
  const snap = createSetupSnapshot({
    snapshotId: 0,
    variant: '1v1',
    aiBackend: 'heuristic',
    seed: 9876,
  });

  const focal = snap.state.players.find((p) => p.id === snap.focalPlayerId)!;
  const origHand1Def = focal.hand[1].defId;
  const oppHandBefore = snap.state.players[1].hand.map((c) => c.defId);

  const defA = snap.eligibleDefIds[2];
  const defB = snap.eligibleDefIds[5];
  const { stateA, stateB, targetInstanceIdA, targetInstanceIdB } =
    buildPairedSwapStates(snap, defA, defB);

  assertExactConservation(stateA);
  assertExactConservation(stateB);

  const focalA = stateA.players.find((p) => p.id === snap.focalPlayerId)!;
  const focalB = stateB.players.find((p) => p.id === snap.focalPlayerId)!;
  assert.equal(focalA.hand[0].defId, defA);
  assert.equal(focalB.hand[0].defId, defB);
  assert.equal(focalA.hand[0].instanceId, targetInstanceIdA);
  assert.equal(focalB.hand[0].instanceId, targetInstanceIdB);
  assert.equal(focalA.hand[1].defId, origHand1Def);
  assert.equal(focalB.hand[1].defId, origHand1Def);
  assert.deepEqual(
    stateA.players[1].hand.map((c) => c.defId),
    oppHandBefore
  );
  assert.deepEqual(
    stateB.players[1].hand.map((c) => c.defId),
    oppHandBefore
  );

  const promptA = stateA.pendingPrompts.find(
    (p) => p.kind === 'setup_meld' && p.playerId === snap.focalPlayerId
  );
  const promptB = stateB.pendingPrompts.find(
    (p) => p.kind === 'setup_meld' && p.playerId === snap.focalPlayerId
  );
  assert.ok(promptA && promptA.kind === 'setup_meld');
  assert.ok(promptB && promptB.kind === 'setup_meld');
  assert.deepEqual(
    promptA.options.map((c) => c.instanceId),
    focalA.hand.map((c) => c.instanceId)
  );
  assert.deepEqual(
    promptB.options.map((c) => c.instanceId),
    focalB.hand.map((c) => c.instanceId)
  );
});

test('harvestDrawSnapshotsFromMatch captures valid pre-draw snapshots with untouched eligible cards', () => {
  const snapshots = harvestDrawSnapshotsFromMatch({
    variant: '1v1',
    aiBackend: 'heuristic',
    seed: 13579,
    targetAges: ALL_AGES,
    maxCapturesPerMatchByAge: {},
  });

  assert.ok(snapshots.length > 0);
  for (const snap of snapshots) {
    assert.equal(snap.source, 'draw');
    assert.ok(snap.eligibleDefIds.length >= 2);
    const deck = snap.state.decks[snap.age];
    assert.ok(deck.length >= 2);
    assert.ok(snap.eligibleDefIds.includes(deck[0].defId));
    const deckDefSet = new Set(deck.map((c) => c.defId));
    for (const id of snap.eligibleDefIds) {
      assert.ok(deckDefSet.has(id));
    }
  }
});

test('scheduleBalancedPairsForAge creates balanced non-self pairs and runPairedCounterfactualRollout is deterministic', () => {
  const snaps: CounterfactualSnapshot[] = [0, 1, 2, 3].map((i) =>
    createSetupSnapshot({
      snapshotId: i + 1,
      variant: '1v1',
      aiBackend: 'heuristic',
      seed: 5500 + i * 31,
    })
  );

  const tasks = scheduleBalancedPairsForAge({
    age: 1,
    snapshots: snaps,
    pairsPerCard: 4,
    seed: 7777,
    startingPairId: 1,
  });

  const age1Count = BASE_CARD_DATABASE.filter((c) => c.age === 1).length;
  assert.equal(tasks.length, Math.ceil((age1Count * 4) / 2));

  const snapById = new Map(snaps.map((s) => [s.snapshotId, s]));
  for (const task of tasks) {
    assert.notEqual(task.cardADefId, task.cardBDefId);
    const snap = snapById.get(task.snapshotId)!;
    assert.ok(snap.eligibleDefIds.includes(task.cardADefId));
    assert.ok(snap.eligibleDefIds.includes(task.cardBDefId));
  }

  const firstTask = tasks[0];
  const firstSnap = snapById.get(firstTask.snapshotId)!;
  const out1 = runPairedCounterfactualRollout(firstSnap, firstTask, {
    aiBackend: 'heuristic',
  });
  const out2 = runPairedCounterfactualRollout(firstSnap, firstTask, {
    aiBackend: 'heuristic',
  });

  assert.deepEqual(out1, out2);
  assert.equal(out1.delta, out1.scoreA - out1.scoreB);
});

test('aggregateCounterfactualStats computes causal metrics, centered Elo, and renderCardRankingHtml produces valid standalone HTML', () => {
  const age1Cards = BASE_CARD_DATABASE.filter((c) => c.age === 1);
  const c0 = age1Cards[0].id;
  const c1 = age1Cards[1].id;
  const c2 = age1Cards[2].id;

  const snap = createSetupSnapshot({
    snapshotId: 1,
    variant: '1v1',
    aiBackend: 'heuristic',
    seed: 1111,
  });

  const outcomes: PairedSwapOutcome[] = [
    { pairId: 1, age: 1, source: 'setup', cardADefId: c0, cardBDefId: c1, scoreA: 1, scoreB: 0, delta: 1, meldedA: true, meldedB: false, dogmaUsesA: 2, dogmaUsesB: 0, turnsA: 20, turnsB: 22 },
    { pairId: 2, age: 1, source: 'setup', cardADefId: c0, cardBDefId: c2, scoreA: 1, scoreB: 0, delta: 1, meldedA: true, meldedB: true, dogmaUsesA: 1, dogmaUsesB: 1, turnsA: 19, turnsB: 21 },
    { pairId: 3, age: 1, source: 'setup', cardADefId: c1, cardBDefId: c2, scoreA: 1, scoreB: 0, delta: 1, meldedA: true, meldedB: false, dogmaUsesA: 1, dogmaUsesB: 0, turnsA: 24, turnsB: 25 },
  ];

  const report = aggregateCounterfactualStats({
    variant: '1v1',
    aiBackend: 'heuristic',
    harvestAIBackend: 'heuristic',
    age1Source: 'setup',
    ages: [1],
    pairsPerCardTarget: 2,
    snapshotsPerAgeTarget: 1,
    baseSeed: 1111,
    harvestGamesPlayed: 0,
    elapsedMs: 123,
    warnings: [],
    snapshotsByAge: new Map([[1, [snap]]]),
    outcomes,
  });

  assert.equal(report.ageSummaries.length, 1);
  const age1Summary = report.ageSummaries[0];
  assert.equal(age1Summary.cards[0].def.id, c0);
  assert.equal(age1Summary.cards[0].causalDeltaWR, 1.0);
  assert.equal(age1Summary.cards[0].decisiveWins, 2);
  assert.equal(age1Summary.cards[0].decisiveLosses, 0);
  assert.equal(age1Summary.cards[age1Summary.cards.length - 1].def.id, c2);

  const meanElo =
    age1Summary.cards.reduce((sum, c) => sum + c.btElo, 0) /
    age1Summary.cards.length;
  assert.ok(Math.abs(meanElo - 1500) < 0.01);

  const html = renderCardRankingHtml(report);
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('id="card-ranking-data"'));
  assert.ok(html.includes(age1Cards[0].name));
  assert.ok(html.includes('hover-popover'));
  assert.ok(html.includes('inspector-modal'));
  assert.ok(html.includes('Guide &amp; Method'));
  assert.ok(html.includes('Run Info'));
  assert.ok(html.includes('>Warnings<'));
  assert.ok(html.includes('data-variant="1v1"'));
  assert.ok(html.includes('data-variant="1v1v1"'));
  assert.ok(html.includes('data-variant="2v2"'));
  assert.ok(html.includes('when you receive this card into your hand'));
  assert.ok(!html.includes('Hover card to preview'));
  assert.ok(!html.includes('Notes &amp; Warnings'));
  assert.ok(!html.includes("['Elapsed'"));

  const extractedSingle = extractEmbeddedReportBundle(html);
  assert.ok(extractedSingle);
  assert.equal(extractedSingle.defaultVariant, '1v1');
  assert.equal(extractedSingle.variants['1v1']?.totalPairs, 3);

  const multiHtml = renderCardRankingHtml({
    schema: 'multi_variant_v1',
    defaultVariant: '2v2',
    variants: {
      '1v1': report,
      '2v2': { ...report, variant: '2v2' },
    },
  });
  const extractedMulti = extractEmbeddedReportBundle(multiHtml);
  assert.ok(extractedMulti);
  assert.equal(extractedMulti.defaultVariant, '2v2');
  assert.ok(extractedMulti.variants['1v1']);
  assert.ok(extractedMulti.variants['2v2']);

  const jsStart = multiHtml.indexOf('<script>');
  const jsEnd = multiHtml.indexOf('</script>', jsStart);
  assert.ok(jsStart > -1 && jsEnd > jsStart);
  assert.doesNotThrow(() => new Function(multiHtml.slice(jsStart + 8, jsEnd)));
});

test('scheduleBalancedPairsForAge supports incremental top-up without duplicating pairIds', () => {
  const snaps: CounterfactualSnapshot[] = [0, 1, 2, 3].map((i) =>
    createSetupSnapshot({
      snapshotId: i + 1,
      variant: '1v1',
      aiBackend: 'heuristic',
      seed: 8800 + i * 19,
    })
  );

  const age1Count = BASE_CARD_DATABASE.filter((c) => c.age === 1).length;
  const initial = scheduleBalancedPairsForAge({
    age: 1,
    snapshots: snaps,
    pairsPerCard: 2,
    seed: 9999,
    startingPairId: 1,
  });
  assert.equal(initial.length, Math.ceil((age1Count * 2) / 2));

  const extra = scheduleBalancedPairsForAge({
    age: 1,
    snapshots: snaps,
    pairsPerCard: 4,
    seed: 9999,
    existingTasks: initial,
  });
  assert.equal(extra.length, Math.ceil((age1Count * 4) / 2) - initial.length);

  const combined = [...initial, ...extra];
  const ids = new Set(combined.map((t) => t.pairId));
  assert.equal(ids.size, combined.length);

  const counts = new Map<string, number>();
  for (const t of combined) {
    assert.notEqual(t.cardADefId, t.cardBDefId);
    counts.set(t.cardADefId, (counts.get(t.cardADefId) ?? 0) + 1);
    counts.set(t.cardBDefId, (counts.get(t.cardBDefId) ?? 0) + 1);
  }
  const vals = Array.from(counts.values());
  assert.ok(Math.max(...vals) - Math.min(...vals) <= 2);

  // Requesting the same or smaller target adds 0 tasks
  const none = scheduleBalancedPairsForAge({
    age: 1,
    snapshots: snaps,
    pairsPerCard: 4,
    seed: 9999,
    existingTasks: combined,
  });
  assert.equal(none.length, 0);
});

test('cardRankingCheckpoint round-trips records, deduplicates, recovers truncated trailing line, and validates compatibility', () => {
  assert.equal(
    getDefaultCheckpointPath('C:\\tmp\\card-rankings-1v1.html'),
    'C:\\tmp\\card-rankings-1v1.ckpt.jsonl'
  );
  assert.equal(
    getDefaultCheckpointPath('/tmp/out'),
    '/tmp/out.ckpt.jsonl'
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inno-ckpt-'));
  const ckptPath = path.join(tmpDir, 'test.ckpt.jsonl');

  try {
    const config: CheckpointConfig = {
      variant: '1v1',
      aiBackend: 'heuristic',
      harvestAIBackend: 'heuristic',
      ages: [1],
      age1Source: 'setup',
      pairs: 4,
      snapshots: 2,
      maxHarvestGames: 10,
      maxTurns: 450,
      seed: 1234,
      weightsFingerprint: 'none',
    };
    initCheckpointFile(ckptPath, config);

    const snap = createSetupSnapshot({
      snapshotId: 1,
      variant: '1v1',
      aiBackend: 'heuristic',
      seed: 1234,
    });
    const age1Cards = BASE_CARD_DATABASE.filter((c) => c.age === 1);
    const out1: PairedSwapOutcome = {
      pairId: 1,
      age: 1,
      source: 'setup',
      cardADefId: age1Cards[0].id,
      cardBDefId: age1Cards[1].id,
      scoreA: 1,
      scoreB: 0,
      delta: 1,
      meldedA: true,
      meldedB: false,
      dogmaUsesA: 1,
      dogmaUsesB: 0,
      turnsA: 20,
      turnsB: 22,
    };

    appendCheckpointRecords(ckptPath, [
      { type: 'snapshot', snapshot: snap },
      { type: 'snapshot', snapshot: snap }, // duplicate snapshotId
      { type: 'harvest_progress', harvestGamesPlayed: 5, elapsedMs: 1000 },
      {
        type: 'schedule',
        evaluableAges: [1],
        warnings: [],
        tasks: [
          {
            pairId: 1,
            age: 1,
            snapshotId: 1,
            cardADefId: age1Cards[0].id,
            cardBDefId: age1Cards[1].id,
            pairSeed: 99,
          },
        ],
        pairsTarget: 4,
      },
      { type: 'outcomes', outcomes: [out1, out1], elapsedMs: 2500 },
    ]);

    // Append a simulated crash-truncated trailing JSONL line
    fs.appendFileSync(ckptPath, '{"type":"outcomes","outcomes":[{"pairId":2', 'utf-8');

    const loaded = loadCheckpointFile(ckptPath);
    assert.equal(loaded.truncatedTrailingLine, true);
    assert.equal(loaded.snapshots.length, 1);
    assert.equal(loaded.harvestGamesPlayed, 5);
    assert.equal(loaded.priorElapsedMs, 2500);
    assert.equal(loaded.outcomes.length, 1);
    assert.equal(loaded.schedule?.tasks.length, 1);

    repairCheckpointTrailingLine(ckptPath);
    const repaired = loadCheckpointFile(ckptPath);
    assert.equal(repaired.truncatedTrailingLine, false);
    assert.equal(repaired.outcomes.length, 1);

    // Compatibility checks
    assert.doesNotThrow(() =>
      validateCheckpointCompatibility(config, { pairs: 8 })
    );
    assert.throws(() =>
      validateCheckpointCompatibility(config, { pairs: 2 })
    );
    assert.throws(() =>
      validateCheckpointCompatibility(config, { variant: '2v2' })
    );
    assert.throws(() =>
      validateCheckpointCompatibility(config, { aiBackend: 'td_hard' })
    );
    assert.throws(() =>
      validateCheckpointCompatibility(config, { seed: 9999 })
    );
    const tempConfig: CheckpointConfig = {
      ...config,
      aiBackend: 'td_hard',
      harvestAIBackend: 'td_hard',
      temperature: 0,
      harvestTemperature: 0,
    };
    assert.doesNotThrow(() =>
      validateCheckpointCompatibility(tempConfig, { temperature: 0, harvestTemperature: 0 })
    );
    assert.throws(() =>
      validateCheckpointCompatibility(tempConfig, { temperature: 0.14 })
    );
    assert.throws(() =>
      validateCheckpointCompatibility(config, { temperature: 0 })
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildTemperatureOverrides(0) makes td_hard greedy and deterministic across RNG seeds', () => {
  assert.deepEqual(buildTemperatureOverrides(undefined), {});
  assert.deepEqual(buildTemperatureOverrides(0), {
    temperature: 0,
    achieveTemperature: 0,
    promptTemperature: 0,
    epsilon: 0,
  });
  assert.deepEqual(buildTemperatureOverrides(0.25), { temperature: 0.25 });

  const model = getActiveTDModel('1v1');
  const snap = createSetupSnapshot({
    snapshotId: 1,
    variant: '1v1',
    aiBackend: 'td_hard',
    seed: 202612,
  });
  const view = projectPlayerView(snap.state, snap.focalPlayerId);
  const overrides = buildTemperatureOverrides(0);

  const baseline = chooseActionWithOptionalModel(view, 'td_hard', model, undefined, {
    rng: makeSeededRng(1),
    ...overrides,
  });
  for (const seed of [2, 42, 999, 123456, 777777]) {
    const action = chooseActionWithOptionalModel(view, 'td_hard', model, undefined, {
      rng: makeSeededRng(seed),
      ...overrides,
    });
    assert.deepEqual(action, baseline);
  }
});
