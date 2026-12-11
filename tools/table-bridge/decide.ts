import { DeciderCore } from "./decide-core.js";
import { readModelFiles, type ModelLocation } from "./model-source.js";

export type { Decision } from "./decide-core.js";
export { simMove } from "./decide-core.js";

export class Decider extends DeciderCore {
  /** A pack file and the folder of adapters beside it. */
  constructor(modelPath: string, adapterDir?: string);
  /** Packs already in hand, as `resolveModel` returns them. */
  constructor(model: ModelLocation);
  constructor(first: string | ModelLocation, adapterDir?: string) {
    super(
      typeof first === "string"
        ? { ...readModelFiles(first, adapterDir), release: "local" }
        : first,
    );
  }
}
