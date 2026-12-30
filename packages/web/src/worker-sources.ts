import { getEngineBootstrap, initEngine } from "@one-piece-sim/engine-core";

function spawnWorker(source: string): Worker {
  const url = URL.createObjectURL(
    new Blob([source], { type: "text/javascript" }),
  );
  const worker = new Worker(url);
  URL.revokeObjectURL(url);
  void initEngine().then(() => {
    worker.postMessage({ engineBootstrap: getEngineBootstrap() });
  });
  return worker;
}

export function createMainWorker(): Worker {
  return spawnWorker(__WORKER_SOURCE__);
}

export function createAnalyticsWorker(): Worker {
  return spawnWorker(__ANALYTICS_WORKER_SOURCE__);
}
