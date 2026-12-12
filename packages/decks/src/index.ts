import { requireKnownCard, type DeckFormat } from "@one-piece-sim/cards";
import type { RecordedShuffles, ResolvedDeck } from "@one-piece-sim/protocol";
import { formatDeckManifests } from "./generated.js";
import { deckBuild, deckBuildManifest } from "./deck-builds.js";
import { op16EnelManifest } from "./op16-enel-manifest.js";
import { op16SengokuManifest } from "./op16-sengoku-manifest.js";
import { op16NamiManifest } from "./op16-nami-manifest.js";
import { op16TeachManifest } from "./op16-teach-manifest.js";
import { op13SaboTcgmmManifest } from "./op13-sabo-tcgmm-manifest.js";
import { op17ShanksManifest } from "./op17-shanks-manifest.js";
import { op17XebecManifest } from "./op17-xebec-manifest.js";
import { op17KaidoManifest } from "./op17-kaido-manifest.js";
import { op17KaidoTcgmmManifest } from "./op17-kaido-tcgmm-manifest.js";
import { op17LuffyManifest } from "./op17-luffy-manifest.js";
import { op17LuffyOpenManifest } from "./op17-luffy-open-manifest.js";
import { st33KuzanTournamentManifest } from "./st33-kuzan-tournament-manifest.js";
import { op06ReijuRegionalManifest } from "./op06-reiju-regional-manifest.js";
import { op17XebecTcgmmManifest } from "./op17-xebec-tcgmm-manifest.js";
import { op08PuddingManifest } from "./op08-pudding-manifest.js";
import { op12ZoroManifest } from "./op12-zoro-manifest.js";
import { op16AceManifest } from "./op16-ace-manifest.js";
import { op06YamatoManifest } from "./op06-yamato-manifest.js";
import { eb04BonneyManifest } from "./eb04-bonney-manifest.js";
import { op09RobinManifest } from "./op09-robin-manifest.js";
import { op17NewgateManifest } from "./op17-newgate-manifest.js";
import { op15KriegManifest } from "./op15-krieg-manifest.js";
import { op17LinlinManifest } from "./op17-linlin-manifest.js";
import { op15LucyManifest } from "./op15-lucy-manifest.js";
import { op15BrookManifest } from "./op15-brook-manifest.js";
import { op15RebeccaManifest } from "./op15-rebecca-manifest.js";
import { op13ImuManifest } from "./op13-imu-manifest.js";
import { op13RogerManifest } from "./op13-roger-manifest.js";
import { op15LuffyManifest } from "./op15-luffy-manifest.js";
import { eb03ViviManifest } from "./eb03-vivi-manifest.js";
import { op14LawManifest } from "./op14-law-manifest.js";
import { op14HancockManifest } from "./op14-hancock-manifest.js";
import { op14HancockTournamentManifest } from "./op14-hancock-tournament-manifest.js";
import { st29LuffyTournamentManifest } from "./st29-luffy-tournament-manifest.js";
import { op11KatakuriTournamentManifest } from "./op11-katakuri-tournament-manifest.js";
import { op05LuffyStoreBattle2026Manifest } from "./op05-luffy-store-battle-2026-manifest.js";
import { op10KidChinoizeManifest } from "./op10-kid-chinoize-manifest.js";
import { op11ShirahoshiTournamentManifest } from "./op11-shirahoshi-tournament-manifest.js";
import { op12SanjiTournamentManifest } from "./op12-sanji-tournament-manifest.js";
import { op06YamatoTournamentManifest } from "./op06-yamato-tournament-manifest.js";
import { op07VegapunkStoreBattleManifest } from "./op07-vegapunk-store-battle-manifest.js";
import { op09ShanksStoreBattleManifest } from "./op09-shanks-store-battle-manifest.js";
import { op13RogerTournamentManifest } from "./op13-roger-tournament-manifest.js";
import { eb03ViviTournamentManifest } from "./eb03-vivi-tournament-manifest.js";
import { op14DoflamingoTournamentManifest } from "./op14-doflamingo-tournament-manifest.js";
import { op12KoalaTournamentManifest } from "./op12-koala-tournament-manifest.js";
import { op14MoriaTournamentManifest } from "./op14-moria-tournament-manifest.js";
import { op17ShanksTournamentManifest } from "./op17-shanks-tournament-manifest.js";
import { op15EnelChinoizeManifest } from "./op15-enel-chinoize-manifest.js";
import { op12RayleighTournamentManifest } from "./op12-rayleigh-tournament-manifest.js";
import { eb04BonneyTournamentManifest } from "./eb04-bonney-tournament-manifest.js";
import { op14JinbeTournamentManifest } from "./op14-jinbe-tournament-manifest.js";
import { op13AceTournamentManifest } from "./op13-ace-tournament-manifest.js";
import { op05EnelTcgmmManifest } from "./op05-enel-tcgmm-manifest.js";
import { eb02LuffyTournamentManifest } from "./eb02-luffy-tournament-manifest.js";
import { op11JinbeTournamentManifest } from "./op11-jinbe-tournament-manifest.js";
import { op09LuffyTournamentManifest } from "./op09-luffy-tournament-manifest.js";
import { st21LuffyOpenManifest } from "./st21-luffy-open-manifest.js";
import { op17LinlinTournamentManifest } from "./op17-linlin-tournament-manifest.js";
import { op18KarooPreviewManifest } from "./op18-karoo-preview-manifest.js";
import { op18FrankyOpenManifest } from "./op18-franky-open-manifest.js";
import { op18LuffyChinoizeManifest } from "./op18-luffy-chinoize-manifest.js";
import { op18AllSundayTournamentManifest } from "./op18-all-sunday-tournament-manifest.js";
import { op18GunkoPreviewManifest } from "./op18-gunko-preview-manifest.js";
import { op18SpandamPreviewManifest } from "./op18-spandam-preview-manifest.js";
import { st22AceNewgateTournamentManifest } from "./st22-ace-newgate-tournament-manifest.js";
import { op16LuffyTcgplayerManifest } from "./op16-luffy-tcgplayer-manifest.js";
import { op11KobyRegionalT16Manifest } from "./op11-koby-regional-t16-manifest.js";
import { op17NewgateChinoizeManifest } from "./op17-newgate-chinoize-manifest.js";
import { op16AceFlameflameManifest } from "./op16-ace-flameflame-manifest.js";
import { op15RebeccaTournamentManifest } from "./op15-rebecca-tournament-manifest.js";
import { op13ImuTournamentManifest } from "./op13-imu-tournament-manifest.js";
import { op13LuffyTcgmmManifest } from "./op13-luffy-tcgmm-manifest.js";
import { op09BuggyTcgmmManifest } from "./op09-buggy-tcgmm-manifest.js";
import { op12RosinanteTcgmmManifest } from "./op12-rosinante-tcgmm-manifest.js";
import { op14LawTcgplayerManifest } from "./op14-law-tcgplayer-manifest.js";
import { eb05RobinTcgmmManifest } from "./eb05-robin-tcgmm-manifest.js";
import { op14JinbeManifest } from "./op14-jinbe-manifest.js";
import { op16YamatoManifest } from "./op16-yamato-manifest.js";
import { op14CrocodileManifest } from "./op14-crocodile-manifest.js";
import { op14MoriaManifest } from "./op14-moria-manifest.js";
import { op12KoalaManifest } from "./op12-koala-manifest.js";
import { eb02LuffyManifest } from "./eb02-luffy-manifest.js";
import { op11ShirahoshiManifest } from "./op11-shirahoshi-manifest.js";
import { op13AceManifest } from "./op13-ace-manifest.js";
import { op12SanjiManifest } from "./op12-sanji-manifest.js";
import { op10UsoppManifest } from "./op10-usopp-manifest.js";
import { op11JinbeManifest } from "./op11-jinbe-manifest.js";
import { op09BuggyManifest } from "./op09-buggy-manifest.js";
import { op12RayleighManifest } from "./op12-rayleigh-manifest.js";
import { op14DoflamingoManifest } from "./op14-doflamingo-manifest.js";
import { st18LuffyManifest } from "./st18-luffy-manifest.js";
import { st26LuffyManifest } from "./st26-luffy-manifest.js";
import { st27TeachManifest } from "./st27-teach-manifest.js";
import { st22AceNewgateManifest } from "./st22-ace-newgate-manifest.js";
import { st23ShanksManifest } from "./st23-shanks-manifest.js";
import { st29LuffyManifest } from "./st29-luffy-manifest.js";
import { st30LuffyAceManifest } from "./st30-luffy-ace-manifest.js";
import { st30LuffyAceCdmxManifest } from "./st30-luffy-ace-cdmx-manifest.js";
import { st37LuffyManifest } from "./st37-luffy-manifest.js";
import { st38CrocodileManifest } from "./st38-crocodile-manifest.js";

export type { DeckFormat } from "@one-piece-sim/cards";
// Whether a deck may be played at all. Shared by the deck editor, sealed play
// and the deck tooling, which is why it is here rather than in any of them.
export {
  copyLimit,
  isEventRestricted,
  validateDeck,
  type DeckValidation,
  type EditableDeck,
} from "./legality.js";
export { exportDeckList, parseDeckList } from "./decklist.js";
export {
  CURATED_BUILDS,
  DECK_BUILDS,
  EVENT_BUILDS,
  SCANNED_BUILDS,
  deckBuild,
  deckBuildId,
  deckBuildManifest,
  deckBuildsFor,
  isDeckBuildId,
  type DeckBuild,
  type DeckBuildEntry,
} from "./deck-builds.js";

export {
  deckCardRows,
  formatDeckCardRows,
  communityDeckCardRows,
  validateDeckCardRows,
  COMMUNITY_DECK_IDS,
  SECONDARY_SOURCE_ONLY,
  deckFormatReport,
  type DeckFormatReport,
  type DeckCardRow,
  type FormatDeckRowId,
  type CommunityDeckId,
} from "./deck-provenance.js";

export {
  autoBuildSealedDeck,
  autoBuildSealedDeckGrape,
  classifyGrape,
  GRAPE_FILL_ORDER,
  openPacks,
  playablePoolCards,
  poolCounts,
  rankSealedPoolCandidates,
  rankSealedPoolCandidatesGrape,
  requireSealedExpansion,
  SEALED_LEADER_IMAGE_URL,
  SEALED_LEADER_SOURCE_PAGE,
  sealedCardsByRarity,
  sealedDeckManifest,
  sealedExpansion,
  sealedPoolCoverage,
  sealedPoolIsBuildable,
  sealedSetPrefix,
  sealedSideboard,
  validateSealedDeck,
  BOOSTER_PACK,
  DEFAULT_SEALED_EXPANSION,
  SEALED_DECK_SIZE,
  SEALED_EXPANSIONS,
  SEALED_LEADER,
  SEALED_PACK_COUNT,
  type GrapeBucket,
  type GrapeBuildOptions,
  type GrapePMembership,
  type PackSlot,
  type RankedSealedCandidate,
  type SealedDeck,
  type SealedExpansion,
  type SealedPool,
  type SealedPoolCoverage,
  type SealedValidation,
} from "./sealed.js";

export {
  autoBuildSealedDeckBest,
  hasSealedCardValues,
  rankSealedPoolCandidatesValue,
  SEALED_CARD_VALUES,
} from "./sealed-values.js";

export const FORMAT_DECK_IDS = [
  "(Red) Monkey.D.Luffy - Starter Deck 31",
  "(Green) Roronoa Zoro - Starter Deck 32",
  "(Blue) Kuzan - Starter Deck 33",
  "(Purple) Charlotte Katakuri - Starter Deck 34",
  "(Red/Black) Sabo - Starter Deck 35",
  "(Yellow) Eustass Kid - Starter Deck 36",
] as const;
export type FormatDeckId = (typeof FORMAT_DECK_IDS)[number];

/**
 * Decks assembled here rather than imported from a Bandai list: a Green/Blue
 * Luffy meta list.
 */
export const HAND_BUILT_DECK_IDS = [
  "(Green/Blue) Monkey.D.Luffy - Official Feature Deck",
] as const;
export type HandBuiltDeckId = (typeof HAND_BUILT_DECK_IDS)[number];

/**
 * Bandai's own starter decks from outside the ST31-36 format.
 *
 * Separate from {@link FORMAT_DECK_IDS}, which `generated.ts` builds from
 * Bandai's per-deck pages for the six decks the format is defined as, and from
 * the meta lists below, which are somebody's build rather than a product. A
 * deck here is a product Bandai publishes a card list for -- the precon exactly
 * as sold (ST-26), or the "recommended deck" Bandai itself prints for one
 * (ST-27, the starter plus two PRB-02 singles and an EB-01 reprint). Either
 * way no slot in it is a judgement call of ours, and that is the point of
 * having them in the catalog.
 */
export const STARTER_DECK_IDS = [
  "(Purple) Monkey.D.Luffy - Starter Deck 18",
  "(Blue) Ace & Newgate - Starter Deck 22",
  "(Red) Shanks - Starter Deck 23",
  "(Purple/Black) Monkey.D.Luffy - Starter Deck 26",
  "(Black) Marshall.D.Teach - Starter Deck 27",
  "(Yellow) Monkey.D.Luffy - Starter Deck 29",
  "(Red/Green) Luffy & Ace - Starter Deck 30",
  "(Red/Blue) Monkey.D.Luffy - Starter Deck 37",
  "(Blue/Black) Mr.0(Crocodile) - Starter Deck 38",
] as const;
export type StarterDeckId = (typeof STARTER_DECK_IDS)[number];

/**
 * Which shelf of the catalog a shipped deck sits on, read off its id.
 *
 * Every shipped id ends in where the list came from -- "- Starter Deck 34",
 * "- Official Feature Deck", "- 1st Place EU Championship 26-27 S1" -- and
 * that suffix is the distinction a player is making when they browse decks: a
 * Bandai product, a list Bandai itself features, or a list read from a
 * tournament. Those three are the whole catalog: every list that is not a
 * Bandai product or a Bandai feature deck was transcribed from an event's
 * results, whether its id carries the placing or, as the OP-17 Elbaph Sabo
 * list does, only the archetype. Derived rather than enumerated so a deck
 * added to one of the id tuples above is shelved by the name it is already
 * given, and so no second list can drift out of step with them.
 */
export type DeckShelf = "starter" | "official" | "tournament";

const STARTER_DECK_SUFFIX = / - Starter Deck (\d+)$/;

export function deckShelf(deckId: string): DeckShelf {
  if (STARTER_DECK_SUFFIX.test(deckId)) return "starter";
  if (deckId.endsWith(" - Official Feature Deck")) return "official";
  return "tournament";
}

/**
 * Which half of the field a deck is measured in.
 *
 * The learned model's evaluation (`ml/sys1/evaluate.py`) can restrict its
 * games to pairings within one division and reports each apart, because
 * an all-vs-all field has a mean of exactly 50% by construction: a rate in it is
 * a statement about the field it was measured in, so mixing Bandai's precons
 * with built lists makes every rate a statement about that mixture. OP13-004
 * shows it plainly by fronting a deck on each shelf, ST-35 and the OP-17 Elbaph
 * list, whose rates in a mixed field sat at opposite ends of it. Read against
 * its own shelf, a precon's rate says whether its policy is piloting the product
 * it came in, and a built list's says whether it beats the lists people bring.
 *
 * Two divisions rather than three: `official` and `tournament` are the same
 * question -- somebody's fifty-card build -- and differ only in who published
 * it, while the three legacy starters would be a division of three decks and
 * six matchups, which is not a measurement.
 *
 * Derived from {@link deckShelf}, so a deck added to any of the id tuples above
 * is placed by the name it already has, and no list can drift out of step.
 */
export type DeckDivision = "featured" | "starter";

export function deckDivision(deckId: string): DeckDivision {
  return deckShelf(deckId) === "starter" ? "starter" : "featured";
}

/** A starter deck's product number, for ordering the shelf by it: ST-26 before
    ST-31, which reading them as strings would get right only by accident. */
export function starterDeckNumber(deckId: string): number | undefined {
  const match = STARTER_DECK_SUFFIX.exec(deckId);
  return match ? Number(match[1]) : undefined;
}

/**
 * Bandai's own entry for a list on https://en.onepiece-cardgame.com/feature/deck/.
 *
 * Carried by the manifest that was transcribed from that entry, because the
 * page is where the list came from and the shelf it sits on is named after it.
 * A deck on the official shelf that was read from somewhere else -- a
 * tournament list, a published Champion decklist, a build of our own -- leaves
 * it undefined rather than borrowing the page's entry for the same Leader,
 * which is a different fifty cards.
 */
export interface FeaturePageEntry {
  /** The `deck_NNN.php` page the list is printed on. */
  page: number;
  /** The date that page was posted to the feature-deck index, ISO. */
  posted: string;
}

/**
 * Order two decks the way the feature-deck page orders its own entries: the
 * most recent posting first, and within one posting date by ascending page
 * number, which is the order Bandai prints that day's batch in. A deck with no
 * entry sorts after every deck that has one, keeping its place among the rest.
 */
export function compareFeaturePageEntries(
  left: DeckManifest | undefined,
  right: DeckManifest | undefined,
): number {
  const a = left?.featuredOn;
  const b = right?.featuredOn;
  if (!a || !b) return a ? -1 : b ? 1 : 0;
  return a.posted === b.posted ? a.page - b.page : a.posted < b.posted ? 1 : -1;
}

/** The built lists: Bandai's feature decks and the tournament lists, one per
    Leader worth playing, plus the lists that share a Leader with a feature or
    starter deck. */
export const TOURNAMENT_DECK_IDS = [
  "(Blue/Yellow) Nami - Official Feature Deck",
  "(Black/Yellow) Marshall.D.Teach - Official Feature Deck",
  "(Purple) Enel - Official Feature Deck",
  "(Red/Black) Sabo - TCG Match Making EB05 2026-11-12 #10",
  "(Green) Shanks - Official Feature Deck",
  "(Blue) Rocks.D.Xebec - Official Feature Deck",
  "(Black) Monkey.D.Luffy - Official Feature Deck",
  "(Red) Portgas.D.Ace - Official Feature Deck",
  "(Purple) Kaido - Official Feature Deck",
  "(Green/Yellow) Yamato - Official Feature Deck",
  "(Red/Yellow) Jewelry Bonney - Official Feature Deck",
  "(Red) Edward.Newgate - Official Feature Deck",
  "(Purple) Sengoku - Official Feature Deck",
  "(Red/Green) Krieg - Official Feature Deck",
  "(Red/Blue) Lucy - Official Feature Deck",
  "(Blue) Rebecca - Official Feature Deck",
  "(Black) Imu - Official Feature Deck",
  "(Red/Purple) Gol.D.Roger - Official Feature Deck",
  "(Green/Black) Brook - Official Feature Deck",
  "(Yellow) Monkey.D.Luffy - Official Feature Deck",
  "(Red/Blue) Nefeltari Vivi - Official Feature Deck",
  "(Red) Trafalgar Law - Official Feature Deck",
  "(Blue/Yellow) Boa Hancock - Official Feature Deck",
  "(Blue) Jinbe - Official Feature Deck",
  "(Black) Yamato - Official Feature Deck",
  "(Black) Crocodile - Official Feature Deck",
  "(Black/Yellow) Gecko Moria - Official Feature Deck",
  "(Black/Yellow) Koala - Official Feature Deck",
  "(Green/Purple) Monkey.D.Luffy - Official Feature Deck",
  "(Green/Yellow) Shirahoshi - Official Feature Deck",
  "(Red/Blue) Portgas.D.Ace - Official Feature Deck",
  "(Blue/Purple) Sanji - Official Feature Deck",
  "(Blue/Black) Usopp - Official Feature Deck",
  "(Green) Jinbe - Official Feature Deck",
  "(Blue) Buggy - Official Feature Deck",
  "(Red) Silvers Rayleigh - Official Feature Deck",
  "(Purple) Donquixote Doflamingo - Official Feature Deck",
  "(Yellow) Charlotte Linlin - Official Feature Deck",
  "(Purple/Yellow) Nico Robin - 2nd Place EU Championship 26-27 S1",
  "(Purple) Kaido - TCG Match Making EB05 2026-11-12 #5",
  "(Red/Green) Luffy & Ace - 2nd Place CDMX Regional 2026-09-19",
  "(Black) Monkey.D.Luffy - Open OPTCG 2026-11-23",
  "(Blue) Rocks.D.Xebec - TCG Match Making EB05 2026-11-12 #1",
  "(Purple/Yellow) Charlotte Pudding - Open OPTCG",
  "(Green) Roronoa Zoro - OP17 Post-Ban List",
  "(Blue) Kuzan - 1st Place Bandai Hiroshima",
  "(Blue/Purple) Vinsmoke Reiju - Top 32 Regional 2025-09-27",
  "(Blue/Yellow) Boa Hancock - 25th Place ChinoizeCup #105",
  "(Blue) Buggy - TCG Match Making EB05 2026-11-12 #3",
  "(Red) Trafalgar Law - TCGplayer EB-05 Heroines Vol.2",
  "(Green/Yellow) Nico Robin - TCG Match Making EB05 2026-11-12 #4",
  "(Yellow) Monkey.D.Luffy - 1st Place Store Battle 2026-07-15",
  "(Purple) Charlotte Katakuri - 1st Place Store Battle 2026-08-02",
  "(Purple) Monkey.D.Luffy - 1st Place Store Battle 2026-09-10",
  "(Yellow) Eustass Kid - 1st Place ChinoizeCup #94",
  "(Green/Yellow) Shirahoshi - 3rd Place ChinoizeCup #125",
  "(Blue/Purple) Sanji - ChinoizeCup #116",
  "(Green/Yellow) Yamato - 1st Place Pirates Party 2026-09-20",
  "(Yellow) Vegapunk - 1st Place Store Battle 2026-06-19",
  "(Red) Shanks - 1st Place Store Battle 2026-06-13",
  "(Red/Purple) Gol.D.Roger - 1st Place OPTCGSim 2026-04-22",
  "(Red/Blue) Nefeltari Vivi - 1st Place Store Battle 2026-05-28",
  "(Purple) Donquixote Doflamingo - 1st Place Store Battle 2026-01-30",
  "(Black/Yellow) Koala - 30th Place ChinoizeCup #113",
  "(Black/Yellow) Gecko Moria - 5th Place ChinoizeCup #120",
  "(Green) Shanks - 16th Place Rumble League #9",
  "(Purple) Enel - 2nd Place ChinoizeCup 2026-08-25",
  "(Red) Silvers Rayleigh - 4th Place ChinoizeCup #124",
  "(Red/Yellow) Jewelry Bonney - 13th Place ChinoizeCup #104",
  "(Blue) Jinbe - 11th Place ChinoizeCup #120",
  "(Red/Blue) Portgas.D.Ace - 1st Place OPTCGSim 2026-06-01",
  "(Yellow) Enel - TCG Match Making EB05 2026-11-12 #6",
  "(Green/Purple) Monkey.D.Luffy - 1st Place Store Championship 2026-04-25",
  "(Green) Jinbe - 1st Place Shop Event 2026-09-16",
  "(Purple/Black) Monkey.D.Luffy - 1st Place 2v2 2025-06-13",
  "(Red) Monkey.D.Luffy - Open OPTCG",
  "(Yellow) Charlotte Linlin - ChinoizeCup #121",
  "(Red/Green) Monkey.D.Luffy - TCG Match Making EB05 2026-11-12 #2",
  "(Purple/Yellow) Donquixote Rosinante - TCG Match Making EB05 2026-11-12 #9",
  "(Green/Blue) Monkey.D.Luffy - TCGplayer EB-05 Heroines Vol.2",
  "(Red/Black) Koby - Top 16 Wolverhampton Regional 2026-07-19",
  "(Red) Edward.Newgate - ChinoizeCup #115",
  "(Red) Portgas.D.Ace - FlameFlame 2026-10-04",
  "(Blue) Ace & Newgate - 1st Place Patriot Games 2025-09-07",
  "(Blue) Rebecca - 1st Place Store Battle 2026-04-04",
  "(Black) Imu - 1st Place 3on3 2026-11-23",
  "(Red/Blue) Karoo - VersusTCG OP-18 Pre-release",
  "(Green/Purple) Franky - Open OPTCG",
  "(Green) Monkey.D.Luffy - 31st Place ChinoizeCup #136",
  "(Blue) Ms. All Sunday - 4th Place ChinoizeCup #136",
  "(Purple/Black) Saint Gunko - heartpiratestcg OP-18 Pre-release",
  "(Black/Yellow) Spandam - tinkerer OP-18 Pre-release",
] as const;
export type TournamentDeckId = (typeof TOURNAMENT_DECK_IDS)[number];

export interface DeckManifest {
  id: string;
  leader: string;
  cards: Record<string, number>;
  /**
   * Required deck size. Defaults to the constructed format's 50.
   *
   * Sealed decks are 40, and this was the only thing in the whole engine that
   * assumed otherwise -- the size check in `loadDeckManifest` below. Nothing in
   * the rules engine itself cares how many cards a deck has.
   */
  deckSize?: number;
  /**
   * Bandai's feature-deck page entry this list was transcribed from, if it was.
   *
   * See {@link FeaturePageEntry}: it is what orders the official shelf, which
   * is browsed the way Bandai's own index is read -- newest posting first.
   */
  featuredOn?: FeaturePageEntry;
  /**
   * The constructed format this list is built for, defaulting to Standard.
   *
   * Standard is the strict one, so silence has to mean Standard: a list added
   * without thinking about rotation is then held to the format its author
   * almost certainly meant, and `validateDeckCardRows` fails it if it names a
   * printing that has rotated out. Declaring `extra` is the deliberate way to
   * ship a list that is no longer Standard-legal -- an Extra Regulation deck is
   * a real deck, and the point of the field is that the list says so.
   */
  format?: DeckFormat;
  /**
   * This is the list the app hands a player for its Leader: the one the deck
   * picker puts first and marks, when several shipped lists share a Leader.
   *
   * A Leader's lists are rarely equal -- Bandai's feature deck is a showcase,
   * and a list the field has tuned since usually plays the Leader better -- so
   * the picker should not leave the choice to whichever tuple a list happens
   * to be listed in. At most one shipped list per Leader carries it
   * (`test/deck-provenance.test.ts` holds that), and a Leader with one list
   * needs none: {@link recommendedDeckFor} falls back to it.
   */
  recommended?: true;
}

/** The format a manifest declares, with Standard as the default. */
export function deckFormat(manifest: DeckManifest): DeckFormat {
  return manifest.format ?? "standard";
}

const handBuiltDecks: Record<HandBuiltDeckId, DeckManifest> = {
  "(Green/Blue) Monkey.D.Luffy - Official Feature Deck": {
    id: "(Green/Blue) Monkey.D.Luffy - Official Feature Deck",
    // As assembled this ran 1x OP02-068 Gum-Gum Rain, which is block 1 on both
    // of its printings and so left Standard on 1 April 2026. Its slot is now
    // OP12-057 Ice Block Pheasant Peck -- the same job in the legal pool, a
    // one-of Blue [Counter] that trades a card from hand for power, and
    // already in the shipped pool as an ST-33 identity.
    format: "standard",
    leader: "OP16-022",
    cards: {
      "OP16-034": 4,
      "OP16-054": 4,
      "OP16-055": 4,
      "ST30-014": 2,
      "OP16-027": 1,
      "OP16-045": 4,
      "OP16-056": 4,
      "OP16-026": 3,
      "OP16-048": 4,
      "OP16-042": 8,
      "OP15-032": 1,
      "OP16-032": 3,
      "OP12-057": 1,
      "OP16-038": 2,
      "OP12-037": 1,
      "OP13-040": 1,
      "OP11-061": 1,
      "OP06-058": 2,
    },
  },
};

/**
 * The OP-16 format profiles: hand-authored meta lists rather than one of
 * Bandai's own structure decks. Two Leaders, both at the top of the OP-16
 * metagame -- Blue/Yellow Nami's Thriller Bark recursion and Purple Enel's
 * six-card DON!! deck -- so a format game has an opponent worth playing
 * against and the LLM seat has a dossier for either side.
 */
const tournamentDecks: Record<TournamentDeckId, DeckManifest> = {
  "(Blue/Yellow) Nami - Official Feature Deck": op16NamiManifest,
  "(Black/Yellow) Marshall.D.Teach - Official Feature Deck": op16TeachManifest,
  "(Purple) Enel - Official Feature Deck": op16EnelManifest,
  "(Red/Black) Sabo - TCG Match Making EB05 2026-11-12 #10":
    op13SaboTcgmmManifest,
  "(Green) Shanks - Official Feature Deck": op17ShanksManifest,
  "(Blue) Rocks.D.Xebec - Official Feature Deck": op17XebecManifest,
  "(Black) Monkey.D.Luffy - Official Feature Deck": op17LuffyManifest,
  "(Red) Portgas.D.Ace - Official Feature Deck": op16AceManifest,
  "(Purple) Kaido - Official Feature Deck": op17KaidoManifest,
  "(Green/Yellow) Yamato - Official Feature Deck": op06YamatoManifest,
  "(Red/Yellow) Jewelry Bonney - Official Feature Deck": eb04BonneyManifest,
  "(Red) Edward.Newgate - Official Feature Deck": op17NewgateManifest,
  "(Purple) Sengoku - Official Feature Deck": op16SengokuManifest,
  "(Red/Green) Krieg - Official Feature Deck": op15KriegManifest,
  "(Red/Blue) Lucy - Official Feature Deck": op15LucyManifest,
  "(Blue) Rebecca - Official Feature Deck": op15RebeccaManifest,
  "(Black) Imu - Official Feature Deck": op13ImuManifest,
  "(Red/Purple) Gol.D.Roger - Official Feature Deck": op13RogerManifest,
  "(Green/Black) Brook - Official Feature Deck": op15BrookManifest,
  "(Yellow) Monkey.D.Luffy - Official Feature Deck": op15LuffyManifest,
  "(Red/Blue) Nefeltari Vivi - Official Feature Deck": eb03ViviManifest,
  "(Red) Trafalgar Law - Official Feature Deck": op14LawManifest,
  "(Blue/Yellow) Boa Hancock - Official Feature Deck": op14HancockManifest,
  "(Blue) Jinbe - Official Feature Deck": op14JinbeManifest,
  "(Black) Yamato - Official Feature Deck": op16YamatoManifest,
  "(Black) Crocodile - Official Feature Deck": op14CrocodileManifest,
  "(Black/Yellow) Gecko Moria - Official Feature Deck": op14MoriaManifest,
  "(Black/Yellow) Koala - Official Feature Deck": op12KoalaManifest,
  "(Green/Purple) Monkey.D.Luffy - Official Feature Deck": eb02LuffyManifest,
  "(Green/Yellow) Shirahoshi - Official Feature Deck": op11ShirahoshiManifest,
  "(Red/Blue) Portgas.D.Ace - Official Feature Deck": op13AceManifest,
  "(Blue/Purple) Sanji - Official Feature Deck": op12SanjiManifest,
  "(Blue/Black) Usopp - Official Feature Deck": op10UsoppManifest,
  "(Green) Jinbe - Official Feature Deck": op11JinbeManifest,
  "(Blue) Buggy - Official Feature Deck": op09BuggyManifest,
  "(Red) Silvers Rayleigh - Official Feature Deck": op12RayleighManifest,
  "(Purple) Donquixote Doflamingo - Official Feature Deck":
    op14DoflamingoManifest,
  "(Yellow) Charlotte Linlin - Official Feature Deck": op17LinlinManifest,
  "(Purple/Yellow) Nico Robin - 2nd Place EU Championship 26-27 S1":
    op09RobinManifest,
  "(Purple) Kaido - TCG Match Making EB05 2026-11-12 #5":
    op17KaidoTcgmmManifest,
  "(Red/Green) Luffy & Ace - 2nd Place CDMX Regional 2026-09-19":
    st30LuffyAceCdmxManifest,
  "(Black) Monkey.D.Luffy - Open OPTCG 2026-11-23": op17LuffyOpenManifest,
  "(Blue) Rocks.D.Xebec - TCG Match Making EB05 2026-11-12 #1":
    op17XebecTcgmmManifest,
  "(Purple/Yellow) Charlotte Pudding - Open OPTCG": op08PuddingManifest,
  "(Green) Roronoa Zoro - OP17 Post-Ban List": op12ZoroManifest,
  "(Blue) Kuzan - 1st Place Bandai Hiroshima": st33KuzanTournamentManifest,
  "(Blue/Purple) Vinsmoke Reiju - Top 32 Regional 2025-09-27":
    op06ReijuRegionalManifest,
  "(Blue/Yellow) Boa Hancock - 25th Place ChinoizeCup #105":
    op14HancockTournamentManifest,
  "(Blue) Buggy - TCG Match Making EB05 2026-11-12 #3": op09BuggyTcgmmManifest,
  "(Red) Trafalgar Law - TCGplayer EB-05 Heroines Vol.2":
    op14LawTcgplayerManifest,
  "(Green/Yellow) Nico Robin - TCG Match Making EB05 2026-11-12 #4":
    eb05RobinTcgmmManifest,
  "(Yellow) Monkey.D.Luffy - 1st Place Store Battle 2026-07-15":
    st29LuffyTournamentManifest,
  "(Purple) Charlotte Katakuri - 1st Place Store Battle 2026-08-02":
    op11KatakuriTournamentManifest,
  "(Purple) Monkey.D.Luffy - 1st Place Store Battle 2026-09-10":
    op05LuffyStoreBattle2026Manifest,
  "(Yellow) Eustass Kid - 1st Place ChinoizeCup #94": op10KidChinoizeManifest,
  "(Green/Yellow) Shirahoshi - 3rd Place ChinoizeCup #125":
    op11ShirahoshiTournamentManifest,
  "(Blue/Purple) Sanji - ChinoizeCup #116": op12SanjiTournamentManifest,
  "(Green/Yellow) Yamato - 1st Place Pirates Party 2026-09-20":
    op06YamatoTournamentManifest,
  "(Yellow) Vegapunk - 1st Place Store Battle 2026-06-19":
    op07VegapunkStoreBattleManifest,
  "(Red) Shanks - 1st Place Store Battle 2026-06-13":
    op09ShanksStoreBattleManifest,
  "(Red/Purple) Gol.D.Roger - 1st Place OPTCGSim 2026-04-22":
    op13RogerTournamentManifest,
  "(Red/Blue) Nefeltari Vivi - 1st Place Store Battle 2026-05-28":
    eb03ViviTournamentManifest,
  "(Purple) Donquixote Doflamingo - 1st Place Store Battle 2026-01-30":
    op14DoflamingoTournamentManifest,
  "(Black/Yellow) Koala - 30th Place ChinoizeCup #113":
    op12KoalaTournamentManifest,
  "(Black/Yellow) Gecko Moria - 5th Place ChinoizeCup #120":
    op14MoriaTournamentManifest,
  "(Green) Shanks - 16th Place Rumble League #9": op17ShanksTournamentManifest,
  "(Purple) Enel - 2nd Place ChinoizeCup 2026-08-25": op15EnelChinoizeManifest,
  "(Red) Silvers Rayleigh - 4th Place ChinoizeCup #124":
    op12RayleighTournamentManifest,
  "(Red/Yellow) Jewelry Bonney - 13th Place ChinoizeCup #104":
    eb04BonneyTournamentManifest,
  "(Blue) Jinbe - 11th Place ChinoizeCup #120": op14JinbeTournamentManifest,
  "(Red/Blue) Portgas.D.Ace - 1st Place OPTCGSim 2026-06-01":
    op13AceTournamentManifest,
  "(Yellow) Enel - TCG Match Making EB05 2026-11-12 #6": op05EnelTcgmmManifest,
  "(Green/Purple) Monkey.D.Luffy - 1st Place Store Championship 2026-04-25":
    eb02LuffyTournamentManifest,
  "(Green) Jinbe - 1st Place Shop Event 2026-09-16":
    op11JinbeTournamentManifest,
  "(Purple/Black) Monkey.D.Luffy - 1st Place 2v2 2025-06-13":
    op09LuffyTournamentManifest,
  "(Red) Monkey.D.Luffy - Open OPTCG": st21LuffyOpenManifest,
  "(Yellow) Charlotte Linlin - ChinoizeCup #121": op17LinlinTournamentManifest,
  "(Red/Green) Monkey.D.Luffy - TCG Match Making EB05 2026-11-12 #2":
    op13LuffyTcgmmManifest,
  "(Purple/Yellow) Donquixote Rosinante - TCG Match Making EB05 2026-11-12 #9":
    op12RosinanteTcgmmManifest,
  "(Green/Blue) Monkey.D.Luffy - TCGplayer EB-05 Heroines Vol.2":
    op16LuffyTcgplayerManifest,
  "(Red/Black) Koby - Top 16 Wolverhampton Regional 2026-07-19":
    op11KobyRegionalT16Manifest,
  "(Red) Edward.Newgate - ChinoizeCup #115": op17NewgateChinoizeManifest,
  "(Red) Portgas.D.Ace - FlameFlame 2026-10-04": op16AceFlameflameManifest,
  "(Blue) Ace & Newgate - 1st Place Patriot Games 2025-09-07":
    st22AceNewgateTournamentManifest,
  "(Blue) Rebecca - 1st Place Store Battle 2026-04-04":
    op15RebeccaTournamentManifest,
  "(Black) Imu - 1st Place 3on3 2026-11-23": op13ImuTournamentManifest,
  "(Red/Blue) Karoo - VersusTCG OP-18 Pre-release": op18KarooPreviewManifest,
  "(Green/Purple) Franky - Open OPTCG": op18FrankyOpenManifest,
  "(Green) Monkey.D.Luffy - 31st Place ChinoizeCup #136":
    op18LuffyChinoizeManifest,
  "(Blue) Ms. All Sunday - 4th Place ChinoizeCup #136":
    op18AllSundayTournamentManifest,
  "(Purple/Black) Saint Gunko - heartpiratestcg OP-18 Pre-release":
    op18GunkoPreviewManifest,
  "(Black/Yellow) Spandam - tinkerer OP-18 Pre-release":
    op18SpandamPreviewManifest,
};

const starterDecks: Record<StarterDeckId, DeckManifest> = {
  "(Purple) Monkey.D.Luffy - Starter Deck 18": st18LuffyManifest,
  "(Blue) Ace & Newgate - Starter Deck 22": st22AceNewgateManifest,
  "(Red) Shanks - Starter Deck 23": st23ShanksManifest,
  "(Purple/Black) Monkey.D.Luffy - Starter Deck 26": st26LuffyManifest,
  "(Black) Marshall.D.Teach - Starter Deck 27": st27TeachManifest,
  "(Yellow) Monkey.D.Luffy - Starter Deck 29": st29LuffyManifest,
  "(Red/Green) Luffy & Ace - Starter Deck 30": st30LuffyAceManifest,
  "(Red/Blue) Monkey.D.Luffy - Starter Deck 37": st37LuffyManifest,
  "(Blue/Black) Mr.0(Crocodile) - Starter Deck 38": st38CrocodileManifest,
};

const fixtureDecks: Record<string, DeckManifest> = {
  "FIXTURE-RED": {
    id: "FIXTURE-RED",
    leader: "FIX-LEADER-R",
    cards: { "FIX-001": 30, "FIX-002": 20 },
  },
  "FIXTURE-BLUE": {
    id: "FIXTURE-BLUE",
    leader: "FIX-LEADER-B",
    cards: { "FIX-001": 20, "FIX-002": 30 },
  },
};

/**
 * Deck IDs worth surfacing as direct choices in the setup UI -- the field a 1v1
 * game can be set up from.
 *
 * Spelled out as a tuple of literals rather than derived from
 * `Object.values(...).map(...)`, because the derived version widened to
 * `readonly string[]` and every measurement tool downstream then had to keep its
 * own hand-written list of which decks it covered. Those lists drifted: a deck
 * added to the app was playable months before it was benchmarked. `Record<
 * HandBuiltDeckId, ...>` above makes the tuple and the manifests check each
 * other, so a deck cannot be selectable without being in this list, or listed
 * here without a manifest.
 */
export const SELECTABLE_DECK_IDS = [
  ...FORMAT_DECK_IDS,
  ...HAND_BUILT_DECK_IDS,
  ...TOURNAMENT_DECK_IDS,
  ...STARTER_DECK_IDS,
] as const;
export type SelectableDeckId = (typeof SELECTABLE_DECK_IDS)[number];

/**
 * A deck that is a variant of another shipped deck, mapped to the deck it
 * varies -- same Leader and so piloted by the same policy, which would make
 * the pairing a comparison of a deck with itself rather than a matchup.
 * Benchmarks skip such pairs.
 */
export const DECK_VARIANT_OF: Partial<
  Record<SelectableDeckId, SelectableDeckId>
> = {};

/** Whether two decks are the same deck, one of them a variant of the other. */
export function isDeckVariantPair(left: string, right: string): boolean {
  return (
    DECK_VARIANT_OF[left as SelectableDeckId] === right ||
    DECK_VARIANT_OF[right as SelectableDeckId] === left
  );
}

export const deckManifests: Record<string, DeckManifest> = Object.fromEntries([
  ...Object.values(fixtureDecks).map((deck): [string, DeckManifest] => [
    deck.id,
    deck,
  ]),
  ...Object.values(handBuiltDecks).map((deck): [string, DeckManifest] => [
    deck.id,
    deck,
  ]),
  ...Object.values(tournamentDecks).map((deck): [string, DeckManifest] => [
    deck.id,
    deck,
  ]),
  ...Object.values(starterDecks).map((deck): [string, DeckManifest] => [
    deck.id,
    deck,
  ]),
  ...formatDeckManifests.map((deck): [string, DeckManifest] => [
    deck.id,
    {
      ...deck,
      cards: { ...deck.cards },
    },
  ]),
]);

/**
 * The shipped list the app offers for `leader`: the one marked
 * {@link DeckManifest.recommended}, else the only selectable list behind that
 * Leader, else undefined when several share it and none is marked.
 */
export function recommendedDeckFor(
  leader: string,
): SelectableDeckId | undefined {
  const lists = SELECTABLE_DECK_IDS.filter(
    (deckId) => deckManifests[deckId]?.leader === leader,
  );
  return (
    lists.find((deckId) => deckManifests[deckId]?.recommended) ??
    (lists.length === 1 ? lists[0] : undefined)
  );
}

/** Whether `deckId` is marked as its Leader's recommended list. Only a
    Leader with more than one list needs the mark, so it is also the case
    where showing it tells the player something. */
export function isRecommendedDeck(deckId: string): boolean {
  return deckManifests[deckId]?.recommended === true;
}

/**
 * A shipped deck's name as the app shows it: its Leader and the Leader's
 * colours, "Boa Hancock (Blue/Yellow)".
 *
 * The id says where a list came from -- a placing, an event, a product -- and
 * that is the wrong thing to put in front of a player once a Leader's
 * recommended list ({@link DeckManifest.recommended}) can be swapped for a
 * better one: the Leader stays, the origin would not. The id stays the key
 * for everything that stores or measures a deck; this is display only.
 *
 * A build ({@link deckBuild}) is its Leader's name and the build's label.
 * Any other id that is not a shipped list -- a saved deck, a sealed build, a
 * training list -- is returned as it is.
 */
export function deckDisplayName(deckId: string): string {
  const shipped = displayNames.get(deckId);
  if (shipped) return shipped;
  const build = deckBuild(deckId);
  return build ? `${leaderTitle(build.leader)} · ${build.label}` : deckId;
}

function leaderTitle(leaderNumber: string): string {
  const leader = requireKnownCard(leaderNumber);
  return `${leader.name} (${leader.colors?.join("/") ?? "No colour"})`;
}

/** One list for {@link nameDeckLists}: what its name is built from. */
export interface NamedDeckList {
  id: string;
  leader: string;
  shelf: DeckShelf;
  recommended?: boolean;
}

/**
 * The display names of a set of lists, keyed by id.
 *
 * Lists behind one Leader on different shelves share a name: the shelf tells
 * them apart. Two on the same shelf would be two
 * identical tiles side by side, so the second and later get a counter, "(2)",
 * in the order given with the recommended list first -- a counter rather than
 * the origin, which is the word that goes stale when the list is replaced.
 */
export function nameDeckLists(
  lists: readonly NamedDeckList[],
): Map<string, string> {
  const names = new Map<string, string>();
  const seen = new Map<string, number>();
  const ordered = [...lists].sort(
    (left, right) => Number(!!right.recommended) - Number(!!left.recommended),
  );
  for (const list of ordered) {
    const title = leaderTitle(list.leader);
    const key = `${list.shelf}|${title}`;
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    names.set(list.id, count === 1 ? title : `${title} (${String(count)})`);
  }
  return names;
}

const displayNames: ReadonlyMap<string, string> = nameDeckLists(
  SELECTABLE_DECK_IDS.map((id) => ({
    id,
    leader: deckManifests[id]!.leader,
    shelf: deckShelf(id),
    recommended: isRecommendedDeck(id),
  })),
);

/**
 * A shipped deck's manifest, or a build's ({@link deckBuildManifest}): a
 * build id deals like a deck id, so a saved selection, trace or replay that
 * names one plays it again. Undefined for any other id.
 */
export function findDeckManifest(deckId: string): DeckManifest | undefined {
  return deckManifests[deckId] ?? deckBuildManifest(deckId);
}

export function requireSupportedDeck(deckId: string): DeckManifest {
  const manifest = findDeckManifest(deckId);
  if (!manifest) throw new Error(`UNSUPPORTED_DECK: ${deckId}`);
  return manifest;
}

export function loadDeck(deckId: string): string[] {
  const manifest = requireSupportedDeck(deckId);
  return loadDeckManifest(manifest);
}

export function loadDeckManifest(manifest: DeckManifest): string[] {
  const cards = Object.entries(manifest.cards).flatMap(
    ([cardNumber, quantity]) => {
      // Throws `UNKNOWN_CARD` for an identity the registry has never heard of,
      // which is the only way a manifest can name a card the engine cannot run.
      requireKnownCard(cardNumber);
      return Array.from({ length: quantity }, () => cardNumber);
    },
  );
  const expected = manifest.deckSize ?? 50;
  if (cards.length !== expected) {
    throw new Error(
      `INVALID_DECK_SIZE: ${manifest.id} contains ${cards.length} cards, expected ${expected}`,
    );
  }
  return cards;
}

/**
 * Turn a deck id into the shape the rules engine deals from.
 *
 * This is the seam between the catalog and the engine: `createGame` takes a
 * `ResolvedDeck`, so every caller that speaks in deck ids -- the JSONL server,
 * the web app, the CLI, the tools -- comes through here, and the engine never
 * has to know which decks the repository ships.
 *
 * `customDeck` is not an escape hatch any more, just the case where the caller
 * already holds the manifest (a saved deck, a sealed build) and the id is only
 * its handle: the manifest is used as given and the id becomes the seed key.
 */
export function resolveDeck(
  deckId: string,
  customDeck?: DeckManifest,
): ResolvedDeck {
  const manifest = customDeck ?? requireSupportedDeck(deckId);
  return {
    leader: manifest.leader,
    cards: loadDeckManifest(manifest),
    seedKey: deckId,
  };
}

/**
 * Both seats of a match at once, for the `{ p1Deck, p2Deck, p1CustomDeck? }`
 * shape that saved matches and trace configs are stored in.
 *
 * A match recorded from a game dealt somewhere else carries its shuffles
 * beside its decks (`RecordedShuffles`), and they are handed on with them:
 * every caller spreads this into `createGame`, so none of them can deal such
 * a match from its seed by leaving a field out.
 */
export function resolveMatchDecks(config: {
  p1Deck: string;
  p2Deck: string;
  p1CustomDeck?: DeckManifest;
  p2CustomDeck?: DeckManifest;
  recordedShuffles?: RecordedShuffles;
}): {
  p1: ResolvedDeck;
  p2: ResolvedDeck;
  recordedShuffles?: RecordedShuffles;
} {
  return {
    p1: resolveDeck(config.p1Deck, config.p1CustomDeck),
    p2: resolveDeck(config.p2Deck, config.p2CustomDeck),
    ...(config.recordedShuffles
      ? { recordedShuffles: config.recordedShuffles }
      : {}),
  };
}

export function loadPreviewDeck(deckId: FormatDeckId): string[] {
  const manifest = deckManifests[deckId];
  if (!manifest) throw new Error(`UNKNOWN_DECK: ${deckId}`);
  const cards = Object.entries(manifest.cards).flatMap(
    ([cardNumber, quantity]) => {
      requireKnownCard(cardNumber);
      return Array.from({ length: quantity }, () => cardNumber);
    },
  );
  if (cards.length !== 50) {
    throw new Error(`INVALID_DECK_SIZE: ${deckId} contains ${cards.length}`);
  }
  return cards;
}
