/**
 * The decks System-1 trains and evaluates on: the selectable catalog, plus
 * lists that exist only here.
 *
 * A deck added to `@one-piece-sim/decks` is a deck the app offers, and a list
 * a maintainer wants the model to have played is not necessarily one a player
 * should be shown. These manifests live beside the bridge instead, and every
 * bridge tool that draws or resolves a deck goes through this module, so the
 * catalog stays the app's and the pool stays the trainer's.
 */
import { readFileSync } from "node:fs";
import type { Agent } from "@one-piece-sim/agents/local";
import { RegistryRulesAgent } from "@one-piece-sim/agents/local";
import {
  SELECTABLE_DECK_IDS,
  deckDivision,
  deckManifests,
  resolveDeck,
  type DeckDivision,
  type DeckManifest,
} from "@one-piece-sim/decks";
import type { ResolvedDeck } from "@one-piece-sim/protocol";
import { createRulesAgent } from "../../packages/cli/src/agent-factory.js";
import { SCANNED_LISTS, SCANNED_VARIANTS } from "./deck-pool-scan.js";
import { DECK_VARIANTS, variantId } from "./deck-variants.js";

const LISTS: Record<string, DeckManifest> = {
  // Red ST21-001 Luffy, supplied by the maintainer on 28 Sep 2026 and revised
  // on 13 Oct 2026 (the 28 Sep list and the Buggy build are variants). Same
  // Leader as ST-31, so `st31-policy.ts` pilots it.
  daavoo: {
    id: "daavoo",
    leader: "ST21-001",
    cards: {
      "EB04-002": 4,
      "OP01-016": 4,
      "OP04-016": 2,
      "OP10-005": 3,
      "OP10-011": 3,
      "ST21-003": 4,
      "ST21-012": 3,
      "ST21-014": 4,
      "ST21-015": 4,
      "ST31-001": 4,
      "ST31-002": 4,
      "ST31-003": 3,
      "ST31-004": 4,
      "ST31-005": 4,
    },
  },
  // Purple/Black OP09-061 Luffy, supplied by the maintainer on 28 Sep 2026 and
  // revised on 5 and 9 Oct 2026. Same Leader as ST-26, so
  // `st26-luffy-policy.ts` pilots it.
  mon: {
    id: "mon",
    leader: "OP09-061",
    cards: {
      "EB02-061": 4,
      "OP05-074": 4,
      "OP08-067": 4,
      "OP08-119": 2,
      "OP09-065": 2,
      "OP09-069": 4,
      "OP09-072": 4,
      "OP09-076": 4,
      "OP09-077": 4,
      "OP09-078": 4,
      "OP09-119": 2,
      "OP16-069": 4,
      "ST26-003": 4,
      "ST26-005": 4,
    },
  },
  // Purple OP15-058 Enel, the Europe Championship 26-27 S1 winner ("Frle",
  // Utrecht, 6 Sep 2026, read off onepiecetopdecks.com's OP-17 `deckgen`
  // record and checked against Bandai's decklist graphic). It was the
  // Leader's Community list until the Store Battle build the model wins more
  // with replaced it there; it stays here under its old id because the meta
  // field (`meta-decks.txt`), checkpoints and its variants name it.
  "(Purple) Enel - 1st Place EU Championship 26-27 S1": {
    id: "(Purple) Enel - 1st Place EU Championship 26-27 S1",
    format: "standard",
    leader: "OP15-058",
    cards: {
      "OP05-077": 3,
      "OP07-064": 1,
      "OP09-077": 1,
      "OP10-067": 3,
      "OP12-071": 4,
      "OP13-076": 1,
      "OP15-061": 4,
      "OP15-066": 2,
      "OP15-067": 4,
      "OP15-071": 3,
      "OP15-074": 3,
      "OP15-075": 4,
      "OP15-076": 4,
      "OP15-077": 4,
      "OP15-078": 4,
      "OP15-118": 2,
      "ST10-010": 3,
    },
  },
  // Yellow OP07-097 Vegapunk, 1st (3-0) for "RyByte" at a Store Battle at Sci
  // Fi Factory (US) on 3 Aug 2025, off onepiecetopdecks.com's EB-02 page. It
  // was the Leader's Community list until the 2026-06-19 Store Battle build
  // replaced it there; it stays here under its old id because checkpoints and
  // its variants name it.
  "(Yellow) Vegapunk - 1st Place Store Battle": {
    id: "(Yellow) Vegapunk - 1st Place Store Battle",
    format: "standard",
    leader: "OP07-097",
    cards: {
      "EB02-054": 2,
      "EB02-056": 4,
      "OP07-098": 4,
      "OP07-100": 4,
      "OP07-101": 4,
      "OP07-105": 4,
      "OP07-107": 3,
      "OP07-109": 3,
      "OP07-111": 4,
      "OP07-114": 2,
      "OP07-115": 4,
      "OP07-117": 2,
      "OP08-106": 4,
      "OP08-112": 1,
      "OP09-117": 2,
      "OP10-112": 2,
      "ST13-011": 1,
    },
  },
  // Yellow OP05-098 Enel built for the OP-17 field, supplied as a card list by
  // the maintainer on 28 Sep 2026 without an event or pilot. It was the
  // Leader's Community list until the TCG Match Making OP17.5 #3 build the
  // model wins more with replaced it there; it stays here under its old id
  // because the meta field (`meta-decks.txt`), checkpoints and its variants
  // name it.
  "(Yellow) Enel - Open OPTCG": {
    id: "(Yellow) Enel - Open OPTCG",
    format: "standard",
    leader: "OP05-098",
    cards: {
      "EB01-056": 2,
      "OP11-106": 4,
      "OP17-107": 4,
      "OP17-109": 4,
      "OP15-113": 4,
      "OP17-102": 4,
      "EB04-058": 4,
      "OP17-106": 3,
      "OP17-114": 3,
      "OP16-119": 4,
      "OP17-112": 4,
      "OP06-115": 4,
      "EB01-059": 4,
      "OP06-117": 2,
    },
  },
  // Blue/Purple OP06-042 Vinsmoke Reiju, 1st (4-0) for "TheKlet_OPTCG" at a
  // Store Battle at goodgames (Australia) on 9 Jun 2025, off
  // onepiecetopdecks.com's EB-02 page. It was the Leader's Community list until
  // the 2025-09-27 Regional build the model wins more with replaced it there;
  // it stays here under its old id because checkpoints and its variants name
  // it. The event list's one OP06-047 Charlotte Pudding is on Bandai's banned
  // list, and a training list is held to Standard, so its slot is a third
  // OP06-063 Vinsmoke Sora.
  "(Blue/Purple) Vinsmoke Reiju - 1st Place Store Battle": {
    id: "(Blue/Purple) Vinsmoke Reiju - 1st Place Store Battle",
    format: "standard",
    leader: "OP06-042",
    cards: {
      "OP06-063": 3,
      "OP10-063": 4,
      "OP06-068": 4,
      "OP07-066": 4,
      "OP06-064": 2,
      "OP07-072": 4,
      "OP08-074": 4,
      "OP06-060": 4,
      "OP06-069": 4,
      "OP06-065": 2,
      "OP06-061": 4,
      "OP06-062": 1,
      "OP11-047": 4,
      "OP11-045": 1,
      "OP06-078": 1,
      "OP06-079": 4,
    },
  },
  // Red/Black OP13-004 Sabo in front of the OP-17 Elbaph shell, built from the
  // top-placing gumgum.gg list of 26 Aug 2026 with its Block 1 red splash
  // swapped for OP17-082 Sanji and OP17-091 Brook. It was the Leader's
  // Community list until the PlayTCG EGB 2026-09-20 build the model wins more
  // with replaced it there; it stays here under its old id because the meta
  // field (`meta-decks.txt`), checkpoints and its variants name it.
  "(Red/Black) Sabo - OP17 Elbaph List": {
    id: "(Red/Black) Sabo - OP17 Elbaph List",
    format: "standard",
    leader: "OP13-004",
    cards: {
      "OP04-016": 3,
      "OP17-082": 4,
      "OP17-091": 4,
      "OP15-094": 1,
      "OP15-088": 4,
      "OP17-084": 3,
      "OP17-086": 4,
      "OP17-080": 4,
      "OP17-087": 3,
      "OP17-095": 4,
      "OP17-089": 4,
      "OP17-093": 4,
      "OP17-119": 4,
      "OP17-098": 4,
    },
  },
  // Purple OP15-058 Enel, 1st (6-0) for "Bloodya" at a Store Battle in
  // Argentina on 11 Apr 2026, off onepiecetopdecks.com's OP-15/EB-04 page. It
  // was the Leader's Community list until the 2026-08-25 ChinoizeCup build the
  // model wins more with replaced it there; it stays here under its old id
  // because checkpoints name it.
  "(Purple) Enel - 1st Place Store Battle 2026-04-11": {
    id: "(Purple) Enel - 1st Place Store Battle 2026-04-11",
    format: "standard",
    leader: "OP15-058",
    cards: {
      "OP07-064": 4,
      "OP12-063": 3,
      "OP12-071": 2,
      "OP13-076": 1,
      "OP15-060": 3,
      "OP15-061": 4,
      "OP15-066": 4,
      "OP15-067": 4,
      "OP15-071": 4,
      "OP15-074": 2,
      "OP15-075": 3,
      "OP15-076": 4,
      "OP15-077": 4,
      "OP15-078": 4,
      "OP15-118": 4,
    },
  },
  // Red/Green OP13-001 Monkey.D.Luffy, the Straw Hat DON!!-refresh list that
  // won the Malmo Regional (1st, 13-1, 22 Aug 2026), read off the `deckgen`
  // link on onepiecetopdecks.com's English OP-16 page. It was the Leader's
  // Community list until the maintainer chose the Miracle Luffy EB05 build for
  // the shelf; it stays here under its old id because the meta field
  // (`meta-decks.txt`), checkpoints and its variants name it.
  "(Red/Green) Monkey.D.Luffy - Open OPTCG": {
    id: "(Red/Green) Monkey.D.Luffy - Open OPTCG",
    format: "standard",
    leader: "OP13-001",
    cards: {
      "EB02-017": 4,
      "EB04-002": 4,
      "EB04-007": 4,
      "OP01-016": 4,
      "OP04-016": 1,
      "OP05-038": 1,
      "OP08-036": 4,
      "OP13-027": 4,
      "OP13-040": 1,
      "OP13-118": 2,
      "OP14-022": 4,
      "OP14-031": 4,
      "OP15-032": 2,
      "ST21-003": 3,
      "ST31-004": 4,
      "ST31-005": 4,
    },
  },
  // Green/Yellow EB05-010 Nico Robin, the <Wisdom> midrange build from Car D.
  // Kaizoku's "EB05 Robin Swings A LOT" (12 Oct 2026), also hosted as
  // OPDeckGuide's Nico Robin EB05 guide. It was the Leader's Community list
  // until the TCG Match Making EB05 #6 build replaced it there; it stays here
  // under its old id because checkpoints and its variants name it.
  "(Green/Yellow) Nico Robin - EB05 Wisdom List": {
    id: "(Green/Yellow) Nico Robin - EB05 Wisdom List",
    format: "standard",
    leader: "EB05-010",
    cards: {
      "EB04-018": 4,
      "EB04-058": 4,
      "EB05-016": 4,
      "EB05-050": 4,
      "EB05-052": 4,
      "EB05-055": 4,
      "EB05-056": 4,
      "EB05-057": 4,
      "OP13-031": 4,
      "OP13-113": 4,
      "OP14-108": 3,
      "OP17-022": 3,
      "OP17-109": 4,
    },
  },
  // Red/Black OP13-004 Sabo, 1st for "Manny Walia" at PlayTCG's EGB event in
  // North America on 20 Sep 2026, off onepiecetopdecks.com's OP-17 page. It
  // was the Leader's Community list until the TCG Match Making EB05 #8 build
  // replaced it there; it stays here under its old id because checkpoints
  // name it.
  "(Red/Black) Sabo - 1st Place PlayTCG EGB 2026-09-20": {
    id: "(Red/Black) Sabo - 1st Place PlayTCG EGB 2026-09-20",
    format: "standard",
    leader: "OP13-004",
    cards: {
      "EB04-007": 2,
      "OP04-016": 2,
      "OP13-007": 2,
      "OP14-096": 2,
      "OP15-088": 4,
      "OP17-080": 4,
      "OP17-082": 4,
      "OP17-083": 2,
      "OP17-084": 3,
      "OP17-086": 2,
      "OP17-087": 3,
      "OP17-089": 4,
      "OP17-093": 3,
      "OP17-095": 4,
      "OP17-096": 2,
      "OP17-119": 4,
      "ST01-011": 3,
    },
  },
  // Purple OP05-060 Monkey.D.Luffy, 1st (5-0) for "Desaparecido" at a Store
  // Battle in Italy on 1 Jul 2025, off onepiecetopdecks.com's EB-02 page. It
  // was the Leader's Community list until the 2026-09-10 Store Battle build
  // replaced it there; it stays here under its old id because checkpoints
  // name it.
  "(Purple) Monkey.D.Luffy - 1st Place Store Battle 2025-07-01": {
    id: "(Purple) Monkey.D.Luffy - 1st Place Store Battle 2025-07-01",
    format: "standard",
    leader: "OP05-060",
    cards: {
      "EB01-061": 4,
      "OP03-072": 1,
      "OP05-077": 1,
      "OP06-076": 4,
      "OP07-064": 4,
      "OP09-065": 4,
      "OP09-069": 4,
      "OP09-078": 4,
      "OP09-119": 3,
      "OP11-067": 4,
      "ST18-001": 4,
      "ST18-002": 2,
      "ST18-003": 3,
      "ST18-004": 4,
      "ST18-005": 3,
      "ST26-002": 1,
    },
  },
  // Red/Green ST30-001 Luffy & Ace, the Straw Hat rush build supplied as a
  // card list by the maintainer on 26 Sep 2026 without an event or pilot. It
  // was the Leader's one Community list until the 2026-09-19 CDMX Regional
  // build took the shelf; it stays here under its old id because the meta
  // field (`meta-decks.txt`), checkpoints and its variants name it.
  "(Red/Green) Luffy & Ace - Open OPTCG": {
    id: "(Red/Green) Luffy & Ace - Open OPTCG",
    format: "standard",
    leader: "ST30-001",
    cards: {
      "EB04-002": 4,
      "OP01-016": 4,
      "EB02-017": 4,
      "ST31-005": 4,
      "ST21-003": 1,
      "OP12-015": 4,
      "ST30-012": 4,
      "ST21-014": 4,
      "ST31-001": 4,
      "OP04-016": 4,
      "OP14-019": 2,
      "OP17-017": 4,
      "OP06-017": 1,
      "OP12-037": 3,
      "OP13-040": 2,
      "ST21-017": 1,
    },
  },
  // Blue OP17-039 Rocks.D.Xebec, supplied as a card list by the maintainer on
  // 28 Sep 2026 without an event or pilot. It was the Leader's Community list
  // until the TCG Match Making EB05 2026-11-12 #1 build replaced it there; it
  // stays here under its old id because the meta field (`meta-decks.txt`),
  // checkpoints and its variants name it.
  "(Blue) Rocks.D.Xebec - Open OPTCG": {
    id: "(Blue) Rocks.D.Xebec - Open OPTCG",
    format: "standard",
    leader: "OP17-039",
    cards: {
      "OP08-051": 3,
      "OP17-050": 4,
      "OP17-045": 4,
      "OP17-052": 3,
      "OP17-054": 4,
      "OP17-042": 2,
      "OP17-044": 2,
      "OP17-046": 4,
      "OP17-049": 4,
      "OP17-040": 4,
      "OP17-048": 4,
      "OP17-118": 4,
      "OP17-055": 4,
      "OP17-056": 4,
    },
  },
  // Red/Green OP13-001 Monkey.D.Luffy, the "Miracle Luffy" Land of Wano build
  // from OPTCG Web Sim's Miracle Luffy EB05 Guide
  // (https://optcgwebsim.com/learn/miracle-luffy-eb05-guide/, retrieved 7 Nov
  // 2026). It was the Leader's Community list until the TCG Match Making EB05
  // 2026-11-12 #2 build replaced it there; it stays here under its old id
  // because checkpoints name it.
  "(Red/Green) Monkey.D.Luffy - Miracle Luffy EB05": {
    id: "(Red/Green) Monkey.D.Luffy - Miracle Luffy EB05",
    format: "standard",
    leader: "OP13-001",
    cards: {
      "EB01-013": 4,
      "EB05-001": 4,
      "OP01-055": 3,
      "OP06-033": 4,
      "OP07-022": 4,
      "OP08-036": 2,
      "OP12-023": 4,
      "OP13-016": 4,
      "OP13-031": 4,
      "OP14-031": 4,
      "OP17-022": 1,
      "PRB02-003": 4,
      "ST30-004": 4,
      "ST32-002": 4,
    },
  },
  // Blue OP09-042 Buggy, 12th of 128 (5-2) for "Tsaams" at ChinoizeCup #124 on
  // 19 Oct 2026, off Limitless TCG's standings for the event. It was the
  // Leader's Community list until the TCG Match Making EB05 2026-11-12 #3 build
  // replaced it there; it stays here under its old id because checkpoints and
  // its variants name it.
  "(Blue) Buggy - 12th Place ChinoizeCup #124": {
    id: "(Blue) Buggy - 12th Place ChinoizeCup #124",
    format: "standard",
    leader: "OP09-042",
    cards: {
      "OP09-056": 4,
      "ST25-001": 4,
      "ST25-002": 4,
      "ST25-005": 4,
      "OP16-056": 4,
      "EB03-021": 2,
      "EB05-028": 2,
      "OP09-048": 4,
      "ST33-004": 2,
      "P-084": 2,
      "ST25-003": 4,
      "EB05-021": 4,
      "OP09-051": 4,
      "OP09-057": 4,
      "OP06-058": 2,
    },
  },
  // Green/Yellow EB05-010 Nico Robin, ranked 6th in TCG Match Making's EB05
  // Weekly Power Rankings of 5 Nov 2026. It was the Leader's Community list
  // until the 2026-11-12 ranking's #4 build replaced it there; it stays here
  // under its old id because checkpoints name it.
  "(Green/Yellow) Nico Robin - TCG Match Making EB05 #6": {
    id: "(Green/Yellow) Nico Robin - TCG Match Making EB05 #6",
    format: "standard",
    leader: "EB05-010",
    cards: {
      "EB04-018": 4,
      "EB04-058": 2,
      "EB05-016": 4,
      "EB05-050": 4,
      "EB05-052": 4,
      "EB05-055": 4,
      "OP06-115": 2,
      "OP12-112": 4,
      "OP17-022": 2,
      "OP17-102": 4,
      "OP17-107": 4,
      "OP17-109": 4,
      "OP17-112": 4,
      "OP17-114": 4,
    },
  },
  // Purple OP17-058 Kaido, the 4-0 Standard Battle win for "Angelito_1023" at
  // Sci-Fi Factory (USA, 20 Sep 2026), off onepiecetopdecks.com's OP-17 page,
  // chosen as the list nearest the field's average count for every identity. It
  // was the Leader's Community list until the TCG Match Making EB05 2026-11-12
  // #5 build replaced it there; it stays here under its old id because the meta
  // field (`meta-decks.txt`), checkpoints and its variants name it.
  "(Purple) Kaido - Open OPTCG": {
    id: "(Purple) Kaido - Open OPTCG",
    format: "standard",
    leader: "OP17-058",
    cards: {
      "EB04-032": 4,
      "OP17-075": 2,
      "OP17-073": 4,
      "OP17-074": 4,
      "OP08-074": 2,
      "EB04-031": 4,
      "EB04-030": 2,
      "OP17-061": 3,
      "OP17-065": 2,
      "OP17-062": 4,
      "OP17-063": 3,
      "ST34-004": 3,
      "OP07-077": 4,
      "OP07-076": 3,
      "OP15-078": 3,
      "OP08-077": 2,
      "OP17-076": 1,
    },
  },
  // Yellow OP05-098 Enel, ranked 3rd in TCG Match Making's OP17.5 Weekly Power
  // Rankings of 22 Oct 2026. It was the Leader's Community list until the TCG
  // Match Making EB05 2026-11-12 #6 build replaced it there; it stays here
  // under its old id because checkpoints name it.
  "(Yellow) Enel - TCG Match Making OP17.5 #3": {
    id: "(Yellow) Enel - TCG Match Making OP17.5 #3",
    format: "standard",
    leader: "OP05-098",
    cards: {
      "EB02-052": 2,
      "EB04-058": 4,
      "OP06-115": 4,
      "OP11-106": 4,
      "OP13-113": 4,
      "OP15-103": 4,
      "OP16-119": 4,
      "OP17-102": 4,
      "OP17-107": 4,
      "OP17-109": 4,
      "OP17-112": 4,
      "OP17-113": 4,
      "OP17-114": 4,
    },
  },
  // Red OP14-001 Trafalgar Law, 9th of 120 for "FenoHS" at ChinoizeCup #125 on
  // 20 Oct 2026, off Limitless TCG's standings for the event. It was the
  // Leader's Community list until the TCG Match Making EB05 2026-11-12 #8 build
  // replaced it there; it stays here under its old id because checkpoints and
  // its variants name it.
  "(Red) Trafalgar Law - 9th Place ChinoizeCup #125": {
    id: "(Red) Trafalgar Law - 9th Place ChinoizeCup #125",
    format: "standard",
    leader: "OP14-001",
    cards: {
      "OP14-010": 4,
      "OP14-013": 4,
      "OP13-007": 2,
      "OP14-004": 4,
      "OP14-011": 4,
      "EB05-006": 4,
      "OP14-006": 2,
      "OP14-002": 4,
      "PRB02-003": 4,
      "OP14-014": 2,
      "EB05-001": 4,
      "OP09-009": 2,
      "OP14-009": 3,
      "OP17-005": 3,
      "OP14-019": 4,
    },
  },
  // Red/Black OP13-004 Sabo, ranked 8th in TCG Match Making's EB05 Weekly Power
  // Rankings of 5 Nov 2026. It was the Leader's Community list until the
  // 2026-11-12 ranking's #10 build replaced it there; it stays here under its
  // old id because checkpoints name it.
  "(Red/Black) Sabo - TCG Match Making EB05 #8": {
    id: "(Red/Black) Sabo - TCG Match Making EB05 #8",
    format: "standard",
    leader: "OP13-004",
    cards: {
      "EB05-046": 4,
      "EB05-047": 4,
      "OP04-016": 1,
      "OP15-088": 3,
      "OP17-080": 4,
      "OP17-082": 4,
      "OP17-083": 2,
      "OP17-084": 2,
      "OP17-086": 2,
      "OP17-087": 4,
      "OP17-089": 4,
      "OP17-093": 4,
      "OP17-095": 4,
      "OP17-096": 2,
      "OP17-119": 3,
      "ST01-011": 3,
    },
  },
  // Purple/Yellow OP12-061 Donquixote Rosinante, 2nd of 120 (6-1) for
  // FlyestRaven at [EB05] ChinoizeCup #125 on 20 Oct 2026, an online event that
  // allowed EB-05 ahead of its release, off Limitless TCG's standings
  // (https://play.limitlesstcg.com/tournament/6ad092328a8383117e3ec30c/standings).
  // It is the Leader's best-measured build of the pool it was measured in,
  // but the TCG Match Making EB05 2026-11-12 #9 list holds the Leader's
  // Community slot; this one stays here under its ChinoizeCup id because its
  // variants name it.
  "(Purple/Yellow) Donquixote Rosinante - 2nd Place ChinoizeCup #125": {
    id: "(Purple/Yellow) Donquixote Rosinante - 2nd Place ChinoizeCup #125",
    format: "standard",
    leader: "OP12-061",
    cards: {
      "EB03-062": 1,
      "EB04-038": 4,
      "EB04-058": 4,
      "EB05-034": 2,
      "EB05-040": 4,
      "OP07-076": 1,
      "OP10-065": 4,
      "OP12-115": 4,
      "OP13-076": 1,
      "OP15-078": 4,
      "OP16-064": 2,
      "OP16-065": 4,
      "OP16-078": 4,
      "P-088": 4,
      "P-093": 4,
      "ST10-010": 3,
    },
  },
  // Red/Black OP11-001 Koby, 2nd (9-3) for "Tridtigger" at a Bandai Regional
  // Final in Indonesia on 22 Aug 2026, off onepiecetopdecks.com's Japan OP-17
  // page. It was the Leader's Community list until the Wolverhampton Regional
  // top-16 build replaced it there; it stays here under its old id because
  // checkpoints and its variants name it.
  "(Red/Black) Koby - 2nd Place Indonesia Regional Final": {
    id: "(Red/Black) Koby - 2nd Place Indonesia Regional Final",
    format: "standard",
    leader: "OP11-001",
    cards: {
      "EB03-008": 4,
      "EB03-041": 4,
      "EB04-003": 2,
      "EB04-044": 4,
      "EB04-047": 4,
      "OP11-004": 4,
      "OP11-008": 4,
      "OP11-013": 1,
      "OP11-082": 4,
      "OP11-092": 4,
      "OP11-096": 3,
      "OP11-097": 4,
      "OP11-099": 4,
      "OP13-007": 2,
      "OP13-020": 1,
      "PRB02-001": 1,
    },
  },
  // Red OP16-001 Portgas.D.Ace, the Whitebeard Pirates build supplied as a
  // card list by the maintainer on 28 Sep 2026 without an event or pilot. It
  // was the Leader's Community list until the FlameFlame build replaced it
  // there; it stays here under its old id because the meta field,
  // checkpoints and its variants name it.
  "(Red) Portgas.D.Ace - Open OPTCG": {
    id: "(Red) Portgas.D.Ace - Open OPTCG",
    format: "standard",
    leader: "OP16-001",
    cards: {
      "EB01-002": 2,
      "OP10-005": 3,
      "OP13-016": 4,
      "OP16-003": 3,
      "OP16-004": 4,
      "OP16-011": 3,
      "OP16-014": 3,
      "OP16-015": 4,
      "OP16-017": 4,
      "OP16-021": 4,
      "OP16-118": 4,
      "OP17-005": 3,
      "OP17-006": 4,
      "OP17-016": 2,
      "OP17-017": 3,
    },
  },
  // Green/Purple OP18-021 Franky, the "Straw Hat package" build content
  // creator Sunny_OPTCG tested in a YouTube video on 16 Sep 2026
  // (https://www.youtube.com/watch?v=VBPnhuFmRE8), before most of OP-18's
  // support for this Leader was revealed: ST-18 purple Straw Hats, EB02-041
  // Merry Go and OP05-040 Birdcage around four OP18-078 Mini-Merry. It was the
  // Leader's Community list until the Open OPTCG build replaced it there; it
  // stays here under its old id because checkpoints name it.
  "(Green/Purple) Franky - Sunny_OPTCG OP-18 Pre-release": {
    id: "(Green/Purple) Franky - Sunny_OPTCG OP-18 Pre-release",
    format: "standard",
    leader: "OP18-021",
    cards: {
      "EB02-017": 4,
      "EB02-041": 4,
      "OP05-040": 4,
      "OP07-064": 4,
      "OP09-078": 4,
      "OP17-022": 3,
      "OP17-023": 2,
      "OP17-074": 2,
      "OP18-078": 4,
      "PRB02-012": 4,
      "ST18-001": 4,
      "ST18-003": 4,
      "ST18-004": 3,
      "ST18-005": 4,
    },
  },
  // Green OP18-022 Monkey.D.Luffy, not a person's build: the "control" list
  // OPTCG Deck Explorer's automated deck builder made from the OP-18 cards
  // revealed by 14 Nov 2026 (https://optcgdeckexplorer.com/, NEWLISTS entry
  // "OP18-022"; https://optcgdeckexplorer.com/guides/OP18-022/), a DON!!-ramp
  // midrange deck without the Leader's OP-18 restand package. It was the
  // Leader's Community list until the DuelVoyager weekly list replaced it
  // there; it stays here under its old id because checkpoints name it.
  "(Green) Monkey.D.Luffy - OPTCG Deck Explorer OP-18 Pre-release": {
    id: "(Green) Monkey.D.Luffy - OPTCG Deck Explorer OP-18 Pre-release",
    format: "standard",
    leader: "OP18-022",
    cards: {
      "EB02-017": 4,
      "EB04-018": 4,
      "OP08-023": 4,
      "OP12-029": 4,
      "OP13-027": 4,
      "OP13-031": 2,
      "OP13-034": 2,
      "OP13-037": 2,
      "OP14-022": 2,
      "OP18-027": 3,
      "OP18-029": 4,
      "OP18-030": 3,
      "P-102": 4,
      "PRB02-006": 4,
      "ST30-012": 4,
    },
  },
  // Blue OP18-041 Ms. All Sunday, the pre-release {Baroque Works} build Card
  // Kaizoku published on 10 Nov 2026 through its deck builder, whose URL
  // encodes the list (https://www.cardkaizoku.com/deckbuilder?deck=1xOP18-041%7C4xOP09-056%7C4xOP16-056%7C4xOP18-044%7C4xOP18-046%7C2xOP18-047%7C4xOP18-048%7C4xOP18-049%7C4xOP18-050%7C4xOP18-051%7C4xOP18-052%7C4xOP18-053%7C4xOP18-054%7C4xOP18-059&rotation=1&game=onepiece).
  // It was the Leader's Community list until the ChinoizeCup #136 list
  // replaced it there; it stays here under its old id because checkpoints
  // name it.
  "(Blue) Ms. All Sunday - Card Kaizoku OP-18 Pre-release": {
    id: "(Blue) Ms. All Sunday - Card Kaizoku OP-18 Pre-release",
    format: "standard",
    leader: "OP18-041",
    cards: {
      "OP09-056": 4,
      "OP16-056": 4,
      "OP18-044": 4,
      "OP18-046": 4,
      "OP18-047": 2,
      "OP18-048": 4,
      "OP18-049": 4,
      "OP18-050": 4,
      "OP18-051": 4,
      "OP18-052": 4,
      "OP18-053": 4,
      "OP18-054": 4,
      "OP18-059": 4,
    },
  },
  // Yellow OP10-099 Eustass"Captain"Kid, the list pilot "Ssjrose" registered
  // for [OP17] ChinoizeCup #104 on 1 Sep 2026 (dropped at 0-2, so no placing),
  // off Limitless TCG's standings for the event. It was the Leader's Community
  // list until the ChinoizeCup #94 winner replaced it there; it stays here
  // under its old id because checkpoints name it.
  "(Yellow) Eustass Kid - ChinoizeCup #104": {
    id: "(Yellow) Eustass Kid - ChinoizeCup #104",
    format: "standard",
    leader: "OP10-099",
    cards: {
      "EB04-058": 4,
      "OP10-112": 4,
      "OP14-102": 4,
      "OP14-110": 4,
      "OP14-111": 4,
      "OP15-119": 3,
      "OP16-119": 4,
      "OP17-109": 4,
      "OP17-114": 3,
      "P-088": 4,
      "ST36-002": 4,
      "ST36-003": 4,
      "ST36-005": 4,
    },
  },
  // Red OP14-001 Trafalgar Law, ranked 8th in TCG Match Making's EB05 Weekly
  // Power Rankings of 12 Nov 2026. It was the Leader's Community list until
  // Kuranoo Narumi's TCGplayer EB-05 list replaced it there; it stays here
  // under its old id because the top-ten meta field and checkpoints name it.
  "(Red) Trafalgar Law - TCG Match Making EB05 2026-11-12 #8": {
    id: "(Red) Trafalgar Law - TCG Match Making EB05 2026-11-12 #8",
    format: "standard",
    leader: "OP14-001",
    cards: {
      "EB04-005": 2,
      "EB05-001": 4,
      "EB05-006": 2,
      "OP09-118": 1,
      "OP10-019": 1,
      "OP14-002": 4,
      "OP14-004": 2,
      "OP14-005": 2,
      "OP14-007": 2,
      "OP14-009": 4,
      "OP14-010": 2,
      "OP14-011": 3,
      "OP14-013": 4,
      "OP14-014": 4,
      "OP14-015": 4,
      "OP14-019": 2,
      "OP15-009": 2,
      "OP17-005": 3,
      "PRB02-003": 2,
    },
  },
  // Red OP09-001 Shanks, 1st for Gustavo Mejía at a Store Battle in Panama on
  // 29 Jun 2026, off onepiecetopdecks.com's OP-16 page. It was the Leader's
  // Community list until the 13 Jun 2026 Store Battle winner replaced it
  // there; it stays here under its old id because checkpoints name it.
  "(Red) Shanks - 1st Place Store Battle 2026-06-29": {
    id: "(Red) Shanks - 1st Place Store Battle 2026-06-29",
    format: "standard",
    leader: "OP09-001",
    cards: {
      "OP06-007": 3,
      "OP09-002": 4,
      "OP09-004": 3,
      "OP09-009": 4,
      "OP09-011": 4,
      "OP09-015": 3,
      "OP09-020": 3,
      "OP12-008": 4,
      "OP13-007": 4,
      "OP16-012": 4,
      "PRB02-001": 3,
      "PRB02-002": 3,
      "PRB02-003": 2,
      "ST23-001": 2,
      "ST23-002": 4,
    },
  },
  // Black OP17-079 Monkey.D.Luffy, the Elbaph giants build supplied as a card
  // list by the maintainer on 26 Sep 2026 without an event or pilot. It was
  // the Leader's Community list until the maintainer's build of 23 Nov 2026
  // replaced it there; it stays here under its old id because the meta field
  // (`meta-decks.txt`), checkpoints and its variants name it.
  "(Black) Monkey.D.Luffy - Open OPTCG": {
    id: "(Black) Monkey.D.Luffy - Open OPTCG",
    format: "standard",
    leader: "OP17-079",
    cards: {
      "OP15-088": 4,
      "OP15-092": 1,
      "OP17-080": 4,
      "OP17-081": 4,
      "OP17-082": 4,
      "OP17-084": 2,
      "OP17-086": 4,
      "OP17-087": 4,
      "OP17-089": 4,
      "OP17-093": 3,
      "OP17-094": 4,
      "OP17-095": 4,
      "OP17-096": 1,
      "OP17-119": 4,
      "ST14-017": 3,
    },
  },
  // Green OP18-022 Monkey.D.Luffy, the reset build BerryTCG shared on
  // DuelVoyager as the 2nd-place list of a DuelVoyager online weekly on 3 Nov
  // 2026 (https://www.duelvoyager.com/deck/view/nw5aki09O9IE). It was the
  // Leader's Community list until the ChinoizeCup #136 list replaced it
  // there; it stays here under its old id because checkpoints and its
  // variants name it.
  "(Green) Monkey.D.Luffy - 2nd Place DuelVoyager Weekly 2026-11-03": {
    id: "(Green) Monkey.D.Luffy - 2nd Place DuelVoyager Weekly 2026-11-03",
    format: "standard",
    leader: "OP18-022",
    cards: {
      "EB02-017": 4,
      "EB04-018": 4,
      "OP12-037": 2,
      "OP14-031": 4,
      "OP14-033": 4,
      "OP17-029": 4,
      "OP18-027": 4,
      "OP18-030": 4,
      "OP18-031": 4,
      "OP18-036": 4,
      "OP18-037": 4,
      "OP18-038": 4,
      "OP18-118": 4,
    },
  },
  // The ten lists in TCG Match Making's OP18 Weekly Power Rankings of 26
  // Nov 2026, published on Patreon: each the best build of one Leader. Nine
  // are entered as `<its shipped list> ~ TCGMM OP18 Nov 26`, so `best_variants`
  // plays each against the shipped list it would replace on the same games and
  // a build that clears 2 SE can become that Leader's Community list. They are
  // in the pool so the model plays the meta it will meet. The tenth, ST10-002
  // Luffy, is below.
  "(Blue) Rocks.D.Xebec - TCG Match Making EB05 2026-11-12 #1 ~ TCGMM OP18 Nov 26":
    {
      id: "(Blue) Rocks.D.Xebec - TCG Match Making EB05 2026-11-12 #1 ~ TCGMM OP18 Nov 26",
      format: "standard",
      leader: "OP17-039",
      cards: {
        "OP08-051": 4,
        "OP17-050": 2,
        "OP17-045": 4,
        "OP17-052": 4,
        "OP17-054": 4,
        "EB05-028": 1,
        "OP17-042": 3,
        "OP17-046": 4,
        "OP17-049": 4,
        "OP17-040": 4,
        "OP17-048": 4,
        "OP17-118": 4,
        "OP17-055": 4,
        "OP17-056": 4,
      },
    },
  "(Blue) Buggy - TCG Match Making EB05 2026-11-12 #3 ~ TCGMM OP18 Nov 26": {
    id: "(Blue) Buggy - TCG Match Making EB05 2026-11-12 #3 ~ TCGMM OP18 Nov 26",
    format: "standard",
    leader: "OP09-042",
    cards: {
      "OP09-056": 4,
      "OP16-054": 3,
      "OP18-047": 2,
      "OP16-056": 4,
      "ST25-001": 4,
      "ST25-002": 4,
      "ST25-005": 4,
      "OP09-048": 4,
      "ST33-004": 2,
      "ST25-003": 4,
      "EB05-021": 4,
      "OP09-051": 3,
      "OP09-057": 4,
      "OP16-058": 2,
      "EB02-031": 2,
    },
  },
  "(Purple/Black) Saint Gunko - heartpiratestcg OP-18 Pre-release ~ TCGMM OP18 Nov 26":
    {
      id: "(Purple/Black) Saint Gunko - heartpiratestcg OP-18 Pre-release ~ TCGMM OP18 Nov 26",
      format: "standard",
      leader: "OP18-060",
      cards: {
        "OP18-064": 4,
        "OP05-119": 1,
        "OP18-065": 2,
        "OP18-084": 4,
        "OP18-085": 4,
        "OP18-083": 4,
        "OP18-088": 4,
        "OP18-119": 4,
        "OP18-093": 5,
        "OP15-077": 2,
        "OP15-078": 4,
        "OP18-095": 4,
        "OP18-096": 4,
        "OP18-097": 4,
      },
    },
  "(Red/Green) Monkey.D.Luffy - TCG Match Making EB05 2026-11-12 #2 ~ TCGMM OP18 Nov 26":
    {
      id: "(Red/Green) Monkey.D.Luffy - TCG Match Making EB05 2026-11-12 #2 ~ TCGMM OP18 Nov 26",
      format: "standard",
      leader: "OP13-001",
      cards: {
        "EB04-002": 4,
        "OP01-016": 4,
        "OP15-009": 4,
        "EB04-007": 4,
        "EB02-017": 4,
        "OP18-026": 4,
        "OP18-031": 4,
        "OP13-027": 4,
        "OP18-027": 2,
        "OP15-032": 1,
        "OP18-118": 4,
        "OP04-016": 1,
        "OP12-037": 2,
        "OP05-038": 4,
        "ST31-005": 4,
      },
    },
  "(Black/Yellow) Spandam - tinkerer OP-18 Pre-release ~ TCGMM OP18 Nov 26": {
    id: "(Black/Yellow) Spandam - tinkerer OP-18 Pre-release ~ TCGMM OP18 Nov 26",
    format: "standard",
    leader: "OP18-079",
    cards: {
      "P-100": 2,
      "OP18-105": 4,
      "OP17-109": 4,
      "EB04-058": 2,
      "OP18-109": 4,
      "OP18-100": 4,
      "OP18-103": 4,
      "OP18-098": 1,
      "OP18-099": 4,
      "OP18-104": 1,
      "OP18-106": 1,
      "OP18-111": 1,
      "OP18-112": 1,
      "OP16-119": 4,
      "OP18-113": 2,
      "OP18-116": 3,
      "OP09-117": 3,
      "OP16-116": 2,
      "OP18-117": 3,
    },
  },
  "(Red) Trafalgar Law - TCGplayer EB-05 Heroines Vol.2 ~ TCGMM OP18 Nov 26": {
    id: "(Red) Trafalgar Law - TCGplayer EB-05 Heroines Vol.2 ~ TCGMM OP18 Nov 26",
    format: "standard",
    leader: "OP14-001",
    cards: {
      "OP14-010": 4,
      "OP14-013": 4,
      "OP15-009": 3,
      "EB05-006": 3,
      "OP14-004": 4,
      "OP14-011": 2,
      "OP14-002": 4,
      "OP14-014": 3,
      "PRB02-003": 4,
      "EB05-001": 4,
      "OP14-007": 2,
      "EB04-007": 2,
      "OP14-015": 1,
      "OP14-009": 3,
      "OP17-005": 3,
      "OP14-019": 4,
    },
  },
  "(Purple) Enel - 2nd Place ChinoizeCup 2026-08-25 ~ TCGMM OP18 Nov 26": {
    id: "(Purple) Enel - 2nd Place ChinoizeCup 2026-08-25 ~ TCGMM OP18 Nov 26",
    format: "standard",
    leader: "OP15-058",
    cards: {
      "OP12-071": 4,
      "OP15-061": 4,
      "OP15-066": 4,
      "OP15-067": 4,
      "OP10-067": 2,
      "OP18-064": 4,
      "OP15-060": 1,
      "OP15-118": 4,
      "OP15-074": 4,
      "OP15-075": 4,
      "OP15-076": 4,
      "OP15-077": 4,
      "OP15-078": 4,
      "OP05-077": 3,
    },
  },
  "(Red/Black) Sabo - TCG Match Making EB05 2026-11-12 #10 ~ TCGMM OP18 Nov 26":
    {
      id: "(Red/Black) Sabo - TCG Match Making EB05 2026-11-12 #10 ~ TCGMM OP18 Nov 26",
      format: "standard",
      leader: "OP13-004",
      cards: {
        "ST01-011": 2,
        "EB04-007": 2,
        "OP17-084": 2,
        "OP17-080": 4,
        "OP17-082": 3,
        "OP17-083": 2,
        "OP17-087": 4,
        "OP17-095": 4,
        "OP18-092": 4,
        "EB05-046": 2,
        "EB05-047": 4,
        "OP17-089": 4,
        "OP15-088": 2,
        "OP17-119": 4,
        "OP17-093": 3,
        "OP04-016": 2,
        "OP17-096": 2,
      },
    },
  "(Red/Green) Luffy & Ace - 2nd Place CDMX Regional 2026-09-19 ~ TCGMM OP18 Nov 26":
    {
      id: "(Red/Green) Luffy & Ace - 2nd Place CDMX Regional 2026-09-19 ~ TCGMM OP18 Nov 26",
      format: "standard",
      leader: "ST30-001",
      cards: {
        "EB04-002": 2,
        "OP01-016": 4,
        "OP12-015": 4,
        "ST21-014": 4,
        "ST31-001": 4,
        "EB02-017": 4,
        "OP18-031": 2,
        "ST30-012": 2,
        "OP15-032": 2,
        "OP04-016": 3,
        "OP17-017": 4,
        "OP06-018": 2,
        "OP12-037": 2,
        "OP13-040": 3,
        "OP18-038": 4,
        "ST31-005": 4,
      },
    },
  // Red/Purple ST10-002 Monkey.D.Luffy, 4th in the same ranking. The app
  // offers no list for this Leader, so this one is not a `~` variant of
  // anything: it is trained on, but shipping it needs a shelf of its own.
  "tcgmm-st10-luffy-nov26": {
    id: "tcgmm-st10-luffy-nov26",
    format: "standard",
    leader: "ST10-002",
    cards: {
      "EB04-002": 4,
      "OP01-016": 4,
      "ST21-003": 4,
      "EB04-007": 4,
      "EB05-033": 4,
      "OP05-067": 4,
      "OP17-074": 4,
      "ST18-001": 1,
      "EB01-061": 4,
      "P-107": 2,
      "OP05-119": 3,
      "OP15-078": 4,
      "OP09-078": 4,
      "ST31-005": 4,
    },
  },
  // The ten lists in TCG Match Making's OP18 Weekly Power Rankings of 3
  // Dec 2026, published on Patreon. They join the November lists in the pool and
  // in `best_variants`; ST10-002 is measured against its November training-only
  // list because the app has no shipped list for that Leader.
  "(Blue) Rocks.D.Xebec - TCG Match Making EB05 2026-11-12 #1 ~ TCGMM OP18 Dec 03":
    {
      id: "(Blue) Rocks.D.Xebec - TCG Match Making EB05 2026-11-12 #1 ~ TCGMM OP18 Dec 03",
      format: "standard",
      leader: "OP17-039",
      cards: {
        "OP08-051": 4,
        "OP16-056": 1,
        "OP17-040": 4,
        "OP17-042": 3,
        "OP17-044": 2,
        "OP17-045": 4,
        "OP17-046": 4,
        "OP17-048": 4,
        "OP17-049": 4,
        "OP17-052": 4,
        "OP17-054": 4,
        "OP17-055": 4,
        "OP17-056": 4,
        "OP17-118": 4,
      },
    },
  "(Blue) Buggy - TCG Match Making EB05 2026-11-12 #3 ~ TCGMM OP18 Dec 03": {
    id: "(Blue) Buggy - TCG Match Making EB05 2026-11-12 #3 ~ TCGMM OP18 Dec 03",
    format: "standard",
    leader: "OP09-042",
    cards: {
      "EB05-021": 4,
      "OP09-048": 4,
      "OP09-051": 3,
      "OP09-056": 4,
      "OP09-057": 4,
      "OP12-049": 4,
      "OP16-056": 4,
      "OP16-058": 3,
      "OP18-047": 4,
      "OP18-051": 1,
      "OP18-053": 1,
      "OP18-059": 1,
      "P-084": 1,
      "ST25-002": 4,
      "ST25-003": 4,
      "ST25-005": 4,
    },
  },
  "(Purple/Black) Saint Gunko - heartpiratestcg OP-18 Pre-release ~ TCGMM OP18 Dec 03":
    {
      id: "(Purple/Black) Saint Gunko - heartpiratestcg OP-18 Pre-release ~ TCGMM OP18 Dec 03",
      format: "standard",
      leader: "OP18-060",
      cards: {
        "OP13-076": 2,
        "OP15-078": 4,
        "OP18-064": 4,
        "OP18-065": 2,
        "OP18-083": 4,
        "OP18-084": 4,
        "OP18-085": 4,
        "OP18-088": 4,
        "OP18-093": 6,
        "OP18-095": 4,
        "OP18-096": 4,
        "OP18-097": 4,
        "OP18-119": 4,
      },
    },
  "(Red) Trafalgar Law - TCGplayer EB-05 Heroines Vol.2 ~ TCGMM OP18 Dec 03": {
    id: "(Red) Trafalgar Law - TCGplayer EB-05 Heroines Vol.2 ~ TCGMM OP18 Dec 03",
    format: "standard",
    leader: "OP14-001",
    cards: {
      "EB05-001": 4,
      "EB05-006": 1,
      "OP04-016": 1,
      "OP14-002": 4,
      "OP14-004": 4,
      "OP14-007": 2,
      "OP14-009": 3,
      "OP14-011": 4,
      "OP14-013": 4,
      "OP14-014": 2,
      "OP14-015": 2,
      "OP14-019": 4,
      "OP15-009": 3,
      "OP17-005": 3,
      "OP17-016": 2,
      "OP18-011": 3,
      "PRB02-003": 4,
    },
  },
  "(Green/Purple) Franky - Open OPTCG ~ TCGMM OP18 Dec 03": {
    id: "(Green/Purple) Franky - Open OPTCG ~ TCGMM OP18 Dec 03",
    format: "standard",
    leader: "OP18-021",
    cards: {
      "EB02-017": 4,
      "EB02-035": 4,
      "EB02-061": 1,
      "OP09-078": 3,
      "OP15-032": 1,
      "OP15-078": 2,
      "OP18-027": 2,
      "OP18-031": 3,
      "OP18-034": 4,
      "OP18-038": 3,
      "OP18-061": 4,
      "OP18-072": 4,
      "OP18-075": 4,
      "OP18-076": 4,
      "OP18-077": 4,
      "OP18-078": 3,
    },
  },
  "(Black/Yellow) Spandam - tinkerer OP-18 Pre-release ~ TCGMM OP18 Dec 03": {
    id: "(Black/Yellow) Spandam - tinkerer OP-18 Pre-release ~ TCGMM OP18 Dec 03",
    format: "standard",
    leader: "OP18-079",
    cards: {
      "EB04-058": 4,
      "OP16-119": 4,
      "OP18-098": 1,
      "OP18-099": 4,
      "OP18-100": 4,
      "OP18-103": 4,
      "OP18-104": 1,
      "OP18-105": 4,
      "OP18-106": 1,
      "OP18-108": 4,
      "OP18-109": 4,
      "OP18-110": 4,
      "OP18-111": 1,
      "OP18-112": 1,
      "OP18-113": 4,
      "OP18-116": 3,
      "OP18-117": 2,
    },
  },
  "tcgmm-st10-luffy-nov26 ~ TCGMM OP18 Dec 03": {
    id: "tcgmm-st10-luffy-nov26 ~ TCGMM OP18 Dec 03",
    format: "standard",
    leader: "ST10-002",
    cards: {
      "EB01-061": 4,
      "EB04-002": 4,
      "EB04-007": 4,
      "EB05-033": 4,
      "OP01-016": 4,
      "OP05-067": 4,
      "OP05-119": 4,
      "OP07-076": 1,
      "OP09-078": 4,
      "OP15-078": 3,
      "OP17-074": 4,
      "P-107": 2,
      "ST18-001": 2,
      "ST21-003": 2,
      "ST31-005": 4,
    },
  },
  "(Purple) Enel - 2nd Place ChinoizeCup 2026-08-25 ~ TCGMM OP18 Dec 03": {
    id: "(Purple) Enel - 2nd Place ChinoizeCup 2026-08-25 ~ TCGMM OP18 Dec 03",
    format: "standard",
    leader: "OP15-058",
    cards: {
      "OP05-077": 3,
      "OP09-072": 2,
      "OP10-067": 1,
      "OP12-071": 4,
      "OP13-076": 1,
      "OP15-060": 1,
      "OP15-061": 4,
      "OP15-066": 3,
      "OP15-067": 4,
      "OP15-074": 4,
      "OP15-075": 4,
      "OP15-076": 4,
      "OP15-077": 4,
      "OP15-078": 4,
      "OP15-118": 4,
      "ST10-010": 3,
    },
  },
  "(Red/Black) Sabo - TCG Match Making EB05 2026-11-12 #10 ~ TCGMM OP18 Dec 03":
    {
      id: "(Red/Black) Sabo - TCG Match Making EB05 2026-11-12 #10 ~ TCGMM OP18 Dec 03",
      format: "standard",
      leader: "OP13-004",
      cards: {
        "EB04-007": 2,
        "EB05-009": 3,
        "EB05-046": 2,
        "EB05-047": 4,
        "OP01-016": 2,
        "OP13-007": 3,
        "OP15-088": 2,
        "OP17-080": 4,
        "OP17-082": 4,
        "OP17-083": 1,
        "OP17-084": 2,
        "OP17-087": 4,
        "OP17-089": 4,
        "OP17-093": 3,
        "OP17-095": 4,
        "OP17-119": 3,
        "OP18-092": 3,
      },
    },
  "(Red/Green) Monkey.D.Luffy - TCG Match Making EB05 2026-11-12 #2 ~ TCGMM OP18 Dec 03":
    {
      id: "(Red/Green) Monkey.D.Luffy - TCG Match Making EB05 2026-11-12 #2 ~ TCGMM OP18 Dec 03",
      format: "standard",
      leader: "OP13-001",
      cards: {
        "EB02-017": 4,
        "EB04-002": 4,
        "EB04-007": 4,
        "EB04-018": 2,
        "OP05-038": 2,
        "OP08-036": 4,
        "OP13-027": 4,
        "OP14-022": 3,
        "OP14-031": 4,
        "OP15-009": 4,
        "OP18-031": 4,
        "OP18-034": 4,
        "OP18-118": 3,
        "ST31-005": 4,
      },
    },
  // Green/Purple OP18-021 Franky, the maintainer's build supplied as a card
  // list on 30 Nov 2026 without an event or pilot: three of the Leader's
  // 5-cost Stages (OP18-075, OP18-076, OP18-078), OP18-061 Iceburg to find
  // them, the 6-cost bodies those Stages set active (EB02-061, OP18-034)
  // and three cheap Events (OP09-078, OP15-078, OP18-038). Its id is its
  // base's plus " ~ ", so `best_variants` plays it against the shipped
  // Open OPTCG list on the same games, and it becomes that Leader's
  // Community list if it clears 2 SE.
  "(Green/Purple) Franky - Open OPTCG ~ maintainer's build 2": {
    id: "(Green/Purple) Franky - Open OPTCG ~ maintainer's build 2",
    format: "standard",
    leader: "OP18-021",
    cards: {
      "EB02-017": 4,
      "EB02-035": 4,
      "EB02-061": 2,
      "OP09-078": 4,
      "OP15-078": 4,
      "OP18-027": 4,
      "OP18-034": 4,
      "OP18-038": 4,
      "OP18-061": 4,
      "OP18-075": 4,
      "OP18-076": 4,
      "OP18-078": 4,
      "PRB02-005": 4,
    },
  },
};

/**
 * Scratch lists for one run -- a list A/B's variants -- from the JSON file
 * `SYS1_EXTRA_DECKS` names ({id: {id, leader, cards}}). The bridge workers
 * inherit the variable, so every tool that resolves a deck sees them, and a
 * variant never has to be written into this file and taken out again.
 */
const extra = process.env.SYS1_EXTRA_DECKS;
const TRAINING_ONLY_DECKS: Record<string, DeckManifest> = {
  ...LISTS,
  ...SCANNED_LISTS,
  ...(extra
    ? (JSON.parse(readFileSync(extra, "utf8")) as Record<string, DeckManifest>)
    : {}),
};

/**
 * `SYS1_EXTRA_DECKS_ONLY=1` makes the extra decks the whole pool: a run in a
 * format of its own -- sealed, where both seats are 40-card decks under the
 * sealed Leader -- must never be paired against a constructed list.
 */
const extraOnly = Boolean(extra) && process.env.SYS1_EXTRA_DECKS_ONLY === "1";

export const TRAINING_DECK_IDS: readonly string[] = extraOnly
  ? Object.keys(JSON.parse(readFileSync(extra!, "utf8")) as object)
  : [...SELECTABLE_DECK_IDS, ...Object.keys(TRAINING_ONLY_DECKS)];

/** Each variant (`deck-variants.ts`) as a manifest under its base's Leader, by id. */
const VARIANTS: Record<string, { base: string; manifest: DeckManifest }> = {};
for (const variant of [...DECK_VARIANTS, ...SCANNED_VARIANTS]) {
  const id = variantId(variant);
  const leader = (
    TRAINING_ONLY_DECKS[variant.base] ?? deckManifests[variant.base]
  )?.leader;
  if (!leader)
    throw new Error(`deck variant ${id}: no training deck ${variant.base}`);
  VARIANTS[id] = {
    base: variant.base,
    manifest: { id, leader, cards: { ...variant.cards } },
  };
}

/** Variant ids by base deck, for training to draw from (`--variant-share`). */
export const TRAINING_DECK_VARIANTS: Readonly<Record<string, string[]>> =
  Object.entries(VARIANTS).reduce<Record<string, string[]>>(
    (out, [id, { base }]) => ({ ...out, [base]: [...(out[base] ?? []), id] }),
    {},
  );

/** The training deck a deck id belongs to: itself, or a variant's base. */
export function trainingBase(deckId: string): string {
  return VARIANTS[deckId]?.base ?? deckId;
}

/** A deck's list, from the catalog, the training-only lists or the variants. */
export function trainingManifest(deckId: string): DeckManifest | undefined {
  return (
    VARIANTS[deckId]?.manifest ??
    TRAINING_ONLY_DECKS[deckId] ??
    deckManifests[deckId]
  );
}

export function resolveTrainingDeck(deckId: string): ResolvedDeck {
  return resolveDeck(
    deckId,
    VARIANTS[deckId]?.manifest ?? TRAINING_ONLY_DECKS[deckId],
  );
}

/** A variant is piloted by its base deck's rules agent. */
export function createTrainingRulesAgent(deckId: string): Agent {
  const base = trainingBase(deckId);
  const manifest = TRAINING_ONLY_DECKS[base];
  return manifest
    ? new RegistryRulesAgent(manifest.leader)
    : createRulesAgent(base);
}

/** A training-only list is somebody's build, so it plays in "featured". */
export function trainingDeckDivision(deckId: string): DeckDivision {
  const base = trainingBase(deckId);
  return TRAINING_ONLY_DECKS[base] ? "featured" : deckDivision(base);
}
