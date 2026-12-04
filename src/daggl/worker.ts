import { runSimulation } from './engine/simulate';
import type { AnalysisSpec, Dag, SimConfig } from './engine/types';

interface Req { runId: number; dag: Dag; spec: AnalysisSpec; cfg: SimConfig }

self.onmessage = (e: MessageEvent<Req>) => {
  const { runId, dag, spec, cfg } = e.data;
  try {
    const res = runSimulation(dag, spec, cfg, (done) => self.postMessage({ type: 'progress', runId, done }));
    self.postMessage({ type: 'done', runId, res });
  } catch (err) {
    self.postMessage({ type: 'error', runId, message: err instanceof Error ? err.message : String(err) });
  }
};
