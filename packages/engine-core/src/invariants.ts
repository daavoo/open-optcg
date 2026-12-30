import {
  cards as defaultCardDatabase,
  type CardDatabase,
} from "@one-piece-sim/cards";
import type { GameState } from "./model.js";
import { RustInvariantError, rustAssertInvariants } from "./rust-runtime.js";

export { RustInvariantError as GameInvariantError };

export function assertGameStateInvariants(
  state: GameState,
  options: { exactDonCount?: boolean; uniqueIdentities?: boolean } = {},
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _db: CardDatabase = defaultCardDatabase,
): void {
  rustAssertInvariants(
    state,
    options.exactDonCount ?? true,
    options.uniqueIdentities ?? true,
  );
}
