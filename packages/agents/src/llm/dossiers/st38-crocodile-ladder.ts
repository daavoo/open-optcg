import type { DeckStrategyDossier } from "./types.js";

export const st38CrocodileLadderDossier: DeckStrategyDossier = {
  version: 1,
  deckId: "(Blue/Black) Mr.0(Crocodile) - OP18 Ladder List",
  archetype:
    "Blue/Black Baroque Works trash-recursion control-midrange: stocks the trash with OP14-099 Disappointed?, OP14-087 Miss.Valentine, and OP18-059 I Pray For Your Success to power up EB01-027 Mr.1, OP17-095 Zoro, and +4000 Counters while looping [On K.O.] chains through ST38-001's [Activate: Main].",
  gamePlan: [
    "Fill the trash early with OP14-099 Disappointed?, OP14-087 Miss.Valentine(Mikita), and OP18-059 I Pray For Your Success so your trash holds both {Baroque Works} recursion targets and Events for EB01-027 Mr.1(Daz.Bonez).",
    "Convert OP14-091 Mr.2.Bon.Kurei(Bentham) and ST38-008 Mr.0(Crocodile) into card draw and board tempo via ST38-001's [Activate: Main], bringing back EB01-027 Mr.1, OP18-050 Mr.3 & Miss.Goldenweek, or OP16-056 Mr.3(Galdino) while protecting your board with OP17-095 Roronoa Zoro and OP18-054 Mr.8 & Ms. Monday.",
    "Lock out opposing attackers and close games with OP14-120 Crocodile (sacrificed to ST38-001 and re-played from trash to freeze a second Character) and OP18-046 Mr.0 & Ms. All Sunday (drawing 2, distributing rested DON!! across your board, and raising ST38-001 to 7000 base power on the opponent's turn).",
  ],
  mulligan: [
    "Look for an early trash-stocking searcher (OP14-099 Disappointed? or OP14-087 Miss.Valentine) alongside a 4-cost or 5-cost {Baroque Works} pivot (OP14-091 Mr.2 or ST38-008 Mr.0).",
    "Against effect-based removal Leaders, keep OP17-095 Roronoa Zoro or OP18-054 Mr.8 & Ms. Monday once you have a way to put 3 cards into the trash.",
  ],
  priorities: [
    "Stock at least 3 cards in the trash before relying on OP17-095 Roronoa Zoro's removal replacement, and push to 10+ cards in the trash to turn OP14-096 Ground Death and ST38-016 Do You Realize Who I Am?! into 1-DON!! +4000 Counters.",
    "Sequence OP18-046 Mr.0 & Ms. All Sunday before attacking on 9–10 DON!! turns so its [On Play] distributes up to 2 rested DON!! to your Leader and every Character before they swing.",
    "Use ST38-001's [Activate: Main] to sacrifice OP14-091 Mr.2, rested ST38-008 Mr.0, or OP14-120 Crocodile for a free card while triggering their [On K.O.] recursion.",
    "Hold OP14-096 Ground Death's [Main] mode when negating a cost-5-or-less Blocker or defensive Character opens lethal, and use ST38-016's [Main] mode to recur OP14-120 Crocodile or OP18-046 Mr.0 & Ms. All Sunday in grindy endgames.",
  ],
  commonVariants: [],
  commonCombos: [
    "Play OP14-091 Mr.2.Bon.Kurei(Bentham), then fire ST38-001's [Activate: Main] to K.O. Mr.2, draw 1 card, and cheat ST38-008 Mr.0, EB01-027 Mr.1, or OP18-050 Mr.3 & Miss.Goldenweek from hand or trash.",
    "Play OP14-120 Crocodile to freeze one cost-9-or-less Character (and draw 1 against an 8+-cost board), then K.O. OP14-120 with ST38-001's [Activate: Main] to draw 1 and trash 1 card from hand to re-play OP14-120 from trash, freezing a second Character.",
    "Deploy OP18-046 Mr.0 & Ms. All Sunday before combat to grant up to 2 rested DON!! each to your Leader and Characters, then trash 1 card on the opponent's first attack to set ST38-001's base power to 7000 for the turn.",
  ],
  keyCardNumbers: [
    "EB01-027",
    "OP14-087",
    "OP14-091",
    "OP14-096",
    "OP14-099",
    "OP14-120",
    "OP16-056",
    "OP17-095",
    "OP18-046",
    "OP18-050",
    "OP18-054",
    "OP18-059",
    "ST38-008",
    "ST38-016",
  ],
  counterplay: [
    "Rest or bounce OP14-091 Mr.2 and ST38-008 Mr.0 rather than K.O.ing them when possible, or clear OP17-095 Zoro before committing removal into protected threats.",
    "Track the opponent's trash count and open DON!!: at 10+ cards in trash, a single active DON!! represents +4000 Counter from OP14-096 Ground Death or ST38-016 Do You Realize Who I Am?!, and an on-board OP18-046 raises ST38-001 to 7000 base power for the turn.",
  ],
  sources: [],
};
