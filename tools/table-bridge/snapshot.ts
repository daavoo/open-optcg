/**
 * The table as another client sees it: what the OPTCGSim plugin sends the
 * bridge at each decision it wants the model to take.
 *
 * Deliberately not OPTCGSim's own save-state format. The plugin reads the sim's
 * objects and fills this in, so the sim's internals stay on the C# side and
 * this file is the whole contract: a field here is a fact any table could
 * report. Every card the plugin may later be told to act on carries the sim's
 * own id, and a move names cards by that id alone.
 */
import type { PlayerId } from "@one-piece-sim/protocol";

export const SNAPSHOT_VERSION = 1;

/** A card the sim can point at: its own object id and the printed number. */
export interface SimCard {
  id: string;
  cardNumber: string;
}

export type SimKeyword =
  | "Blocker"
  | "Rush"
  | "Rush: Character"
  | "Double Attack"
  | "Banish"
  | "Unblockable";

/** A live stat modifier reported by the table, with its turn or battle scope. */
export interface SimModifier {
  amount: number;
  expiresAtTurn?: number;
  battleScoped?: boolean;
}

export interface SimFieldCard extends SimCard {
  rested: boolean;
  /** DON!! given to it. */
  don: number;
  /**
   * Its power as the sim shows it, with the DON!! given to it counted on its
   * owner's turn and not on the other player's. The engine works power out
   * from the printed number, given DON!! and its own modifiers, so a buff the
   * sim applied and the imported position cannot see would otherwise vanish;
   * the difference is carried over as a modifier that lasts the turn.
   */
  power?: number;
  /**
   * Its current cost on the field as the sim shows it, after static abilities
   * and temporary cost modifiers. Carried into `BoardCard.costModifiers` so
   * cost-threshold removal and combo turns read the live cost.
   */
  cost?: number;
  /** Explicit power modifiers active on the card, when the table exposes them. */
  powerModifiers?: SimModifier[];
  /** Explicit base-power overrides ("base power becomes N") active on the card. */
  basePowerOverrides?: { value: number; expiresAtTurn?: number }[];
  /** Explicit cost modifiers active on the card, when the table exposes them. */
  costModifiers?: SimModifier[];
  /** Keywords currently active or granted on the card. */
  keywords?: SimKeyword[];
  /** Explicit expiration turn per granted keyword, when it lasts past this turn. */
  keywordExpiries?: Partial<Record<SimKeyword, number>>;
  /** Played this turn, so it cannot attack without [Rush]. */
  playedThisTurn?: boolean;
  /**
   * Its [Activate: Main] has been used this turn. A position rebuilt at each
   * decision cannot know it otherwise, and would offer a [Once Per Turn]
   * ability the table then refuses.
   */
  activatedThisTurn?: boolean;
  /**
   * The table says it cannot attack now, for a reason the rebuilt position
   * may not see (an effect that forbids it): none of its attacks is offered.
   */
  cannotAttack?: boolean;
  /** Turn through which an effect bars this card from attacking. */
  cannotAttackUntilTurn?: number;
  /** Turn through which an effect bars this card from resting. */
  cannotRestUntilTurn?: number;
  /** Held rested past its controller's next Refresh Phase. */
  cannotRefresh?: boolean;
  /** Barred from activating [Blocker] during this window. */
  cannotBlock?: boolean;
  /** Granted permission to attack the opponent's active Characters this turn. */
  attacksActive?: boolean;
  /** Printed effects on this Character are negated for the turn. */
  effectsNegated?: boolean;
}

export interface SimSide {
  /**
   * The 50 card numbers of the deck, Leader excluded. Required for the seat the
   * model plays (it reads the cards it has yet to draw from it). For the other
   * seat it fills the hidden zones, whose identities `observe()` withholds
   * anyway; without it the catalog's list for that Leader stands in.
   */
  deckList?: string[];
  leader: SimFieldCard;
  /** Cards for a hand the model may see, a count for one it may not. */
  hand: SimCard[] | number;
  characters: SimFieldCard[];
  stage: (SimCard & { rested: boolean; activatedThisTurn?: boolean }) | null;
  trash: SimCard[];
  /** How many Life cards. */
  life: number;
  /** Face-up Life cards visible at the table, by 0-based index from the top. */
  faceUpLife?: { index: number; card: SimCard }[];
  /** Top card of the deck when legitimately known to the model's seat. */
  knownDeckTop?: SimCard;
  deckCount: number;
  /**
   * The deck and the Life cards themselves, top first: what a recorded game
   * (`TableSnapshot.record`) adds, so the engine's copy of the game can be
   * dealt the cards the sim dealt. Nobody at the table may see them, and
   * nothing chooses a move from them.
   */
  deck?: SimCard[];
  lifeCards?: SimCard[];
  /** Active and rested DON!! in the cost area; given DON!! sits on the cards. */
  don: { active: number; rested: number };
  /** `[On Play]` abilities of this player are negated for the turn. */
  onPlayNegated?: boolean;
  /** A card was trashed from this player's hand by an effect this turn. */
  handTrashedThisTurn?: boolean;
  /** A Character owned by this player was K.O.'d this turn. */
  characterKoedThisTurn?: boolean;
  /** Highest base cost among Events this player activated this turn. */
  maxEventCostThisTurn?: number;
}

export interface SimBattle {
  attacker: string;
  target: string;
  /** The attack's power as declared, battle bonuses included. */
  attackPower: number;
  /** Counter power already added to the target this battle. */
  counterPower?: number;
}

export type SimEffectPrompt =
  | "target"
  | "cost"
  | "don-return"
  | "don-count"
  | "mode"
  | "cost-guess"
  | "order"
  | "position"
  | "replacement"
  | "discard"
  | "play"
  | "play-room"
  | "search";

export type SimStep =
  | { kind: "mulligan" }
  | { kind: "main" }
  | ({ kind: "block" | "counter" } & SimBattle)
  | {
      /**
       * A Life card with a [Trigger] has been hit: activate it, or add the
       * card to hand.
       */
      kind: "trigger";
      /** The Life card, when the sim says which it is. */
      card?: SimCard;
      /** The battle whose damage revealed the Life card, when one is open. */
      battle?: SimBattle;
    }
  | {
      /**
       * A choice inside an effect waiting on the model's seat.
       */
      kind: "effect";
      /** The card whose effect it is. */
      source: string;
      /** Its printed number, when the sim says which card it is. */
      sourceCard?: string;
      /** Every card the sim would accept as the next target. */
      candidates: string[];
      /**
       * Cards the effect has the model look at from its deck, top first.
       * They are hidden from the table, so the engine's deck is set to match.
       */
      revealed: SimCard[];
      /** Maximum cards to choose in this prompt. */
      remaining: number;
      /** Minimum cards required when answering this prompt (0 when "up to"). */
      min?: number;
      /** Whether declining or choosing nothing is legal. */
      optional?: boolean;
      /** What kind of answer the table's prompt expects. */
      prompt?: SimEffectPrompt;
      /** Active battle when the effect opened inside an attack window. */
      battle?: SimBattle;
      /** Operations the table says the target prompt performs (`ko`, `power`, ...). */
      verbs?: { kind: string; amount?: number }[];
      /** Modal branches offered by a mode prompt. */
      modes?: { text: string; available: boolean }[];
      /** Replacement details when a Character is threatened with removal. */
      replacement?: {
        target: string;
        removal?: "trash" | "deck";
        costKind?: "trashFromHand" | "returnDon" | "life" | "trashToDeck";
        count: number;
      };
      /** Incoming Character waiting for board room (`prompt === "play-room"`). */
      playRoomCard?: SimCard;
      playRoomRested?: boolean;
    };

/**
 * Legal moves and sub-options reported directly by the table's server, when it
 * publishes them. Intersected with the engine's offers so the model never asks
 * for an action or target the table forbids.
 */
export interface TableLegalOffers {
  /** Hand card ids that can be played or activated right now. */
  playableHand?: string[];
  /** Per playable hand Character id, which board Character ids it may replace. */
  replaceTargets?: Record<string, string[]>;
  /** Per attacker id, the target ids it may legally attack right now. */
  attacks?: Record<string, string[]>;
  /** Per field card id, its legal `[Activate: Main]` slots and inline costs. */
  activations?: Record<
    string,
    { index: number; costCount?: number; costCandidates?: string[] }[]
  >;
  /** Legal blocker ids during the `block` step. */
  blockers?: string[];
  /** Legal non-inert counter card ids in hand during the `counter` step. */
  counters?: string[];
}

export interface TableSnapshot {
  version: typeof SNAPSHOT_VERSION;
  /** Turn number, counting both players' turns from 1. */
  turn: number;
  turnPlayer: PlayerId;
  /** The seat the model plays. */
  seat: PlayerId;
  step: SimStep;
  players: Record<PlayerId, SimSide>;
  /**
   * The table is as it was when the last move was sent: the sim did not take
   * it. The same decision is asked again, for a different answer.
   */
  refused?: boolean;
  /** How many answers in a row have left the table as it was. */
  repeat?: number;
  /**
   * Moves the table refused earlier this turn, by the engine's summary of
   * them: a refusal the rebuilt position cannot explain (an effect that stops
   * a Character attacking, say) holds for the turn, and the engine would
   * otherwise offer the move again at every decision.
   */
  withheld?: string[];
  /**
   * The choice buttons the sim is showing, by its own names for them
   * (`UseOnPlay`, `MoveToTop`, ...): how a prompt that takes no card is asked.
   */
  buttons?: string[];
  /** The text on each of `buttons`, in the same order. */
  labels?: string[];
  /**
   * The number the sim's "name a cost" prompt is showing, when that is what
   * it is asking for.
   */
  guess?: number | null;
  /**
   * The game is recorded (`shadow.ts`): every snapshot of it carries both
   * hands, both decks and both Life piles, and `seat` is whichever seat this
   * decision belongs to -- the model's, or `person`'s.
   */
  record?: boolean;
  /**
   * The seat a person plays, in a recorded game that has one. Their moves are
   * clicks in the sim, so the engine's game follows them by finding the
   * actions that turn its table into each snapshot's.
   */
  person?: PlayerId;
  /** Names one game of the sim, so its snapshots are told from the last game's. */
  game?: string;
  /** Who took the first turn. */
  first?: PlayerId;
  /** Server-reported legality constraints for the open decision. */
  legal?: TableLegalOffers;
}

/**
 * What the model chose, in the sim's terms. `choose` answers an `effect`
 * step: the cards to select, in order, then the sim's confirm or the button
 * named -- an empty list confirms choosing nothing, and `decline` passes on
 * an optional effect.
 * `defer` hands the decision back to the person at the table: the decision
 * the engine put to the model has no counterpart the plugin can perform.
 */
export type SimMove =
  | { kind: "keep" }
  | { kind: "mulligan" }
  | { kind: "play"; card: string; replace?: string }
  | { kind: "attach-don"; target: string }
  | {
      kind: "activate";
      card: string;
      target?: string;
      abilityIndex?: number;
      costCards?: string[];
    }
  | { kind: "attack"; attacker: string; target: string }
  | { kind: "block"; blocker: string }
  | { kind: "counter"; card: string; target?: string }
  | { kind: "end-turn" }
  | { kind: "no-block" }
  | { kind: "no-counter" }
  | {
      kind: "choose";
      cards: string[];
      decline?: boolean;
      /** The sim button that answers the prompt, when one of them does. */
      button?: string;
      /** The number to name at a "name a cost" prompt. */
      guess?: number;
      /** Chosen modal option index when answering a mode prompt. */
      modeIndex?: number;
      /** Chosen count for a DON!! add/return or Life count prompt. */
      count?: number;
      /** Chosen placement (`"top"` or `"bottom"`) for a deck or Life prompt. */
      position?: "top" | "bottom";
      /** Chosen DON!! pool when returning a DON!! card. */
      donPool?: "active" | "rested" | "attached";
      /**
       * The prompt takes more cards than these and is to stay open: its
       * confirm is not pressed.
       */
      more?: boolean;
    }
  | { kind: "trigger"; activate: boolean }
  | { kind: "defer"; reason: string };
