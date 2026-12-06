import type { GameState } from "@one-piece-sim/engine-core";
import type { PlayerId } from "@one-piece-sim/protocol";
import { character, instance } from "../../test/support/cards.js";
import { scenario, type Game } from "../../test/support/scenario.js";

export interface GalleryScenario {
  id: string;
  title: string;
  category: string;
  summary: string;
  question: string;
  viewer: PlayerId;
  build: () => GameState;
}

const P1 = "(Red) Monkey.D.Luffy - Starter Deck 31";
const P2 = "(Green) Roronoa Zoro - Starter Deck 32";
const table = (seed: string) =>
  scenario().decks(P1, P2).seed(seed).atTurn(11, { active: "p1" });
const defending = (seed: string) =>
  scenario().decks(P1, P2).seed(seed).atTurn(12, { active: "p2" });
const settle = (game: Game) => {
  while (game.state.pendingEffect) game.play({ type: "resolve-effect" });
};
const from = (game: Game) => game.state;

export const galleryScenarios: readonly GalleryScenario[] = [
  {
    id: "ordinary-board",
    title: "Power, DON!! & Blocker",
    category: "Baseline",
    summary:
      "A normal Main Phase with attached DON!!, a Blocker, a Stage and both hands.",
    question:
      "Which board details survive in the card token, and which arrive only in the offered actions?",
    viewer: "p1",
    build: () =>
      from(
        table("gallery-ordinary")
          .bareTable()
          .withBoard("p1", [character("luffy", "ST31-004", { playedTurn: 1 })])
          .withGivenDon("p1", "luffy", 2)
          .withBoard("p2", [character("wall", "EB02-029", { playedTurn: 1 })])
          .withStage("p1", { instanceId: "sunny", cardNumber: "ST31-005" })
          .withHand("p1", [
            instance("brook", "ST31-003"),
            instance("event", "ST31-001"),
          ])
          .withLife("p1", 3)
          .withLife("p2", 4)
          .withDon("p1", { active: 6, rested: 2 })
          .build(),
      ),
  },
  {
    id: "summoning-sickness",
    title: "Summoning sickness & Rush",
    category: "Attack legality",
    summary:
      "Two Characters arrived this turn; Luffy has enough given DON!! for conditional Rush.",
    question:
      "Can the model distinguish ordinary sickness from an attack restriction or a usable Rush attacker?",
    viewer: "p1",
    build: () =>
      from(
        scenario()
          .decks(P1, P2)
          .seed("gallery-sickness")
          .atTurn(7, { active: "p1" })
          .bareTable()
          .withBoard("p1", [
            character("brook", "ST31-003", { playedTurn: 7 }),
            character("luffy", "ST31-004", { playedTurn: 7 }),
          ])
          .withGivenDon("p1", "luffy", 3)
          .withBoard("p2", [
            character("target", "ST32-002", { playedTurn: 1, rested: true }),
          ])
          .withLife("p1", 3)
          .withLife("p2", 3)
          .build(),
      ),
  },
  {
    id: "rest-lock",
    title: "An active body that cannot rest",
    category: "New v7 input",
    summary:
      "Jewelry Bonney locks the opponent’s active Character through the next turn.",
    question:
      "The UI says ‘Can’t rest’. What does v49’s active/rested/attack-lock row actually say?",
    viewer: "p1",
    build: () => {
      const game = table("gallery-rest")
        .withLeader("p1", "OP12-020")
        .withHand("p1", [instance("bonney", "EB03-017")])
        .withBoard("p2", [character("frozen", "EB03-030")])
        .build();
      game.play({ type: "play-card", cardNumber: "EB03-017" });
      settle(game);
      return game.state;
    },
  },
  {
    id: "refresh-lock",
    title: "Rested through the next Refresh",
    category: "New v7 input",
    summary:
      "Jewelry Bonney holds an already-rested Character down for another turn.",
    question:
      "Both players see ‘Stays rested’. Does a rested flag alone communicate next turn’s state?",
    viewer: "p1",
    build: () => {
      const game = table("gallery-refresh")
        .withHand("p1", [instance("bonney", "EB02-015")])
        .withBoard("p2", [character("spent", "OP06-065", { rested: true })])
        .build();
      game.play({ type: "play-card", cardNumber: "EB02-015" });
      game.play({ type: "resolve-effect", optionId: "spent" });
      settle(game);
      return game.state;
    },
  },
  {
    id: "healthy-board-fields",
    title: "Attack lock on a healthy body",
    category: "Existing v6 bug",
    summary:
      "Mr.3 prevents Luffy attacking, and his own effects are negated. He is neither rested nor summoning-sick.",
    question:
      "Compare the attack-lock and negated columns in v6 with the corrected v7 row.",
    viewer: "p2",
    build: () => {
      const game = scenario()
        .decks("(Green/Blue) Monkey.D.Luffy - Official Feature Deck", P2)
        .seed("gallery-healthy-board")
        .atTurn(5, { active: "p1" })
        .bareTable()
        .withHand("p1", [])
        .withBoard("p1", [character("mr3", "OP16-056")])
        .withDeckTop("p1", [
          instance("draw-1", "OP16-042"),
          instance("draw-2", "OP16-042"),
        ])
        .withBoard("p2", [character("luffy", "ST31-004")])
        .withNegated("luffy")
        .withDon("p1", { rested: 3 })
        .build();
      game.play({ type: "activate-main", cardNumber: "OP16-056" });
      game.play({ type: "resolve-effect", optionId: "luffy" });
      return game.state;
    },
  },
  {
    id: "life-order",
    title: "Face-up Life, with a hidden middle",
    category: "New v7 input",
    summary:
      "The top and third Life cards are public; the middle card is hidden from both seats.",
    question:
      "v6 counts visible identities and flags only the top. Can it recover what follows the first damage?",
    viewer: "p1",
    build: () =>
      from(
        table("gallery-life")
          .withLife("p1", 2)
          .withLife("p2", [
            instance("life-top", "ST32-004", { faceUp: true }),
            instance("life-hidden", "ST32-005"),
            instance("life-third", "ST32-003", { faceUp: true }),
          ])
          .withBoard("p1", [character("luffy", "ST31-004", { playedTurn: 1 })])
          .build(),
      ),
  },
  {
    id: "next-main-don",
    title: "DON!! owed next Main Phase",
    category: "New v7 input",
    summary:
      "PRB02-005 books one opposing DON!! to be rested on its next Main Phase.",
    question:
      "Today’s active/rested totals are unchanged. Where is tomorrow’s one-DON!! deficit represented?",
    viewer: "p1",
    build: () => {
      const game = table("gallery-next-don")
        .withLeader("p1", "EB04-001")
        .withHand("p1", [instance("luffy", "PRB02-005")])
        .withDonDeck("p2", 5)
        .build();
      game.play({ type: "play-card", cardNumber: "PRB02-005" });
      settle(game);
      return game.state;
    },
  },
  {
    id: "replacement",
    title: "A purchased K.O. replacement",
    category: "New v7 input",
    summary:
      "The Counter Event installs a save that any current friendly Character may use.",
    question:
      "Nothing on the saved Character changed. Which model input communicates the pending protection?",
    viewer: "p1",
    build: () => {
      const game = defending("gallery-replacement")
        .withHand("p1", [
          instance("event", "EB02-030"),
          instance("fodder", "EB02-001"),
        ])
        .withBoard("p1", [character("wall", "EB02-029")])
        .withBoard("p2", [character("attacker", "EB02-004")])
        .withActiveAttack(
          {
            attackerPlayerId: "p2",
            defenderPlayerId: "p1",
            attackerInstanceId: "attacker",
            targetInstanceId: "wall",
            attackPower: 9000,
            counterPower: 0,
          },
          "counter",
        )
        .build();
      game.play({ type: "activate-counter-event", eventInstanceId: "event" });
      return game.state;
    },
  },
  {
    id: "battle-block",
    title: "Battle & Block decision",
    category: "Options",
    summary: "A 9000 attack meets a 5000 Blocker during the Block step.",
    question:
      "Separate the global battle numbers, attacker/target pointers and legal Block option.",
    viewer: "p1",
    build: () =>
      from(
        defending("gallery-battle")
          .withBoard("p1", [character("wall", "EB02-029")])
          .withGivenDon("p1", "wall", 1)
          .withBoard("p2", [character("attacker", "EB02-004")])
          .withActiveAttack(
            {
              attackerPlayerId: "p2",
              defenderPlayerId: "p1",
              attackerInstanceId: "attacker",
              targetInstanceId: "wall",
              attackPower: 9000,
              counterPower: 0,
            },
            "block",
          )
          .build(),
      ),
  },
  {
    id: "pending-effect",
    title: "A pending card selection",
    category: "Options",
    summary:
      "Sarfunkel offers Gaimon from hand while its On Play effect is resolving.",
    question:
      "The chosen card already has a hand token. Compare its option pointer with the source-card row.",
    viewer: "p1",
    build: () => {
      const game = table("gallery-effect")
        .withHand("p1", [
          instance("sarfunkel", "EB02-014"),
          instance("gaimon", "EB02-012"),
          instance("spare", "EB02-001"),
        ])
        .build();
      game.play({ type: "play-card", cardNumber: "EB02-014" });
      return game.state;
    },
  },
];
