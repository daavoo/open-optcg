export interface DamageReplacementProgram {
  cost: "trash-self";
}

export function registerDamageReplacements(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _programs: ReadonlyMap<string, DamageReplacementProgram>,
): void {}
