import {
  printedText,
  requireKnownCard,
  type CardDefinition,
} from "@one-piece-sim/cards";
import {
  deckFormat,
  deckManifests,
  type DeckManifest,
} from "@one-piece-sim/decks";
import { genericDossier } from "./generic.js";
import { op13SaboTcgmmDossier } from "./op13-sabo-tcgmm.js";
import { op16EnelDossier } from "./op16-enel.js";
import { op17LuffyOpenDossier } from "./op17-luffy-open.js";
import { op17XebecTcgmmDossier } from "./op17-xebec-tcgmm.js";
import { op08PuddingDossier } from "./op08-pudding.js";
import { op12ZoroPostBanDossier } from "./op12-zoro-post-ban.js";
import { op15KriegDossier } from "./op15-krieg.js";
import { op17LinlinDossier } from "./op17-linlin.js";
import { op15LucyDossier } from "./op15-lucy.js";
import { op15BrookDossier } from "./op15-brook.js";
import { op15RebeccaDossier } from "./op15-rebecca.js";
import { op13ImuDossier } from "./op13-imu.js";
import { op15LuffyDossier } from "./op15-luffy.js";
import { eb03ViviDossier } from "./eb03-vivi.js";
import { op14LawDossier } from "./op14-law.js";
import { op14HancockDossier } from "./op14-hancock.js";
import { op14JinbeDossier } from "./op14-jinbe.js";
import { op16YamatoDossier } from "./op16-yamato.js";
import { op14CrocodileDossier } from "./op14-crocodile.js";
import { op14MoriaDossier } from "./op14-moria.js";
import { op12KoalaDossier } from "./op12-koala.js";
import { eb02LuffyDossier } from "./eb02-luffy.js";
import { op11ShirahoshiDossier } from "./op11-shirahoshi.js";
import { op06ReijuRegionalDossier } from "./op06-reiju-regional.js";
import { op13AceDossier } from "./op13-ace.js";
import { op12SanjiDossier } from "./op12-sanji.js";
import { op10UsoppDossier } from "./op10-usopp.js";
import { op11JinbeDossier } from "./op11-jinbe.js";
import { op09BuggyDossier } from "./op09-buggy.js";
import { op12RayleighDossier } from "./op12-rayleigh.js";
import { op14DoflamingoDossier } from "./op14-doflamingo.js";
import { op13RogerDossier } from "./op13-roger.js";
import { op16SengokuDossier } from "./op16-sengoku.js";
import { op16LuffyDossier } from "./op16-luffy.js";
import { op16NamiDossier } from "./op16-nami.js";
import { op16TeachDossier } from "./op16-teach.js";
import { op17LuffyDossier } from "./op17-luffy.js";
import { op06YamatoDossier } from "./op06-yamato.js";
import { eb04BonneyDossier } from "./eb04-bonney.js";
import { op09RobinDossier } from "./op09-robin.js";
import { op17NewgateDossier } from "./op17-newgate.js";
import { op16AceDossier } from "./op16-ace.js";
import { op17ShanksDossier } from "./op17-shanks.js";
import { op17KaidoDossier } from "./op17-kaido.js";
import { op17KaidoTcgmmDossier } from "./op17-kaido-tcgmm.js";
import { op17XebecDossier } from "./op17-xebec.js";
import { st18Dossier } from "./st18.js";
import { st26Dossier } from "./st26.js";
import { st27Dossier } from "./st27.js";
import { st22Dossier } from "./st22.js";
import { st23Dossier } from "./st23.js";
import { st29Dossier } from "./st29.js";
import { st30Dossier } from "./st30.js";
import { st30LuffyAceCdmxDossier } from "./st30-luffy-ace-cdmx.js";
import { st31Dossier } from "./st31.js";
import { st32Dossier } from "./st32.js";
import { st33Dossier } from "./st33.js";
import { st33KuzanTournamentDossier } from "./st33-kuzan-tournament.js";
import { op14HancockTournamentDossier } from "./op14-hancock-tournament.js";
import { op09BuggyTcgmmDossier } from "./op09-buggy-tcgmm.js";
import { op14LawTcgplayerDossier } from "./op14-law-tcgplayer.js";
import { eb05RobinTcgmmDossier } from "./eb05-robin-tcgmm.js";
import { op12RosinanteTcgmmDossier } from "./op12-rosinante-tcgmm.js";
import { st34Dossier } from "./st34.js";
import { st35Dossier } from "./st35.js";
import { st36Dossier } from "./st36.js";
import { st37Dossier } from "./st37.js";
import { st38Dossier } from "./st38.js";
import { st29LuffyTournamentDossier } from "./st29-luffy-tournament.js";
import { op11KatakuriTournamentDossier } from "./op11-katakuri-tournament.js";
import { op05LuffyStoreBattle2026Dossier } from "./op05-luffy-store-battle-2026.js";
import { op10KidChinoizeDossier } from "./op10-kid-chinoize.js";
import { op11ShirahoshiTournamentDossier } from "./op11-shirahoshi-tournament.js";
import { op12SanjiTournamentDossier } from "./op12-sanji-tournament.js";
import { op06YamatoTournamentDossier } from "./op06-yamato-tournament.js";
import { op07VegapunkStoreBattleDossier } from "./op07-vegapunk-store-battle.js";
import { op09ShanksStoreBattleDossier } from "./op09-shanks-store-battle.js";
import { op13RogerTournamentDossier } from "./op13-roger-tournament.js";
import { eb03ViviTournamentDossier } from "./eb03-vivi-tournament.js";
import { op14DoflamingoTournamentDossier } from "./op14-doflamingo-tournament.js";
import { op12KoalaTournamentDossier } from "./op12-koala-tournament.js";
import { op14MoriaTournamentDossier } from "./op14-moria-tournament.js";
import { op17ShanksTournamentDossier } from "./op17-shanks-tournament.js";
import { op15EnelChinoizeDossier } from "./op15-enel-chinoize.js";
import { op12RayleighTournamentDossier } from "./op12-rayleigh-tournament.js";
import { eb04BonneyTournamentDossier } from "./eb04-bonney-tournament.js";
import { op14JinbeTournamentDossier } from "./op14-jinbe-tournament.js";
import { op13AceTournamentDossier } from "./op13-ace-tournament.js";
import { op05EnelTcgmmDossier } from "./op05-enel-tcgmm.js";
import { eb02LuffyTournamentDossier } from "./eb02-luffy-tournament.js";
import { op11JinbeTournamentDossier } from "./op11-jinbe-tournament.js";
import { op09LuffyTournamentDossier } from "./op09-luffy-tournament.js";
import { st21LuffyOpenDossier } from "./st21-luffy-open.js";
import { op17LinlinTournamentDossier } from "./op17-linlin-tournament.js";
import { op13LuffyHiroshimaDossier } from "./op13-luffy-hiroshima.js";
import { op16LuffyTcgplayerDossier } from "./op16-luffy-tcgplayer.js";
import { op11KobyRegionalT16Dossier } from "./op11-koby-regional-t16.js";
import { op17NewgateChinoizeDossier } from "./op17-newgate-chinoize.js";
import { op16AceFlameflameDossier } from "./op16-ace-flameflame.js";
import { st22AceNewgateTournamentDossier } from "./st22-ace-newgate-tournament.js";
import { op15RebeccaTournamentDossier } from "./op15-rebecca-tournament.js";
import { op13ImuTournamentDossier } from "./op13-imu-tournament.js";
import { op18KarooPreviewDossier } from "./op18-karoo-preview.js";
import { op18FrankyOpenDossier } from "./op18-franky-open.js";
import { op18LuffyChinoizeDossier } from "./op18-luffy-chinoize.js";
import { op18AllSundayTournamentDossier } from "./op18-all-sunday-tournament.js";
import { op18GunkoPreviewDossier } from "./op18-gunko-preview.js";
import { op18SpandamPreviewDossier } from "./op18-spandam-preview.js";
import { op10SugarLadderDossier } from "./op10-sugar-ladder.js";
import { st14LuffyLadderDossier } from "./st14-luffy-ladder.js";
import { op08ChopperLadderDossier } from "./op08-chopper-ladder.js";
import { op08KingLadderDossier } from "./op08-king-ladder.js";
import { st10LuffyLadderDossier } from "./st10-luffy-ladder.js";
import { op11LuffyLadderDossier } from "./op11-luffy-ladder.js";
import { p163MihawkLadderDossier } from "./p163-mihawk-ladder.js";
import { op05BettyLadderDossier } from "./op05-betty-ladder.js";
import { op16BuggyLadderDossier } from "./op16-buggy-ladder.js";
import { st13SaboLadderDossier } from "./st13-sabo-ladder.js";
import { st38CrocodileLadderDossier } from "./st38-crocodile-ladder.js";
import type { DeckStrategyDossier } from "./types.js";

const dossiers: Readonly<Record<string, DeckStrategyDossier>> = {
  "ST21-001#20": st31Dossier,
  "OP12-020#11": st32Dossier,
  "OP12-040#9": st33Dossier,
  "OP11-062#10": st34Dossier,
  "OP13-004#34": st35Dossier,
  "OP10-099#12": st36Dossier,
  "ST37-001#14": st37Dossier,
  "ST38-001#30": st38Dossier,
  "OP11-041#14": op16NamiDossier,
  "OP16-080#14": op16TeachDossier,
  "OP15-058#25": op16EnelDossier,
  "OP16-060#4": op16SengokuDossier,
  "OP15-001#11": op15KriegDossier,
  "OP17-099#16": op17LinlinDossier,
  "OP15-002#6": op15LucyDossier,
  "OP15-039#4": op15RebeccaDossier,
  "OP13-079#10": op13ImuDossier,
  "OP15-022#13": op15BrookDossier,
  "OP15-098#11": op15LuffyDossier,
  "EB03-001#16": eb03ViviDossier,
  "OP14-001#24": op14LawDossier,
  "OP14-041#17": op14HancockDossier,
  "OP14-040#6": op14JinbeDossier,
  "OP16-079#18": op16YamatoDossier,
  "OP14-079#33": op14CrocodileDossier,
  "OP14-080#15": op14MoriaDossier,
  "OP12-081#16": op12KoalaDossier,
  "EB02-010#11": eb02LuffyDossier,
  "OP11-022#14": op11ShirahoshiDossier,
  "OP06-042#1":
    op06ReijuRegionalDossier,
  "OP13-002#14": op13AceDossier,
  "OP12-041#5": op12SanjiDossier,
  "OP10-042#0": op10UsoppDossier,
  "OP11-021#4": op11JinbeDossier,
  "OP09-042#28": op09BuggyDossier,
  "OP12-001#4": op12RayleighDossier,
  "OP14-060#11":
    op14DoflamingoDossier,
  "OP13-003#8": op13RogerDossier,
  "OP16-022#18": op16LuffyDossier,
  "OP13-004#7":
    op13SaboTcgmmDossier,
  "OP17-020#19": op17ShanksDossier,
  "OP16-001#23": op16AceDossier,
  "OP17-039#5":
    op17XebecTcgmmDossier,
  "OP08-058#9": op08PuddingDossier,
  "OP12-020#6": op12ZoroPostBanDossier,
  "OP12-040#4": st33KuzanTournamentDossier,
  "OP14-041#8":
    op14HancockTournamentDossier,
  "OP09-042#7": op09BuggyTcgmmDossier,
  "OP14-001#8":
    op14LawTcgplayerDossier,
  "EB05-010#7":
    eb05RobinTcgmmDossier,
  "OP12-061#8":
    op12RosinanteTcgmmDossier,
  "OP17-039#30": op17XebecDossier,
  "OP17-079#24": op17LuffyDossier,
  "OP17-079#16": op17LuffyOpenDossier,
  "OP17-058#25": op17KaidoDossier,
  "OP17-058#8": op17KaidoTcgmmDossier,
  "OP06-022#7": op06YamatoDossier,
  "EB04-001#13": eb04BonneyDossier,
  "OP17-001#13": op17NewgateDossier,
  "OP09-062#6":
    op09RobinDossier,
  "OP05-060#7": st18Dossier,
  "ST22-001#3": st22Dossier,
  "OP09-001#8": st23Dossier,
  "OP09-061#17": st26Dossier,
  "OP09-081#44": st27Dossier,
  "ST29-001#16": st29Dossier,
  "ST30-001#25": st30Dossier,
  "ST30-001#6":
    st30LuffyAceCdmxDossier,
  "ST29-001#8":
    st29LuffyTournamentDossier,
  "OP11-062#4":
    op11KatakuriTournamentDossier,
  "OP05-060#1":
    op05LuffyStoreBattle2026Dossier,
  "OP10-099#4": op10KidChinoizeDossier,
  "OP11-022#3":
    op11ShirahoshiTournamentDossier,
  "OP12-041#1": op12SanjiTournamentDossier,
  "OP06-022#4":
    op06YamatoTournamentDossier,
  "OP07-097#1":
    op07VegapunkStoreBattleDossier,
  "OP09-001#4":
    op09ShanksStoreBattleDossier,
  "OP13-003#4":
    op13RogerTournamentDossier,
  "EB03-001#8":
    eb03ViviTournamentDossier,
  "OP14-060#4":
    op14DoflamingoTournamentDossier,
  "OP12-081#7":
    op12KoalaTournamentDossier,
  "OP14-080#8":
    op14MoriaTournamentDossier,
  "OP17-020#7": op17ShanksTournamentDossier,
  "OP15-058#9": op15EnelChinoizeDossier,
  "OP12-001#0":
    op12RayleighTournamentDossier,
  "EB04-001#6":
    eb04BonneyTournamentDossier,
  "OP14-040#0": op14JinbeTournamentDossier,
  "OP13-002#7":
    op13AceTournamentDossier,
  "OP05-098#6": op05EnelTcgmmDossier,
  "EB02-010#4":
    eb02LuffyTournamentDossier,
  "OP11-021#0": op11JinbeTournamentDossier,
  "OP09-061#4":
    op09LuffyTournamentDossier,
  "ST21-001#7": st21LuffyOpenDossier,
  "OP17-099#7": op17LinlinTournamentDossier,
  "OP13-001#0":
    op13LuffyHiroshimaDossier,
  "OP16-022#7":
    op16LuffyTcgplayerDossier,
  "OP11-001#5":
    op11KobyRegionalT16Dossier,
  "OP17-001#6": op17NewgateChinoizeDossier,
  "OP16-001#8": op16AceFlameflameDossier,
  "ST22-001#0":
    st22AceNewgateTournamentDossier,
  "OP15-039#0":
    op15RebeccaTournamentDossier,
  "OP13-079#5": op13ImuTournamentDossier,
  "OP18-001#5": op18KarooPreviewDossier,
  "OP18-021#7": op18FrankyOpenDossier,
  "OP18-022#8":
    op18LuffyChinoizeDossier,
  "OP18-041#0":
    op18AllSundayTournamentDossier,
  "OP18-060#8":
    op18GunkoPreviewDossier,
  "OP18-079#4":
    op18SpandamPreviewDossier,
  "OP10-003#8": op10SugarLadderDossier,
  "ST14-001#0": st14LuffyLadderDossier,
  "OP08-001#0": op08ChopperLadderDossier,
  "OP08-057#0": op08KingLadderDossier,
  "ST10-002#11": st10LuffyLadderDossier,
  "OP11-040#0": op11LuffyLadderDossier,
  "P-163#6": p163MihawkLadderDossier,
  "OP05-002#7": op05BettyLadderDossier,
  "OP16-041#9": op16BuggyLadderDossier,
  "ST13-001#7": st13SaboLadderDossier,
  "ST38-001#1": st38CrocodileLadderDossier,
};

export const DOSSIER_DECK_IDS: ReadonlySet<string> = new Set(
  Object.keys(dossiers),
);

export function deckStrategyDossier(deckId: string): DeckStrategyDossier {
  const exact = dossiers[deckId];
  if (exact) return exact;
  const leader = deckManifests[deckId]?.leader;
  if (leader) {
    const byLeader = Object.entries(dossiers).find(
      ([id]) => deckManifests[id]?.leader === leader,
    );
    if (byLeader) return byLeader[1];
  }
  return genericDossier(deckId);
}

export function dossierDeckIdsForLeader(leader: string): readonly string[] {
  return Object.keys(dossiers).filter(
    (deckId) => deckManifests[deckId]?.leader === leader,
  );
}

export function deckDossierPrompt(
  deckId: string,
  manifest: DeckManifest,
): object {
  const { counterplay, ...strategy } = deckStrategyDossier(deckId);
  return {
    format: formatLine(manifest),
    strategy,
    howOpponentsBeatThisDeck: counterplay,
    leader: cardForPrompt(manifest.leader),
    cards: Object.entries(manifest.cards)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([cardNumber, count]) => ({
        count,
        ...cardForPrompt(cardNumber),
      })),
  };
}

function cardForPrompt(
  cardNumber: string,
): Omit<CardDefinition, "rules"> & { effect?: string; trigger?: string } {
  const card: Partial<CardDefinition> & Omit<CardDefinition, "rules"> = {
    ...requireKnownCard(cardNumber),
  };
  delete card.rules;
  const text = printedText(cardNumber);
  return text ? { ...card, ...text } : card;
}

function formatLine(manifest: DeckManifest): string {
  return deckFormat(manifest) === "extra"
    ? "Extra Regulation. This list contains printings that have rotated out of Standard, so it is legal only in Extra."
    : "Standard. Every printing in this list is legal in the current Standard format.";
}

export function opponentScoutingPrompt(
  deckId: string,
  manifest: DeckManifest,
): object {
  const strategy = deckStrategyDossier(deckId);
  return {
    scope:
      "Public scouting only. This is a representative archetype profile, not the opponent's submitted deck list, hand, Life, deck order, or exact card counts.",
    leader: cardForPrompt(manifest.leader),
    format: formatLine(manifest),
    archetype: strategy.archetype,
    commonVariants: strategy.commonVariants,
    commonCombos: strategy.commonCombos,
    commonStrategy: strategy.gamePlan,
    likelyPriorities: strategy.priorities,
    counterplay: strategy.counterplay,
    commonKeyCards: strategy.keyCardNumbers.map(cardForPrompt),
    sources: strategy.sources,
  };
}

export function llmMatchContext(
  selfDeckId: string,
  selfManifest: DeckManifest,
  opponentDeckId: string,
  opponentManifest: DeckManifest,
): object {
  return {
    selfDeck: deckDossierPrompt(selfDeckId, selfManifest),
    opponentScouting: opponentScoutingPrompt(opponentDeckId, opponentManifest),
  };
}
