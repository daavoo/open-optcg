import type { DeckStrategyDossier } from "./types.js";

export const op10SugarLadderDossier: DeckStrategyDossier = {
  version: 1,
  deckId: "(Red/Purple) Sugar - OP18 Ladder List",
  archetype:
    "Red/Purple Donquixote Pirates control: reacts on the opponent's turn with defensive Events, ramping active DON!! with Sugar's Leader ability when an Event fires and keeping DON!! up at End of Turn.",
  gamePlan: [
    "Trigger OP10-003 Sugar's opponent-turn reaction once per turn by activating an Event during the opponent's turn to gain an active DON!! from the DON!! deck.",
    "Hold a 6000-power or higher {Donquixote Pirates} Character (such as EB05-004 Baby 5, OP10-072 Donquixote Rosinante, OP14-074 Monet, or OP18-071 Trebol) so OP10-003 Sugar sets 1 DON!! active at the end of your turn.",
    "Keep defensive Events ready for the opponent's turn: EB05-040, OP07-076 Slow-Slow Beam Sword, OP10-018 Ten-Layer Igloo, OP14-076 Ever White, OP14-078 Bullet String, OP15-078 Mamaragan, and ST10-015 Gum-Gum Giant Sumo Slap.",
    "Close late games with the high-end Donquixote and Emperor bodies: OP10-071 Donquixote Doflamingo, OP14-069 Donquixote Doflamingo, and OP09-004 Shanks.",
  ],
  mulligan: [
    "Look for early {Donquixote Pirates} setup such as OP10-065 Sugar or EB05-034 Sugar alongside at least one defensive Event to trigger your Leader ramp on the opponent's turn.",
    "Keeping a 4- or 5-cost 6000-power {Donquixote Pirates} body (EB05-004 Baby 5, OP10-072 Donquixote Rosinante, OP14-074 Monet, or OP18-071 Trebol) turns on your End of Turn active DON!! early.",
    "Avoid opening hands overloaded with 8- to 10-cost Characters and zero Events.",
  ],
  priorities: [
    "Leave enough active DON!! on your turn to fire a defensive Event during the opponent's turn so OP10-003 Sugar ramps an active DON!!.",
    "Prioritize keeping at least one 6000-power or higher {Donquixote Pirates} Character on board to collect the End of Turn active DON!!.",
    "Use OP18-076 Shark Submerge 3 and EB05-040 to sustain the high Event density without stalling your own board development.",
    "Deploy OP10-071 Donquixote Doflamingo, OP14-069 Donquixote Doflamingo, and OP09-004 Shanks once ramped ahead on DON!!.",
  ],
  commonVariants: [],
  commonCombos: [
    "Play a 6000-power {Donquixote Pirates} Character, end turn to stand 1 DON!! active with OP10-003 Sugar, then spend that DON!! on a defensive Event on the opponent's turn to gain another active DON!!.",
    "Chain OP10-065 Sugar and EB05-034 Sugar with your 5-cost core (OP10-072, OP14-074, OP18-071) to curve cleanly into 8-cost OP10-071 Donquixote Doflamingo and 10-cost finishers.",
  ],
  keyCardNumbers: [
    "EB05-004",
    "EB05-034",
    "EB05-040",
    "OP09-004",
    "OP10-065",
    "OP10-071",
    "OP10-072",
    "OP14-069",
    "OP14-078",
    "OP18-071",
  ],
  counterplay: [
    "Force out defensive Events early or remove the 6000-power {Donquixote Pirates} Characters so OP10-003 Sugar cannot keep refreshing an active DON!! at End of Turn.",
    "Be careful about swinging carelessly into open DON!!, since the first Event played on your turn ramps Sugar immediately.",
    "Apply pressure before the 8- and 10-cost threats (OP10-071, OP14-069, OP09-004) take over the board.",
  ],
  sources: [],
};
