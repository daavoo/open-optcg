import type { Archetype } from "../policy-module.js";

/**
 * Broad play pattern per Leader. Leaf module with a type-only import to avoid
 * an import cycle through `tactics.ts`; cross-checked by `test/strategy-profiles.test.ts`.
 */
const ARCHETYPE_BY_LEADER: ReadonlyMap<string, Archetype> = new Map([
  ["ST21-001", "aggro"], // ST31 Monkey.D.Luffy
  ["OP12-020", "aggro"], // ST32 Roronoa Zoro
  ["OP12-040", "control"], // ST33 Kuzan
  ["OP11-062", "control"], // ST34 Charlotte Katakuri
  ["OP13-004", "midrange"], // ST35 Sabo
  ["OP10-099", "midrange"], // ST36 Eustass"Captain"Kid
  ["OP16-022", "midrange"], // OP16 Green/Blue Luffy
  // OP15 Blue/Yellow Nami
  ["OP11-041", "control"],
  // OP16 Black/Yellow Marshall.D.Teach
  ["OP16-080", "control"],
  // OP15 Purple Enel
  ["OP15-058", "aggro"],
  // "SEALED-LUFFY" is not a real card number -- it is `SEALED_LEADER` from
  ["SEALED-LUFFY", "midrange"],
  // OP17 Green Shanks
  ["OP17-020", "control"],
  // OP17 Blue Rocks D
  ["OP17-039", "control"],
  // OP10 (Blue/Black) Usopp, Bandai's own feature deck
  ["OP10-042", "control"],
  // OP17 Black Monkey.D.Luffy
  ["OP17-079", "midrange"],
  // OP16 Red Portgas.D.Ace
  ["OP16-001", "aggro"],
  // OP17 Purple Kaido
  ["OP17-058", "control"],
  // OP17 Red/Green Luffy & Ace
  ["ST30-001", "aggro"],
  // (Green/Yellow) Yamato
  ["OP06-022", "aggro"],
  // OP14 (Blue) Jinbe, Bandai's own feature deck
  ["OP14-040", "aggro"],
  // EB04 Red/Yellow Jewelry Bonney
  ["EB04-001", "midrange"],
  // OP17 (Red) Edward.Newgate
  ["OP17-001", "control"],
  // OP09 (Purple/Yellow) Nico Robin
  ["OP09-062", "midrange"],
  // OP16 (Purple) Sengoku
  ["OP16-060", "control"],
  // OP15 (Red/Green) Krieg, Bandai's own feature deck
  ["OP15-001", "control"],
  // OP17 (Yellow) Charlotte Linlin, Bandai's own feature deck
  ["OP17-099", "control"],
  // OP08 (Purple/Yellow) Charlotte Pudding, on the same OP-17 yellow [Trigger]
  ["OP08-058", "control"],
  // OP05 (Yellow) Enel, an Open OPTCG list
  ["OP05-098", "control"],
  // OP15 (Red/Blue) Lucy, Bandai's own feature deck
  ["OP15-002", "control"],
  // OP15 (Blue) Rebecca, Bandai's own feature deck
  ["OP15-039", "aggro"],
  // OP13 (Black) Imu, Bandai's own feature deck
  ["OP13-079", "midrange"],
  // OP15 (Green/Black) Brook, Bandai's own feature deck
  ["OP15-022", "midrange"],
  // OP15 (Yellow) Monkey.D.Luffy, Bandai's own feature deck
  ["OP15-098", "midrange"],
  // EB03 (Red/Blue) Nefeltari Vivi, Bandai's own feature deck
  ["EB03-001", "midrange"],
  // OP14 (Red) Trafalgar Law, Bandai's own feature deck
  ["OP14-001", "midrange"],
  // OP14 (Blue/Yellow) Boa Hancock, Bandai's own feature deck
  ["OP14-041", "midrange"],
  // OP14 (Purple) Donquixote Doflamingo, Bandai's own feature deck
  ["OP14-060", "control"],
  // OP13 (Red/Purple) Gol.D.Roger, Bandai's own feature deck
  ["OP13-003", "midrange"],
  // OP16 (Black) Yamato, Bandai's own feature deck
  ["OP16-079", "midrange"],
  // OP14 (Black) Crocodile, Bandai's own feature deck
  ["OP14-079", "midrange"],
  // OP14 (Black/Yellow) Gecko Moria, Bandai's own feature deck
  ["OP14-080", "midrange"],
  // OP12 (Black/Yellow) Koala, Bandai's own feature deck
  ["OP12-081", "midrange"],
  // EB-02 (Green/Purple) Monkey.D.Luffy, Bandai's own feature deck
  ["EB02-010", "midrange"],
  // OP11 (Green/Yellow) Shirahoshi, Bandai's own feature deck
  ["OP11-022", "midrange"],
  // OP06 (Blue/Purple) Vinsmoke Reiju, a Store Battle 1st-place list
  ["OP06-042", "midrange"],
  // EB05 (Green/Yellow) Nico Robin, TCG Match Making's EB05 list
  ["EB05-010", "midrange"],
  // OP12 (Purple/Yellow) Donquixote Rosinante, TCG Match Making's EB05 list;
  ["OP12-061", "midrange"],
  // OP11 (Red/Black) Koby, a Regional Final 2nd-place list
  ["OP11-001", "midrange"],
  // OP07 (Yellow) Vegapunk, a Store Battle 1st-place list
  ["OP07-097", "control"],
  // OP13 (Red/Blue) Portgas.D.Ace, Bandai's own feature deck
  ["OP13-002", "midrange"],
  // OP12 (Blue/Purple) Sanji, Bandai's own feature deck
  ["OP12-041", "midrange"],
  // OP11 (Green) Jinbe, Bandai's own feature deck
  ["OP11-021", "midrange"],
  // OP09 (Blue) Buggy, Bandai's own feature deck, built on the ST-25 starter
  ["OP09-042", "midrange"],
  // OP12 (Red) Silvers Rayleigh, Bandai's own feature deck
  ["OP12-001", "aggro"],
  // ST-18 (Purple) Monkey.D.Luffy, Bandai's own starter deck, on the OP05-060
  ["OP05-060", "midrange"],
  // ST-26 (Purple/Black) Monkey.D.Luffy, Bandai's own starter deck
  ["OP09-061", "midrange"],
  // ST-27 (Black) Marshall.D.Teach, Bandai's own recommended list for the
  ["OP09-081", "control"],
  // ST-29 (Yellow) Monkey.D.Luffy, Bandai's own starter deck
  ["ST29-001", "midrange"],
  // ST-22 (Blue) Ace & Newgate, Bandai's own starter deck
  ["ST22-001", "midrange"],
  // ST-23 (Red) Shanks, Bandai's own starter deck
  ["OP09-001", "aggro"],
  // OP13 (Red/Green) Monkey.D.Luffy, the list the project ships behind
  ["OP13-001", "midrange"],
  // OP18 (Red/Blue) Karoo, a pre-release list
  ["OP18-001", "aggro"],
  // OP18 (Green/Purple) Franky, the maintainer's pre-release list
  ["OP18-021", "control"],
  // OP18 (Green) Monkey.D.Luffy, a ChinoizeCup list
  ["OP18-022", "midrange"],
  // OP18 (Blue) Ms
  ["OP18-041", "midrange"],
  // OP18 (Purple/Black) Saint Gunko, a pre-release list
  ["OP18-060", "midrange"],
  // OP18 (Black/Yellow) Spandam, a pre-release list
  ["OP18-079", "control"],
  // ST-37 (Red/Blue) Monkey.D.Luffy, Bandai's Alabasta starter deck
  ["ST37-001", "aggro"],
  // ST-38 (Blue/Black) Mr.0(Crocodile), Bandai's Baroque Works starter deck
  ["ST38-001", "midrange"],
]);

export function patternOf(leaderCardNumber: string): Archetype {
  return ARCHETYPE_BY_LEADER.get(leaderCardNumber) ?? "unknown";
}

/** Every Leader with a declared pattern. For consistency checks in tests. */
export function leadersWithPattern(): readonly string[] {
  return [...ARCHETYPE_BY_LEADER.keys()];
}
