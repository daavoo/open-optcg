/**
 * ## The deck's engine, in one paragraph
 *
 * ST29-001's deck converts its own Life into cards, and almost nothing in the
 * fifty works until it has. The Leader draws and discards on an attack only at
 * 2 or less Life; ST29-003 Kaku gains +1000 only while its controller's Life is
 * at or below the opponent's; ST29-015 adds a -2000 debuff at 1 or less Life
 * and ST29-017 a 3-cost K.O. at 2 or less. The conversion is not only the
 * counter coming down: a Life card taken goes to hand, and four identities --
 * ST29-005 Jinbe, ST29-008 Nami, ST29-009 Nico Robin and ST29-012
 * Monkey.D.Luffy -- print "play this card" on a [Trigger], so a Life card lost
 * is also a body gained for nothing. ST29-007 Tony Tony.Chopper makes it a loop
 * rather than a slide, trading a Life card for a card of the seat's own
 * choosing placed back on top of Life.
 *
 * ## Sources
 *
 * None. ST-29 is a precon with no tournament record and no Bandai feature-deck
 * write-up, so every claim here is read off the fifty rather than cited.
 */

/**
 * Which card in hand pays a trash cost: the [Counter] Events first.
 *
 * Two tiers: Events first (cannot change the current turn), bodies second.
 * `createHandCostChoiceModule` answers the same decision from printed Counter
 * value and would keep Events instead.
 */
export const ST29_PITCH_ORDER: readonly (readonly string[])[] = [
  // Spent first.
  ["ST29-015", "ST29-016", "ST29-017"],
  // Kept. Ranked alike on purpose; see above.
  [
    "ST29-002",
    "ST29-003",
    "ST29-004",
    "ST29-005",
    "ST29-006",
    "ST29-007",
    "ST29-008",
    "ST29-009",
    "ST29-010",
    "ST29-011",
    "ST29-012",
    "ST29-013",
    "ST29-014",
  ],
];
