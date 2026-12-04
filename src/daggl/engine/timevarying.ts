/**
 * Sustained (time-varying) treatment strategies.
 *
 * The exposure is given at several times A_0, …, A_K (the diagram's exposure plus
 * `spec.laterExposures`, in causal order). The estimand compares two strategies, by default
 * "always treat" with "never treat": E[Y(g)] − E[Y(g')] on the RD, RR, OR or MD scale. A strategy
 * sets each A_k to 1, to 0, or by a rule on a measured binary variable that neither A_k nor a later
 * exposure affects ("treat if L1 = 1"), which makes it dynamic.
 *
 * Loss to follow-up: when the outcome has an observation indicator R (missingOf = Y), R is one
 * more time at which both strategies intervene (R = 1, the outcome is recorded), as in inverse
 * probability of censoring weighting (Robins, Hernán & Brumback 2000).
 *
 * Earlier events: a node with eventOf (death by time 1, with Y death by the end) ends follow-up.
 * Once it occurs Y = 1 and later exposures do not matter, so a person who has had the event counts
 * as following every strategy from then on (Hernán & Robins 2020, ch. 17 and 21).
 *
 * History before a time: the earlier exposures, the earlier events, and every covariate (adjusted
 * or used by a rule) that neither the exposure at that time nor any later exposure affects. The effect is identified by the
 * g-formula when, at every time, Y ⫫ A_k | H_k in the diagram with the arrows out of A_k and the
 * arrows into later intervention times removed: the sequential back-door criterion (Robins 1986;
 * Pearl & Robins 1995). For dynamic strategies whose rules use the history, the same condition
 * suffices (Dawid & Didelez 2010).
 *
 * Estimators:
 * - crude: the mean outcome among people who followed each strategy;
 * - conventional: one outcome regression on every exposure and covariate, standardized, with the
 *   exposures set by the strategy (the usual analysis that treats time-varying confounders like
 *   baseline covariates);
 * - g-formula: iterated conditional expectations (Robins 1997; Bang & Robins 2005);
 * - IPW: Hájek estimator weighted by Π 1 / P(A_k = g_k | H_k), the saturated marginal structural
 *   model (Robins, Hernán & Brumback 2000); SEs treat the weights as known;
 * - LTMLE: longitudinal targeted maximum likelihood (van der Laan & Gruber 2012), which updates each
 *   iterated regression by the cumulative weights. Consistent if, at every time, either the outcome
 *   regressions from that time on or the exposure models up to it are correct (sequential double
 *   robustness; Luedtke et al. 2017). SE from the efficient influence function.
 * g-formula and conventional SEs come from a nonparametric bootstrap when it is turned on.
 *
 * Every estimator also runs on probability-weighted cells from exact enumeration, which gives its
 * large-sample limit with no simulation error.
 */
import { dSeparated, descendants, indexGraph, topoOrder } from './graph';
import { exactEligible, walk, type WalkFix } from './exact';
import { contrasts, saturatedPossible, type EstOut } from './estimators';
import { contrastOf, drawNoise, generate, type Data, type Intervention } from './simulate';
import { expit, linpred, logistic, logit, mean, ols, quantile, Rng, sd } from './stats';
import type { AnalysisSpec, Dag, ModelForm, Scale, SimConfig } from './types';

export type TVEstimator = 'crude' | 'conventional' | 'gformula' | 'ipw' | 'ltmle';
export const TV_ESTIMATORS: TVEstimator[] = ['crude', 'conventional', 'gformula', 'ipw', 'ltmle'];
export const TV_INFO: Record<TVEstimator, { name: string; short: string; note: string }> = {
  crude: { name: 'Crude comparison of strategies', short: 'Crude', note: 'Mean outcome among people who followed each strategy, with no adjustment.' },
  conventional: {
    name: 'Conventional adjustment', short: 'Conventional',
    note: 'One outcome regression on every exposure and every covariate, standardized over the covariates with the exposures set by the strategy. It treats a time-varying confounder like a baseline covariate, which is biased when the confounder is affected by earlier exposure [@robins1986; @hernan2020]. Its SE needs the bootstrap.',
  },
  gformula: {
    name: 'g-formula (iterated conditional expectations)', short: 'g-formula',
    note: 'Starting from the outcome, regresses on the history before each time among people who followed the strategy at that time, predicts for everyone, and works back to the first exposure [@robins1986; @bang2005]. Consistent if every outcome model is correct. Its SE needs the bootstrap.',
  },
  ipw: {
    name: 'Inverse probability weighting (marginal structural model)', short: 'IPW',
    note: 'Weights each person who followed the strategy by the inverse of the probability of their exposure at each time given their history, and compares weighted means [@robins2000; @hernan2020]. Consistent if every exposure model is correct. SEs treat the weights as known.',
  },
  ltmle: {
    name: 'Longitudinal targeted maximum likelihood (LTMLE)', short: 'LTMLE',
    note: 'Fits the same iterated regressions as the g-formula and updates each one with the cumulative inverse probability weights [@vanderlaan2012]. Consistent if, at every time, either the outcome models from then on or the exposure models up to then are correct [@luedtke2017]. SE from the influence function.',
  },
};

/** A rule for one exposure time: '1', '0', 'if:<id>' (treat when id = 1) or 'ifnot:<id>'. */
export type Rule = string;
export type Strategy = Record<string, Rule>;

const ruleVar = (r: Rule): string | null => (r.startsWith('if:') ? r.slice(3) : r.startsWith('ifnot:') ? r.slice(6) : null);
const ruleValue = (r: Rule, v: number) => (r === '1' ? 1 : r === '0' ? 0 : r.startsWith('if:') ? (v === 1 ? 1 : 0) : v === 1 ? 0 : 1);

export interface TVStep {
  /** The intervened node: an exposure, or the outcome's observation indicator. */
  node: string;
  censoring: boolean;
  /** Covariates and earlier exposures the models condition on. */
  history: string[];
  /** Earlier events: anyone who has had one counts as following the strategy here. */
  eventsBefore: string[];
  /** Rule under each strategy (the observation indicator is set to 1 in both). */
  rules: [Rule, Rule];
}

export interface TVSetup {
  exposures: string[];
  steps: TVStep[];
  /** Covariates used by the conventional analysis. */
  covariates: string[];
  events: string[];
  censor: string | null;
  yBinary: boolean;
  /** Sequential back-door criterion at each step. */
  identified: boolean[];
  /** Plain-language names of the two strategies. */
  names: [string, string];
}

/**
 * The exposure times in time order: an exposure that affects another comes first, and exposures
 * the diagram does not order keep the order in which they were chosen (the exposure, then the later
 * exposures as added).
 */
export function tvExposures(dag: Dag, spec: AnalysisSpec): string[] {
  if (!dag.exposure) return [];
  const ids = [dag.exposure, ...(spec.laterExposures ?? [])].filter((id, i, a) => a.indexOf(id) === i && dag.nodes.some((n) => n.id === id));
  const g = indexGraph(dag);
  const desc = new Map(ids.map((id) => [id, descendants(g, id)]));
  const out: string[] = [];
  const left = [...ids];
  while (left.length) {
    // The first chosen exposure that no remaining exposure affects.
    const k = left.findIndex((a) => !left.some((b) => b !== a && desc.get(b)!.has(a)));
    out.push(left.splice(k < 0 ? 0 : k, 1)[0]);
  }
  return out;
}

/** The rule each strategy gives an exposure: the stored one, else always (first) and never (second). */
export function ruleOf(spec: AnalysisSpec, s: 0 | 1, a: string): Rule {
  return spec.strategies?.[s]?.[a] ?? (s === 0 ? '1' : '0');
}

/**
 * The diagram with an arrow of weight 0 from each rule's variable into the exposure it sets, under
 * either strategy. Only its causal order is used: it computes every rule's variable before the
 * exposure the rule sets, which the diagram alone does not ensure when the variable does not cause
 * the exposure. The exposures are always set by a strategy, so their own equations never run.
 */
export function regimeDag(dag: Dag, setup: TVSetup): Dag {
  const extra = setup.steps.flatMap((st) => st.rules.map(ruleVar).filter((v): v is string => !!v)
    .map((v) => ({ id: `rule:${v}:${st.node}`, from: v, to: st.node, weight: 0 })));
  return extra.length ? { ...dag, edges: [...dag.edges, ...extra] } : dag;
}

/** Events that end follow-up: binary nodes that are earlier occurrences of Y, directly or through a chain. */
export function eventNodes(dag: Dag): string[] {
  const y = dag.outcome;
  const out: string[] = [];
  const isEvent = (id: string, seen = new Set<string>()): boolean => {
    const n = dag.nodes.find((x) => x.id === id);
    if (!n?.eventOf || seen.has(id)) return false;
    seen.add(id);
    return n.eventOf === y || isEvent(n.eventOf, seen);
  };
  for (const n of dag.nodes) if (isEvent(n.id)) out.push(n.id);
  return out;
}

export function tvSetup(dag: Dag, spec: AnalysisSpec): TVSetup | { reason: string } {
  const y = dag.outcome;
  const ex = tvExposures(dag, spec);
  if (!y || ex.length < 2) return { reason: 'Choose an outcome and at least two exposure times.' };
  const lab = (id: string) => dag.nodes.find((n) => n.id === id)?.label ?? id;
  const node = (id: string) => dag.nodes.find((n) => n.id === id)!;
  for (const a of ex) {
    if (node(a).kind !== 'binary') return { reason: `${lab(a)} must be binary to be an exposure.` };
    if (node(a).unobserved) return { reason: `${lab(a)} must be measured to be an exposure.` };
  }
  const g = indexGraph(dag);
  const descY = descendants(g, y);
  if (ex.some((a) => descY.has(a))) return { reason: `An exposure is affected by ${lab(y)}.` };
  // Loss to follow-up of the outcome is allowed; other restrictions and missing variables are not.
  const censorNode = dag.nodes.find((n) => n.missingOf === y && spec.selectOn.includes(n.id));
  const otherSel = spec.selectOn.filter((s) => s !== censorNode?.id);
  if (otherSel.length) {
    const n = node(otherSel[0]);
    return { reason: n.missingOf ? `Sustained strategies handle a missing outcome but not a missing ${lab(n.missingOf)}.` : 'Sustained strategies are not yet available with restriction.' };
  }
  const events = eventNodes(dag).filter((id) => !node(id).unobserved);
  if (eventNodes(dag).some((id) => node(id).unobserved)) return { reason: 'An earlier event must be measured.' };
  if (events.some((d) => ex.includes(d))) return { reason: 'An exposure cannot also be an earlier event.' };
  const descOf = new Map(ex.map((a) => [a, descendants(g, a)]));
  const rules = ex.map((a) => [ruleOf(spec, 0, a), ruleOf(spec, 1, a)] as [Rule, Rule]);
  const ruleVars: string[] = [];
  for (let k = 0; k < ex.length; k++) for (const r of rules[k]) {
    const v = ruleVar(r);
    if (!v) continue;
    const n = dag.nodes.find((x) => x.id === v);
    const ok = n && n.kind === 'binary' && !n.unobserved && !n.missingOf && v !== y && !descY.has(v) && !events.includes(v)
      && !ex.slice(k).some((b) => b === v || descOf.get(b)!.has(v));
    if (!ok) return { reason: `The rule for ${lab(ex[k])} uses ${n ? lab(v) : 'a removed variable'}, which must be a measured binary variable that neither ${lab(ex[k])} nor a later exposure affects.` };
    if (!ex.includes(v)) ruleVars.push(v);
  }
  const covariates = [...new Set([...spec.adjust, ...ruleVars])].filter((z) => !ex.includes(z) && z !== y && !descY.has(z)
    && !node(z).unobserved && !node(z).missingOf && !events.includes(z));
  // The history before A_k holds only variables that neither A_k nor any later exposure affects
  // (Pearl & Robins 1995), so each history contains the one before it.
  const steps: TVStep[] = ex.map((a, k) => {
    const before = (z: string) => !ex.slice(k).some((b) => descOf.get(b)!.has(z));
    return {
      node: a, censoring: false, rules: rules[k],
      history: [...ex.slice(0, k), ...covariates.filter(before)],
      eventsBefore: events.filter(before),
    };
  });
  if (censorNode) steps.push({ node: censorNode.id, censoring: true, rules: ['1', '1'], history: [...ex, ...covariates], eventsBefore: events });
  // Under each strategy, a later exposure keeps no arrows from its causes except the variable its
  // rule reads, which points into it (the regime graph; Dawid & Didelez 2010). Arrows out of the
  // exposure at this time are removed. The criterion must hold under both strategies.
  const identified = steps.map((st, k) => {
    const later = steps.slice(k + 1);
    const laterIds = new Set(later.map((x) => x.node));
    return ([0, 1] as const).every((s) => {
      const added = later.flatMap((x) => { const v = ruleVar(x.rules[s]); return v ? [{ id: `rule:${v}:${x.node}`, from: v, to: x.node, weight: 0 }] : []; });
      const gs = indexGraph({ ...dag, edges: [...dag.edges.filter((e) => !laterIds.has(e.to)), ...added] });
      return dSeparated(gs, st.node, y, new Set([...st.history, ...st.eventsBefore]), (from) => from === st.node);
    });
  });
  const name = (s: 0 | 1) => {
    const r = rules.map((x) => x[s]);
    if (r.every((x) => x === '1')) return 'always treat';
    if (r.every((x) => x === '0')) return 'never treat';
    return ex.map((a, k) => {
      const v = ruleVar(r[k]);
      return v ? `${lab(a)} = 1 if ${lab(v)} = ${r[k].startsWith('if:') ? 1 : 0}` : `${lab(a)} = ${r[k]}`;
    }).join(', ');
  };
  return { exposures: ex, steps, covariates, events, censor: censorNode?.id ?? null, yBinary: node(y).kind === 'binary', identified, names: [name(0), name(1)] };
}

/** A data set, possibly with case weights (probabilities of exact cells). Y is NaN when not recorded. */
export interface TVData { cols: Data; y: Float64Array; w: Float64Array | null; n: number }

const wt = (d: TVData, i: number) => (d.w ? d.w[i] : 1);
const usable = (d: TVData, X: Float64Array[], t: Float64Array, keep: Uint8Array, i: number) => keep[i] === 1 && wt(d, i) > 0 && Number.isFinite(t[i]) && X.every((c) => Number.isFinite(c[i]));

/**
 * Warm starts for the bootstrap: the full-sample fit records each model's coefficients under a
 * key, and the resamples start from them with a looser tolerance. Results are unchanged; only
 * the number of iterations drops.
 */
export interface FitOpts { warm: Map<string, number[]>; record: boolean; tol: number }
let fitOpts: FitOpts | null = null;

/** Fit E[target | X] (logistic or linear) on usable rows with keep = 1; null if it fails. */
function fitModel(d: TVData, X: Float64Array[], target: Float64Array, keep: Uint8Array, binary: boolean, key: string): number[] | null {
  const idx: number[] = [];
  for (let i = 0; i < d.n; i++) if (usable(d, X, target, keep, i)) idx.push(i);
  if (idx.length < X.length + 1) return null;
  const sub = (c: Float64Array) => { const o = new Float64Array(idx.length); for (let j = 0; j < idx.length; j++) o[j] = c[idx[j]]; return o; };
  const Xs = X.map(sub), ys = sub(target);
  const ws = d.w ? sub(d.w) : undefined;
  if (binary) {
    const warm = fitOpts && !fitOpts.record;
    const start = warm ? fitOpts!.warm.get(key) : undefined;
    const f = logistic(Xs, ys, 50, warm ? fitOpts!.tol : 1e-10, start?.length === X.length ? start : undefined, ws);
    // A coefficient of 25 or more on 0/1 data means separation, and the fit fails. The later
    // iterated regressions fit fractions (earlier predictions), which have a finite best fit, so a
    // large coefficient there only means predictions near 0 or 1.
    const fractional = ys.some((v) => v !== 0 && v !== 1);
    if (!(f.ok || (fractional && f.converged && f.coef.every(Number.isFinite)))) return null;
    if (fitOpts?.record) fitOpts.warm.set(key, f.coef);
    return f.coef;
  }
  if (ws) {
    for (let j = 0; j < ws.length; j++) ws[j] = Math.sqrt(ws[j]);
    for (const c of Xs) for (let j = 0; j < c.length; j++) c[j] *= ws[j];
    for (let j = 0; j < ys.length; j++) ys[j] *= ws[j];
  }
  const f = ols(Xs, ys);
  return f.ok ? f.coef : null;
}

/** Predictions of a fitted model at the rows of X. */
function predict(X: Float64Array[], coef: number[], binary: boolean, n: number): Float64Array {
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) { const e = linpred(X, coef, i); out[i] = binary ? expit(e) : e; }
  return out;
}

function fitPredict(d: TVData, X: Float64Array[], target: Float64Array, keep: Uint8Array, binary: boolean, key = ''): Float64Array | null {
  const coef = fitModel(d, X, target, keep, binary, key);
  return coef ? predict(X, coef, binary, d.n) : null;
}

/** Stratum means of `target` among usable rows with keep = 1, by the binary columns Z; NaN where `need` has no data. */
function stratumMeans(d: TVData, Z: Float64Array[], target: Float64Array, keep: Uint8Array, need: Uint8Array): Float64Array | null {
  const key = (i: number) => Z.reduce((k, c, j) => k + (c[i] === 1 ? 2 ** j : 0), 0);
  const s = new Map<number, [number, number]>();
  for (let i = 0; i < d.n; i++) {
    if (!usable(d, Z, target, keep, i)) continue;
    const k = key(i), c = s.get(k) ?? [0, 0];
    c[0] += wt(d, i) * target[i]; c[1] += wt(d, i);
    s.set(k, c);
  }
  const out = new Float64Array(d.n);
  for (let i = 0; i < d.n; i++) {
    if (!need[i] || wt(d, i) === 0) continue;
    const c = s.get(key(i));
    if (!c || c[1] <= 0) return null;
    out[i] = c[0] / c[1];
  }
  return out;
}

const wmean = (d: TVData, v: Float64Array, keep?: Uint8Array) => {
  let s = 0, t = 0;
  for (let i = 0; i < d.n; i++) if (!keep || keep[i]) { s += wt(d, i) * v[i]; t += wt(d, i); }
  return s / t;
};

export interface TVEstimate { out: Record<TVEstimator, EstOut>; maxW: number | null; follow: [number, number] }

const FAIL: EstOut = { theta: {}, se: {}, ok: false };
const failAll = (): Record<TVEstimator, EstOut> => ({ crude: FAIL, conventional: FAIL, gformula: FAIL, ipw: FAIL, ltmle: FAIL });
const clampP = (p: number) => Math.min(Math.max(p, 1e-9), 1 - 1e-9);

interface Arm {
  id: number;
  /** Value the strategy assigns at each step, for each person. */
  g: Float64Array[];
  /** Has not had an earlier event before each step. */
  alive: Uint8Array[];
  /** Follows the strategy at each step and every earlier one (events count as following). */
  cum: Uint8Array[];
}

/** Arms depend only on the columns, so bootstrap resamples (weights on the same rows) share them. */
const armCache = new WeakMap<Data, Map<TVSetup, [Arm, Arm]>>();

function armOf(setup: TVSetup, d: TVData, s: 0 | 1): Arm {
  let bySetup = armCache.get(d.cols);
  if (!bySetup) { bySetup = new Map(); armCache.set(d.cols, bySetup); }
  let pair = bySetup.get(setup);
  if (!pair) { pair = [buildArm(setup, d, 0), buildArm(setup, d, 1)]; bySetup.set(setup, pair); }
  return pair[s];
}

function buildArm(setup: TVSetup, d: TVData, s: 0 | 1): Arm {
  const T = setup.steps.length, n = d.n;
  const g: Float64Array[] = [], alive: Uint8Array[] = [], cum: Uint8Array[] = [];
  let prev = new Uint8Array(n).fill(1);
  for (let t = 0; t < T; t++) {
    const st = setup.steps[t];
    const rule = st.rules[s], v = ruleVar(rule), vc = v ? d.cols.get(v)! : null;
    const gt = new Float64Array(n), al = new Uint8Array(n), c = new Uint8Array(n);
    const ev = st.eventsBefore.map((e) => d.cols.get(e)!);
    const A = d.cols.get(st.node)!;
    for (let i = 0; i < n; i++) {
      gt[i] = ruleValue(rule, vc ? vc[i] : 0);
      let dead = false;
      for (const col of ev) if (col[i] === 1) { dead = true; break; }
      al[i] = dead ? 0 : 1;
      c[i] = prev[i] && (dead || A[i] === gt[i]) ? 1 : 0;
    }
    g.push(gt); alive.push(al); cum.push(c);
    prev = c;
  }
  return { id: s, g, alive, cum };
}

/** P(step node = strategy value | history) for every row alive at that step; 1 for the others. */
function exposureProbs(setup: TVSetup, d: TVData, arm: Arm, form: ModelForm): Float64Array[] | null {
  const ones = new Float64Array(d.n).fill(1);
  const out: Float64Array[] = [];
  for (let t = 0; t < setup.steps.length; t++) {
    const st = setup.steps[t];
    const H = st.history.map((z) => d.cols.get(z)!), A = d.cols.get(st.node)!;
    const sat = form === 'saturated' && saturatedPossible(H);
    const ps = sat ? stratumMeans(d, H, A, arm.alive[t], arm.alive[t]) : fitPredict(d, [ones, ...H], A, arm.alive[t], true, `g${t}`);
    if (!ps) return null;
    const pi = new Float64Array(d.n), al = arm.alive[t], g = arm.g[t];
    for (let i = 0; i < d.n; i++) pi[i] = al[i] ? (g[i] === 1 ? ps[i] : 1 - ps[i]) : 1;
    out.push(pi);
  }
  return out;
}

/** One backward pass of iterated regressions, with an optional targeting step at each time. */
function iterated(setup: TVSetup, d: TVData, arm: Arm, form: ModelForm, cumW: Float64Array[] | null): { psi: number; IF: Float64Array | null } | null {
  const ones = new Float64Array(d.n).fill(1);
  const yb = setup.yBinary;
  let cur = d.y;
  const D = cumW && !d.w ? new Float64Array(d.n) : null;
  for (let t = setup.steps.length - 1; t >= 0; t--) {
    const st = setup.steps[t];
    const H = st.history.map((z) => d.cols.get(z)!), A = d.cols.get(st.node)!;
    const al = arm.alive[t];
    const keep = new Uint8Array(d.n), g = arm.g[t];
    for (let i = 0; i < d.n; i++) keep[i] = al[i] && A[i] === g[i] ? 1 : 0;
    const sat = form === 'saturated' && saturatedPossible(H);
    const pred = sat ? stratumMeans(d, H, cur, keep, al) : fitPredict(d, [ones, ...H], cur, keep, yb, `q${arm.id}-${t}${cumW ? 't' : ''}`);
    if (!pred) return null;
    if (cumW) {
      // Targeting: one-parameter fluctuation of the fit, weighted by the cumulative weights.
      const W = cumW[t];
      const inT = (i: number) => al[i] === 1 && W[i] > 0 && Number.isFinite(cur[i]);
      let eps = 0;
      if (yb) {
        for (let it = 0; it < 50; it++) {
          let gr = 0, h = 0;
          for (let i = 0; i < d.n; i++) if (inT(i)) {
            const p = expit(logit(clampP(pred[i])) + eps), ww = wt(d, i) * W[i];
            gr += ww * (cur[i] - p); h += ww * p * (1 - p);
          }
          if (h <= 0) break;
          const step = gr / h;
          eps += step;
          if (Math.abs(step) < 1e-12) break;
        }
      } else {
        let s = 0, u = 0;
        for (let i = 0; i < d.n; i++) if (inT(i)) { s += wt(d, i) * W[i] * (cur[i] - pred[i]); u += wt(d, i) * W[i]; }
        eps = u > 0 ? s / u : 0;
      }
      // Bounded away from 0 and 1: when nobody who followed the strategy has the outcome, the
      // fluctuation runs toward minus infinity and the predictions toward 0.
      for (let i = 0; i < d.n; i++) if (al[i]) pred[i] = yb ? clampP(expit(logit(clampP(pred[i])) + eps)) : pred[i] + eps;
      if (D) for (let i = 0; i < d.n; i++) if (inT(i)) D[i] += W[i] * (cur[i] - pred[i]);
    }
    for (let i = 0; i < d.n; i++) if (!al[i]) pred[i] = 1;
    cur = pred;
  }
  const psi = wmean(d, cur);
  if (D) for (let i = 0; i < d.n; i++) D[i] += cur[i] - psi;
  return { psi, IF: D };
}

/** Model forms: one for every model, or separately for the outcome regressions (q) and exposure models (g). */
export type TVForm = ModelForm | { q: ModelForm; g: ModelForm };

export function tvEstimate(setup: TVSetup, d: TVData, formIn: TVForm, truncate: number | null, want: TVEstimator[]): TVEstimate {
  const qForm = typeof formIn === 'string' ? formIn : formIn.q, gForm = typeof formIn === 'string' ? formIn : formIn.g;
  const yb = setup.yBinary;
  const T = setup.steps.length;
  const arms = [armOf(setup, d, 0), armOf(setup, d, 1)] as const;
  const fol = arms.map((a) => a.cum[T - 1]);
  const out = failAll();
  const follow: [number, number] = [wmean(d, Float64Array.from(fol[0])), wmean(d, Float64Array.from(fol[1]))];
  let maxW: number | null = null;
  const hajekIF = (keep: Uint8Array, w: Float64Array, mu: number) => {
    let mw = 0;
    for (let i = 0; i < d.n; i++) mw += keep[i] * w[i];
    mw /= d.n;
    return Float64Array.from({ length: d.n }, (_, i) => (keep[i] ? (w[i] * (d.y[i] - mu)) / mw : 0));
  };
  const hajek = (w: Float64Array, f: Uint8Array) => {
    let s = 0, t = 0;
    for (let i = 0; i < d.n; i++) if (f[i] && Number.isFinite(d.y[i])) { s += wt(d, i) * w[i] * d.y[i]; t += wt(d, i) * w[i]; }
    return s / t;
  };
  const ones = new Float64Array(d.n).fill(1);

  if (want.includes('crude') && follow[0] > 0 && follow[1] > 0) {
    const m = fol.map((f) => hajek(ones, f));
    out.crude = contrasts(m[0], m[1], d.w ? null : hajekIF(fol[0], ones, m[0]), d.w ? null : hajekIF(fol[1], ones, m[1]), yb);
  }

  if (want.includes('conventional')) {
    const ex = setup.exposures;
    const Acols = ex.map((a) => d.cols.get(a)!), Z = setup.covariates.map((z) => d.cols.get(z)!);
    const X = [ones, ...Acols, ...Z];
    const coef = fitModel(d, X, d.y, new Uint8Array(d.n).fill(1), yb, 'conv');
    if (coef) {
      const mu = arms.map((arm) => wmean(d, predict([ones, ...ex.map((_, k) => arm.g[k]), ...Z], coef, yb, d.n)));
      out.conventional = contrasts(mu[0], mu[1], null, null, yb);
    }
  }

  if (want.includes('gformula')) {
    const r = arms.map((arm) => iterated(setup, d, arm, qForm, null));
    if (r[0] && r[1]) out.gformula = contrasts(r[0].psi, r[1].psi, null, null, yb);
  }

  if (want.includes('ipw') || want.includes('ltmle')) {
    const probs = arms.map((arm) => exposureProbs(setup, d, arm, gForm));
    if (probs[0] && probs[1] && probs.every((p) => p!.every((c) => c.every((v) => v > 0)))) {
      // Cumulative weights through each step, zero for people who stopped following.
      const cumW = arms.map((arm, s) => {
        const res: Float64Array[] = [];
        let w = new Float64Array(d.n).fill(1);
        for (let t = 0; t < T; t++) {
          w = Float64Array.from(w, (v, i) => (arm.cum[t][i] ? v / probs[s]![t][i] : 0));
          res.push(w);
        }
        return res;
      });
      if (want.includes('ipw')) {
        const w = cumW.map((c) => Float64Array.from(c[T - 1]));
        if (!d.w) {
          let mx = 0;
          for (let s = 0; s < 2; s++) for (let i = 0; i < d.n; i++) if (fol[s][i]) mx = Math.max(mx, w[s][i]);
          maxW = mx;
          if (truncate) for (let s = 0; s < 2; s++) {
            const srt = Float64Array.from(Array.from(w[s]).filter((_, i) => fol[s][i])).sort();
            const lo = quantile(srt, truncate), hi = quantile(srt, 1 - truncate);
            for (let i = 0; i < d.n; i++) if (fol[s][i]) w[s][i] = Math.min(Math.max(w[s][i], lo), hi);
          }
        }
        const m = [hajek(w[0], fol[0]), hajek(w[1], fol[1])];
        out.ipw = contrasts(m[0], m[1], d.w ? null : hajekIF(fol[0], w[0], m[0]), d.w ? null : hajekIF(fol[1], w[1], m[1]), yb);
      }
      if (want.includes('ltmle')) {
        const r = arms.map((arm, s) => iterated(setup, d, arm, qForm, cumW[s]));
        if (r[0] && r[1]) out.ltmle = contrasts(r[0].psi, r[1].psi, r[0].IF, r[1].IF, yb);
      }
    }
  }
  return { out, maxW, follow };
}

/** Exact cells of the observed distribution, as a weighted data set. */
export function exactData(dag: Dag, setup: TVSetup): TVData {
  const order = topoOrder(dag);
  const pos = new Map(order.map((id, k) => [id, k]));
  const need = [...new Set([...setup.exposures, ...setup.covariates, ...setup.events, ...(setup.censor ? [setup.censor] : [])])];
  const rows: { v: number[]; y: number; p: number }[] = [];
  walk(dag, new Map(), {
    leaf: (vals, p, ym) => {
      const dead = setup.events.some((e) => vals[pos.get(e)!] === 1);
      const lost = setup.censor !== null && vals[pos.get(setup.censor)!] === 0 && !dead;
      rows.push({ v: need.map((id) => vals[pos.get(id)!]), y: lost ? NaN : ym, p });
    },
  });
  const cols: Data = new Map(need.map((id, j) => [id, Float64Array.from(rows, (r) => r.v[j])]));
  return { cols, y: Float64Array.from(rows, (r) => r.y), w: Float64Array.from(rows, (r) => r.p), n: rows.length };
}

export function simData(dag: Dag, setup: TVSetup, n: number, rng: Rng): TVData {
  const d = generate(dag, drawNoise(dag, n, rng), n);
  const y = Float64Array.from(d.get(dag.outcome!)!);
  if (setup.censor) {
    const r = d.get(setup.censor)!, ev = setup.events.map((e) => d.get(e)!);
    for (let i = 0; i < n; i++) if (r[i] === 0 && !ev.some((c) => c[i] === 1)) y[i] = NaN;
  }
  return { cols: d, y, w: null, n };
}

/** A bootstrap resample as frequency weights on the original rows (no copying). */
function resample(d: TVData, rng: Rng): TVData {
  const w = new Float64Array(d.n);
  for (let k = 0; k < d.n; k++) w[Math.floor(rng.uniform() * d.n)]++;
  return { ...d, w };
}

export interface TVTruth { mu1: number; mu0: number; marginal: Partial<Record<Scale, number>>; method: 'exact' | 'simulated'; se: Partial<Record<Scale, number>> }

export function tvTruth(dag: Dag, setup: TVSetup, seed: number, N = 200_000): TVTruth {
  const yb = setup.yBinary;
  const ex = setup.steps.filter((s) => !s.censoring);
  if (exactEligible(dag)) {
    const m = (s: 0 | 1) => {
      const fix = new Map<string, WalkFix>(ex.map((st) => {
        const r = st.rules[s], v = ruleVar(r);
        return [st.node, v ? (get: (id: string) => number) => ruleValue(r, get(v)) : ruleValue(r, 0)];
      }));
      let sum = 0;
      walk(regimeDag(dag, setup), fix, { leaf: (_x, p, ym) => { sum += p * ym; } });
      return sum;
    };
    const mu1 = m(0), mu0 = m(1);
    const marginal = contrastOf(yb)(mu1, mu0);
    return { mu1, mu0, marginal, method: 'exact', se: Object.fromEntries(Object.keys(marginal).map((k) => [k, 0])) };
  }
  const noise = drawNoise(dag, N, new Rng((seed ^ 0x2545f491) >>> 0));
  const reg = (s: 0 | 1): Intervention => new Map(ex.map((st) => {
    const r = st.rules[s], v = ruleVar(r);
    return [st.node, v ? (dd: Data, i: number) => ruleValue(r, dd.get(v)![i]) : ruleValue(r, 0)];
  }));
  const rd = regimeDag(dag, setup);
  const y1 = generate(rd, noise, N, reg(0)).get(dag.outcome!)!;
  const y0 = generate(rd, noise, N, reg(1)).get(dag.outcome!)!;
  const mu1 = mean(y1), mu0 = mean(y0);
  const c = contrasts(mu1, mu0, y1.map((v) => v - mu1), y0.map((v) => v - mu0), yb);
  return { mu1, mu0, marginal: c.theta, method: 'simulated', se: c.se };
}

/** Large-sample limit of each estimator: exact cells when possible, else one large simulated sample. */
export function tvLimits(dag: Dag, setup: TVSetup, form: TVForm, seed: number): { method: 'exact' | 'simulated'; est: TVEstimate } {
  if (exactEligible(dag)) return { method: 'exact', est: tvEstimate(setup, exactData(dag, setup), form, null, TV_ESTIMATORS) };
  return { method: 'simulated', est: tvEstimate(setup, simData(dag, setup, 200_000, new Rng((seed * 17 + 3) >>> 0)), form, null, TV_ESTIMATORS) };
}

export interface TVMetric {
  estimator: TVEstimator; scale: Scale; target: number; mean: number; bias: number; biasSe: number;
  empSE: number; rmse: number; coverage: number | null; coverageSe: number | null; nWithSe: number; nOk: number; nFailed: number; values: number[];
}

export interface TVResult {
  setup: TVSetup; truth: TVTruth; limits: ReturnType<typeof tvLimits>; metrics: TVMetric[];
  /** Mean share of each sample that followed each strategy. */
  follow: [number, number]; meanMaxWeight: number | null; reps: number; n: number; bootstrap: number;
}

type TVConfig = Pick<SimConfig, 'n' | 'reps' | 'seed' | 'truncate' | 'modelForm' | 'bootstrap'>;

export function runTV(dag: Dag, spec: AnalysisSpec, cfg: TVConfig, onProgress?: (done: number) => void): TVResult {
  const setup = tvSetup(dag, spec);
  if ('reason' in setup) throw new Error(setup.reason);
  const form = cfg.modelForm ?? 'main';
  const truth = tvTruth(dag, setup, cfg.seed);
  const limits = tvLimits(dag, setup, form, cfg.seed);
  const rng = new Rng(cfg.seed >>> 0);
  // Separate stream so turning the bootstrap on or off leaves the simulated data unchanged.
  const bootRng = new Rng((cfg.seed * 2654435761 + 12345) >>> 0);
  const B = cfg.bootstrap ?? 0;
  const scales: Scale[] = setup.yBinary ? ['RD', 'RR', 'OR'] : ['MD'];
  const draws: Record<TVEstimator, EstOut[]> = { crude: [], conventional: [], gformula: [], ipw: [], ltmle: [] };
  let fol: [number, number] = [0, 0], mw = 0, nmw = 0;
  try {
  for (let r = 0; r < cfg.reps; r++) {
    const data = simData(dag, setup, cfg.n, rng);
    const warm = new Map<string, number[]>();
    fitOpts = B > 1 ? { warm, record: true, tol: 1e-7 } : null;
    const e = tvEstimate(setup, data, form, cfg.truncate, TV_ESTIMATORS);
    if (fitOpts) fitOpts.record = false;
    if (B > 1) {
      const boot: Record<'conventional' | 'gformula', Partial<Record<Scale, number>>[]> = { conventional: [], gformula: [] };
      for (let b = 0; b < B; b++) {
        const o = tvEstimate(setup, resample(data, bootRng), form, null, ['conventional', 'gformula']).out;
        for (const k of ['conventional', 'gformula'] as const) if (o[k].ok) boot[k].push(o[k].theta);
      }
      for (const k of ['conventional', 'gformula'] as const) {
        if (!e.out[k].ok || boot[k].length < 0.9 * B) continue;
        const se: Partial<Record<Scale, number>> = {};
        for (const sc of scales) {
          const v = boot[k].map((t) => t[sc]).filter((x): x is number => x !== undefined && Number.isFinite(x));
          if (v.length >= 0.9 * B) se[sc] = sd(v);
        }
        e.out[k] = { ...e.out[k], se };
      }
    }
    fitOpts = null;
    for (const k of TV_ESTIMATORS) draws[k].push(e.out[k]);
    fol = [fol[0] + e.follow[0], fol[1] + e.follow[1]];
    if (e.maxW !== null) { mw += e.maxW; nmw++; }
    if (onProgress && (r % 5 === 4 || r === cfg.reps - 1)) onProgress(r + 1);
  }
  } finally {
    fitOpts = null;
  }
  const metrics: TVMetric[] = [];
  for (const est of TV_ESTIMATORS) for (const scale of scales) {
    const target = truth.marginal[scale];
    if (target === undefined || !Number.isFinite(target)) continue;
    const ok = draws[est].filter((o) => o.ok && Number.isFinite(o.theta[scale]));
    const vals = ok.map((o) => o.theta[scale]!);
    const m = vals.length ? mean(vals) : NaN;
    const es = vals.length > 1 ? sd(vals) : NaN;
    const tSe = truth.se[scale] ?? 0;
    const withSe = ok.filter((o) => Number.isFinite(o.se[scale]));
    const cov = withSe.length ? withSe.filter((o) => Math.abs(o.theta[scale]! - target) <= 1.959964 * o.se[scale]!).length / withSe.length : null;
    metrics.push({
      estimator: est, scale, target, mean: m, bias: m - target,
      biasSe: Math.sqrt((es * es) / vals.length + tSe * tSe), empSE: es,
      rmse: Math.sqrt(mean(vals.map((v) => (v - target) ** 2))),
      coverage: cov, coverageSe: cov === null ? null : Math.sqrt((cov * (1 - cov)) / withSe.length), nWithSe: withSe.length,
      nOk: ok.length, nFailed: draws[est].length - ok.length, values: vals,
    });
  }
  return { setup, truth, limits, metrics, follow: [fol[0] / cfg.reps, fol[1] / cfg.reps], meanMaxWeight: nmw ? mw / nmw : null, reps: cfg.reps, n: cfg.n, bootstrap: B };
}
