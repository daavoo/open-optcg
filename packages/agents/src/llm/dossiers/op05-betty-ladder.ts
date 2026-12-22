import type { DeckStrategyDossier } from "./types.js";

export const op05BettyLadderDossier: DeckStrategyDossier = {
  version: 1,
  deckId: "(Red/Yellow) Belo Betty - OP18 Ladder List",
  archetype:
    "Red/Yellow aggressive go-wide deck: uses OP05-002 Belo Betty's [Activate: Main] to pitch a Revolutionary Army card and give up to 3 Revolutionary Army or [Trigger] Characters +3000 power for the turn.",
  gamePlan: [
    "Establish low-cost Revolutionary Army and [Trigger] Characters immediately so OP05-002 Belo Betty can push multiple +3000 power attacks each turn.",
    "Lean on [Trigger] bodies and life-adjacent cards such as OP17-102, OP17-106, OP17-107, OP17-108, OP17-109, and EB05-051 to keep pressure high even after taking hits.",
    "Close games with boosted wide swings backed by OP17-112, OP17-114, and EB05-054.",
  ],
  mulligan: [
    "Look for an early Character at cost 3 or less to put pressure on the board immediately.",
    "Avoid opening hands made up solely of high-cost top-end cards without early attackers.",
  ],
  priorities: [
    "Develop Characters first before activating OP05-002 Belo Betty so you get full value across up to 3 boosted attackers.",
    "Spend expendable Revolutionary Army cards when paying Belo Betty's discard cost, keeping key tempo plays and counter protection when needed.",
    "Force the opponent to spend blockers and counter early against repeated wide swings.",
  ],
  commonVariants: [],
  commonCombos: [
    "Play multiple cheap Revolutionary Army or [Trigger] bodies and fire Belo Betty's [Activate: Main] to turn modest attackers into simultaneous 7000+ threats.",
  ],
  keyCardNumbers: [
    "EB05-051",
    "EB05-054",
    "EB05-059",
    "OP05-006",
    "OP05-015",
    "OP13-113",
    "OP17-102",
    "OP17-106",
    "OP17-107",
    "OP17-108",
    "OP17-109",
    "OP17-112",
    "OP17-114",
  ],
  counterplay: [
    "Clear Belo Betty's small Revolutionary Army and [Trigger] bodies before her [Activate: Main] turns them into +3000 attackers.",
    "Watch your hand size carefully when deciding whether to take early swings or deny trigger-heavy turns.",
  ],
  sources: [],
};
