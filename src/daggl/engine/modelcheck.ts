/**
 * Are the estimators' working models correctly specified, and what does each estimator
 * converge to as the sample grows?
 *
 * Exact path (every variable binary, or only the outcome continuous): enumerate the joint
 * distribution of (A, Z, Y) in the analyzed population, fit each working model to it, and
 * compare the fitted values with the true conditional means. The estimators' large-sample
 * limits follow in closed form, and so does the limit of nonparametric standardization,
 * which separates bias from the adjustment set (identification) from bias from model form.
 *
 * Simulated path: run every estimator once on a large simulated sample. Its estimates
 * approximate the large-sample limits, with an SE that says how closely.
 */
import { walk, exactEligible, weightedLogistic, weightedLS, type Cell } from './exact';
import { contrastOf, drawNoise, generate } from './simulate';
import { estimate, SATURATED_MAX } from './estimators';
import { topoOrder } from './graph';
import { interactionsOf, scaleOf, SCALE_LABEL } from './scales';
import { Rng } from './stats';
import type { AnalysisSpec, Dag, EstimatorId, ModelForm, Scale, SimConfig } from './types';

export type Contrast = Partial<Record<Scale, number>>;

export interface ModelSpec {
  /** true or false when checked exactly; null when it could not be checked exactly. */
  correct: boolean | null;
  /** Structural reasons the model may not match the true one. */
  why: string[];
}

export interface ModelCheck {
  method: 'exact' | 'simulated';
  /** Form actually used: saturated falls back to main effects when it is not possible. */
  form: ModelForm;
  saturatedAvailable: boolean;
  outcome: ModelSpec;
  ps: ModelSpec;
  /** Large-sample value of each estimator on each scale. */
  limits: Partial<Record<EstimatorId, Contrast>>;
  /** Simulation SE of each limit (simulated path only). */
  limitSe: Partial<Record<EstimatorId, Contrast>>;
  /** Limit of nonparametric standardization over the adjustment set (exact path), or null. */
  standardized: Contrast | null;
  /** Some stratum of the adjustment set has no exposed or no unexposed people. */
  positivityViolated: boolean;
}

const TOL = 1e-6;
const SIM_N = 200_000;

export function modelCheck(dag: Dag, spec: AnalysisSpec, cfg: Pick<SimConfig, 'modelForm' | 'truncate' | 'seed'>): ModelCheck {
  const a = dag.exposure!, y = dag.outcome!;
  const yNode = dag.nodes.find((n) => n.id === y)!;
  const yBinary = yNode.kind === 'binary';
  const Z = spec.adjust;
  const zBinary = Z.every((z) => dag.nodes.find((n) => n.id === z)!.kind === 'binary');
  const saturatedAvailable = zBinary && Z.length <= SATURATED_MAX;
  const form: ModelForm = cfg.modelForm === 'saturated' && saturatedAvailable ? 'saturated' : 'main';
  const reasons = structuralReasons(dag, spec, form);
  const contrast = contrastOf(yBinary);

  // Exact limits need only the observed (selected) distribution. Truncated IP weights depend on
  // sample quantiles, so with truncation the limits are approximated by simulation instead.
  if (exactEligible(dag) && !cfg.truncate) {
    // Joint distribution of (A, Z) and E[Y | A, Z] in the analyzed (selected) population.
    const pos = new Map(topoOrder(dag).map((id, k) => [id, k]));
    const cells = new Map<string, { z: number[]; p: [number, number]; py: [number, number] }>();
    walk(dag, new Map(), {
      leaf: (vals, p, yv) => {
        // walk() stores values in causal order.
        const get = (id: string) => vals[pos.get(id)!];
        if (!spec.selectOn.every((s) => get(s) === 1)) return;
        const z = Z.map(get);
        const k = z.join();
        const av = get(a);
        const c = cells.get(k) ?? { z, p: [0, 0], py: [0, 0] };
        c.p[av] += p; c.py[av] += p * yv;
        cells.set(k, c);
      },
    });
    let P = 0;
    for (const c of cells.values()) P += c.p[0] + c.p[1];
    const list = [...cells.values()].map((c) => ({
      z: c.z,
      p: [c.p[0] / P, c.p[1] / P] as [number, number],
      m: [c.p[0] > 0 ? c.py[0] / c.p[0] : NaN, c.p[1] > 0 ? c.py[1] / c.p[1] : NaN] as [number, number],
    })).filter((c) => c.p[0] + c.p[1] > 1e-15);
    const positivityViolated = list.some((c) => c.p[0] < 1e-15 || c.p[1] < 1e-15);

    // Main-effects outcome model fitted to the population.
    const oc: Cell[] = [];
    for (const c of list) for (const av of [0, 1]) {
      if (c.p[av] < 1e-15) continue;
      const x = [1, av, ...c.z];
      if (yBinary) {
        oc.push({ x, y: 1, w: c.p[av] * c.m[av] }, { x, y: 0, w: c.p[av] * (1 - c.m[av]) });
      } else oc.push({ x, y: c.m[av], w: c.p[av] });
    }
    const ob = yBinary ? weightedLogistic(oc.filter((q) => q.w > 0)) : weightedLS(oc);
    const mainM = (av: number, z: number[]) => {
      if (!ob) return NaN;
      const eta = ob[0] + ob[1] * av + z.reduce((s, v, j) => s + ob[2 + j] * v, 0);
      return yBinary ? 1 / (1 + Math.exp(-eta)) : eta;
    };
    const outcomeMainOk = !!ob && list.every((c) => [0, 1].every((av) => c.p[av] < 1e-15 || Math.abs(mainM(av, c.z) - c.m[av]) < TOL));
    // Main-effects propensity model.
    const pc: Cell[] = [];
    for (const c of list) {
      const x = [1, ...c.z];
      if (c.p[1] > 0) pc.push({ x, y: 1, w: c.p[1] });
      if (c.p[0] > 0) pc.push({ x, y: 0, w: c.p[0] });
    }
    const pb = Z.length ? weightedLogistic(pc) : null;
    const eTrue = (c: { p: [number, number] }) => c.p[1] / (c.p[0] + c.p[1]);
    const mainE = (c: { z: number[]; p: [number, number] }) => {
      if (!Z.length) return list.reduce((s, q) => s + q.p[1], 0);
      if (!pb) return NaN;
      const eta = pb[0] + c.z.reduce((s, v, j) => s + pb[1 + j] * v, 0);
      return 1 / (1 + Math.exp(-eta));
    };
    const psMainOk = Z.length === 0 || (!!pb && list.every((c) => Math.abs(mainE(c) - eTrue(c)) < TOL));

    const mHat = (c: (typeof list)[number], av: number) => (form === 'saturated' ? c.m[av] : mainM(av, c.z));
    const eHat = (c: (typeof list)[number]) => (form === 'saturated' ? eTrue(c) : mainE(c));
    const sum = (f: (c: (typeof list)[number]) => number) => list.reduce((s, c) => s + f(c), 0);
    const pz = (c: (typeof list)[number]) => c.p[0] + c.p[1];

    const limits: ModelCheck['limits'] = {};
    const w1 = sum((c) => c.p[1]), w0 = sum((c) => c.p[0]);
    limits.crude = contrast(sum((c) => (c.p[1] ? c.p[1] * c.m[1] : 0)) / w1, sum((c) => (c.p[0] ? c.p[0] * c.m[0] : 0)) / w0);
    if (ob) limits.regression = { [yBinary ? 'OR' : 'MD']: ob[1] };
    const satBroken = form === 'saturated' && positivityViolated;
    if (!satBroken) {
      limits.gcomp = contrast(sum((c) => pz(c) * mHat(c, 1)), sum((c) => pz(c) * mHat(c, 0)));
      const ipw = (av: number) => {
        const wt = (c: (typeof list)[number]) => (av ? c.p[1] / eHat(c) : c.p[0] / (1 - eHat(c)));
        return sum((c) => (c.p[av] ? wt(c) * c.m[av] : 0)) / sum((c) => (c.p[av] ? wt(c) : 0));
      };
      limits.iptw = contrast(ipw(1), ipw(0));
      const aug = (av: number) => sum((c) => {
        const e = av ? eHat(c) : 1 - eHat(c);
        return pz(c) * mHat(c, av) + (c.p[av] ? (c.p[av] * (c.m[av] - mHat(c, av))) / e : 0);
      });
      limits.aipw = contrast(aug(1), aug(0));
    }
    const standardized = positivityViolated ? null : contrast(sum((c) => pz(c) * c.m[1]), sum((c) => pz(c) * c.m[0]));
    return {
      method: 'exact', form, saturatedAvailable,
      outcome: { correct: form === 'saturated' ? true : outcomeMainOk, why: reasons.outcome },
      ps: { correct: form === 'saturated' ? true : psMainOk, why: reasons.ps },
      limits, limitSe: {}, standardized, positivityViolated,
    };
  }

  // Simulated path: one large sample from the analyzed population.
  const rng = new Rng((cfg.seed * 7919 + 17) >>> 0);
  const noise = drawNoise(dag, SIM_N, rng);
  let data = generate(dag, noise, SIM_N);
  if (spec.selectOn.length) {
    const keep: number[] = [];
    for (let i = 0; i < SIM_N; i++) if (spec.selectOn.every((s) => data.get(s)![i] === 1)) keep.push(i);
    const sub = new Map<string, Float64Array>();
    for (const [k, v] of data) sub.set(k, Float64Array.from(keep, (i) => v[i]));
    data = sub;
  }
  const est = estimate(data, a, y, Z, yBinary, { estimators: ['crude', 'regression', 'gcomp', 'iptw', 'aipw'], truncate: cfg.truncate, bootstrap: 0, modelForm: form });
  const limits: ModelCheck['limits'] = {}, limitSe: ModelCheck['limitSe'] = {};
  for (const [id, o] of Object.entries(est.out) as [EstimatorId, (typeof est.out)[EstimatorId]][]) {
    if (!o.ok) continue;
    limits[id] = o.theta;
    limitSe[id] = id === 'gcomp' ? est.out.aipw.se : o.se;
  }
  return {
    method: 'simulated', form, saturatedAvailable,
    outcome: { correct: form === 'saturated' ? true : null, why: reasons.outcome },
    ps: { correct: form === 'saturated' ? true : null, why: reasons.ps },
    limits, limitSe, standardized: null, positivityViolated: false,
  };
}

/** Why a main-effects working model may not match the data-generating model. */
function structuralReasons(dag: Dag, spec: AnalysisSpec, form: ModelForm): { outcome: string[]; ps: string[] } {
  const lab = (id: string) => dag.nodes.find((n) => n.id === id)!.label;
  const a = dag.exposure!, y = dag.outcome!;
  const inModel = new Set([a, ...spec.adjust]);
  const reasonsFor = (target: string, covars: Set<string>, kind: 'outcome' | 'ps'): string[] => {
    const node = dag.nodes.find((n) => n.id === target)!;
    const out: string[] = [];
    const pa = dag.edges.filter((e) => e.to === target && e.weight !== 0);
    const left = pa.filter((e) => !covars.has(e.from));
    if (left.length) {
      out.push(`${node.label} also depends on ${left.map((e) => lab(e.from)).join(' and ')}, which the ${kind === 'outcome' ? 'outcome' : 'propensity'} model leaves out.`);
    }
    if (form === 'saturated') return out;
    if (node.kind === 'binary' && scaleOf(node) !== 'OR') {
      const inPa = pa.filter((e) => covars.has(e.from));
      const cont = inPa.some((e) => dag.nodes.find((n) => n.id === e.from)!.kind !== 'binary');
      if (inPa.length >= 2 || cont) {
        out.push(`The arrows into ${node.label} are ${SCALE_LABEL[scaleOf(node)].toLowerCase()}s, so its risk is not a logistic function of its causes.`);
      }
    }
    for (const t of interactionsOf(dag, node)) {
      if (t.weight !== 0) out.push(`${node.label} has an interaction between ${lab(t.a)} and ${lab(t.b)}, which a main-effects model leaves out.`);
    }
    return out;
  };
  return {
    outcome: reasonsFor(y, inModel, 'outcome'),
    ps: reasonsFor(a, new Set(spec.adjust), 'ps'),
  };
}
