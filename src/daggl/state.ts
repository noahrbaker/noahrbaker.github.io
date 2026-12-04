import type { AnalysisSpec, Dag, EstimatorId, SimConfig } from './engine/types';
import { PRESETS } from './presets';
import { tidyDag } from './engine/scales';

export interface LabState {
  dag: Dag;
  spec: AnalysisSpec;
  cfg: SimConfig;
  presetId: string | null;
}

export const ALL_ESTIMATORS: EstimatorId[] = ['crude', 'regression', 'gcomp', 'iptw', 'aipw', 'ipcw'];
export const BASE_ESTIMATORS: EstimatorId[] = ['crude', 'regression', 'gcomp', 'iptw', 'aipw'];
export const DEFAULT_CFG: SimConfig = { n: 1000, reps: 200, seed: 2026, estimators: BASE_ESTIMATORS, truncate: null, bootstrap: 0, truthN: 200_000, modelForm: 'main' };

export function fromPreset(id: string): LabState {
  const p = PRESETS.find((x) => x.id === id) ?? PRESETS[0];
  return { dag: structuredClone(p.dag), spec: structuredClone(p.spec), cfg: { ...DEFAULT_CFG, ...p.cfg }, presetId: p.id };
}

export function encodeState(s: LabState): string {
  // Full precision: a shared link must reproduce the scenario exactly.
  const json = JSON.stringify(s);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeState(hash: string): LabState | null {
  try {
    const b64 = hash.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64);
    const json = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    const s = JSON.parse(json) as LabState;
    if (!Array.isArray(s.dag?.nodes) || !Array.isArray(s.dag?.edges) || !s.spec || !s.cfg) return null;
    const ids = new Set(s.dag.nodes.map((n) => n.id));
    const has = (id: unknown): id is string => typeof id === 'string' && ids.has(id);
    const dag = {
      ...s.dag,
      edges: s.dag.edges.filter((e) => has(e.from) && has(e.to) && e.from !== e.to),
      exposure: has(s.dag.exposure) ? s.dag.exposure : null,
      outcome: has(s.dag.outcome) ? s.dag.outcome : null,
    };
    const list = (v: unknown) => (Array.isArray(v) ? v.filter(has) : []);
    const spec = {
      ...s.spec,
      adjust: list(s.spec.adjust), selectOn: list(s.spec.selectOn),
      modifier: has(s.spec.modifier) ? s.spec.modifier : undefined,
      mediator: has(s.spec.mediator) ? s.spec.mediator : undefined,
      ...(Array.isArray(s.spec.laterExposures) ? { laterExposures: list(s.spec.laterExposures) } : {}),
      strategies: undefined as AnalysisSpec['strategies'],
    };
    // Keep only rules of the form '1', '0', 'if:<id>' or 'ifnot:<id>' for nodes that exist.
    const ruleOk = (r: unknown) => r === '1' || r === '0' || (typeof r === 'string' && /^(if|ifnot):/.test(r) && has(r.slice(r.indexOf(':') + 1)));
    const strat = (o: unknown) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([k, r]) => has(k) && ruleOk(r))) as Record<string, string>;
    if (Array.isArray(s.spec.strategies) && s.spec.strategies.length === 2) spec.strategies = [strat(s.spec.strategies[0]), strat(s.spec.strategies[1])];
    else delete spec.strategies;
    tidyDag(dag);
    return { ...s, dag, spec, cfg: { ...DEFAULT_CFG, ...s.cfg }, presetId: PRESETS.some((p) => p.id === s.presetId) ? s.presetId : null };
  } catch {
    return null;
  }
}

export const ESTIMATOR_INFO: Record<EstimatorId, { name: string; short: string; note: string }> = {
  crude: {
    name: 'Crude contrast', short: 'Crude',
    note: 'Unadjusted comparison of exposed and unexposed; Wald confidence intervals.',
  },
  regression: {
    name: 'Outcome regression', short: 'Regression',
    note: 'Coefficient of A in a main-effects logistic (binary Y) or linear (continuous Y) model given the adjustment set, whatever model form is chosen for the other estimators. For a binary outcome this is a conditional OR; its target is computed as the value the same model would estimate in a randomized trial of this population [@greenland1999collapse]. If the model is misspecified, the coefficient has no single conditional meaning, and the Working models note says how far its observational value is from that target.',
  },
  gcomp: {
    name: 'g-computation (standardization)', short: 'g-comp',
    note: 'Fits the outcome model (main effects by default; saturated under Advanced), predicts every individual’s outcome under A = 1 and A = 0, and averages [@robins1986; @snowden2011]. It is consistent only if the outcome model is correctly specified. DAGgl does not compute an analytic standard error for it; standard errors come from a nonparametric bootstrap of the whole procedure, which is off by default because it refits the outcome model in every resample [@snowden2011; @hernan2020].',
  },
  iptw: {
    name: 'IPTW (Hájek)', short: 'IPTW',
    note: 'Normalized inverse probability of treatment weighting with a main-effects logistic propensity model, or a saturated one under Advanced [@rosenbaum1983; @robins2000; @cole2008]. It is consistent only if the propensity model is correctly specified. SEs treat the estimated propensity score as known, which makes them conservative in large samples when the propensity model is correct [@lunceford2004]. With extreme weights they can be too small.',
  },
  aipw: {
    name: 'Augmented IPW (doubly robust)', short: 'AIPW',
    note: 'Combines the outcome and propensity models; consistent if either is correctly specified, though it can perform poorly when both are wrong [@robins1994; @bang2005; @kang2007]. SEs from the estimated influence function.',
  },
  ipcw: {
    name: 'IPTW with inverse probability of censoring (observation) weights', short: 'IPTW + IPCW',
    note: 'For missing data. Each complete case is weighted by the inverse of its probability of being complete, from a logistic model (main effects, or saturated under Advanced) fitted to everyone. Its covariates are variables recorded for everyone given which the missingness indicators are independent of the exposure, outcome and adjustment set: the recorded causes of the indicators, plus other recorded variables when an unrecorded cause links the indicators to the analysis. The weight is multiplied by its inverse probability of treatment, from a propensity model of the same form as IPTW fitted to the weighted complete cases, with the same truncation [@robins1994; @seaman2013]. It removes bias from the missing data if both models are correct and such recorded variables exist. When they do not, as for data missing not at random, DAGgl says so, and the weights may leave bias. SEs treat the weights as known.',
  },
};
