import { sha256Hex } from "@one-piece-sim/protocol";

/**
 * Canonical JSON serialization for `hashState`: writes directly without
 * allocating a key-sorted copy, matching `JSON.stringify` semantics (omit
 * `undefined`/function object keys, write `null` in arrays, array-index keys
 * first in numeric order, remaining keys sorted with `localeCompare`).
 */
const MAX_ARRAY_INDEX = 4294967294; // 2^32 - 2, the last valid array index.

function isArrayIndexKey(key: string): boolean {
  if (key.length === 0 || key.length > 10) return false;
  if (key === "0") return true;
  if (key.charCodeAt(0) === 48) return false; // a leading zero is a string key
  for (let index = 0; index < key.length; index += 1) {
    const code = key.charCodeAt(index);
    if (code < 48 || code > 57) return false;
  }
  return Number(key) <= MAX_ARRAY_INDEX;
}

/**
 * The order an object's keys serialize in, by the keys as enumerated.
 *
 * A game state holds hundreds of objects of a few dozen shapes -- every card
 * instance has the same keys in the same order -- and `localeCompare` is the
 * expensive part of ordering them. The order depends only on the key list, so
 * it is worked out once per distinct list and looked up by the list joined on
 * a character no key contains. Bounded by the number of distinct shapes, which
 * is a property of the state's type, not of how many games are played.
 */
interface OrderedKey {
  key: string;
  /** `JSON.stringify(key) + ":"`, written ahead of the value. */
  prefix: string;
}

const keyOrders = new Map<string, readonly OrderedKey[]>();

function orderedKeys(record: Record<string, unknown>): readonly OrderedKey[] {
  const enumerated = Object.keys(record);
  const signature = enumerated.join("\u0000");
  const cached = keyOrders.get(signature);
  if (cached) return cached;
  const keys = [...enumerated].sort((left, right) => left.localeCompare(right));
  const indexKeys: string[] = [];
  const namedKeys: string[] = [];
  for (const key of keys) {
    (isArrayIndexKey(key) ? indexKeys : namedKeys).push(key);
  }
  indexKeys.sort((left, right) => Number(left) - Number(right));
  const ordered = [...indexKeys, ...namedKeys].map((key) => ({
    key,
    prefix: JSON.stringify(key) + ":",
  }));
  keyOrders.set(signature, ordered);
  return ordered;
}

/** The JSON text for `value`, or `undefined` when JSON has no text for it. */
function serialize(value: unknown): string | undefined {
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "number":
      return Number.isFinite(value) ? String(value) : "null";
    case "boolean":
      return value ? "true" : "false";
    case "object":
      break;
    default:
      // `undefined`, functions and symbols have no JSON text; a bigint throws,
      // exactly as it did through `JSON.stringify`.
      return JSON.stringify(value);
  }
  if (value === null) return "null";
  if (Array.isArray(value)) {
    let text = "[";
    for (let index = 0; index < value.length; index += 1) {
      if (index > 0) text += ",";
      text += serialize(value[index]) ?? "null";
    }
    return text + "]";
  }
  let text = "{";
  let first = true;
  const record = value as Record<string, unknown>;
  for (const { key, prefix } of orderedKeys(record)) {
    const childText = serialize(record[key]);
    if (childText === undefined) continue;
    if (!first) text += ",";
    first = false;
    text += prefix + childText;
  }
  return text + "}";
}

export function canonicalJson(value: unknown): string {
  // The reference implementation returned `JSON.stringify`'s `undefined` for a
  // value with no JSON text; the declared type never admitted it, and no caller
  // passes one, so the cast keeps the signature rather than widening it.
  return serialize(value) as string;
}

export function hashState(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}
