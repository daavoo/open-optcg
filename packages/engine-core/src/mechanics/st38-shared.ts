/**
 * Shared fragments for ST-38 (Baroque Works).
 */
import type { MechanicCondition, MechanicEffect } from "../mechanics.js";

export const BAROQUE_LEADER: MechanicCondition = {
  kind: "leader-type-including",
  player: "self",
  text: "Baroque Works",
};

/**
 * Shared `[Main]` / `[Trigger]` program for ST38-017: K.O. an opposing
 * Character with cost 5 or less, then K.O. one of your own `{Baroque Works}`
 * Characters.
 */
export const st38PoisonEffect: MechanicEffect = {
  kind: "sequence",
  effects: [
    {
      kind: "choose",
      selector: {
        player: "opponent",
        zone: "board",
        category: "character",
        maxCost: 5,
      },
      bind: "st38-017-opp",
      min: 0,
      max: 1,
      effect: { kind: "knock-out", binding: "st38-017-opp" },
    },
    {
      kind: "choose",
      selector: {
        player: "self",
        zone: "board",
        category: "character",
        type: "Baroque Works",
      },
      bind: "st38-017-self",
      min: 0,
      max: 1,
      effect: { kind: "knock-out", binding: "st38-017-self" },
    },
  ],
};
