/**
 * Structural causal model → data generation, and the Monte Carlo study runner.
 *
 * Binary node:     X = 1{U < p}, U ~ Unif(0,1), with p on the node's scale (scales.ts):
 *                  expit(logit(base) + Σ β·pa), base · exp(Σ β·pa) or base + Σ β·pa
 * Continuous node: X = base + Σ β·pa + σ·ε,   ε standardized (mean 0, SD 1): normal, uniform,
 *                  shifted exponential or scaled t(5)
 *
 * Exogenous noise is drawn once per individual so that counterfactuals under
 * do(A = 1) and do(A = 0) share it (Pearl 2009, ch. 7).
 */
import { topoOrder } from './graph';
import { Rng, logistic, ols, mean, sd, quantile, type Design } from './stats';
import { estimate, saturatedPossible, type EstOut } from './estimators';
import { clamp01, distOf, interactionsOf, invalidNodes, priorEvents, rawRisk, scaleOf } from './scales';
import { exactEligible, exactTruth, modifierOk } from './exact';
import { modelCheck, type ModelCheck } from './modelcheck';
import { activeMissing, observationCovariates } from './missing';
import type { AnalysisSpec, Dag, EstimatorId, ModelForm, NoiseDist, Scale, SimConfig } from './types';

export type Data = Map<string, Float64Array>;
/** Fixed values, per-person values, or a rule computed from the variables already generated. */
export type Intervention = Map<string, number | Float64Array | ((d: Data, i: number) => number)>;

export function drawNoise(dag: Dag, n: number, rng: Rng): Data {
  const noise: Data = new Map();
  for (const id of topoOrder(dag)) {
    const node = dag.nodes.find((x) => x.id === id)!;
    const e = new Float64Array(n);
    if (node.kind === 'binary') for (let i = 0; i < n; i++) e[i] = rng.uniform();
    else drawStd(distOf(node), e, rng);
    noise.set(id, e);
  }
  return noise;
}

const SQ3 = Math.sqrt(3), T5 = Math.sqrt(3 / 5);
/** Fill `e` with standardized (mean 0, SD 1) draws of the given shape. */
function drawStd(d: NoiseDist, e: Float64Array, rng: Rng) {
  const n = e.length;
  if (d === 'normal') for (let i = 0; i < n; i++) e[i] = rng.normal();
  else if (d === 'uniform') for (let i = 0; i < n; i++) e[i] = SQ3 * (2 * rng.uniform() - 1);
  else if (d === 'skewed') for (let i = 0; i < n; i++) e[i] = -Math.log(1 - rng.uniform()) - 1;
  else for (let i = 0; i < n; i++) {
    let c = 0;
    for (let k = 0; k < 5; k++) { const z = rng.normal(); c += z * z; }
    e[i] = T5 * rng.normal() / Math.sqrt(c / 5);
  }
}

export function generate(dag: Dag, noise: Data, n: number, intervene?: Intervention): Data {
  const data: Data = new Map();
  for (const id of topoOrder(dag)) {
    const node = dag.nodes.find((x) => x.id === id)!;
    const out = new Float64Array(n);
    const fixed = intervene?.get(id);
    if (fixed !== undefined) {
      if (typeof fixed === 'number') out.fill(fixed);
      else if (typeof fixed === 'function') for (let i = 0; i < n; i++) out[i] = fixed(data, i);
      else out.set(fixed);
      data.set(id, out);
      continue;
    }
    const inEdges = dag.edges.filter((e) => e.to === id);
    const pa = inEdges.map((e) => data.get(e.from)!);
    const beta = inEdges.map((e) => e.weight);
    const ints = interactionsOf(dag, node).map((t) => ({ a: data.get(t.a)!, b: data.get(t.b)!, w: t.weight }));
    const e = noise.get(id)!;
    const lin = (i: number) => {
      let lp = 0;
      for (let k = 0; k < pa.length; k++) lp += beta[k] * pa[k][i];
      for (const t of ints) lp += t.w * t.a[i] * t.b[i];
      return lp;
    };
    if (node.kind === 'binary') {
      const scale = scaleOf(node);
      const prior = priorEvents(dag, node).map((p) => data.get(p)!);
      for (let i = 0; i < n; i++) out[i] = prior.some((c) => c[i] === 1) || e[i] < clamp01(rawRisk(scale, node.base, lin(i))) ? 1 : 0;
    } else {
      for (let i = 0; i < n; i++) out[i] = node.base + lin(i) + node.noiseSd * e[i];
    }
    data.set(id, out);
  }
  return data;
}

export const TRUTH_N = 200_000;

export interface Truth {
  /** Marginal causal effects on the analysis scale (log for RR/OR). */
  marginal: Partial<Record<Scale, number>>;
  /** Risks / means under do(A=1), do(A=0). */
  mu1: number;
  mu0: number;
  /**
   * Pseudo-true value of the A coefficient in the analyst's outcome regression,
   * evaluated in a hypothetical randomized trial of the same population.
   * Null when undefined (adjustment set contains a descendant of A).
   */
  conditional: number | null;
  /**
   * Marginal causal effect in the selected population, E[Y^a | S = 1], when every
   * selection node is unaffected by A (otherwise the selected population differs by arm).
   */
  selected: { marginal: Partial<Record<Scale, number>>; mu1: number; mu0: number } | null;
  /** 'exact' when computed by enumeration; otherwise simulated from `n` people. */
  method: 'exact' | 'simulated';
  n: number;
  /** Simulation SE of each true value on the analysis scale (0 when exact). */
  se: Partial<Record<Scale, number>>;
  conditionalSe: number;
  selectedSe: Partial<Record<Scale, number>>;
  /** True effect within each level of the chosen modifier (spec.modifier), or null. */
  byModifier: ModifierLevel[] | null;
}

export interface ModifierLevel {
  value: 0 | 1;
  /** Share of the population at this level. */
  share: number;
  marginal: Partial<Record<Scale, number>>;
  se: Partial<Record<Scale, number>>;
  mu1: number;
  mu0: number;
}

export const contrastOf = (yBinary: boolean) => (m1: number, m0: number): Partial<Record<Scale, number>> => yBinary
  ? { RD: m1 - m0, RR: Math.log(m1 / m0), OR: Math.log(m1 / (1 - m1)) - Math.log(m0 / (1 - m0)) }
  : { MD: m1 - m0 };

/** Influence-function SEs for the contrasts of two means estimated from the same N people. */
function contrastSe(y1: Float64Array, y0: Float64Array, mu1: number, mu0: number, yBinary: boolean, keep?: Uint8Array): Partial<Record<Scale, number>> {
  const n = y1.length;
  const se = (f: (i: number) => number) => {
    let s = 0, s2 = 0, k = 0;
    for (let i = 0; i < n; i++) { if (keep && !keep[i]) continue; const v = f(i); s += v; s2 += v * v; k++; }
    if (k < 2) return NaN;
    const m = s / k;
    return Math.sqrt(Math.max(0, s2 / k - m * m) / k);
  };
  const d = (i: number) => (y1[i] - mu1) - (y0[i] - mu0);
  if (!yBinary) return { MD: se(d) };
  return {
    RD: se(d),
    RR: se((i) => (y1[i] - mu1) / mu1 - (y0[i] - mu0) / mu0),
    OR: se((i) => (y1[i] - mu1) / (mu1 * (1 - mu1)) - (y0[i] - mu0) / (mu0 * (1 - mu0))),
  };
}

export function descendantsOf(dag: Dag, a: string): Set<string> {
  const descA = new Set<string>();
  const stack = [a];
  while (stack.length) {
    const v = stack.pop()!;
    for (const e of dag.edges) if (e.from === v && !descA.has(e.to)) { descA.add(e.to); stack.push(e.to); }
  }
  return descA;
}

export function computeTruth(dag: Dag, spec: AnalysisSpec, seed: number, truthN = TRUTH_N, method: 'auto' | 'simulate' = 'auto'): Truth {
  const a = dag.exposure!;
  const y = dag.outcome!;
  const yBinary = dag.nodes.find((x) => x.id === y)!.kind === 'binary';
  const contrast = contrastOf(yBinary);
  const descA = descendantsOf(dag, a);

  if (method === 'auto' && exactEligible(dag)) {
    const ex = exactTruth(dag, spec, descA);
    const zero = (c: Partial<Record<Scale, number>>) => Object.fromEntries(Object.keys(c).map((k) => [k, 0])) as Partial<Record<Scale, number>>;
    const marginal = contrast(ex.mu1, ex.mu0);
    const selected = ex.selected ? { marginal: contrast(ex.selected.mu1, ex.selected.mu0), mu1: ex.selected.mu1, mu0: ex.selected.mu0 } : null;
    const byModifier = ex.byModifier?.map((l, m) => {
      const marg = contrast(l.mu1, l.mu0);
      return { value: m as 0 | 1, share: l.p, marginal: marg, se: zero(marg), mu1: l.mu1, mu0: l.mu0 };
    }) ?? null;
    return {
      marginal, mu1: ex.mu1, mu0: ex.mu0, conditional: ex.conditional, selected,
      method: 'exact', n: 0, se: zero(marginal), conditionalSe: 0, selectedSe: selected ? zero(selected.marginal) : {}, byModifier,
    };
  }

  const N = truthN;
  const rng = new Rng((seed ^ 0x5bd1e995) >>> 0);
  const noise = drawNoise(dag, N, rng);
  const y1 = generate(dag, noise, N, new Map([[a, 1]])).get(y)!;
  const y0 = generate(dag, noise, N, new Map([[a, 0]])).get(y)!;
  const natural = generate(dag, noise, N);
  const mu1 = mean(y1);
  const mu0 = mean(y0);
  const marginal = contrast(mu1, mu0);
  const se = contrastSe(y1, y0, mu1, mu0, yBinary);

  let selected: Truth['selected'] = null;
  let selectedSe: Partial<Record<Scale, number>> = {};
  if (spec.selectOn.length && spec.selectOn.every((sv) => !descA.has(sv))) {
    const keep = new Uint8Array(N);
    let s1 = 0, s0 = 0, k = 0;
    for (let i = 0; i < N; i++) {
      if (spec.selectOn.every((sv) => natural.get(sv)![i] === 1)) { keep[i] = 1; s1 += y1[i]; s0 += y0[i]; k++; }
    }
    if (k > 0) {
      selected = { marginal: contrast(s1 / k, s0 / k), mu1: s1 / k, mu0: s0 / k };
      selectedSe = contrastSe(y1, y0, s1 / k, s0 / k, yBinary, keep);
    }
  }
  // Conditional estimand of the outcome regression, via a randomized trial.
  const selPre = spec.selectOn.length > 0 && spec.selectOn.every((sv) => !descA.has(sv));
  let conditional: number | null = null;
  let conditionalSe = NaN;
  if (spec.adjust.every((z) => !descA.has(z)) && (!yBinary || spec.adjust.length === 0)) {
    // With no covariates the coefficient is the marginal contrast. For a continuous outcome
    // it is too, whatever the covariates: in a trial A is independent of them, so the least
    // squares coefficient of A is the difference in means even if the model is misspecified.
    const k: Scale = yBinary ? 'OR' : 'MD';
    if (selPre) { if (selected) { conditional = selected.marginal[k]!; conditionalSe = selectedSe[k]!; } }
    else { conditional = marginal[k]!; conditionalSe = se[k]!; }
  } else if (spec.adjust.every((z) => !descA.has(z))) {
    const arand = new Float64Array(N);
    for (let i = 0; i < N; i++) arand[i] = rng.uniform() < 0.5 ? 1 : 0;
    let d = generate(dag, noise, N, new Map([[a, arand]]));
    d.set('__A', arand);
    // In the selected population when selection does not depend on the exposure (see exact.ts).
    if (selPre) d = restrictKeep(d, spec.selectOn).data;
    const X: Design = [new Float64Array(d.get('__A')!.length).fill(1), d.get('__A')!, ...spec.adjust.map((z) => d.get(z)!)];
    const fit = yBinary ? logistic(X, d.get(y)!) : ols(X, d.get(y)!);
    if (fit.ok) { conditional = fit.coef[1]; conditionalSe = fit.se[1]; }
  }
  let byModifier: ModifierLevel[] | null = null;
  if (modifierOk(dag, spec, descA)) {
    const mv = natural.get(spec.modifier!)!;
    byModifier = ([0, 1] as const).map((m) => {
      const keep = new Uint8Array(N);
      let s1 = 0, s0 = 0, k = 0;
      for (let i = 0; i < N; i++) if (mv[i] === m) { keep[i] = 1; s1 += y1[i]; s0 += y0[i]; k++; }
      const m1 = s1 / k, m0 = s0 / k;
      return { value: m, share: k / N, marginal: contrast(m1, m0), se: contrastSe(y1, y0, m1, m0, yBinary, keep), mu1: m1, mu0: m0 };
    });
    if (byModifier.some((l) => l.share === 0)) byModifier = null;
  }
  return { marginal, mu1, mu0, conditional, selected, method: 'simulated', n: N, se, conditionalSe, selectedSe, byModifier };
}

export interface Metric {
  estimator: EstimatorId;
  scale: Scale;
  target: number;
  targetKind: 'marginal' | 'conditional';
  nOk: number;
  nFailed: number;
  mean: number;
  bias: number;
  /** Monte Carlo SE of the mean estimate (the studies' contribution only). */
  mcseBias: number;
  /** Simulation SE of the target itself (0 when the truth is exact). */
  truthSe: number;
  /** SE of the bias, combining the studies' Monte Carlo error and the truth's. */
  biasSe: number;
  empSE: number;
  rmse: number;
  coverage: number | null;
  /** Monte Carlo SE of the coverage, sqrt(c(1 − c) / studies) (Morris et al. 2019). */
  coverageSe: number | null;
  /** Studies with a finite SE: coverage is computed over these. */
  nWithSe: number;
  /** 2.5, 25, 50, 75, 97.5 percentiles of the sampling distribution. */
  q: [number, number, number, number, number];
  values: number[];
}

export interface SimResult {
  truth: Truth;
  metrics: Metric[];
  scales: Scale[];
  meanAnalyzedN: number;
  iptw: { meanMaxWeight: number; meanEssFrac: number } | null;
  elapsedMs: number;
  config: SimConfig;
  /** Adjustment set used in this run. */
  adjust: string[];
  /** Working-model specification and large-sample limits of each estimator. */
  check: ModelCheck;
  /** Modifier whose levels the truth is broken down by, if any. */
  modifier: string | null;
}

export function runSimulation(
  dag: Dag,
  spec: AnalysisSpec,
  cfg: SimConfig,
  onProgress?: (done: number) => void,
): SimResult {
  const bad = invalidNodes(dag);
  if (bad.length) throw new Error(`The arrows into ${bad.map((n) => n.label).join(', ')} give risks outside 0 to 1. Fix them in the Inspector before running.`);
  const t0 = performance.now();
  const a = dag.exposure!;
  const y = dag.outcome!;
  const yBinary = dag.nodes.find((x) => x.id === y)!.kind === 'binary';
  const scales: Scale[] = yBinary ? ['RD', 'RR', 'OR'] : ['MD'];
  const truth = computeTruth(dag, spec, cfg.seed, cfg.truthN ?? TRUTH_N);
  const rng = new Rng(cfg.seed);
  // Separate stream so turning the bootstrap on or off leaves the simulated data unchanged.
  const bootRng = new Rng((cfg.seed * 2654435761 + 12345) >>> 0);

  const draws = new Map<EstimatorId, EstOut[]>(cfg.estimators.map((e) => [e, []]));
  let analyzedN = 0;
  let maxW = 0, ess = 0, nW = 0;
  for (let r = 0; r < cfg.reps; r++) {
    const noise = drawNoise(dag, cfg.n, rng);
    let data = generate(dag, noise, cfg.n);
    const obsW = cfg.estimators.includes('ipcw') ? observationWeights(dag, spec, data, cfg.modelForm ?? 'main') : undefined;
    let keep: number[] | null = null;
    if (spec.selectOn.length) ({ data, keep } = restrictKeep(data, spec.selectOn));
    analyzedN += data.get(a)!.length;
    const w = obsW && keep ? Float64Array.from(keep, (i) => obsW[i]) : obsW ?? undefined;
    const { out, diag } = estimate(data, a, y, spec.adjust, yBinary, cfg, bootRng, w);
    // A failed model of being a complete case fails IPCW, rather than falling back to equal weights.
    if (obsW === null) out.ipcw = { theta: {}, se: {}, ok: false };
    for (const e of cfg.estimators) draws.get(e)!.push(out[e]);
    if (diag) { maxW += diag.maxW; ess += diag.essFrac; nW++; }
    if (onProgress && (r % 5 === 4 || r === cfg.reps - 1)) onProgress(r + 1);
  }

  const metrics: Metric[] = [];
  for (const est of cfg.estimators) {
    for (const scale of scales) {
      const useConditional = est === 'regression';
      if (useConditional && scale !== 'OR' && scale !== 'MD') continue;
      const target = useConditional && truth.conditional !== null ? truth.conditional : truth.marginal[scale]!;
      const tSe = (useConditional && truth.conditional !== null ? truth.conditionalSe : truth.se[scale]) ?? 0;
      const truthSe = Number.isFinite(tSe) ? tSe : 0;
      const rows = draws.get(est)!;
      const vals: number[] = [];
      let covered = 0, withSe = 0;
      for (const o of rows) {
        const th = o.theta[scale];
        if (!o.ok || th === undefined || !Number.isFinite(th)) continue;
        vals.push(th);
        const s = o.se[scale];
        if (s !== undefined && Number.isFinite(s)) {
          withSe++;
          if (Math.abs(th - target) <= 1.959964 * s) covered++;
        }
      }
      const sorted = [...vals].sort((u, v) => u - v);
      const m = vals.length ? mean(vals) : NaN;
      const es = vals.length > 1 ? sd(vals) : NaN;
      metrics.push({
        estimator: est,
        scale,
        target,
        targetKind: useConditional && truth.conditional !== null ? 'conditional' : 'marginal',
        nOk: vals.length,
        nFailed: rows.length - vals.length,
        mean: m,
        bias: m - target,
        mcseBias: es / Math.sqrt(vals.length),
        truthSe,
        biasSe: Math.sqrt((es * es) / vals.length + truthSe * truthSe),
        empSE: es,
        rmse: Math.sqrt(vals.reduce((s, v) => s + (v - target) ** 2, 0) / vals.length),
        coverage: withSe > 0 ? covered / withSe : null,
        coverageSe: withSe > 0 ? Math.sqrt(((covered / withSe) * (1 - covered / withSe)) / withSe) : null,
        nWithSe: withSe,
        q: [0.025, 0.25, 0.5, 0.75, 0.975].map((p) => quantile(sorted, p)) as Metric['q'],
        values: vals,
      });
    }
  }
  return {
    truth,
    metrics,
    scales,
    meanAnalyzedN: analyzedN / cfg.reps,
    iptw: nW ? { meanMaxWeight: maxW / nW, meanEssFrac: ess / nW } : null,
    elapsedMs: performance.now() - t0,
    config: cfg,
    adjust: [...spec.adjust],
    check: modelCheck(dag, spec, cfg),
    modifier: truth.byModifier ? spec.modifier ?? null : null,
  };
}

/**
 * 1 / P(complete case | W) for everyone, from a main-effects logistic model of the complete-case
 * indicator on the recorded causes of the missingness indicators, fitted to the full sample.
 */
/**
 * 1 / P(complete case | W) for everyone. Main-effects logistic model, or with modelForm 'saturated'
 * and binary W, the share of complete cases in each combination of W.
 */
/** Undefined when nothing is missing; null when the model of being a complete case cannot be fitted. */
export function observationWeights(dag: Dag, spec: AnalysisSpec, data: Data, modelForm: ModelForm = 'main'): Float64Array | null | undefined {
  const R = activeMissing(dag, spec);
  const cov = observationCovariates(dag, spec);
  if (!R.length || !cov) return undefined;
  const n = data.values().next().value!.length;
  const c = new Float64Array(n);
  for (let i = 0; i < n; i++) c[i] = R.every((r) => data.get(r.id)![i] === 1) ? 1 : 0;
  const Wc = cov.W.map((w) => data.get(w)!);
  if (modelForm === 'saturated' && cov.W.length && saturatedPossible(Wc)) {
    const key = (i: number) => Wc.reduce((k, col, j) => k + (col[i] === 1 ? 2 ** j : 0), 0);
    const tot = new Map<number, [number, number]>();
    for (let i = 0; i < n; i++) { const k = key(i), t = tot.get(k) ?? [0, 0]; t[0] += c[i]; t[1]++; tot.set(k, t); }
    return Float64Array.from({ length: n }, (_, i) => { const t = tot.get(key(i))!; return 1 / Math.max(t[0] / t[1], 1e-8); });
  }
  const ones = new Float64Array(n).fill(1);
  const X = [ones, ...Wc];
  const fit = cov.W.length ? logistic(X, c) : null;
  if (fit && !fit.ok) return null;
  const pbar = mean(c);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p = fit && fit.ok ? 1 / (1 + Math.exp(-X.reduce((s, col, j) => s + col[i] * fit.coef[j], 0))) : pbar;
    out[i] = 1 / Math.max(p, 1e-8);
  }
  return out;
}

function restrictKeep(data: Data, on: string[]): { data: Data; keep: number[] } {
  const n = data.values().next().value!.length;
  const keep: number[] = [];
  for (let i = 0; i < n; i++) if (on.every((s) => data.get(s)![i] === 1)) keep.push(i);
  const out: Data = new Map();
  for (const [k, v] of data) out.set(k, Float64Array.from(keep, (i) => v[i]));
  return { data: out, keep };
}

