import type { DeckStrategyDossier } from "./types.js";

export const op11LuffyLadderDossier: DeckStrategyDossier = {
  version: 1,
  deckId: "(Blue/Purple) Monkey.D.Luffy - OP18 Ladder List",
  archetype:
    "Blue/Purple 6000-power ramp control: ramps to 8+ DON!! quickly to turn on OP11-040 Monkey.D.Luffy's [Start of Your Turn] top-5 {Straw Hat Crew} search, then chains 9-cost bosses.",
  gamePlan: [
    "Ramp toward 8+ DON!! with EB01-061 Mr.2.Bon.Kurei(Bentham), OP17-074 Yamato, OP11-080 Gear Two, and OP08-076 It's to Die For....",
    "At 8 or more DON!!, trigger OP11-040 Monkey.D.Luffy's [Start of Your Turn] effect to look at the top 5 cards, add a {Straw Hat Crew} card to hand, and order the rest for OP06-119 Sanji.",
    "Convert the stacked top-deck and 6000 base Leader power into chains of OP06-119 Sanji, OP09-048 Dracule Mihawk, EB05-021 Alvida, OP18-046 Mr.0 & Ms. All Sunday, and P-107 Gol.D.Roger.",
  ],
  mulligan: [
    "Prioritize ramp pieces (OP11-080 Gear Two, OP17-074 Yamato, EB01-061 Mr.2) and early defense such as OP09-078 Gum-Gum Giant or OP13-043 Otama.",
    "Avoid opening hands clogged with 8- and 9-cost bosses without a ramp card.",
  ],
  priorities: [
    "Reach 8+ DON!! as fast as possible so OP11-040 starts digging 5 cards deep every turn before your Refresh Phase.",
    "Arrange the remaining cards from OP11-040's top-5 look carefully so OP06-119 Sanji hits a 9-cost threat.",
    "Use OP09-078 Gum-Gum Giant, OP07-064 Sanji, OP13-043 Otama, and ST18-001 Uso-Hachi to stabilize while building your boss board.",
  ],
  commonVariants: [],
  commonCombos: [
    "Trigger OP11-040 at 8+ DON!! to grab a {Straw Hat Crew} card and stack a high-impact Character on top of the deck, then immediately play OP06-119 Sanji to cheat it out.",
    "Chain OP11-080 Gear Two and EB01-061 Mr.2 to hit 8+ DON!! a full turn ahead of curve.",
  ],
  keyCardNumbers: [
    "EB01-061",
    "EB05-021",
    "OP06-119",
    "OP07-064",
    "OP09-048",
    "OP09-078",
    "OP11-054",
    "OP11-080",
    "OP17-074",
    "OP18-046",
    "P-107",
    "ST18-001",
  ],
  counterplay: [
    "Remember ST10/OP11's 6000 base power blocks unbuffed 5000 attacks; invest DON!! or big attackers to apply real pressure before 8+ DON!!.",
    "Race the ramp curve aggressively before OP11-040 starts chaining OP06-119 Sanji into 9-cost bosses every turn.",
  ],
  sources: [],
};
