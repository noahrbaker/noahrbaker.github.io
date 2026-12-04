import { compareSets, pathBias } from './engine/diagnostics';
import { confoundingBounds } from './engine/sensitivity';
import { identificationScan } from './engine/identification';
import { mediationConditions, mediationFormula, mediationTruth } from './engine/mediation';
import type { AnalysisSpec, Dag, SimConfig } from './engine/types';
import type { SetRow } from './engine/diagnostics';

interface Req { runId: number; dag: Dag; spec: AnalysisSpec; cfg: SimConfig; sets: { set: string[]; tags: SetRow['tags'] }[] }

self.onmessage = (e: MessageEvent<Req>) => {
  const { runId, dag, spec, cfg, sets } = e.data;
  try {
    const paths = pathBias(dag, spec, cfg);
    const cmp = compareSets(dag, spec, sets, cfg);
    const bounds = confoundingBounds(dag, spec);
    const m = spec.mediator;
    const mediation = m ? { m, truth: mediationTruth(dag, m, cfg.seed), check: mediationConditions(dag, m, spec.adjust), est: mediationFormula(dag, m, spec.adjust) } : null;
    const ident = identificationScan(dag);
    self.postMessage({ type: 'done', runId, res: { paths, sets: cmp, bounds, mediation, ident } });
  } catch (err) {
    self.postMessage({ type: 'error', runId, message: err instanceof Error ? err.message : String(err) });
  }
};
