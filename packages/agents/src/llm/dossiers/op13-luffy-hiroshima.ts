import type { DeckStrategyDossier } from "./types.js";

export const op13LuffyHiroshimaDossier: DeckStrategyDossier = {
  version: 1,
  deckId: "(Red/Green) Monkey.D.Luffy - 1st Place Hiroshima CS S2 2026-12-12",
  archetype:
    "Red/Green OP13-001 Monkey.D.Luffy as a Straw Hat Crew DON!!-refresh tempo deck: searchers (EB04-002 Jewelry Bonney, OP01-016 Nami, ST31-005 Thousand Sunny) assemble bodies that stand DON!! back up at end of turn (OP13-027 Sanji, OP14-022 Usopp, OP14-031 Nami, OP18-031 Nico Robin, OP18-118 Monkey.D.Luffy) so the Leader's [On Your Opponent's Attack] stays funded behind removal protection from OP15-009 Koby, OP18-026 Sanji and OP18-031 Nico Robin.",
  gamePlan: [
    "Turns 1-3: play ST31-005 Thousand Sunny, OP01-016 Nami or EB04-002 Jewelry Bonney to find your curve pieces and DON!! refreshers. ST31-005 also rests to move a rested DON!! onto the Leader when you need to turn on its defensive clause.",
    "Mid-game: deploy OP14-022 Usopp, OP18-031 Nico Robin or OP13-027 Sanji. Each stands DON!! back up at the end of your turn, and OP13-027 Sanji also refreshes 2 DON!! immediately on play so you can keep applying pressure while holding up defence.",
    "OP18-027 Zoro & Sogeking refreshes 2 DON!!, locks a cost-6-or-less opposing Character from resting until the end of their next End Phase, and raises your active [Monkey.D.Luffy] Leader's base power to 7000 on their turn while 3 or more DON!! are given to it.",
    "OP18-034 Franky plays a {Straw Hat Crew} card of cost 5 or less from hand -- typically OP13-027 Sanji, OP14-022 Usopp, OP14-031 Nami, OP18-027 Zoro & Sogeking or OP18-031 Nico Robin -- developing a second body on a single turn.",
    "Late-game: OP18-118 Monkey.D.Luffy refreshes 3 DON!! and locks any opposing Character from resting until the end of their next End Phase, while OP17-022 Shanks finishes with [Rush], 2 refreshed DON!! and resting all opposing Characters.",
  ],
  mulligan: [
    "Keep a 1-cost Straw Hat searcher -- OP01-016 Nami, EB04-002 Jewelry Bonney or ST31-005 Thousand Sunny -- paired with a mid-game refresher.",
    "Keep a hand with OP13-027 Sanji or OP14-022 Usopp alongside early searching.",
    "Send back hands whose only plays are 2000 Counters, OP05-038 Charlestone and top-end finishers with no early setup.",
  ],
  priorities: [
    "The Leader's [On Your Opponent's Attack] requires a DON!! given to it and 5 or fewer active DON!!: rest any number for +2000 apiece on the Leader or a {Straw Hat Crew} Character in that battle. Leave ST31-005 or a DON!! on the Leader and keep at least a few DON!! active after your turn.",
    "Protect key bodies from removal: OP15-009 Koby saves a Character of 7000 base power or less by giving the Leader -2000 power for the turn, OP18-026 Sanji trashes itself to save a {Straw Hat Crew} Character, and OP18-031 Nico Robin rests itself to save any Character.",
    "OP14-031 Nami is a [Blocker] whose [On Play] rests up to two opposing Characters of cost 8 or less and sets up to 5 DON!! active at end of turn. Use it to clear Blockers on lethal turns or reset all your defence.",
    "EB04-007 Roronoa Zoro gives the Leader +2000 power until the end of the opponent's next End Phase, making every attack into the Leader harder to clear alongside the Leader's DON!! rest effect; it also gains [Rush: Character] when the opponent has an 8000-power-or-more Character.",
    "OP05-038 Charlestone adds +4000 in Counter and can trash a card from hand to set up to 3 DON!! active, turning a single block or counter into extra Leader activations.",
  ],
  commonVariants: [
    "Some OP18 lists swap OP15-009 Koby and OP18-026 Sanji for EB02-017 Nami, OP08-036 Electrical Luna, OP12-037 Demon Aura Nine-Sword Style Asura Blades Drawn Dead Man's Game and ST21-003 Sanji, leaning harder on resting and extra attackers.",
    "Championship builds vary the top-end ratio between OP17-022 Shanks, OP18-118 Monkey.D.Luffy, OP18-034 Franky and EB04-007 Roronoa Zoro depending on how much removal protection they want.",
  ],
  commonCombos: [
    "OP18-034 Franky into OP13-027 Sanji or OP18-027 Zoro & Sogeking: two bodies on board plus 2 DON!! immediately refreshed.",
    "OP14-031 Nami into OP17-022 Shanks or OP18-118 Monkey.D.Luffy: rest or lock opposing Blockers while standing DON!! back up for the Leader.",
    "OP18-027 Zoro & Sogeking with 3 DON!! on the Leader sets the active Leader's base power to 7000 on the opponent's turn before resting DON!! for extra +2000 boosts.",
  ],
  keyCardNumbers: [
    "OP13-001",
    "EB04-002",
    "EB04-007",
    "OP01-016",
    "OP13-027",
    "OP14-022",
    "OP14-031",
    "OP15-009",
    "OP17-022",
    "OP18-026",
    "OP18-027",
    "OP18-031",
    "OP18-034",
    "OP18-118",
    "ST31-005",
  ],
  counterplay: [
    "The Leader cannot activate its defensive power boost if it has no DON!! given or if you force it to spend above 5 active DON!!, so watch its active DON!! count and Leader attachment before sequencing attacks.",
    "OP15-009 Koby, OP18-026 Sanji and OP18-031 Nico Robin blunt single removal effects; attacking into them or forcing multiple removals in one turn breaks the protection.",
    "OP18-027 Zoro & Sogeking only boosts an active Leader with 3 or more DON!! given; attacking after the Leader swings or clearing the character removes the 7000 base.",
    "Count toward OP17-022 Shanks and OP18-118 Monkey.D.Luffy late: keeping an extra active attacker or avoiding leaving a lone key Blocker blunts their rest-lock turns.",
  ],
  sources: [
    {
      url: "https://gumgum.gg/one-piece/events/1aa5429a-784b-4bd3-a303-2c7e951f3e30",
      retrievedAt: "2026-12-23",
      note: "Y0-x's 1st-place OP18 Hiroshima CS S2 list (2026-12-12): the post-ban Straw Hat DON!!-refresh build with OP18 Water Seven additions and removal protection.",
    },
  ],
};
