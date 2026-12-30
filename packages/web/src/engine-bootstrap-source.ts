import { initEngine, type EngineBootstrap } from "@one-piece-sim/engine-core";

export interface EngineBootstrapMessage {
  engineBootstrap: EngineBootstrap;
}

export function isEngineBootstrapMessage(
  data: unknown,
): data is EngineBootstrapMessage {
  return typeof data === "object" && data !== null && "engineBootstrap" in data;
}

export function receiveEngineBootstrap(message: EngineBootstrapMessage): void {
  void initEngine(message.engineBootstrap);
}
