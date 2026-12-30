import {
  deckCardRows,
  validateDeckCardRows,
} from "@one-piece-sim/decks";

const checkOnly = process.argv.includes("--check");
const errors = validateDeckCardRows();

if (!checkOnly) {
  process.stdout.write(
    `${JSON.stringify(
      {
        schemaVersion: 3,
        rows: deckCardRows,
        errors,
      },
      null,
      2,
    )}\n`,
  );
} else if (errors.length === 0) {
  process.stdout.write(
    `Deck provenance valid: ${String(deckCardRows.length)} identities\n`,
  );
} else {
  process.stderr.write(`${errors.join("\n")}\n`);
  process.exitCode = 1;
}
