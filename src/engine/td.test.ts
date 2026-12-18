import assert from 'node:assert/strict';
import test from 'node:test';
import { formatAgeCountsCompact, groupCountByAge } from '../components/CardView';
import { BASE_CARD_DATABASE, instantiateCard } from '../data/cards/catalog';
import { applyAction, createGame, setManualEndTurn } from './engine';
import { projectPlayerView } from './playerView';
import {
  evaluateFairPlayAssist,
  evaluatePerspectiveAllPlayers,
  evaluateTrueAllPlayers,
  replayMatchTurnStates,
} from './tdEval';
import {
  extractTDFeatures,
  extractTDFeaturesFromState,
  getTDBaseFeatureSize,
  getTDFeatureDescriptors,
  getTDInputSize,
  TD_BASE_FEATURE_SIZE,
  TD_CARD_COUNT,
  TD_FEATURE_VERSION,
  TD_MAX_INPUT_SIZE,
} from './tdFeatures';
import { auditTDFeatureUsage, formatFeatureAuditReport } from './tdFeatureAudit';
import {
  computeTDLambdaTargets,
  createForwardWorkspace,
  createRandomFunnelModel,
  createTrainWorkspace,
  forwardTDFunnel,
  getTDHiddenSizes,
  hydrateTDModel,
  TD_DEFAULT_BATCH_SIZE,
  TD_HIDDEN_1,
  TD_HIDDEN_1_2V2,
  TD_HIDDEN_2,
  trainTDPairsMiniBatch,
  updateEMATargetModel,
  updateEpisodeTrajectoryTDLambda,
  updateTDFunnelTowardTarget,
  validateTDModelBundle,
} from './tdNetwork';
import { blendWithOpponentReply, chooseTDActionWithModel, evaluateOpponentCounterTD } from './tdPlanner';
import {
  buildModelBundleFromMap,
  computeCosineWarmupLR,
  computeHeuristicDistillTarget,
  evaluateTDVsTDArena,
  getLeagueOpponentConfig,
  getMixedHeuristicSeatSet,
  getSymmetricChallengerSeats,
  TD_DEFAULT_DISTILL_WEIGHT,
  TDReplayBuffer,
  TDTrajectoryReplayBuffer,
  trainVariantModel,
} from './tdTrainer';
import {
  computeArenaStats,
  extractVictoryCardName,
  formatBenchmarkLogText,
  formatVictoryDetailLabel,
  runHeadlessBenchmarkMatch,
  sortHandCards,
  type BenchmarkMatchResult,
} from './tdBenchmark';
import {
  getActiveTDModel,
  getAIDifficultyProfile,
  hasTrainedTDWeights,
  importTDWeightBundleJson,
  normalizeAIBackend,
  resetTDWeights,
} from './tdWeights';
import { generateRandomSeed } from './rng';
import { computeIsHorizontalView, DEFAULT_SETTINGS } from './settings';
import type { AIDecisionTrace, CardDefinition, GameState } from './types';

function findDef(id: string): CardDefinition {
  const def = BASE_CARD_DATABASE.find((c) => c.id === id);
  if (!def) throw new Error(`Missing card ${id}`);
  return def;
}

test('fastSimulation skips log/chronology allocations and matches core rules', () => {
  const normal = createGame({
    variant: '1v1',
    playerNames: ['P1', 'P2'],
    playerIsAI: [true, true],
    seed: 12345,
  });
  const fast = createGame({
    variant: '1v1',
    playerNames: ['P1', 'P2'],
    playerIsAI: [true, true],
    seed: 12345,
    fastSimulation: true,
  });

  assert.equal(fast.log.length, 0);
  assert.equal(fast.chronologyEvents, undefined);
  assert.ok(normal.log.length > 0);

  const act1 = { type: 'setup_meld' as const, playerId: 'p1', cardInstanceId: normal.players[0].hand[0].instanceId };
  const act2 = { type: 'setup_meld' as const, playerId: 'p2', cardInstanceId: normal.players[1].hand[0].instanceId };

  const nNext = applyAction(applyAction(normal, act1), act2);
  const fNext = applyAction(applyAction(fast, act1, { mutateInPlace: true }), act2, {
    mutateInPlace: true,
  });

  assert.equal(fNext.phase, nNext.phase);
  assert.equal(fNext.currentPlayerIndex, nNext.currentPlayerIndex);
  assert.equal(fNext.players[0].board.red.cards.length, nNext.players[0].board.red.cards.length);
  assert.equal(fNext.log.length, 0);
});

test('extractTDFeatures outputs compact per-variant v5 features, encodes turn-ownership & 2v2 synergy, and differentiates top/splayed/hand card IDs', () => {
  const state = createGame({
    variant: '2v2',
    playerNames: ['A1', 'B1', 'A2', 'B2'],
    playerIsAI: [true, true, true, true],
    playerAIBackends: ['td', 'heuristic', 'td', 'heuristic'],
    seed: 99,
  });
  // Resolve setup
  let cur = applyAction(state, {
    type: 'setup_meld',
    playerId: 'p1',
    cardInstanceId: state.players[0].hand[0].instanceId,
  });
  cur = applyAction(cur, {
    type: 'setup_meld',
    playerId: 'p2',
    cardInstanceId: cur.players[1].hand[0].instanceId,
  });
  cur = applyAction(cur, {
    type: 'setup_meld',
    playerId: 'p3',
    cardInstanceId: cur.players[2].hand[0].instanceId,
  });
  cur = applyAction(cur, {
    type: 'setup_meld',
    playerId: 'p4',
    cardInstanceId: cur.players[3].hand[0].instanceId,
  });

  // Craft explicit 2v2 state for team achievements, ally score proximity, and ally Dogma alignment
  const p1 = cur.players[0]; // Team A
  const p3 = cur.players[2]; // Team A ally

  // Clear boards to set exact icons
  for (const pl of cur.players) {
    pl.board.red.cards = [];
    pl.board.yellow.cards = [];
    pl.board.green.cards = [];
    pl.board.blue.cards = [];
    pl.board.purple.cards = [];
    pl.scorePile = [];
    pl.achievements = [];
  }

  // Put Age 1 Writing (B014: blue, lightbulb icons) on p1 & p3; weaker on opps
  const writing1 = instantiateCard(findDef('B014'), 'test_w1');
  const writing2 = instantiateCard(findDef('B014'), 'test_w2');
  const writing3 = instantiateCard(findDef('B014'), 'test_w3');
  p1.board.blue.cards.push(writing1);
  // p3 gets extra lightbulb cards so allyIcons[lightbulb] >= selfIcons[lightbulb]
  p3.board.blue.cards.push(writing2, writing3);
  p3.board.blue.splay = 'left';

  // Combined team achievements: p1 has 1, p3 has 1 => 2/4 = 0.5
  p1.achievements.push({ id: 'ach1', kind: 'standard', age: 1 });
  p3.achievements.push({ id: 'ach2', kind: 'standard', age: 2 });
  // Ally score = 10; lowest unclaimed standard ach = Age 1 (cost 5 => capped 1.5 or higher)
  p3.scorePile.push(instantiateCard(findDef('B015'), 's1'), instantiateCard(findDef('B001'), 's2'));

  const viewHidden = projectPlayerView(cur, 'p1');
  const viewRevealed = projectPlayerView(cur, 'p1', { revealHidden: true });

  const featsA = extractTDFeatures(viewHidden);
  const featsB = extractTDFeatures(viewRevealed);

  assert.equal(TD_FEATURE_VERSION, 5);
  assert.equal(getTDBaseFeatureSize('1v1'), 252);
  assert.equal(getTDBaseFeatureSize('1v1v1'), 307);
  assert.equal(getTDBaseFeatureSize('2v2'), 375);
  assert.equal(TD_CARD_COUNT, 115);
  assert.equal(getTDInputSize('1v1'), 827);
  assert.equal(getTDInputSize('1v1v1'), 997);
  assert.equal(getTDInputSize('2v2'), 1180);
  assert.equal(TD_BASE_FEATURE_SIZE, 375);
  assert.equal(TD_MAX_INPUT_SIZE, 1180);

  assert.equal(featsA.length, getTDInputSize('2v2'));
  for (let i = 0; i < featsA.length; i++) {
    assert.ok(Number.isFinite(featsA[i]), `Feature ${i} should be finite`);
    assert.equal(featsA[i], featsB[i], `Feature ${i} must ignore revealHidden`);
  }

  // Block C in 2v2 begins at: Block A (22) + Self (52) + Ally (54) + 2 Opps (55*2 = 110) = 238
  const desc2v2 = getTDFeatureDescriptors('2v2');
  const teamAchIdx = desc2v2.findIndex((d) => d.name === 'team_ach_div4');
  const contestedAchIdx = desc2v2.findIndex((d) => d.name === 'self_contested_ready_ach');
  const allyBlueIdx = desc2v2.findIndex((d) => d.name === 'ally_strict_aligned_blue');
  assert.equal(teamAchIdx, 238);
  assert.equal(featsA[teamAchIdx], 0.5);
  assert.equal(featsA[allyBlueIdx], 1, 'Blue ally sharing alignment should be 1');

  // Verify self_contested_ready_ach triggers only when both self and an opp qualify for the same standard ach age
  assert.ok(contestedAchIdx >= 0);
  assert.equal(featsA[contestedAchIdx], 0);
  p1.scorePile.push(instantiateCard(findDef('B046'), 'self_s5'));
  cur.players[1].board.blue.cards.push(instantiateCard(findDef('B014'), 'opp_b1'));
  cur.players[1].scorePile.push(instantiateCard(findDef('B046'), 'opp_s5'));
  const featsContested = extractTDFeatures(projectPlayerView(cur, 'p1'));
  assert.equal(featsContested[contestedAchIdx], 1);
  p1.scorePile.pop();
  cur.players[1].board.blue.cards.pop();
  cur.players[1].scorePile.pop();

  // Verify extractTDFeaturesFromState matches extractTDFeatures(projectPlayerView) bit-for-bit
  const featsState2v2 = extractTDFeaturesFromState(cur, 'p1');
  assert.deepEqual(featsState2v2, featsA);

  // Verify D5 turn-ownership features differentiate my turn vs ally turn
  const isViewerIdx = desc2v2.findIndex((d) => d.name === 'is_viewer_turn');
  const isAllyIdx = desc2v2.findIndex((d) => d.name === 'is_ally_turn');
  const selfActIdx = desc2v2.findIndex((d) => d.name === 'self_actions_remaining');
  const otherActIdx = desc2v2.findIndex((d) => d.name === 'other_actions_remaining');

  cur.currentPlayerIndex = 0; // p1's turn
  cur.actionsRemaining = 2;
  const featsMyTurn = extractTDFeatures(projectPlayerView(cur, 'p1'));
  assert.equal(featsMyTurn[isViewerIdx], 1);
  assert.equal(featsMyTurn[isAllyIdx], 0);
  assert.equal(featsMyTurn[selfActIdx], 1);
  assert.equal(featsMyTurn[otherActIdx], 0);

  cur.currentPlayerIndex = 2; // p3 (2v2 ally)'s turn
  cur.actionsRemaining = 1;
  const featsAllyTurn = extractTDFeatures(projectPlayerView(cur, 'p1'));
  assert.equal(featsAllyTurn[isViewerIdx], 0);
  assert.equal(featsAllyTurn[isAllyIdx], 1);
  assert.equal(featsAllyTurn[selfActIdx], 0);
  assert.equal(featsAllyTurn[otherActIdx], 0.5);

  const b014Idx = BASE_CARD_DATABASE.findIndex((c) => c.id === 'B014');
  assert.ok(b014Idx >= 0);
  // p1 has Writing (B014) on top -> Channel 0 (Self Top)
  assert.equal(featsA[TD_BASE_FEATURE_SIZE + b014Idx], 1);
  // p3 is 2v2 ally with Writing (B014) on top + splayed -> Channel 6 (Ally Board)
  assert.equal(featsA[TD_BASE_FEATURE_SIZE + 6 * TD_CARD_COUNT + b014Idx], 1);

  for (const variant of ['1v1', '1v1v1'] as const) {
    const g = createGame({
      variant,
      playerNames: variant === '1v1' ? ['P1', 'P2'] : ['P1', 'P2', 'P3'],
      seed: 321,
    });
    const fState = extractTDFeaturesFromState(g, 'p1');
    const fView = extractTDFeatures(projectPlayerView(g, 'p1'));
    assert.equal(fState.length, getTDInputSize(variant));
    assert.deepEqual(fState, fView, `extractTDFeaturesFromState must match PlayerView in ${variant}`);
  }
});

test('Block E distinguishes top vs splayed vs unsplayed stack cards and exact hand card IDs in 1v1', () => {
  const g = createGame({
    variant: '1v1',
    playerNames: ['P1', 'P2'],
    seed: 777,
  });
  let s = applyAction(g, {
    type: 'setup_meld',
    playerId: 'p1',
    cardInstanceId: g.players[0].hand[0].instanceId,
  });
  s = applyAction(s, {
    type: 'setup_meld',
    playerId: 'p2',
    cardInstanceId: s.players[1].hand[0].instanceId,
  });

  const p1 = s.players[0];
  const p2 = s.players[1];
  p1.board.red.cards = [
    instantiateCard(findDef('B001'), 'arch_stack'), // buried / splayed
    instantiateCard(findDef('B007'), 'oars_top'),   // top
  ];
  p1.board.red.splay = 'none';
  p1.hand = [instantiateCard(findDef('B014'), 'writing_hand')];
  p2.board.blue.cards = [instantiateCard(findDef('B013'), 'tools_opp')];

  const base1v1 = getTDBaseFeatureSize('1v1');
  const vUnsplayed = extractTDFeatures(projectPlayerView(s, 'p1'));
  const archIdx = BASE_CARD_DATABASE.findIndex((c) => c.id === 'B001');
  const oarsIdx = BASE_CARD_DATABASE.findIndex((c) => c.id === 'B007');
  const writingIdx = BASE_CARD_DATABASE.findIndex((c) => c.id === 'B014');
  const toolsIdx = BASE_CARD_DATABASE.findIndex((c) => c.id === 'B013');

  // Channel 0: Self Top (Oars = 1, Archery = 0)
  assert.equal(vUnsplayed[base1v1 + oarsIdx], 1);
  assert.equal(vUnsplayed[base1v1 + archIdx], 0);
  // Channel 1: Self Stack (Archery = 0.35 when unsplayed)
  assert.ok(Math.abs(vUnsplayed[base1v1 + TD_CARD_COUNT + archIdx] - 0.35) < 1e-6);
  // Channel 2: Self Hand (Writing = 1)
  assert.equal(vUnsplayed[base1v1 + 2 * TD_CARD_COUNT + writingIdx], 1);
  // Channel 3: Primary Opp Top (Tools = 1)
  assert.equal(vUnsplayed[base1v1 + 3 * TD_CARD_COUNT + toolsIdx], 1);

  // Splaying red right promotes buried Archery weight from 0.35 to 1.0 in Channel 1
  p1.board.red.splay = 'right';
  const vSplayed = extractTDFeatures(projectPlayerView(s, 'p1'));
  assert.equal(vSplayed[base1v1 + TD_CARD_COUNT + archIdx], 1);

  // Check alternating mixed-league Heuristic seats across P1 and P2 in 1v1
  assert.equal(getMixedHeuristicSeatSet('1v1', 0).size, 0);
  assert.deepEqual([...getMixedHeuristicSeatSet('1v1', 2)], ['p2']);
  assert.deepEqual([...getMixedHeuristicSeatSet('1v1', 5)], ['p1']);
});

test('2-layer funnel MLP (compact v5 -> 192/256 -> 80 -> out) supports mini-batch Adam (32), zero pruning, turn-boundary TD(lambda), and bundle validation', () => {
  const model2v2 = createRandomFunnelModel('2v2', 'tanh', 42);
  assert.equal(model2v2.inputSize, getTDInputSize('2v2'));
  assert.equal(model2v2.hidden1Size, TD_HIDDEN_1_2V2);
  assert.equal(model2v2.hidden2Size, TD_HIDDEN_2);
  assert.deepEqual(getTDHiddenSizes('2v2'), [256, 80]);
  assert.deepEqual(getTDHiddenSizes('1v1'), [192, 80]);
  assert.equal(model2v2.outputSize, 2);
  assert.equal(TD_DEFAULT_BATCH_SIZE, 32);

  const model3p = createRandomFunnelModel('1v1v1', 'leaky_relu', 77);
  assert.equal(model3p.inputSize, getTDInputSize('1v1v1'));
  assert.equal(model3p.hidden1Size, TD_HIDDEN_1);
  assert.equal(model3p.outputSize, 3);

  const x = new Float32Array(getTDInputSize('2v2'));
  x[0] = 0.5;
  x[5] = 0.8;
  x[238] = 0.75;

  const p2 = forwardTDFunnel(model2v2, x, createForwardWorkspace(2, model2v2.inputSize));
  assert.ok(Math.abs(p2[0] + p2[1] - 1) < 1e-5);

  const p3 = forwardTDFunnel(model3p, x.subarray(0, model3p.inputSize), createForwardWorkspace(3, model3p.inputSize));
  assert.ok(Math.abs(p3[0] + p3[1] + p3[2] - 1) < 1e-5);

  // Backward TD(lambda) with gamma=0.995 preserves probability simplex and decays toward uniform
  const ws = createTrainWorkspace(model2v2);
  const traj = [Float32Array.from(x), Float32Array.from(x), Float32Array.from(x)];
  const target = new Float32Array([1, 0]);
  const discTargets = computeTDLambdaTargets(model2v2, traj, target, 1.0, ws, 0.995);
  assert.equal(discTargets.length, 3);
  assert.ok(Math.abs(discTargets[0][0] + discTargets[0][1] - 1) < 1e-6);
  assert.ok(discTargets[0][0] < discTargets[1][0] && discTargets[1][0] < discTargets[2][0]);

  const before = p2[0];
  for (let iter = 0; iter < 15; iter++) {
    updateEpisodeTrajectoryTDLambda(model2v2, traj, target, 0.7, 0.02, ws, 0.995);
  }
  const after = forwardTDFunnel(model2v2, x, ws)[0];
  assert.ok(after > before, `Expected win prob to rise (${before} -> ${after})`);

  // Verify mini-batch Adam (batchSize=32) steadily decreases loss across repeated batches
  const mbModel = createRandomFunnelModel('1v1', 'tanh', 101);
  const mbWs = createTrainWorkspace(mbModel);
  const xs = Array.from({ length: 32 }, (_, i) => {
    const v = new Float32Array(mbModel.inputSize);
    v[0] = 0.25;
    v[5] = (i % 5) * 0.2;
    return v;
  });
  const ys = Array.from({ length: 32 }, () => new Float32Array([0.85, 0.15]));
  const firstRes = trainTDPairsMiniBatch(mbModel, xs, ys, 32, 0.004, mbWs, 3e-5);
  let lastRes = firstRes;
  for (let step = 0; step < 12; step++) {
    lastRes = trainTDPairsMiniBatch(mbModel, xs, ys, 32, 0.004, mbWs, 3e-5);
  }
  assert.ok(
    lastRes.lossSum < firstRes.lossSum,
    `Expected mini-batch Adam loss to decrease (${firstRes.lossSum} -> ${lastRes.lossSum})`
  );

  // Verify zero pruning in serializeTDModel: small weights like 0.005 must NOT be pruned to 0
  model2v2.w1[0] = 0.005;
  model2v2.w1[1] = 0.45;
  const bundle = buildModelBundleFromMap({ '2v2': model2v2, '1v1v1': model3p });
  const jsonText = JSON.stringify(bundle);
  const checked = validateTDModelBundle(JSON.parse(jsonText));
  assert.equal(checked.valid, true);
  assert.equal(checked.bundle?.featureVersion, TD_FEATURE_VERSION);
  assert.equal(checked.bundle?.variants['2v2']?.w2.length, TD_HIDDEN_1_2V2 * TD_HIDDEN_2);
  assert.equal(checked.bundle?.variants['2v2']?.w1[0], 0.005, 'Small weights must be preserved (zero pruning)');

  const rehydrated = hydrateTDModel(checked.bundle!.variants['2v2']!);
  assert.deepEqual(rehydrated.w3.length, model2v2.w3.length);

  // Reject v3 or mismatched bundle
  const bad = validateTDModelBundle({ schemaVersion: 1, featureVersion: 3, variants: {} });
  assert.equal(bad.valid, false);
});

test('TD Expectiminimax AI plays full 1v1 and 2v2 matches cleanly and emits win% decision trace', () => {
  for (const variant of ['1v1', '2v2'] as const) {
    const model = getActiveTDModel(variant);
    const n = variant === '1v1' ? 2 : 4;
    let state: GameState = createGame({
      variant,
      playerNames: Array.from({ length: n }, (_, i) => `TD_${i + 1}`),
      playerIsAI: Array.from({ length: n }, () => true),
      playerAIBackends: Array.from({ length: n }, () => 'td'),
      seed: variant === '1v1' ? 888 : 999,
      fastSimulation: true,
    });

    let capturedTrace = false;
    let steps = 0;
    while (state.phase !== 'gameover' && steps < 400) {
      steps += 1;
      const actorId =
        state.pendingPrompts[0]?.playerId ?? state.players[state.currentPlayerIndex].id;
      const pv = projectPlayerView(state, actorId);
      const trace: AIDecisionTrace | undefined =
        !capturedTrace && state.phase === 'playing' && !pv.pendingPromptForViewer
          ? {
              id: '',
              turn: state.turnNumber,
              actorId,
              actorName: actorId,
              actionLabel: '',
              situationSummary: '',
              chosenLabel: '',
              candidates: [],
            }
          : undefined;
      const action = chooseTDActionWithModel(pv, model, trace, {
        drawSamples: 3,
        dogmaSamples: 1,
        enableOpponentReply: false,
      });
      if (trace && trace.candidates.length > 0) {
        capturedTrace = true;
        assert.ok(trace.actionLabel.startsWith('TD AI'));
        assert.ok(trace.situationSummary.includes('Est Win'));
      }
      state = applyAction(state, action, { mutateInPlace: true });
    }
    assert.ok(capturedTrace, `Should emit TD decision trace in ${variant}`);
  }
});

test('chooseTDActionWithModel simulates direct prompts and responds to TD weights without Heuristic delegation', () => {
  const g = createGame({
    variant: '1v1',
    playerNames: ['P1', 'P2'],
    playerIsAI: [true, true],
    seed: 2026,
  });
  let s = applyAction(g, {
    type: 'setup_meld',
    playerId: 'p1',
    cardInstanceId: g.players[0].hand[0].instanceId,
  });
  s = applyAction(s, {
    type: 'setup_meld',
    playerId: 'p2',
    cardInstanceId: s.players[1].hand[0].instanceId,
  });

  // Put two green cards on p1 board (B008 Sailing has br=leaf) and set a direct choose_color splay prompt
  s.players[0].board.green.cards = [
    instantiateCard(findDef('B008'), 'g1'), // Sailing (br: leaf)
    instantiateCard(findDef('B009'), 'g2'), // The Wheel
  ];
  s.players[0].board.green.splay = 'none';
  s.players[0].board.red.cards = [
    instantiateCard(findDef('B001'), 'r1'), // Archery (br: tower)
    instantiateCard(findDef('B003'), 'r2'), // Oars
  ];
  s.players[0].board.red.splay = 'none';
  s.pendingPrompts = [
    {
      id: 'test_splay_prompt',
      playerId: 'p1',
      kind: 'choose_color',
      title: 'Splay a color left',
      options: ['red', 'green'],
      splayDirection: 'left',
      allowSkip: true,
    },
  ];

  // Craft two small deterministic TD models: one valuing leaf icons, one valuing tower icons
  const desc1v1 = getTDFeatureDescriptors('1v1');
  const leafIconIdx = desc1v1.findIndex((d) => d.name === 'slot0_self_icon_leaf');
  const towerIconIdx = desc1v1.findIndex((d) => d.name === 'slot0_self_icon_tower');
  assert.ok(leafIconIdx >= 0 && towerIconIdx >= 0);

  const leafModel = createRandomFunnelModel('1v1', 'tanh', 1);
  leafModel.w1.fill(0);
  leafModel.b1.fill(0);
  leafModel.w2.fill(0);
  leafModel.b2.fill(0);
  leafModel.w3.fill(0);
  leafModel.b3.fill(0);
  leafModel.w1[0 * leafModel.inputSize + leafIconIdx] = 2.0; // leaf icon count feature
  leafModel.w2[0] = 2.0;
  leafModel.w3[0] = 3.0; // class 0 win logit

  const pv = projectPlayerView(s, 'p1');
  const leafPick = chooseTDActionWithModel(pv, leafModel, undefined, {
    drawSamples: 2,
    dogmaSamples: 1,
    enableOpponentReply: false,
  });
  assert.equal(leafPick.type, 'answer_prompt');
  assert.equal(
    leafPick.type === 'answer_prompt' ? leafPick.selectedColor : undefined,
    'green',
    'Model valuing leaf icons must simulate splaying green left and pick green over red/skip'
  );

  // Flip sign so model prefers fewer visible leaf & tower icons -> should decline (skip) instead of blind options[0]
  const antiSplayModel = createRandomFunnelModel('1v1', 'tanh', 1);
  antiSplayModel.w1.fill(0);
  antiSplayModel.b1.fill(0);
  antiSplayModel.w2.fill(0);
  antiSplayModel.b2.fill(0);
  antiSplayModel.w3.fill(0);
  antiSplayModel.b3.fill(0);
  antiSplayModel.w1[0 * antiSplayModel.inputSize + towerIconIdx] = -2.0; // penalize tower (exposed by red)
  antiSplayModel.w1[0 * antiSplayModel.inputSize + leafIconIdx] = -2.0; // penalize leaf (exposed by green)
  antiSplayModel.w2[0] = 2.0;
  antiSplayModel.w3[0] = 3.0;
  const skipPick = chooseTDActionWithModel(pv, antiSplayModel, undefined, {
    drawSamples: 2,
    dogmaSamples: 1,
    enableOpponentReply: false,
  });
  assert.equal(skipPick.type, 'answer_prompt');
  assert.equal(
    skipPick.type === 'answer_prompt' ? skipPick.selectedColor : 'unexpected',
    undefined,
    'Anti-splay model should skip optional splay prompt after simulating'
  );
});

test('Offline trainer executes mini warmstart with Heuristic distillation + mini-batch Adam + TD(lambda) self-play cleanly', () => {
  const { model, arena } = trainVariantModel({
    variant: '1v1',
    activation: 'tanh',
    warmstartGames: 2,
    tdGames: 2,
    lambda: 0.7,
    warmstartAlpha: 0.002,
    alpha: 0.001,
    batchSize: TD_DEFAULT_BATCH_SIZE,
    distillWeight: TD_DEFAULT_DISTILL_WEIGHT,
    evalGames: 2,
    seed: 555,
  });
  assert.equal(model.warmstartGames, 2);
  assert.equal(model.trainedGames, 2);
  assert.ok(arena && arena.games === 2);
  assert.ok(Number.isFinite(arena!.tdWinRate));

  // Verify computeHeuristicDistillTarget produces valid normalized probabilities
  const st = createGame({
    variant: '1v1',
    playerNames: ['P1', 'P2'],
    playerIsAI: [true, true],
    seed: 101,
    fastSimulation: true,
  });
  const dTarget = computeHeuristicDistillTarget(st, 0);
  assert.equal(dTarget.length, 2);
  assert.ok(Math.abs(dTarget[0] + dTarget[1] - 1) < 1e-5);
});

test('Weight registry importTDWeightBundleJson and resetTDWeights handle JSON validation cleanly', () => {
  // Outside browser localStorage is unavailable, verify validation behavior cleanly
  const badRes = importTDWeightBundleJson('{ not json');
  assert.equal(badRes.ok, false);
  const m = createRandomFunnelModel('1v1', 'tanh', 12);
  const goodJson = JSON.stringify(buildModelBundleFromMap({ '1v1': m }));
  const goodRes = importTDWeightBundleJson(goodJson);
  assert.equal(goodRes.ok, true);
  assert.deepEqual(goodRes.updatedVariants, ['1v1']);
  resetTDWeights();
});

test('AI difficulty profiles normalize legacy td, toggle lookahead/softmax, and detect placeholder weights', () => {
  assert.equal(normalizeAIBackend(undefined), 'heuristic');
  assert.equal(normalizeAIBackend('td'), 'td_expert');
  assert.equal(normalizeAIBackend('td_full'), 'td_expert');
  assert.equal(normalizeAIBackend('td_very_easy'), 'td_very_easy');
  assert.equal(normalizeAIBackend('td_easy'), 'td_easy');

  const veryEasy = getAIDifficultyProfile('td_very_easy');
  const easy = getAIDifficultyProfile('td_easy');
  const med = getAIDifficultyProfile('td_medium');
  const hard = getAIDifficultyProfile('td_hard');
  const expert = getAIDifficultyProfile('td_expert');

  assert.equal(veryEasy.canLookAhead, false);
  assert.equal(veryEasy.plannerOptions?.enableLookahead, false);
  assert.equal(veryEasy.plannerOptions?.enableOpponentReply, false);
  assert.ok((veryEasy.plannerOptions?.temperature ?? 0) > (easy.plannerOptions?.temperature ?? 0));

  assert.equal(easy.canLookAhead, false);
  assert.equal(easy.plannerOptions?.enableLookahead, false);

  assert.equal(med.canLookAhead, true);
  assert.equal(med.plannerOptions?.enableLookahead, true);
  assert.equal(med.plannerOptions?.action2BeamWidth, 0);
  assert.ok((med.plannerOptions?.temperature ?? 0) > (hard.plannerOptions?.temperature ?? 0));

  assert.equal(hard.canLookAhead, true);
  assert.equal(hard.plannerOptions?.enableLookahead, true);
  assert.equal(hard.plannerOptions?.enableOpponentReply, true);
  assert.ok((hard.plannerOptions?.temperature ?? 0) > 0);

  assert.equal(expert.canLookAhead, true);
  assert.equal(expert.plannerOptions?.temperature, 0);
  assert.equal(expert.plannerOptions?.promptTemperature, 0);
  assert.equal(expert.plannerOptions?.epsilon, 0);
  assert.equal(expert.plannerOptions?.action2BeamWidth, 5);
  assert.equal(expert.plannerOptions?.drawSamples, 10);
  assert.equal(expert.plannerOptions?.dogmaSamples, 5);
  assert.equal(expert.plannerOptions?.oppReplySamples, 4);
  assert.equal(expert.plannerOptions?.action2DrawExpandCount, 3);
  assert.equal(expert.plannerOptions?.enableOppTwoAction, true);

  assert.equal(typeof hasTrainedTDWeights('1v1'), 'boolean');
  assert.equal(getActiveTDModel('1v1').inputSize, getTDInputSize('1v1'));
  assert.equal(getActiveTDModel('1v1v1').inputSize, getTDInputSize('1v1v1'));
  assert.equal(getActiveTDModel('2v2').inputSize, getTDInputSize('2v2'));
});

test('sortHandCards orders newest-first by default and sorts by age desc, color, then name', () => {
  const wheel = instantiateCard(findDef('B009'), 'c1');     // Age 1, green
  const writing = instantiateCard(findDef('B014'), 'c2');   // Age 1, blue
  const archery = instantiateCard(findDef('B001'), 'c3');   // Age 1, red
  const optics = instantiateCard(findDef('B031'), 'c4');    // Age 3, red (check actual color/age)
  const newestOrder = sortHandCards([wheel, writing, archery, optics], 'newest');
  assert.deepEqual(
    newestOrder.map((c) => c.instanceId),
    ['B031_c4', 'B001_c3', 'B014_c2', 'B009_c1']
  );

  const age1 = [
    instantiateCard(findDef('B014'), 'a_purple'), // Age 1 purple
    instantiateCard(findDef('B012'), 'a_blue'),   // Age 1 blue (Tools)
    instantiateCard(findDef('B001'), 'a_red2'),   // Age 1 red (Archery)
    instantiateCard(findDef('B002'), 'a_red1'),   // Age 1 red (Metalworking)
    instantiateCard(findDef('B017'), 'a_age2'),   // Age 2
  ];
  const sorted = sortHandCards(age1, 'sorted');
  assert.equal(sorted[0].age, 2, 'Highest age comes first');
  assert.equal(sorted[1].color, 'red', 'Red comes first among Age 1');
  assert.equal(sorted[2].color, 'red');
  assert.ok(sorted[1].name.localeCompare(sorted[2].name) <= 0, 'Same age & color sorted alphabetically');
  assert.equal(sorted[3].color, age1[1].color, 'Blue comes before purple');
  assert.equal(sorted[4].color, age1[0].color, 'Purple comes last');
});

test('runHeadlessBenchmarkMatch completes 1v1 and 2v2 matches cleanly with mixed AI difficulties', () => {
  const res1v1 = runHeadlessBenchmarkMatch({
    matchIndex: 1,
    variant: '1v1',
    playerNames: ['Easy Bot', 'Heuristic Bot'],
    playerAIBackends: ['td_easy', 'heuristic'],
    seed: 10101,
    maxTurns: 300,
  });
  assert.equal(res1v1.variant, '1v1');
  assert.equal(res1v1.players.length, 2);
  assert.ok(res1v1.turns >= 1);
  assert.ok(res1v1.summary.length > 0);

  const res2v2 = runHeadlessBenchmarkMatch({
    matchIndex: 2,
    variant: '2v2',
    playerNames: ['Full A1', 'Heu B1', 'Med A2', 'Easy B2'],
    playerAIBackends: ['td_expert', 'heuristic', 'td_medium', 'td_very_easy'],
    seed: 20202,
    maxTurns: 300,
  });
  assert.equal(res2v2.variant, '2v2');
  assert.equal(res2v2.players.length, 4);
  assert.ok(res2v2.turns >= 1);
});

test('computeIsHorizontalView switches Horizontal/Desktop vs Vertical/Mobile by aspect ratio, minimum width, and override', () => {
  // Auto mode defaults to Vertical unless landscape (aspect >= 1.25) AND wide enough (>= 900px)
  assert.equal(computeIsHorizontalView('auto', 1440, 900), true);   // Desktop (wide + landscape)
  assert.equal(computeIsHorizontalView('auto', 1024, 768), true);   // Tablet landscape (1024px, 1.33 ratio)
  assert.equal(computeIsHorizontalView('auto', 1000, 900), false);  // Wide enough, but aspect 1.11 < 1.25 -> Vertical
  assert.equal(computeIsHorizontalView('auto', 844, 390), false);   // Mobile phone landscape (narrow < 900px -> Vertical)
  assert.equal(computeIsHorizontalView('auto', 667, 375), false);   // Small phone landscape (< 900px -> Vertical)
  assert.equal(computeIsHorizontalView('auto', 390, 844), false);   // Mobile phone portrait
  assert.equal(computeIsHorizontalView('auto', 768, 1024), false);  // Tablet portrait
  assert.equal(computeIsHorizontalView('auto', 1024, 1366), false); // Large tablet portrait

  // Explicit overrides ignore viewport dimensions
  assert.equal(computeIsHorizontalView('landscape', 390, 844), true);
  assert.equal(computeIsHorizontalView('portrait', 1440, 900), false);
});

test('computeArenaStats and formatBenchmarkLogText track Ach, Special, and Score wins cleanly', () => {
  const mkPlayer = (id: string, name: string, isWinner: boolean, ach: number, score: number) => ({
    id,
    name,
    teamId: id === 'p1' ? 'A' : 'B',
    aiBackend: 'heuristic' as const,
    score,
    achievements: ach,
    highestTopAge: 9,
    isWinner,
  });

  const sampleResults: BenchmarkMatchResult[] = [
    {
      matchIndex: 1,
      seed: 1,
      variant: '1v1',
      winnerPlayerIds: ['p1'],
      winnerTeamId: 'A',
      reason: 'achievements',
      summary: 'AI Alpha wins with 6 achievements!',
      turns: 24,
      players: [mkPlayer('p1', 'AI Alpha', true, 6, 40), mkPlayer('p2', 'AI Beta', false, 3, 25)],
    },
    {
      matchIndex: 2,
      seed: 2,
      variant: '1v1',
      winnerPlayerIds: ['p2'],
      winnerTeamId: 'B',
      reason: 'card_effect',
      summary: 'AI Beta wins via Bioengineering!',
      turns: 30,
      players: [mkPlayer('p1', 'AI Alpha', false, 4, 30), mkPlayer('p2', 'AI Beta', true, 4, 32)],
    },
    {
      matchIndex: 3,
      seed: 3,
      variant: '1v1',
      winnerPlayerIds: ['p1'],
      winnerTeamId: 'A',
      reason: 'score_age12',
      summary: 'AI Alpha wins on score (Age 12+ draw)!',
      turns: 36,
      players: [mkPlayer('p1', 'AI Alpha', true, 5, 55), mkPlayer('p2', 'AI Beta', false, 5, 42)],
    },
    {
      matchIndex: 4,
      seed: 4,
      variant: '1v1',
      winnerPlayerIds: [],
      winnerTeamId: null,
      reason: 'turn_cap',
      summary: 'Draw (Turn limit reached)',
      turns: 450,
      players: [mkPlayer('p1', 'AI Alpha', false, 4, 20), mkPlayer('p2', 'AI Beta', false, 4, 20)],
    },
  ];

  const stats = computeArenaStats(sampleResults, 2, '1v1');
  assert.deepEqual(stats.winsBySeat, [2, 1]);
  assert.equal(stats.draws, 1);
  assert.equal(stats.achWins, 1);
  assert.equal(stats.specialWins, 1);
  assert.equal(stats.scoreWins, 1);
  assert.equal(stats.eliminationWins, 0);
  assert.equal(stats.avgTurns, 135);

  const logText = formatBenchmarkLogText({
    variant: '1v1',
    statusLabel: 'Complete (4/4)',
    seatLabels: ['AI Alpha (Heur)', 'AI Beta (Heur)'],
    results: sampleResults,
    stats,
  });
  assert.match(logText, /AI Arena Log \(1v1\)/);
  assert.match(logText, /Ach wins: 1 \| Special wins: 1 \| Score wins: 1/);
  assert.match(logText, /AI Beta wins via Bioengineering!/);
  assert.match(logText, /Card Effect \(Bioengineering\)/);
});

test('extractVictoryCardName and formatVictoryDetailLabel parse card-effect victories accurately', () => {
  assert.equal(extractVictoryCardName('card_effect', 'Player 1 wins via Bioengineering!'), 'Bioengineering');
  assert.equal(extractVictoryCardName('card_effect', 'Team A wins via Self Service (Red)!'), 'Self Service');
  assert.equal(extractVictoryCardName('card_effect', 'Bot wins via A.I.!'), 'A.I.');
  assert.equal(extractVictoryCardName('achievements', 'Player 1 wins with 6 achievements!'), null);

  assert.equal(
    formatVictoryDetailLabel('card_effect', 'Player 1 wins via Globalization!'),
    'Card Effect (Globalization)'
  );
  assert.equal(formatVictoryDetailLabel('achievements', 'Player 1 wins'), 'Achievements');
});

test('DEFAULT_SETTINGS defaults mobileViewMode to compact and mobileNavBar to false', () => {
  assert.equal(DEFAULT_SETTINGS.mobileViewMode, 'compact');
  assert.equal(DEFAULT_SETTINGS.mobileNavBar, false);
});

test('groupCountByAge and formatAgeCountsCompact order highest age on the left to lowest on the right', () => {
  const sample = [
    { age: 1 as const },
    { age: 5 as const },
    { age: 3 as const },
    { age: 1 as const },
    { age: 5 as const },
  ];
  assert.deepEqual(groupCountByAge(sample), [
    { age: 5, count: 2 },
    { age: 3, count: 1 },
    { age: 1, count: 2 },
  ]);
  assert.equal(formatAgeCountsCompact(sample), '[5]×2 · [3]×1 · [1]×2');
});

test('generateRandomSeed and unseeded createGame generate distinct non-zero seeds and hands even when called within the same millisecond', () => {
  const seeds = new Set<number>();
  for (let i = 0; i < 25; i++) {
    const s = generateRandomSeed();
    assert.ok(s >= 1 && Number.isInteger(s), 'Seed must be a positive 32-bit integer');
    seeds.add(s);
  }
  assert.equal(seeds.size, 25, 'Rapid consecutive generateRandomSeed() calls must not collide');

  const g1 = createGame({ variant: '1v1', playerNames: ['P1', 'P2'], playerIsAI: [false, true] });
  const g2 = createGame({ variant: '1v1', playerNames: ['P1', 'P2'], playerIsAI: [false, true] });
  assert.notEqual(g1.seed, g2.seed, 'Back-to-back unseeded createGame calls must receive distinct seeds');
  const h1 = g1.players[0].hand.map((c) => c.defId).join(',');
  const h2 = g2.players[0].hand.map((c) => c.defId).join(',');
  const hOpp1 = g1.players[1].hand.map((c) => c.defId).join(',');
  const hOpp2 = g2.players[1].hand.map((c) => c.defId).join(',');
  assert.ok(h1 !== h2 || hOpp1 !== hOpp2, 'Distinct seeds must produce different starting deals');
});

test('DEFAULT_SETTINGS defaults layoutMode to auto and runHeadlessBenchmarkMatch supports modelOverridesBySeat', () => {
  assert.equal(DEFAULT_SETTINGS.layoutMode, 'auto');
  const modelA = createRandomFunnelModel('1v1', 'tanh', 101);
  const modelB = createRandomFunnelModel('1v1', 'tanh', 202);
  const res = runHeadlessBenchmarkMatch({
    matchIndex: 1,
    variant: '1v1',
    playerNames: ['Model A', 'Model B'],
    playerAIBackends: ['td_medium', 'td_medium'],
    modelOverridesBySeat: [modelA, modelB],
    seed: 555,
    maxTurns: 40,
  });
  assert.equal(res.variant, '1v1');
  assert.equal(res.players.length, 2);
});

test('getTDFeatureDescriptors covers all compact v5 slots per variant and auditTDFeatureUsage reports clean activation', () => {
  for (const variant of ['1v1', '1v1v1', '2v2'] as const) {
    const descriptors = getTDFeatureDescriptors(variant);
    assert.equal(descriptors.length, getTDInputSize(variant));
    for (let i = 0; i < descriptors.length; i++) {
      assert.equal(descriptors[i].index, i);
    }
  }

  const summary = auditTDFeatureUsage({
    variants: ['1v1'],
    gamesPerVariant: 2,
    backend: 'heuristic',
    seed: 42,
  });
  assert.equal(summary.perVariant.length, 1);
  const r = summary.perVariant[0];
  assert.equal(r.inputSize, getTDInputSize('1v1'));
  assert.ok(r.totalSamples > 0);
  assert.equal(
    r.slots.some((s) => s.name.includes('vulnerable_count') && s.block === 'B0'),
    false,
    'Dead slot0 vulnerable_count must no longer exist in v5'
  );
  for (const removedName of [
    'self_ready_std_ach',
    'self_has_ready_std_ach',
    'self_score_to_next_ach',
    'has_space_traffic_risk',
    'slot0_self_blue_has_demand',
    'slot0_self_ready_std_ach',
    'std_ach_remaining',
    'min_std_ach_age',
    'max_std_ach_age',
    'opp_score_to_next_ach',
    'opp_ready_std_ach',
    'self_within_5_of_next_ach',
    'opp_within_5_of_next_ach',
  ]) {
    assert.equal(
      r.slots.some((s) => s.name === removedName),
      false,
      `Pruned/cliff feature "${removedName}" must not exist in v5`
    );
  }

  const report = formatFeatureAuditReport(summary);
  assert.match(report, /Compact Per-Variant v5/);
});

test('Batches 1-3: blendWithOpponentReply preserves forced losses, activeDogmaForViewer prevents Canning no-op loops, and Phase 2 training helpers behave cleanly', () => {
  assert.equal(blendWithOpponentReply(0.85, 0), 0.017);
  assert.equal(blendWithOpponentReply(1.0, 0, 0.35, true), 1.0);
  assert.ok(Math.abs(blendWithOpponentReply(0.6, 0.4) - (0.6 * 0.65 + 0.4 * 0.35)) < 1e-6);

  // Cosine LR with warmup ramps up then anneals cleanly
  const peak = 0.001;
  const lrStart = computeCosineWarmupLR(peak, 0);
  const lrPeak = computeCosineWarmupLR(peak, 0.05);
  const lrEnd = computeCosineWarmupLR(peak, 1.0);
  assert.ok(lrStart < lrPeak && Math.abs(lrPeak - peak) < 1e-9);
  assert.ok(lrEnd < lrPeak && Math.abs(lrEnd - 0.05 * peak) < 1e-9);

  // Replay buffer & EMA target blend
  const buf = new TDReplayBuffer(100);
  const mA = createRandomFunnelModel('1v1', 'tanh', 11);
  const mB = createRandomFunnelModel('1v1', 'tanh', 22);
  const beforeW0 = mA.w1[0];
  updateEMATargetModel(mA, mB, 0.1);
  assert.ok(Math.abs(mA.w1[0] - (0.9 * beforeW0 + 0.1 * mB.w1[0])) < 1e-6);
  buf.add(new Float32Array(mA.inputSize), new Float32Array([1, 0]));
  assert.equal(buf.size, 1);
  assert.equal(buf.sampleBatchPairs(4, 7).xs.length, 1);
  assert.equal(getLeagueOpponentConfig('1v1', 3, true).mode, 'checkpoint');
  assert.equal(getLeagueOpponentConfig('1v1', 2, true).mode, 'heuristic');
  assert.equal(getLeagueOpponentConfig('1v1', 0, true).mode, 'self');

  // Verify real mid-Dogma prompt continuation (Canning) accepts draw/tuck instead of looping Decline
  const g = createGame({ variant: '1v1', playerNames: ['P1', 'P2'], seed: 4242 });
  let s = applyAction(g, {
    type: 'setup_meld',
    playerId: 'p1',
    cardInstanceId: g.players[0].hand[0].instanceId,
  });
  s = applyAction(s, {
    type: 'setup_meld',
    playerId: 'p2',
    cardInstanceId: s.players[1].hand[0].instanceId,
  });
  s.players[0].board.yellow.cards = [instantiateCard(findDef('B058'), 'canning_top')]; // Canning [6]
  s.players[0].board.blue.cards = [instantiateCard(findDef('B012'), 'writing_score')]; // Writing [1] (blue, no Factory -> gets scored!)
  s.currentPlayerIndex = 0;
  s.actionsRemaining = 2;
  s = applyAction(s, { type: 'dogma', playerId: 'p1', color: 'yellow' });
  assert.ok(s.pendingPrompts.length > 0 && s.activeDogma !== null);

  const pv = projectPlayerView(s, 'p1');
  assert.ok(pv.activeDogmaForViewer, 'PlayerView must expose sanitized activeDogmaForViewer during prompt');
  const desc1v1 = getTDFeatureDescriptors('1v1');
  const scoreIdx = desc1v1.findIndex((d) => d.name === 'slot0_self_score');
  assert.ok(scoreIdx >= 0);
  const scoreModel = createRandomFunnelModel('1v1', 'tanh', 1);
  scoreModel.w1.fill(0);
  scoreModel.b1.fill(0);
  scoreModel.w2.fill(0);
  scoreModel.b2.fill(0);
  scoreModel.w3.fill(0);
  scoreModel.b3.fill(0);
  scoreModel.w1[0 * scoreModel.inputSize + scoreIdx] = 2.0;
  scoreModel.w2[0] = 2.0;
  scoreModel.w3[0] = 3.0;

  const ans = chooseTDActionWithModel(pv, scoreModel, undefined, {
    drawSamples: 2,
    dogmaSamples: 2,
    enableOpponentReply: false,
  });
  assert.equal(ans.type, 'answer_prompt');
  assert.equal(ans.type === 'answer_prompt' ? ans.confirmed : false, true);
});

test('Option B: 2v2 team-score & B102 features, TDTrajectoryReplayBuffer, and multiplayer turn-end probes behave cleanly', () => {
  // 1. 2v2 combined team score & B102 Bioengineering alt-win check
  const g2 = createGame({
    variant: '2v2',
    playerNames: ['A1', 'B1', 'A2', 'B2'],
    seed: 9191,
  });
  let s2 = g2;
  for (let i = 0; i < 4; i++) {
    s2 = applyAction(s2, {
      type: 'setup_meld',
      playerId: s2.players[i].id,
      cardInstanceId: s2.players[i].hand[0].instanceId,
    });
  }
  // Individually P1 (team A) has 15 pts < P2 (team B) 20 pts,
  // but Team A (P1 15 + P3 15 = 30) leads Team B (P2 20 + P4 0 = 20)!
  s2.players[0].scorePile = [instantiateCard(findDef('B099'), 'sc_p1_10'), instantiateCard(findDef('B045'), 'sc_p1_5')];
  s2.players[2].scorePile = [instantiateCard(findDef('B100'), 'sc_p3_10'), instantiateCard(findDef('B046'), 'sc_p3_5')];
  s2.players[1].scorePile = [instantiateCard(findDef('B101'), 'sc_p2_10a'), instantiateCard(findDef('B102'), 'sc_p2_10b')];
  s2.players[3].scorePile = [];
  s2.players[0].hand.push(instantiateCard(findDef('B102'), 'bio_hand')); // Bioengineering

  const desc2v2 = getTDFeatureDescriptors('2v2');
  const vec2v2 = extractTDFeatures(projectPlayerView(s2, 'p1'));
  const scoreDiffIdx = desc2v2.findIndex((d) => d.name === 'score_diff_vs_max_opp');
  const leadsAge12Idx = desc2v2.findIndex((d) => d.name === 'leads_score_for_age12');
  const altWinIdx = desc2v2.findIndex((d) => d.name === 'has_alt_win_live');
  assert.ok(scoreDiffIdx >= 0 && leadsAge12Idx >= 0 && altWinIdx >= 0);
  assert.ok(vec2v2[scoreDiffIdx] > 0, `Expected 2v2 team score diff > 0, got ${vec2v2[scoreDiffIdx]}`);
  assert.equal(vec2v2[leadsAge12Idx], 1, 'Expected 2v2 team Age-12 score lead flag = 1');
  assert.equal(vec2v2[altWinIdx], 1, 'Expected B102 Bioengineering to trigger has_alt_win_live');

  // 2. TDTrajectoryReplayBuffer stores bounded trajectories (min capacity 16) and sample returns valid entries
  const trajBuf = new TDTrajectoryReplayBuffer(16);
  for (let i = 0; i < 20; i++) {
    const f = new Float32Array(getTDInputSize('2v2'));
    f[0] = i / 20;
    trajBuf.add([f], new Float32Array([1, 0]));
  }
  assert.equal(trajBuf.size, 16);
  assert.equal(trajBuf.sample(2, 123).length, 2);

  // 3. 2v2 linear clockwise round probe & 1v1v1 opp2 threat probe execute cleanly
  const m2 = createRandomFunnelModel('2v2', 'tanh', 12);
  const a2 = chooseTDActionWithModel(projectPlayerView(s2, 'p1'), m2, undefined, {
    drawSamples: 2,
    dogmaSamples: 1,
    enableOpponentReply: true,
    enableLookahead: true,
    action2BeamWidth: 2,
    enableOppTwoAction: true,
  });
  assert.ok(a2.type !== undefined);

  const g3 = createGame({
    variant: '1v1v1',
    playerNames: ['P1', 'P2', 'P3'],
    seed: 8181,
  });
  let s3 = g3;
  for (let i = 0; i < 3; i++) {
    s3 = applyAction(s3, {
      type: 'setup_meld',
      playerId: s3.players[i].id,
      cardInstanceId: s3.players[i].hand[0].instanceId,
    });
  }
  const m3 = createRandomFunnelModel('1v1v1', 'tanh', 34);
  const a3 = chooseTDActionWithModel(projectPlayerView(s3, 'p1'), m3, undefined, {
    drawSamples: 2,
    dogmaSamples: 1,
    enableOpponentReply: true,
    enableLookahead: true,
    action2BeamWidth: 2,
    enableOppTwoAction: true,
  });
  assert.ok(a3.type !== undefined);
});

test('TD-vs-TD gating: symmetric mirror seats and mixed-shape evaluateTDVsTDArena work cleanly across all variants', () => {
  // 1v1 & 2v2 swap seats across pairs
  const s1a = getSymmetricChallengerSeats('1v1', 0, 1000);
  const s1b = getSymmetricChallengerSeats('1v1', 1, 1000);
  assert.equal(s1a.seed, s1b.seed);
  assert.deepEqual([...s1a.challengerIds], ['p1']);
  assert.deepEqual([...s1b.challengerIds], ['p2']);

  const s2a = getSymmetricChallengerSeats('2v2', 0, 1000);
  const s2b = getSymmetricChallengerSeats('2v2', 1, 1000);
  assert.equal(s2a.seed, s2b.seed);
  assert.deepEqual([...s2a.challengerIds], ['p1', 'p3']);
  assert.deepEqual([...s2b.challengerIds], ['p2', 'p4']);

  // 1v1v1 6-game symmetric block: 3x 1-seat + 3x 2-seat -> 50.0% parity
  const sizes3: number[] = [];
  for (let i = 0; i < 6; i++) {
    const slot = getSymmetricChallengerSeats('1v1v1', i, 1000);
    assert.equal(slot.seed, 1000);
    sizes3.push(slot.challengerIds.size);
  }
  assert.deepEqual(sizes3, [1, 1, 1, 2, 2, 2]);

  // Mixed-shape 2v2 (256x80 vs 192x80 legacy shape), 1v1, and 1v1v1 TD-vs-TD head-to-head
  const m2New = createRandomFunnelModel('2v2', 'tanh', 101);
  const m2OldShapeBase = createRandomFunnelModel('2v2', 'tanh', 202);
  // Simulate a 192x80 opponent weights shape cleanly
  const m2OldShape = {
    ...m2OldShapeBase,
    hidden1Size: TD_HIDDEN_1,
    w1: m2OldShapeBase.w1.slice(0, m2OldShapeBase.inputSize * TD_HIDDEN_1),
    b1: m2OldShapeBase.b1.slice(0, TD_HIDDEN_1),
    w2: m2OldShapeBase.w2.slice(0, TD_HIDDEN_1 * TD_HIDDEN_2),
  };
  const stats2 = evaluateTDVsTDArena(m2New, m2OldShape, 2, 42000, 30);
  assert.equal(stats2.games, 2);
  assert.equal(stats2.challengerWins + stats2.opponentWins + stats2.draws, 2);

  const m1A = createRandomFunnelModel('1v1', 'tanh', 303);
  const m1B = createRandomFunnelModel('1v1', 'tanh', 404);
  const stats1 = evaluateTDVsTDArena(m1A, m1B, 2, 43000, 30);
  assert.equal(stats1.games, 2);

  const m3A = createRandomFunnelModel('1v1v1', 'tanh', 505);
  const m3B = createRandomFunnelModel('1v1v1', 'tanh', 606);
  const stats3 = evaluateTDVsTDArena(m3A, m3B, 2, 44000, 30);
  assert.equal(stats3.games, 2);
});

test('Planner bug fixes: unexpanded Action-1 moves never beat beam-expanded moves, and opponent counter respects remaining actions', () => {
  // 1. Unexpanded Action-1 candidate with stale 1-ply is_viewer_turn=1 score must NOT beat beam-expanded candidate
  const g1 = createGame({ variant: '1v1', playerNames: ['P1', 'P2'], seed: 3131 });
  let s1 = applyAction(g1, { type: 'setup_meld', playerId: 'p1', cardInstanceId: g1.players[0].hand[0].instanceId });
  s1 = applyAction(s1, { type: 'setup_meld', playerId: 'p2', cardInstanceId: s1.players[1].hand[0].instanceId });
  s1.players[0].board.red.cards = [];
  s1.players[0].board.yellow.cards = [];
  s1.players[0].board.green.cards = [];
  s1.players[0].board.blue.cards = [];
  s1.players[0].board.purple.cards = [];
  const greenCard = instantiateCard(findDef('B009'), 'g_wheel'); // green
  const yellowCard = instantiateCard(findDef('B004'), 'y_agri'); // yellow
  s1.players[0].hand = [greenCard, yellowCard];
  s1.currentPlayerIndex = 0;
  s1.actionsRemaining = 2;

  const desc1v1 = getTDFeatureDescriptors('1v1');
  const isViewerIdx = desc1v1.findIndex((d) => d.name === 'is_viewer_turn');
  const selfGreenTopIdx = desc1v1.findIndex((d) => d.name === 'slot0_self_green_has_top');
  const selfYellowTopIdx = desc1v1.findIndex((d) => d.name === 'slot0_self_yellow_has_top');
  assert.ok(isViewerIdx >= 0 && selfGreenTopIdx >= 0 && selfYellowTopIdx >= 0);

  const beamModel = createRandomFunnelModel('1v1', 'tanh', 1);
  beamModel.w1.fill(0);
  beamModel.b1.fill(0);
  beamModel.w2.fill(0);
  beamModel.b2.fill(0);
  beamModel.w3.fill(0);
  beamModel.b3.fill(0);
  // Strongly reward it still being viewer's turn (Action 1) and slightly prefer green over yellow
  beamModel.w1[0 * beamModel.inputSize + isViewerIdx] = 2.0;
  beamModel.w1[0 * beamModel.inputSize + selfGreenTopIdx] = 0.6;
  beamModel.w1[0 * beamModel.inputSize + selfYellowTopIdx] = 0.4;
  beamModel.w2[0] = 2.0;
  beamModel.w3[0] = 3.0;

  const pickBeam = chooseTDActionWithModel(projectPlayerView(s1, 'p1'), beamModel, undefined, {
    drawSamples: 2,
    dogmaSamples: 1,
    enableOpponentReply: true,
    enableLookahead: true,
    action2BeamWidth: 1, // only green meld enters Action-2 beam
    oppReplySamples: 1,
    enableOppTwoAction: false,
  });
  assert.equal(pickBeam.type, 'meld');
  assert.equal(
    pickBeam.type === 'meld' ? pickBeam.cardInstanceId : '',
    greenCard.instanceId,
    'Unexpanded yellow meld (stale Action-1 score) must not beat beam-expanded green meld'
  );

  // 2. Opponent counter-play respects remaining actions (1 vs 2) and never invents an illegal 2nd action
  const g2 = createGame({ variant: '1v1', playerNames: ['P1', 'P2'], seed: 4141 });
  let s2 = applyAction(g2, { type: 'setup_meld', playerId: 'p1', cardInstanceId: g2.players[0].hand[0].instanceId });
  s2 = applyAction(s2, { type: 'setup_meld', playerId: 'p2', cardInstanceId: s2.players[1].hand[0].instanceId });
  s2.currentPlayerIndex = 1; // p2's turn
  s2.players[1].achievements = [
    { id: 'a1', kind: 'standard', age: 1 },
    { id: 'a2', kind: 'standard', age: 2 },
    { id: 'a3', kind: 'standard', age: 3 },
    { id: 'a4', kind: 'standard', age: 4 },
    { id: 'a5', kind: 'standard', age: 5 },
  ];
  s2.standardAchievements = [instantiateCard(findDef('B001'), 'std_age1')];
  // p2 has 3 pts (needs 5 for Age 1), Agriculture on yellow (top age 1), and [1] in hand:
  // Action 1: Agriculture returns [1] and draws & scores [2] -> 5 pts.
  // Action 2: Achieve Age 1 -> wins with 6 achievements!
  // With actionsRemaining=1 (e.g. after mid-turn prompt on p2's Action 1), p2 CANNOT win in 1 action.
  // With actionsRemaining=2, p2 DOES have the 2-action winning combo.
  s2.players[1].board.red.cards = [];
  s2.players[1].board.green.cards = [];
  s2.players[1].board.blue.cards = [];
  s2.players[1].board.purple.cards = [];
  s2.players[1].board.yellow.cards = [instantiateCard(findDef('B004'), 'p2_agri')];
  s2.players[1].scorePile = [instantiateCard(findDef('B026'), 'p2_s3')]; // 3 pts
  s2.players[1].hand = [instantiateCard(findDef('B001'), 'p2_h1')];
  s2.decks[2].unshift(instantiateCard(findDef('B017'), 'p2_draw2'));
  s2.players[0].board.yellow.cards = [];

  const selfAchIdx = desc1v1.findIndex((d) => d.name === 'slot0_self_achievements');
  const selfScoreIdx = desc1v1.findIndex((d) => d.name === 'slot0_self_score');
  const oppAchIdx = desc1v1.findIndex((d) => d.name === 'slot1_opp_achievements');
  const oppScoreIdx = desc1v1.findIndex((d) => d.name === 'slot1_opp_score');
  assert.ok(selfAchIdx >= 0 && selfScoreIdx >= 0 && oppAchIdx >= 0 && oppScoreIdx >= 0);
  const oppGuardModel = createRandomFunnelModel('1v1', 'tanh', 2);
  oppGuardModel.w1.fill(0);
  oppGuardModel.b1.fill(0);
  oppGuardModel.w2.fill(0);
  oppGuardModel.b2.fill(0);
  oppGuardModel.w3.fill(0);
  oppGuardModel.b3.fill(0);
  oppGuardModel.w1[0 * oppGuardModel.inputSize + selfAchIdx] = 1.0;
  oppGuardModel.w1[0 * oppGuardModel.inputSize + selfScoreIdx] = 0.5;
  oppGuardModel.w1[0 * oppGuardModel.inputSize + oppAchIdx] = -1.0;
  oppGuardModel.w1[0 * oppGuardModel.inputSize + oppScoreIdx] = -0.3;
  oppGuardModel.w2[0] = 1.0;
  oppGuardModel.w3[0] = 2.0;

  const guardBuf = new Float32Array(getTDInputSize('1v1'));
  const guardWs = createForwardWorkspace(2, getTDInputSize('1v1'));

  s2.actionsRemaining = 1;
  const oneActionOppWin = evaluateOpponentCounterTD(s2, 'p1', oppGuardModel, guardBuf, guardWs, true);
  assert.ok(
    oneActionOppWin !== null && oneActionOppWin > 0.1,
    `With 1 remaining action, p2 must not be granted an illegal 2nd action to win (got ${oneActionOppWin})`
  );

  s2.actionsRemaining = 2;
  const twoActionOppWin = evaluateOpponentCounterTD(s2, 'p1', oppGuardModel, guardBuf, guardWs, true);
  assert.equal(
    twoActionOppWin,
    0.0,
    'With 2 remaining actions, p2 must find the 2-action Agriculture -> Achieve win'
  );

  // 3. Bug Fix #3: multi-world oppReplySamples (2+) with enableOppTwoAction runs cleanly across meld, draw, and Action-2 beam
  const fullPick = chooseTDActionWithModel(projectPlayerView(s1, 'p1'), oppGuardModel, undefined, {
    drawSamples: 4,
    dogmaSamples: 2,
    enableOpponentReply: true,
    enableLookahead: true,
    action2BeamWidth: 2,
    oppReplySamples: 2,
    enableOppTwoAction: true,
  });
  assert.ok(fullPick.type === 'meld' || fullPick.type === 'draw' || fullPick.type === 'dogma' || fullPick.type === 'achieve');
});

test('1v1v1 opponent counter uses Max^n (maximizing acting opponent) rather than paranoid min-aiId', () => {
  const g3 = createGame({ variant: '1v1v1', playerNames: ['P1', 'P2', 'P3'], seed: 5151 });
  let s3 = applyAction(g3, { type: 'setup_meld', playerId: 'p1', cardInstanceId: g3.players[0].hand[0].instanceId });
  s3 = applyAction(s3, { type: 'setup_meld', playerId: 'p2', cardInstanceId: s3.players[1].hand[0].instanceId });
  s3 = applyAction(s3, { type: 'setup_meld', playerId: 'p3', cardInstanceId: s3.players[2].hand[0].instanceId });

  s3.currentPlayerIndex = 1; // p2 acts next against aiId = p1
  s3.actionsRemaining = 1;
  for (const col of ['red', 'yellow', 'green', 'blue', 'purple'] as const) {
    s3.players[1].board[col].cards = [];
  }
  s3.players[1].scorePile = [];
  s3.players[1].achievements = [];

  const greenDef = findDef('B009'); // The Wheel (green age 1, safe draw dogma)
  const yellowDef = findDef('B013'); // Fermenting (yellow age 2, ranked before green so suicide is tested first)
  const blueDef = findDef('B001'); // Pottery (blue age 1, keeps hand.length === 3)
  assert.ok(greenDef && yellowDef && blueDef);

  s3.players[1].hand = [
    instantiateCard(greenDef, 'maxn_g1'),
    instantiateCard(yellowDef, 'maxn_y2'),
    instantiateCard(blueDef, 'maxn_b1'),
  ];

  const desc3 = getTDFeatureDescriptors('1v1v1');
  const oppGreenTop = desc3.findIndex((d) => d.name === 'slot1_opp1_green_has_top');
  const oppYellowTop = desc3.findIndex((d) => d.name === 'slot1_opp1_yellow_has_top');
  assert.ok(oppGreenTop >= 0 && oppYellowTop >= 0);

  const maxNModel = createRandomFunnelModel('1v1v1', 'tanh', 1);
  maxNModel.w1.fill(0);
  maxNModel.b1.fill(0);
  maxNModel.w2.fill(0);
  maxNModel.b2.fill(0);
  maxNModel.w3.fill(0);
  maxNModel.b3.fill(0);

  const h1 = maxNModel.hidden1Size;
  const h2 = maxNModel.hidden2Size;
  // Unit 0 detects p2 melding green (slot1_opp1_green_has_top) -> good for p2 (~0.69), p1 (~0.25), p3 (~0.05)
  maxNModel.w1[0 * maxNModel.inputSize + oppGreenTop] = 3.0;
  maxNModel.w2[0 * h1 + 0] = 3.0;
  maxNModel.w3[0 * h2 + 0] = 0.0;
  maxNModel.w3[1 * h2 + 0] = 1.0;
  maxNModel.w3[2 * h2 + 0] = -1.6;

  // Unit 1 detects p2 melding yellow (slot1_opp1_yellow_has_top) -> suicidal for BOTH p1 & p2 (~0.0003), hands win to p3 (~0.999)
  maxNModel.w1[1 * maxNModel.inputSize + oppYellowTop] = 3.0;
  maxNModel.w2[1 * h1 + 1] = 3.0;
  maxNModel.w3[0 * h2 + 1] = -8.0;
  maxNModel.w3[1 * h2 + 1] = -8.0;
  maxNModel.w3[2 * h2 + 1] = 0.0;

  const buf3 = new Float32Array(getTDInputSize('1v1v1'));
  const ws3 = createForwardWorkspace(3, getTDInputSize('1v1v1'));

  // Under Max^n, p2 must choose green (max P(p2) ~ 0.69) and avoid yellow (P(p2) ~ 0.0003, P(p1) ~ 0.0003).
  const oneActAiWin = evaluateOpponentCounterTD(s3, 'p1', maxNModel, buf3, ws3, true, 1, 3, 1);
  assert.ok(
    oneActAiWin !== null && oneActAiWin > 0.2,
    `1v1v1 Max^n must pick p2's green move (pAi ~ 0.25) rather than yellow suicide (pAi < 0.001); got ${oneActAiWin}`
  );

  // Verify 2-action counter (beamWidth = 1) keeps green rather than yellow in Step-1 beam
  s3.actionsRemaining = 2;
  const twoActAiWin = evaluateOpponentCounterTD(s3, 'p1', maxNModel, buf3, ws3, true, 1, 3, 1);
  assert.ok(
    twoActAiWin !== null && twoActAiWin > 0.2,
    `2-action 1v1v1 Max^n must keep green in beam (pAi ~ 0.25) rather than yellow suicide; got ${twoActAiWin}`
  );
});

test('turn-boundary TD(lambda) discounting distinguishes intra-turn vs turn-boundary transitions', () => {
  const model = createRandomFunnelModel('1v1', 'tanh', 77);
  model.w1.fill(0);
  model.b1.fill(0);
  model.w2.fill(0);
  model.b2.fill(0);
  model.w3.fill(0);
  model.b3.fill(0);
  const ws = createTrainWorkspace(model);
  const x = new Float32Array(model.inputSize);
  const targets = computeTDLambdaTargets(
    model,
    [x, x, x],
    new Float32Array([1, 0]),
    1.0,
    ws,
    0.985,
    [4, 4, 6],
    0.998
  );
  assert.equal(targets.length, 3);
  const expectedAfterTurn = 0.985 * 1.0 + 0.015 * 0.5;
  const expectedIntraTurn = 0.998 * expectedAfterTurn + 0.002 * 0.5;
  assert.ok(Math.abs(targets[1][0] - expectedAfterTurn) < 1e-6);
  assert.ok(Math.abs(targets[0][0] - expectedIntraTurn) < 1e-6);
});

test('A2 achieveTemperature separates achieve class from strategic temperature and retains achieve in Action-1 beam', () => {
  const g = createGame({ variant: '1v1', playerNames: ['P1', 'P2'], seed: 8081 });
  let s = applyAction(g, { type: 'setup_meld', playerId: 'p1', cardInstanceId: g.players[0].hand[0].instanceId });
  s = applyAction(s, { type: 'setup_meld', playerId: 'p2', cardInstanceId: s.players[1].hand[0].instanceId });
  s.currentPlayerIndex = 0;
  s.actionsRemaining = 1;
  s.standardAchievements = s.standardAchievements.filter((a) => a.age === 3);

  const age3Blue = BASE_CARD_DATABASE.find((c) => c.age === 3 && c.color === 'blue');
  const age1Blue = BASE_CARD_DATABASE.find((c) => c.age === 1 && c.color === 'blue');
  const age10Card = BASE_CARD_DATABASE.find((c) => c.age === 10);
  const age5Card = BASE_CARD_DATABASE.find((c) => c.age === 5);
  assert.ok(age3Blue && age1Blue && age10Card && age5Card);

  s.players[0].board.red.cards = [];
  s.players[0].board.yellow.cards = [];
  s.players[0].board.green.cards = [];
  s.players[0].board.blue.cards = [instantiateCard(age3Blue, 'p1_b3')];
  s.players[0].board.purple.cards = [];
  s.players[0].scorePile = [
    instantiateCard(age10Card, 'sc_10'), // score >= 15 for Age 3
    instantiateCard(age5Card, 'sc_5'),
  ];
  s.players[0].hand = [instantiateCard(age1Blue, 'p1_hand_b1')];

  const desc = getTDFeatureDescriptors('1v1');
  const selfAchIdx = desc.findIndex((d) => d.name === 'slot0_self_achievements');
  const p1BlueStackIdx = desc.findIndex((d) => d.name === 'slot0_self_blue_stack_size');
  assert.ok(selfAchIdx >= 0 && p1BlueStackIdx >= 0);

  const model = createRandomFunnelModel('1v1', 'tanh', 99);
  model.w1.fill(0);
  model.b1.fill(0);
  model.w2.fill(0);
  model.b2.fill(0);
  model.w3.fill(0);
  model.b3.fill(0);
  const h1 = model.hidden1Size;
  const h2 = model.hidden2Size;

  // Unit 0 rewards blue stack size strongly enough to lead 1-ply
  model.w1[0 * model.inputSize + p1BlueStackIdx] = 3.0;
  model.w2[0 * h1 + 0] = 2.0;
  model.w3[0 * h2 + 0] = 1.5;

  // Unit 1 rewards claiming achievement slightly less on 1-ply, making Achieve rank #2 on Action 1
  model.w1[1 * model.inputSize + selfAchIdx] = 2.5;
  model.w2[1 * h1 + 1] = 1.5;
  model.w3[0 * h2 + 1] = 1.0;

  // At actionsRemaining=1 with high strategic temperature=2.5 but achieveTemperature=0, always picks achieve
  for (let i = 0; i < 12; i++) {
    let seedRng = i + 1;
    const picked = chooseTDActionWithModel(projectPlayerView(s, 'p1'), model, undefined, {
      enableLookahead: false,
      temperature: 2.5,
      achieveTemperature: 0,
      epsilon: 0.5,
      rng: () => {
        seedRng = (Math.imul(seedRng, 1664525) + 1013904223) >>> 0;
        return seedRng / 4294967296;
      },
    });
    assert.equal(picked.type, 'achieve', `Expected greedy A2 achieve choice on trial ${i}`);
  }

  // At actionsRemaining=2 with action2BeamWidth=1: Meld Age 1 blue leads 1-ply (covering Age 3 blue),
  // which would block Achieve Age 3 on Action 2; beam retention must keep Achieve Age 3 and pick it.
  s.actionsRemaining = 2;
  const act2 = chooseTDActionWithModel(projectPlayerView(s, 'p1'), model, undefined, {
    enableLookahead: true,
    enableOpponentReply: false,
    action2BeamWidth: 1,
    temperature: 0,
    achieveTemperature: 0,
  });
  assert.equal(act2.type, 'achieve');
});

test('evaluateFairPlayAssist obeys zero-hidden-info, returns up to 3 topMoves, and omniscient evaluateTrueAllPlayers uses exact cards and normalizes 1v1v1', () => {
  const g1 = createGame({
    variant: '1v1',
    playerNames: ['Human', 'Bot'],
    playerIsAI: [false, true],
    playerAIBackends: ['td_expert', 'td_expert'],
    aiAssistanceMode: 'full',
    seed: 4242,
  });
  let s1 = applyAction(g1, {
    type: 'setup_meld',
    playerId: 'p1',
    cardInstanceId: g1.players[0].hand[0].instanceId,
  });
  s1 = applyAction(s1, {
    type: 'setup_meld',
    playerId: 'p2',
    cardInstanceId: s1.players[1].hand[0].instanceId,
  });

  const model1v1 = getActiveTDModel('1v1');
  const activeFirstId = s1.players[s1.currentPlayerIndex].id;
  const inactiveFirstId = s1.players.find((p) => p.id !== activeFirstId)!.id;
  const viewA = projectPlayerView(s1, activeFirstId, { revealHidden: false });

  // Mutate hidden opponent hand & deck cards with identical ages; fair-play eval must stay bit-for-bit identical
  const s1HiddenMutated = {
    ...s1,
    decks: {
      ...s1.decks,
      [1]: s1.decks[1].slice().reverse(),
      [2]: s1.decks[2].slice().reverse(),
    },
  };
  const viewB = projectPlayerView(s1HiddenMutated, activeFirstId, { revealHidden: false });
  const assistA = evaluateFairPlayAssist(viewA, model1v1);
  const assistB = evaluateFairPlayAssist(viewB, model1v1);

  assert.equal(assistA.playerWinProb, assistB.playerWinProb);
  assert.equal(assistA.baselineWinProb, assistB.baselineWinProb);
  assert.deepEqual(assistA.topMoves, assistB.topMoves);
  assert.ok(assistA.topMoves.length >= 1 && assistA.topMoves.length <= 3);
  assert.ok(assistA.topMoves[0].action && typeof assistA.topMoves[0].action.type === 'string');
  assert.ok(assistA.playerWinProb >= 0 && assistA.playerWinProb <= 1);

  const inactiveAssist = evaluateFairPlayAssist(
    projectPlayerView(s1, inactiveFirstId, { revealHidden: false }),
    model1v1
  );
  assert.equal(inactiveAssist.topMoves.length, 0);
  assert.ok(inactiveAssist.playerWinProb >= 0 && inactiveAssist.playerWinProb <= 1);

  // Play several turns and verify deterministic replayMatchTurnStates & perspective eval
  let sim = s1;
  for (let step = 0; step < 8 && sim.phase !== 'gameover'; step++) {
    const actorId = sim.pendingPrompts[0]?.playerId ?? sim.players[sim.currentPlayerIndex].id;
    const act = chooseTDActionWithModel(projectPlayerView(sim, actorId), model1v1, undefined, {
      enableLookahead: false,
    });
    sim = applyAction(sim, act);
    if (sim.phase === 'playing' && sim.actionsRemaining === 0 && sim.manualEndTurn) {
      sim = applyAction(sim, { type: 'end_turn', playerId: sim.players[sim.currentPlayerIndex].id });
    }
  }
  sim = setManualEndTurn(sim, false, false);
  assert.ok(sim.matchHistory && sim.matchHistory.steps.length >= 8);
  const replayed = replayMatchTurnStates(sim.matchHistory);
  assert.ok(replayed.length >= 2);
  const lastSnap = replayed[replayed.length - 1];
  const trueRes = evaluateTrueAllPlayers(lastSnap.state, model1v1);
  assert.ok(trueRes.truePrimaryProb >= 0 && trueRes.truePrimaryProb <= 1);
  assert.ok(
    Math.abs(trueRes.trueProbsByPlayer['p1'] + trueRes.trueProbsByPlayer['p2'] - 1) < 1e-6
  );

  // 1v1v1 normalization
  const g3 = createGame({
    variant: '1v1v1',
    playerNames: ['A', 'B', 'C'],
    playerIsAI: [true, true, true],
    seed: 5151,
  });
  let s3 = applyAction(g3, { type: 'setup_meld', playerId: 'p1', cardInstanceId: g3.players[0].hand[0].instanceId });
  s3 = applyAction(s3, { type: 'setup_meld', playerId: 'p2', cardInstanceId: s3.players[1].hand[0].instanceId });
  s3 = applyAction(s3, { type: 'setup_meld', playerId: 'p3', cardInstanceId: s3.players[2].hand[0].instanceId });
  const model3 = getActiveTDModel('1v1v1');
  const t3 = evaluateTrueAllPlayers(s3, model3);
  const sumTrue3 = t3.trueProbsByPlayer['p1'] + t3.trueProbsByPlayer['p2'] + t3.trueProbsByPlayer['p3'];
  assert.ok(Math.abs(sumTrue3 - 1) < 1e-6, `Expected 1v1v1 true probs sum=1, got ${sumTrue3}`);

  const p3 = evaluatePerspectiveAllPlayers(s3, model3);
  const sumPersp3 = p3['p1'] + p3['p2'] + p3['p3'];
  assert.ok(Math.abs(sumPersp3 - 1) < 1e-6, `Expected 1v1v1 perspective probs sum=1, got ${sumPersp3}`);
});

test('Phase 2 TD regressions: terminal blend guard, NaN softmax/Adam safety, 2v2 eliminated ach, and end_turn', () => {
  // 1. Non-terminal MLP >= 0.999 must not override opponent forced counter <= 0.001
  assert.ok(blendWithOpponentReply(0.9995, 0.0, 0.35, false) < 0.05);
  assert.equal(blendWithOpponentReply(1.0, 0.0, 0.35, true), 1.0);

  // 2. forwardTDFunnel softmax falls back to uniform (1/outputSize), never zeros, when logits NaN/overflow
  const mNan = createRandomFunnelModel('1v1', 'tanh', 123);
  const wsNan = createForwardWorkspace(mNan.outputSize, mNan.inputSize);
  const fNan = new Float32Array(mNan.inputSize);
  mNan.b3[0] = Number.POSITIVE_INFINITY;
  const probs = forwardTDFunnel(mNan, fNan, wsNan);
  assert.ok(Math.abs(probs[0] - 0.5) < 1e-6 && Math.abs(probs[1] - 0.5) < 1e-6);

  // 3. updateTDFunnelTowardTarget skips Adam step and returns NaN on non-finite grads/inputs
  const tws = createTrainWorkspace(mNan);
  const w1Before = mNan.w1[0];
  mNan.b3[0] = 0;
  fNan[0] = Number.NaN;
  const lossNaN = updateTDFunnelTowardTarget(
    mNan,
    fNan,
    new Float32Array([1, 0]),
    0.001,
    tws
  );
  assert.ok(Number.isNaN(lossNaN));
  assert.equal(mNan.w1[0], w1Before);

  // 4. 2v2 eliminated teammate achievements remain counted in team achievement features
  const g2v2 = createGame({
    variant: '2v2',
    playerNames: ['A1', 'B1', 'A2', 'B2'],
    seed: 9191,
  });
  let s2v2 = applyAction(g2v2, { type: 'setup_meld', playerId: 'p1', cardInstanceId: g2v2.players[0].hand[0].instanceId });
  s2v2 = applyAction(s2v2, { type: 'setup_meld', playerId: 'p2', cardInstanceId: s2v2.players[1].hand[0].instanceId });
  s2v2 = applyAction(s2v2, { type: 'setup_meld', playerId: 'p3', cardInstanceId: s2v2.players[2].hand[0].instanceId });
  s2v2 = applyAction(s2v2, { type: 'setup_meld', playerId: 'p4', cardInstanceId: s2v2.players[3].hand[0].instanceId });
  s2v2.players[2].achievements = [
    { id: 't1', kind: 'standard', age: 1 },
    { id: 't2', kind: 'standard', age: 2 },
    { id: 't3', kind: 'standard', age: 3 },
  ];
  s2v2.players[2].eliminated = true;
  const desc2v2 = getTDFeatureDescriptors('2v2');
  const teamAchIdx = desc2v2.findIndex((d) => d.name === 'team_ach_div4');
  assert.ok(teamAchIdx >= 0);
  const feat2v2 = extractTDFeaturesFromState(s2v2, 'p1');
  assert.ok(feat2v2[teamAchIdx] > 0.5, 'Eliminated teammate achievements must count toward 2v2 team_ach_div4');

  // 5. manualEndTurn with 0 actionsRemaining returns end_turn instead of illegal draw
  const gMan = createGame({ variant: '1v1', playerNames: ['A', 'B'], seed: 9292 });
  let sMan = applyAction(gMan, { type: 'setup_meld', playerId: 'p1', cardInstanceId: gMan.players[0].hand[0].instanceId });
  sMan = applyAction(sMan, { type: 'setup_meld', playerId: 'p2', cardInstanceId: sMan.players[1].hand[0].instanceId });
  sMan = setManualEndTurn(sMan, true, true);
  const actId = sMan.players[sMan.currentPlayerIndex].id;
  sMan = applyAction(sMan, { type: 'draw', playerId: actId });
  assert.equal(sMan.actionsRemaining, 0);
  const endAct = chooseTDActionWithModel(projectPlayerView(sMan, actId), getActiveTDModel('1v1'), undefined, {
    drawSamples: 2,
    dogmaSamples: 1,
  });
  assert.equal(endAct.type, 'end_turn');
});
