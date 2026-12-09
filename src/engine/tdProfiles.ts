import { chooseAIAction } from './ai';
import type { TDFunnelModel } from './tdNetwork';
import { chooseTDActionWithModel, type TDPlannerOptions } from './tdPlanner';
import type { AIBackend, AIDecisionTrace, PlayerView, TurnAction } from './types';

export type CanonicalAIBackend =
  | 'heuristic'
  | 'td_very_easy'
  | 'td_easy'
  | 'td_medium'
  | 'td_hard'
  | 'td_expert';

export interface AIDifficultyProfile {
  id: CanonicalAIBackend;
  label: string;
  shortLabel: string;
  isTD: boolean;
  canLookAhead: boolean;
  description: string;
  plannerOptions?: TDPlannerOptions;
}

export const AI_DIFFICULTY_PROFILES: ReadonlyArray<AIDifficultyProfile> = [
  {
    id: 'heuristic',
    label: 'Heuristic',
    shortLabel: 'Heuristic',
    isTD: false,
    canLookAhead: true,
    description:
      'Rule-based tactical evaluation with 1-action opponent lookahead and no neural network weights (~1,011 Elo). Sits between Easy TD and Medium TD in strength.',
  },
  {
    id: 'td_very_easy',
    label: 'Very Easy TD AI',
    shortLabel: 'Very Easy TD',
    isTD: true,
    canLookAhead: false,
    description:
      'Neural network AI with 1-ply evaluation, high softmax variance, and 4% random exploration (~758 Elo); no Action-2 beam or opponent reply lookahead.',
    plannerOptions: {
      drawSamples: 1,
      dogmaSamples: 1,
      enableOpponentReply: false,
      enableLookahead: false,
      temperature: 1.85,
      promptTemperature: 0.6,
      epsilon: 0.04,
      preserveImmediateWin: false,
      action2BeamWidth: 0,
      oppReplySamples: 1,
      enableOppTwoAction: false,
    },
  },
  {
    id: 'td_easy',
    label: 'Easy TD AI',
    shortLabel: 'Easy TD',
    isTD: true,
    canLookAhead: false,
    description:
      'Neural network AI with 1-ply evaluation, moderate softmax variance, and greedy immediate wins (~923 Elo); no Action-2 beam or opponent reply lookahead.',
    plannerOptions: {
      drawSamples: 2,
      dogmaSamples: 1,
      enableOpponentReply: false,
      enableLookahead: false,
      temperature: 1.05,
      promptTemperature: 0.25,
      epsilon: 0,
      preserveImmediateWin: true,
      action2BeamWidth: 0,
      oppReplySamples: 1,
      enableOppTwoAction: false,
    },
  },
  {
    id: 'td_medium',
    label: 'Medium TD AI',
    shortLabel: 'Med TD',
    isTD: true,
    canLookAhead: true,
    description:
      'Neural network AI combining Easy and Hard tiers (~1,327 Elo): 3 draw samples, 2 dogma worlds, balanced softmax variance, 1-action opponent reply, and fast Action-2 combo lookahead.',
    plannerOptions: {
      drawSamples: 3,
      dogmaSamples: 2,
      enableOpponentReply: true,
      enableLookahead: true,
      temperature: 0.22,
      promptTemperature: 0.05,
      epsilon: 0,
      preserveImmediateWin: true,
      action2BeamWidth: 0,
      oppReplySamples: 1,
      enableOppTwoAction: false,
    },
  },
  {
    id: 'td_hard',
    label: 'Hard TD AI',
    shortLabel: 'Hard TD',
    isTD: true,
    canLookAhead: true,
    description:
      'Neural network AI with mild turn-level variance, greedy prompts, 2-candidate Action-2 beam search (up to 3 action-plies), and 1-action opponent reply (~1,512 Elo).',
    plannerOptions: {
      drawSamples: 4,
      dogmaSamples: 2,
      enableOpponentReply: true,
      enableLookahead: true,
      temperature: 0.08,
      promptTemperature: 0,
      epsilon: 0,
      preserveImmediateWin: true,
      action2BeamWidth: 2,
      oppReplySamples: 1,
      enableOppTwoAction: false,
    },
  },
  {
    id: 'td_expert',
    label: 'Expert TD AI',
    shortLabel: 'Expert TD',
    isTD: true,
    canLookAhead: true,
    description:
      'Maximum-strength greedy TD AI with 5-candidate Action-2 beam search (up to 4 action-plies), 3-draw Action-2 branching, 4-world 2-action opponent counter-play, and Max^n multiplayer threat checks (~1,633 Elo).',
    plannerOptions: {
      drawSamples: 10,
      dogmaSamples: 5,
      enableOpponentReply: true,
      enableLookahead: true,
      temperature: 0,
      promptTemperature: 0,
      epsilon: 0,
      preserveImmediateWin: true,
      action2BeamWidth: 5,
      action2MeldLimit: 5,
      action2DrawSamples: 3,
      action2DrawExpandCount: 3,
      oppReplySamples: 4,
      enableOppTwoAction: true,
      oppStep2BeamWidth: 2,
      oppMaxMeldsStep1: 2,
      oppMaxMeldsStep2: 1,
    },
  },
];

const PROFILE_BY_ID = new Map<CanonicalAIBackend, AIDifficultyProfile>(
  AI_DIFFICULTY_PROFILES.map((p) => [p.id, p])
);

export function normalizeAIBackend(backend?: AIBackend): CanonicalAIBackend {
  if (backend === 'td' || backend === 'td_full') return 'td_expert';
  if (
    backend === 'heuristic' ||
    backend === 'td_very_easy' ||
    backend === 'td_easy' ||
    backend === 'td_medium' ||
    backend === 'td_hard' ||
    backend === 'td_expert'
  ) {
    return backend;
  }
  return 'heuristic';
}

export function getAIDifficultyProfile(backend?: AIBackend): AIDifficultyProfile {
  return PROFILE_BY_ID.get(normalizeAIBackend(backend))!;
}

export function isTDBackend(backend?: AIBackend): boolean {
  return getAIDifficultyProfile(backend).isTD;
}

export function chooseActionWithOptionalModel(
  view: PlayerView,
  backend: AIBackend | undefined,
  model: TDFunnelModel | undefined,
  traceOut?: AIDecisionTrace,
  extraOptions?: Pick<TDPlannerOptions, 'rng' | 'featureBuf' | 'workspace'>
): TurnAction {
  const profile = getAIDifficultyProfile(backend);
  if (!profile.isTD || !model) {
    return chooseAIAction(view, traceOut);
  }
  return chooseTDActionWithModel(view, model, traceOut, {
    ...profile.plannerOptions,
    ...extraOptions,
  });
}
