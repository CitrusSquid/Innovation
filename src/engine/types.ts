export type Age = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;

export type CardColor = 'red' | 'yellow' | 'green' | 'blue' | 'purple';

export type FunctionalIcon =
  | 'tower'
  | 'crown'
  | 'leaf'
  | 'lightbulb'
  | 'factory'
  | 'clock'
  | 'persona';

export type IconSlot = FunctionalIcon | 'hexagon';

export type SlotPosition = 'tl' | 'bl' | 'bc' | 'br';

export type SplayDirection = 'none' | 'left' | 'right' | 'up' | 'aslant';

export type SpecialAchievementId =
  | 'monument'
  | 'empire'
  | 'world'
  | 'wonder'
  | 'universe';

export type SpecialAchievementStatus =
  | { status: 'available' }
  | { status: 'junked' }
  | { status: 'claimed'; playerId: string; playerName: string };

export type SpecialAchievementStatusMap = Record<
  SpecialAchievementId,
  SpecialAchievementStatus
>;

export type GameVariant = '1v1' | '1v1v1' | '2v2';

export type ControlMode = 'vs_ai' | 'pass_and_play';

export type UndoMode = 'off' | 'fair' | 'full';

export type AIAssistanceMode = 'off' | 'on' | 'full';

export type AIBackend =
  | 'heuristic'
  | 'td'
  | 'td_very_easy'
  | 'td_easy'
  | 'td_medium'
  | 'td_hard'
  | 'td_full'
  | 'td_expert';

export type GamePhase = 'setup' | 'playing' | 'gameover';

export type WinReason =
  | 'achievements'
  | 'score_age12'
  | 'card_effect'
  | 'elimination';

export interface CardIcons {
  tl: IconSlot;
  bl: IconSlot;
  bc: IconSlot;
  br: IconSlot;
}

export interface CardAbility {
  index: number;
  icon: FunctionalIcon;
  isDemand: boolean;
  text: string;
}

export interface CardDefinition {
  id: string;
  rawId: string;
  age: Age;
  set: 'base';
  name: string;
  color: CardColor;
  icons: CardIcons;
  featuredIcon: FunctionalIcon;
  abilities: CardAbility[];
  isPlaceholder: boolean;
}

export interface CardInstance {
  instanceId: string;
  defId: string;
  age: Age;
  set: 'base';
  name: string;
  color: CardColor;
  icons: CardIcons;
  featuredIcon: FunctionalIcon;
  abilities: CardAbility[];
  isPlaceholder: boolean;
}

export interface CardBack {
  instanceId: string;
  age: Age;
  set: 'base';
  source?: 'standard' | 'chain';
}

export interface ColorStack {
  color: CardColor;
  /** Index 0 is bottom card; last element is top card */
  cards: CardInstance[];
  splay: SplayDirection;
}

export type PlayerBoard = Record<CardColor, ColorStack>;

export interface ClaimedAchievement {
  id: string;
  kind: 'standard' | 'special' | 'chain';
  age?: Age;
  specialId?: SpecialAchievementId;
  card?: CardInstance;
  viaCardName?: string;
}

export interface PlayerState {
  id: string;
  name: string;
  isAI: boolean;
  aiBackend?: AIBackend;
  teamId: string;
  eliminated: boolean;
  hand: CardInstance[];
  board: PlayerBoard;
  scorePile: CardInstance[];
  achievements: ClaimedAchievement[];
}

export interface SpecialAchievementDef {
  id: SpecialAchievementId;
  name: string;
  description: string;
  altCardName: string;
  altCardAge: Age;
}

export type ZoneRef =
  | { kind: 'hand'; playerId: string }
  | { kind: 'score'; playerId: string }
  | { kind: 'board_top'; playerId: string; color: CardColor }
  | { kind: 'board_bottom'; playerId: string; color: CardColor }
  | { kind: 'deck'; age: Age }
  | { kind: 'standard_achievements' }
  | { kind: 'junk' };

export type CardOrderMode = 'meld' | 'tuck' | 'return';

export type PendingPrompt =
  | {
      id: string;
      kind: 'setup_meld';
      playerId: string;
      title: string;
      options: CardInstance[];
    }
  | {
      id: string;
      kind: 'choose_cards';
      playerId: string;
      title: string;
      subtitle?: string;
      min: number;
      max: number;
      candidates: CardInstance[];
      sourceLabel: string;
      allowSkip?: boolean;
      skipLabel?: string;
      orderMode?: CardOrderMode | 'none';
    }
  | {
      id: string;
      kind: 'choose_color';
      playerId: string;
      title: string;
      subtitle?: string;
      options: CardColor[];
      allowSkip?: boolean;
      skipLabel?: string;
      splayDirection?: SplayDirection;
    }
  | {
      id: string;
      kind: 'choose_yes_no';
      playerId: string;
      title: string;
      subtitle?: string;
      confirmLabel: string;
      declineLabel: string;
    }
  | {
      id: string;
      kind: 'choose_value';
      playerId: string;
      title: string;
      subtitle?: string;
      options: Age[];
    }
  | {
      id: string;
      kind: 'choose_option';
      playerId: string;
      title: string;
      subtitle?: string;
      options: Array<{ id: string; label: string; description?: string }>;
    }
  | {
      id: string;
      kind: 'choose_order';
      playerId: string;
      title: string;
      subtitle?: string;
      cards: CardInstance[];
      orderMode?: CardOrderMode;
    };

export interface DogmaStep {
  abilityIndex: number;
  executingPlayerId: string;
  isDemand: boolean;
  /** Optional overrides when self-executing a target card */
  sourceCardDefId?: string;
  sourceCardName?: string;
  sourceAbility?: CardAbility;
  selfExecuteDepth?: number;
  selfExecuteEventId?: string;
}

export type PostReturnAction =
  | 'satellites_splay_purple'
  | 'escapism_draw_3'
  | 'vaccination_draw_6'
  | 'electricity_draw_8'
  | 'skyscrapers_after_return'
  | 'mass_media_next_player'
  | 'reclamation_after_return'
  | 'solar_sailing_after_return'
  | 'alchemy_notice'
  | 'physics_notice';

export interface DogmaSubState {
  phase: string;
  meldedCount?: number;
  tuckedColor?: CardColor;
  transferredCount?: number;
  chosenValue?: Age;
  chosenColor?: CardColor;
  chosenColors?: CardColor[];
  chosenIcon?: FunctionalIcon;
  drawnCardLabel?: string;
  remainingCount?: number;
  tempCards?: CardInstance[];
  targetAge?: Age;
  postReturnAction?: PostReturnAction;
  publicHideNames?: boolean;
  notifyAutoReturn?: boolean;
  postReturnCard?: CardInstance;
  postReturnCards?: CardInstance[];
  postReturnColor?: CardColor;
  postReturnNumber?: number;
  postReturnCount?: number;
  postReturnText?: string;
  postReturnTargetId?: string;
  postReturnLogs?: string[];
  postReturnFlag?: boolean;
}

export interface DogmaExecutionContext {
  activatingPlayerId: string;
  sourceCardDefId: string;
  sourceCardName: string;
  featuredIcon: FunctionalIcon;
  lockedAbilities: CardAbility[];
  /** Locked in at start of Dogma action */
  eligibleToShareIds: string[];
  vulnerableToDemandIds: string[];
  /** Non-activating teammate IDs (used in 2v2 so sharing with an ally grants no free draw) */
  teammateIds?: string[];
  /** Ordered execution queue locked in at Dogma start */
  steps: DogmaStep[];
  currentStepIndex: number;
  /** Tracks whether any sharing opponent caused something to happen to a card */
  anyOpponentSharedCardChange: boolean;
  /** Tracks whether any card was transferred during each ability's demand phase */
  demandTransferredByAbility?: Record<number, boolean>;
  /** Tracks whether any card was returned during each ability's demand phase (e.g. Vaccination) */
  demandReturnedByAbility?: Record<number, boolean>;
  /** Tracks cards returned per player during the current Dogma action (e.g. Democracy) */
  returnedByPlayer?: Record<string, number>;
  /** Mid-step interactive state for multi-prompt abilities */
  subState?: DogmaSubState | null;
  /** Tracks current self-execute nesting depth for the Chain Rule */
  selfExecuteDepth: number;
  /** Parent log entry ID for nesting Dogma sub-results under Action 1 / Action 2 */
  parentLogId?: string;
  /** Transient cursor into state.log used to capture per-self-execute step details */
  stepLogCursor?: number;
  /** Transient player ID while resolving an interactive prompt in resolveDogmaPromptAnswer */
  promptRespondentId?: string;
}

export interface ActionLogEntry {
  id: string;
  turn: number;
  actorId: string;
  actorName: string;
  actionTag?: string;
  message: string;
  fullMessage?: string;
  fullOnly?: boolean;
  viewerMessages?: Record<string, string>;
  parentLogId?: string;
  selfExecuteEventId?: string;
  tdEval?: { winProb: number; delta: number };
}

export interface VictoryResult {
  winnerPlayerIds: string[];
  winnerTeamId: string | null;
  reason: WinReason;
  summary: string;
  finalScores: Record<string, number>;
  finalAchievements: Record<string, number>;
}

export interface OpponentMoveHighlight {
  kind: 'draw' | 'meld' | 'dogma' | 'achieve';
  color?: CardColor;
}

export interface AIDecisionFactorScore {
  factor: string;
  delta: number;
}

export interface AIDecisionCandidateTrace {
  label: string;
  actionType: TurnAction['type'];
  score: number;
  selected: boolean;
  breakdown?: AIDecisionFactorScore[];
}

export interface MatchChronologyEvent {
  id: string;
  turn: number;
  kind: 'achievement' | 'age_milestone';
  playerId: string;
  playerName: string;
  label: string;
  age?: Age;
  scoresByPlayer: Record<string, number>;
  achievementsByPlayer: Record<string, number>;
}

export interface MatchTurnSnapshot {
  turn: number;
  activePlayerId: string;
  scoresByPlayer: Record<string, number>;
  achievementsByPlayer: Record<string, number>;
}

export type MatchReplayStep =
  | { kind: 'action'; action: TurnAction }
  | { kind: 'set_manual_end_turn'; manual: boolean; manualForAI?: boolean }
  | { kind: 'debug_take_card'; playerId: string; defId: string }
  | { kind: 'debug_end_game'; playerId: string; outcome: 'win' | 'lose' }
  | { kind: 'debug_take_over'; playerId: string }
  | { kind: 'debug_swap_player'; humanPlayerId: string; aiPlayerId: string }
  | {
      kind: 'debug_update_seats';
      seats: Array<{ id: string; name: string; isAI: boolean; aiBackend?: AIBackend }>;
    };

export interface MatchHistory {
  seed: number;
  variant: GameVariant;
  controlMode: ControlMode;
  playerNames: string[];
  playerIsAI: boolean[];
  playerAIBackends: AIBackend[];
  manualEndTurn: boolean;
  manualEndTurnForAI: boolean;
  steps: MatchReplayStep[];
}

export interface RepeatDrawStepEvent {
  id: string;
  seq?: number;
  turn: number;
  actionLabel?: string;
  actorId: string;
  actorName: string;
  sourceCardDefId: string;
  sourceCardName: string;
  stepNumber: number;
  card: CardInstance;
  repeats: boolean;
  badge: string;
  outcomeText: string;
}

export interface NoticeCardEntry {
  card: CardInstance;
  /** When set, only these player IDs may render the CardTile; otherwise the card is public */
  visibleToPlayerIds?: string[];
}

export interface DogmaFailureRecord {
  id: string;
  seq: number;
  kind?: 'failure' | 'info';
  actionLabel?: string;
  parentLogId: string;
  activatingPlayerId: string;
  stepActorId: string;
  stepActorName: string;
  cardDefId: string;
  cardName: string;
  isDemand: boolean;
  reason: string;
  viewerMessages?: Record<string, string>;
  cards?: NoticeCardEntry[];
  afterPrompt?: boolean;
  isFreeDraw?: boolean;
}

export interface SelfExecuteEvent {
  id: string;
  seq: number;
  turn: number;
  actionLabel?: string;
  actorId: string;
  actorName: string;
  isSharing: boolean;
  sourceCardDefId: string;
  sourceCardName: string;
  triggerSummary?: string;
  card: CardInstance;
  depth: number;
  chainTriggered: boolean;
  hasNonDemandAbilities: boolean;
  details: string[];
}

export interface AIDecisionTrace {
  id: string;
  turn: number;
  actorId: string;
  actorName: string;
  actionLabel: string;
  situationSummary: string;
  chosenLabel: string;
  candidates: AIDecisionCandidateTrace[];
  tdWinProb?: number;
  tdWinDelta?: number;
}

export interface GameConfig {
  variant: GameVariant;
  controlMode?: ControlMode;
  playerNames: string[];
  playerIsAI?: boolean[];
  playerAIBackends?: AIBackend[];
  seed?: number;
  undoMode?: UndoMode;
  aiAssistanceMode?: AIAssistanceMode;
  manualEndTurn?: boolean;
  manualEndTurnForAI?: boolean;
  fastSimulation?: boolean;
}

export interface GameState {
  version: number;
  seed: number;
  rngState: number;
  variant: GameVariant;
  controlMode: ControlMode;
  undoMode?: UndoMode;
  aiAssistanceMode?: AIAssistanceMode;
  fastSimulation?: boolean;
  phase: GamePhase;
  turnNumber: number;
  currentPlayerIndex: number;
  actionsRemaining: number;
  actionsTotalThisTurn?: 1 | 2;
  manualEndTurn?: boolean;
  manualEndTurnForAI?: boolean;
  /** Number of initial 1-action opening turns left (1 for 1v1/1v1v1, 2 for 2v2) */
  openingSingleActionTurnsRemaining: number;
  achievementTarget: number;
  players: PlayerState[];
  decks: Record<Age, CardInstance[]>;
  standardAchievements: CardInstance[];
  availableSpecialAchievements: SpecialAchievementId[];
  specialAchievementStatus?: SpecialAchievementStatusMap;
  junk: CardInstance[];
  /** Cards legally revealed to all players during the current action/turn */
  revealedCardIds: string[];
  /** Monotonic counters used for Fair Undo information-gain detection */
  drawSeq?: number;
  revealSeq?: number;
  opponentStepSeq?: number;
  /** Setup choices collected before simultaneous reveal */
  setupSelections: Record<string, string>;
  pendingPrompts: PendingPrompt[];
  activeDogma: DogmaExecutionContext | null;
  lastTurnActionsByPlayer?: Record<string, OpponentMoveHighlight[]>;
  junkedStandardAges?: Age[];
  highestAgeReachedByPlayer?: Record<string, number>;
  chronologyEvents?: MatchChronologyEvent[];
  turnSnapshots?: MatchTurnSnapshot[];
  matchHistory?: MatchHistory;
  repeatDrawEvents?: RepeatDrawStepEvent[];
  selfExecuteEvents?: SelfExecuteEvent[];
  dogmaFailureEvents?: DogmaFailureRecord[];
  achievementPopupSeqs?: Record<string, number>;
  achievementActionLabels?: Record<string, string>;
  popupSeqCounter?: number;
  lastLoggedScores?: Record<string, number>;
  log: ActionLogEntry[];
  victory: VictoryResult | null;
}

/**
 * Strictly sanitized observation passed to AI (and pass-and-play UI)
 * so hidden fronts (other hands, score piles, decks, standard achievements, junk)
 * are never accessible.
 */
export interface PublicPlayerView {
  id: string;
  name: string;
  isAI: boolean;
  aiBackend?: AIBackend;
  teamId: string;
  eliminated: boolean;
  handCount: number;
  handBacks: CardBack[];
  board: PlayerBoard;
  visibleIcons: Record<FunctionalIcon, number>;
  highestTopAge: number;
  scoreCount: number;
  scoreTotal: number;
  scoreBacks: CardBack[];
  achievementCount: number;
  achievementBacks: Array<{
    id: string;
    kind: 'standard' | 'special' | 'chain';
    age?: Age;
    specialId?: SpecialAchievementId;
    viaCardName?: string;
  }>;
  revealedHandCards?: CardInstance[];
  revealedScoreCards?: CardInstance[];
}

export interface PlayerView {
  viewerId: string;
  viewerMasked?: boolean;
  variant: GameVariant;
  controlMode: ControlMode;
  undoMode: UndoMode;
  aiAssistanceMode: AIAssistanceMode;
  phase: GamePhase;
  turnNumber: number;
  currentPlayerId: string;
  actionsRemaining: number;
  manualEndTurn: boolean;
  achievementTarget: number;
  viewer: {
    id: string;
    name: string;
    teamId: string;
    hand: CardInstance[];
    board: PlayerBoard;
    visibleIcons: Record<FunctionalIcon, number>;
    highestTopAge: number;
    scorePile: CardInstance[];
    scoreTotal: number;
    achievements: ClaimedAchievement[];
  };
  players: PublicPlayerView[];
  deckCounts: Record<Age, number>;
  standardAchievementBacks: CardBack[];
  availableSpecialAchievements: SpecialAchievementId[];
  specialAchievementStatus: SpecialAchievementStatusMap;
  junkCount: number;
  junkBacks: CardBack[];
  junkedStandardAges: Age[];
  pendingPromptForViewer: PendingPrompt | null;
  activeDogmaForViewer?: DogmaExecutionContext | null;
  waitingOnPlayerId: string | null;
  lastTurnActionsByPlayer: Record<string, OpponentMoveHighlight[]>;
  log: ActionLogEntry[];
  victory: VictoryResult | null;
}

export type TurnAction =
  | { type: 'setup_meld'; playerId: string; cardInstanceId: string }
  | { type: 'draw'; playerId: string }
  | { type: 'meld'; playerId: string; cardInstanceId: string }
  | { type: 'dogma'; playerId: string; color: CardColor }
  | { type: 'achieve'; playerId: string; age: Age }
  | { type: 'end_turn'; playerId: string }
  | {
      type: 'answer_prompt';
      playerId: string;
      promptId: string;
      selectedCardIds?: string[];
      selectedColor?: CardColor;
      confirmed?: boolean;
      selectedValue?: Age;
      selectedOptionId?: string;
      orderedCardIds?: string[];
    };
