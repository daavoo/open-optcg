import type { DeckStrategyDossier } from "./types.js";

export const st10LuffyLadderDossier: DeckStrategyDossier = {
  version: 1,
  deckId: "(Red/Purple) Monkey.D.Luffy - OP18 Ladder List",
  archetype:
    "Red/Purple Straw Hat 6000-power ramp midrange: leverages ST10-002 Monkey.D.Luffy's 6000 base power and free ramp at 0 or 8+ DON!! to race into OP05-119 Luffy, P-107 Roger, and EB04-007 Zoro.",
  gamePlan: [
    "Use ST10-002 Monkey.D.Luffy's 6000 base power to pressure the opponent and blunt cheap 5000-power pokes while searching with OP01-016 Nami and EB04-002 Jewelry Bonney.",
    "Ramp aggressively with EB01-061 Mr.2.Bon.Kurei(Bentham), OP05-067 Zoro-Juurou, and OP17-074 Yamato, then trigger ST10-002's [Activate: Main] whenever you are at 0 DON!! or 8+ DON!! to add an active DON!!.",
    "Close games with high-impact threats (EB04-007 Roronoa Zoro, P-107 Gol.D.Roger, and OP05-119 Monkey.D.Luffy) backed by OP09-078 Gum-Gum Giant and OP15-078 Mamaragan.",
  ],
  mulligan: [
    "Look for a 1-cost searcher (OP01-016 Nami or EB04-002 Jewelry Bonney) and a ramp body (OP05-067 Zoro-Juurou, OP17-074 Yamato, or EB01-061 Mr.2).",
    "ST31-005 Thousand Sunny helps sustain value across the mid-game alongside your Straw Hat threats.",
  ],
  priorities: [
    "Trigger ST10-002's [Activate: Main] every turn you meet the 0 or 8+ DON!! condition to pull ahead or recover cleanly from DON!!-minus effects.",
    "Use OP09-078 Gum-Gum Giant and ST18-001 Uso-Hachi / EB05-033 Nico Robin to defend at high efficiency without losing board momentum.",
    "Sequence EB04-007 Roronoa Zoro, P-107 Gol.D.Roger, and OP05-119 Monkey.D.Luffy to convert your DON!! advantage into lethal pressure.",
  ],
  commonVariants: [],
  commonCombos: [
    "Recover immediately from DON!!-minus plays with ST10-002's [Activate: Main] when sitting at 0 or 8+ DON!!, keeping 10-cost OP05-119 Monkey.D.Luffy online.",
    "Pair OP09-078 Gum-Gum Giant with a 6000-power Leader to defend cheaply while filtering toward finishers.",
  ],
  keyCardNumbers: [
    "EB01-061",
    "EB04-002",
    "EB04-007",
    "EB05-033",
    "OP01-016",
    "OP05-067",
    "OP05-119",
    "OP09-078",
    "OP17-074",
    "P-107",
    "ST18-001",
    "ST31-005",
  ],
  counterplay: [
    "Swing at 6000+ or force hand depletion early because ST10-002's 6000 base power shrugs off unbuffed 5000 swings.",
    "Keep pressure on the board when it ramps into 8+ DON!!, since ST10-002 keeps regenerating active DON!! for OP05-119 Luffy and OP09-078 Gum-Gum Giant.",
  ],
  sources: [],
};
