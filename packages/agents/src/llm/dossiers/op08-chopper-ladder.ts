import type { DeckStrategyDossier } from "./types.js";

export const op08ChopperLadderDossier: DeckStrategyDossier = {
  version: 1,
  deckId: "(Red/Green) Tony Tony.Chopper - OP18 Ladder List",
  archetype:
    "Red/Green Animal / Straw Hat aggro: floods low-cost {Animal} and {Drum Kingdom} Characters and uses OP08-001 Tony Tony.Chopper's [Activate: Main] to attach rested DON!! to up to 3 of them every turn.",
  gamePlan: [
    "Use EB02-017 Nami, OP01-016 Nami, and EB01-009 to search and assemble a wide board of {Animal} and {Drum Kingdom} Characters.",
    "Activate OP08-001 Tony Tony.Chopper once per turn to attach 1 rested DON!! to up to 3 {Animal} or {Drum Kingdom} Characters, turning cheap bodies into repeated 5000–6000+ attacks without spending active DON!!.",
    "Keep tempo high with EB01-006 Tony Tony.Chopper, OP08-007 Tony Tony.Chopper, OP08-010 Hiking Bear, and EB02-016 Chopperman alongside OP18-004 Karoo, OP18-011 Nefeltari Vivi, OP18-027 Zoro & Sogeking, and OP18-034 Franky.",
    "Push lethal with Events such as EB05-009 Fight and Die with Me!!! and OP12-037 Demon Aura Nine Sword Style.",
  ],
  mulligan: [
    "Look for a 1-cost searcher (OP01-016 Nami or EB02-017 Nami) and at least one 3-cost {Animal} body (EB01-006 Chopper, OP08-007 Chopper, or OP08-010 Hiking Bear).",
    "Avoid hands made up only of Events and 5- to 6-cost Characters.",
  ],
  priorities: [
    "Spend active DON!! first so you have rested DON!! ready for OP08-001's [Activate: Main] to distribute across up to 3 {Animal} or {Drum Kingdom} Characters.",
    "Keep multiple {Animal} bodies on board so every Leader activation multiplies your free power output.",
    "Hold OP04-016 Bad Manners Kick Course and your 1000 Counters to protect high-value attackers or survive counter-swings.",
    "Use OP12-037 and EB05-009 to force lethal turns once the opponent's Life is low.",
  ],
  commonVariants: [],
  commonCombos: [
    "Play out 3 {Animal} Characters and tap out on Characters/Events, then trigger OP08-001 to hand each of them a rested DON!! for a wide volley of high-power swings.",
    "Chain OP18-004 Karoo, OP18-011 Nefeltari Vivi, and OP18-027 Zoro & Sogeking with the Red/Green Animal core to maintain pressure into the mid-game.",
  ],
  keyCardNumbers: [
    "EB01-006",
    "EB01-009",
    "EB02-016",
    "EB02-017",
    "EB05-009",
    "OP01-016",
    "OP08-007",
    "OP08-010",
    "OP18-004",
    "OP18-027",
  ],
  counterplay: [
    "Clear the {Animal} and {Drum Kingdom} bodies early so OP08-001 has fewer targets for its rested-DON!! distribution.",
    "Watch out for surprise lethal pushes fueled by OP12-037 and EB05-009 once your Life drops low.",
    "Contest rested low-power Animals efficiently rather than letting the deck build a board of three or more attackers.",
  ],
  sources: [],
};
