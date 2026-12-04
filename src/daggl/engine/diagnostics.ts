/**
 * Large-sample diagnostics that use the causal model's numbers, not just its arrows.
 *
 * Bias by path: for each open non-causal path, the bias that would remain if it were the only
 * non-causal route in the model: every arrow that is on no causal path and not on that path is set
 * to zero, except arrows out of the path's variables that lie on no open non-causal path (such as
 * the arrow to an adjusted proxy), which are kept.
 * Bias is not additive across paths, so the rows need not sum to the total.
 *
 * Adjustment-set comparison: for each set, its large-sample bias and the smallest standard error any
 * regular estimator adjusting for it nonparametrically can reach (the variance of its efficient
 * influence function; AIPW with correct models attains it; Hahn 1998; Rotnitzky & Smucler 2020).
 *
 * Exact when every variable is binary (the outcome may be continuous with no children). Otherwise
 * each quantity comes from AIPW fitted to 200,000 simulated people with common random numbers, so it
 * includes any bias from the working models and carries simulation error.
 */
import { analyze, indexGraph } from './graph';
import { causalNodesOfSet } from './covariates';
import { exactEligible, walk } from './exact';
import { drawNoise, generate, computeTruth, contrastOf, type Data } from './simulate';
import { estimate, saturatedPossible } from './estimators';
import { invalidNodes } from './scales';
import { mean, Rng } from './stats';
import { topoOrder } from './graph';
import type { AnalysisSpec, Dag, ModelForm, Scale, SimConfig } from './types';

export type Contrast = Partial<Record<Scale, number>>;
const SIM_N = 200_000;

interface Population {
  method: 'exact' | 'simulated';
  yBinary: boolean;
  /** Share of the population analyzed (after selection). */
  pSel: number;
  truth: Contrast;
  /** For a given adjustment set: large-sample limit and per-person variance of the efficient influence function. */
  adjusted: (Z: string[]) => { limit: Contrast; variance: Contrast; limitSe?: Contrast; maxW?: number } | null;
}

const gradient = (s: Scale, m1: number, m0: number): [number, number] => {
  if (s === 'RR') return [1 / m1, -1 / m0];
  if (s === 'OR') return [1 / (m1 * (1 - m1)), -1 / (m0 * (1 - m0))];
  return [1, -1];
};

function exactPopulation(dag: Dag, spec: AnalysisSpec): Population {
  const a = dag.exposure!, y = dag.outcome!;
  const yNode = dag.nodes.find((n) => n.id === y)!;
  const yBinary = yNode.kind === 'binary';
  const contrast = contrastOf(yBinary);
  const t = computeTruth(dag, { adjust: [], selectOn: [] }, 1);
  const pos = new Map(topoOrder(dag).map((id, k) => [id, k]));
  const s2 = yBinary ? 0 : yNode.noiseSd ** 2;
  // Leaves of the natural distribution in the analyzed population.
  const leaves: { v: Float64Array; p: number; y: number }[] = [];
  let pSel = 0;
  walk(dag, new Map(), {
    leaf: (vals, p, yv) => {
      if (!spec.selectOn.every((s) => vals[pos.get(s)!] === 1)) return;
      pSel += p;
      leaves.push({ v: Float64Array.from(vals), p, y: yv });
    },
  });
  const scales: Scale[] = yBinary ? ['RD', 'RR', 'OR'] : ['MD'];
  return {
    method: 'exact', yBinary, pSel, truth: t.marginal,
    adjusted: (Z) => {
      const cells = new Map<string, { p: [number, number]; s1: [number, number]; s2: [number, number] }>();
      const ak = pos.get(a)!;
      for (const l of leaves) {
        const key = Z.map((z) => l.v[pos.get(z)!]).join();
        const c = cells.get(key) ?? { p: [0, 0], s1: [0, 0], s2: [0, 0] };
        const av = l.v[ak];
        c.p[av] += l.p / pSel; c.s1[av] += (l.p / pSel) * l.y; c.s2[av] += (l.p / pSel) * (l.y * l.y + s2);
        cells.set(key, c);
      }
      const list = [...cells.values()].filter((c) => c.p[0] + c.p[1] > 1e-15);
      if (list.some((c) => c.p[0] < 1e-15 || c.p[1] < 1e-15)) return null;
      const st = list.map((c) => {
        const pz = c.p[0] + c.p[1];
        const m = [c.s1[0] / c.p[0], c.s1[1] / c.p[1]];
        const v = [c.s2[0] / c.p[0] - m[0] ** 2, c.s2[1] / c.p[1] - m[1] ** 2].map((x) => Math.max(0, x));
        return { pz, e: c.p[1] / pz, m, v };
      });
      const mu1 = st.reduce((s, c) => s + c.pz * c.m[1], 0);
      const mu0 = st.reduce((s, c) => s + c.pz * c.m[0], 0);
      const limit = contrast(mu1, mu0);
      const variance: Contrast = {};
      for (const sc of scales) {
        const [g1, g0] = gradient(sc, mu1, mu0);
        let resid = 0, between = 0;
        const center = g1 * mu1 + g0 * mu0;
        for (const c of st) {
          resid += c.pz * ((g1 * g1 * c.v[1]) / c.e + (g0 * g0 * c.v[0]) / (1 - c.e));
          between += c.pz * (g1 * c.m[1] + g0 * c.m[0] - center) ** 2;
        }
        variance[sc] = resid + between;
      }
      return { limit, variance };
    },
  };
}

function simulatedPopulation(dag: Dag, spec: AnalysisSpec, form: ModelForm, noise: Data): Population {
  const a = dag.exposure!, y = dag.outcome!;
  const yBinary = dag.nodes.find((n) => n.id === y)!.kind === 'binary';
  const N = noise.values().next().value!.length;
  const y1 = generate(dag, noise, N, new Map([[a, 1]])).get(y)!;
  const y0 = generate(dag, noise, N, new Map([[a, 0]])).get(y)!;
  const truth = contrastOf(yBinary)(mean(y1), mean(y0));
  let data = generate(dag, noise, N);
  let pSel = 1;
  if (spec.selectOn.length) {
    const keep: number[] = [];
    for (let i = 0; i < N; i++) if (spec.selectOn.every((s) => data.get(s)![i] === 1)) keep.push(i);
    const sub: Data = new Map();
    for (const [k, v] of data) sub.set(k, Float64Array.from(keep, (i) => v[i]));
    data = sub;
    pSel = keep.length / N;
  }
  const nA = data.get(a)!.length;
  return {
    method: 'simulated', yBinary, pSel, truth,
    adjusted: (Z) => {
      const Zcols = Z.map((z) => data.get(z)!);
      const f: ModelForm = form === 'saturated' && saturatedPossible(Zcols) ? 'saturated' : 'main';
      const est = estimate(data, a, y, Z, yBinary, { estimators: ['aipw'], truncate: null, bootstrap: 0, modelForm: f });
      const o = est.out.aipw;
      if (!o.ok) return null;
      const maxW = est.diag?.maxW;
      const variance: Contrast = {};
      for (const [k, se] of Object.entries(o.se) as [Scale, number][]) variance[k] = se * se * nA;
      return { limit: o.theta, variance, limitSe: o.se, maxW };
    },
  };
}

function population(dag: Dag, spec: AnalysisSpec, form: ModelForm, noise: () => Data): Population {
  return exactEligible(dag) ? exactPopulation(dag, spec) : simulatedPopulation(dag, spec, form, noise());
}

const minus = (x: Contrast, t: Contrast): Contrast =>
  Object.fromEntries(Object.keys(x).filter((k) => t[k as Scale] !== undefined).map((k) => [k, x[k as Scale]! - t[k as Scale]!]));

export interface PathBiasRow {
  /** 'all' = the model as drawn; 'path' = only this open path; 'none' = no non-causal path. */
  kind: 'all' | 'path' | 'none';
  /** Path text for 'path' rows. */
  path?: string;
  edgeIds?: string[];
  bias: Contrast | null;
  biasSe?: Contrast;
  /** Why the row could not be computed. */
  note?: string;
}

export interface PathBias {
  method: 'exact' | 'simulated';
  rows: PathBiasRow[];
  /** More open paths than listed. */
  truncated: boolean;
}

const MAX_PATHS = 8;

/** Bias of the analysis with each open non-causal path on its own. */
export function pathBias(dag: Dag, spec: AnalysisSpec, cfg: Pick<SimConfig, 'seed' | 'modelForm'>): PathBias {
  const a = dag.exposure!, y = dag.outcome!;
  const g = indexGraph(dag);
  const an = analyze(dag, spec.adjust, spec.selectOn);
  const lab = (id: string) => dag.nodes.find((n) => n.id === id)?.label ?? id;
  const cn = causalNodesOfSet(g, new Set([a]), y);
  const causalEdges = new Set(dag.edges.filter((e) => (e.from === a || cn.has(e.from)) && cn.has(e.to)).map((e) => e.id));
  const open = an.paths.filter((p) => !p.causal && p.status.open);
  const openEdges = new Set(open.flatMap((p) => p.edgeIds));
  const form = cfg.modelForm ?? 'main';
  let shared: Data | null = null;
  const noise = () => (shared ??= drawNoise(dag, SIM_N, new Rng((cfg.seed * 31 + 7) >>> 0)));

  const withOnly = (keep: Set<string>): Dag => {
    const d = structuredClone(dag);
    const zeroed = new Set<string>();
    for (const e of d.edges) if (!causalEdges.has(e.id) && !keep.has(e.id)) { e.weight = 0; zeroed.add(`${e.from}>${e.to}`); }
    // An arrow set to zero removes its cause's interactions too.
    for (const n of d.nodes) if (n.inter) n.inter = n.inter.map((t) => (zeroed.has(`${t.a}>${n.id}`) || zeroed.has(`${t.b}>${n.id}`) ? { ...t, weight: 0 } : t));
    return d;
  };
  const row = (kind: PathBiasRow['kind'], d: Dag, extra: Partial<PathBiasRow> = {}): PathBiasRow => {
    if (invalidNodes(d).length) return { kind, bias: null, note: 'Setting the other arrows to zero gives risks outside 0 to 1.', ...extra };
    const pop = population(d, spec, form, noise);
    const r = pop.adjusted(spec.adjust);
    if (!r) return { kind, bias: null, note: 'Some combination of the adjustment variables has no exposed or no unexposed people.', ...extra };
    return { kind, bias: minus(r.limit, pop.truth), biasSe: r.limitSe, ...extra };
  };

  const rows: PathBiasRow[] = [row('all', dag)];
  for (const p of open.slice(0, MAX_PATHS)) {
    const text = p.nodes.map(lab).reduce((s, v, i) => (i === 0 ? v : `${s}${p.forward[i - 1] ? ' → ' : ' ← '}${v}`), '');
    // Keep the path's own arrows, and arrows out of its variables that lie on no open non-causal
    // path (for example to a measured proxy that is adjusted for), so that the adjustment still
    // carries the information it has about this path.
    const onPath = new Set(p.nodes);
    const extra = dag.edges.filter((e) => onPath.has(e.from) && !openEdges.has(e.id)).map((e) => e.id);
    rows.push(row('path', withOnly(new Set([...p.edgeIds, ...extra])), { path: text, edgeIds: p.edgeIds }));
  }
  rows.push(row('none', withOnly(new Set())));
  return { method: exactEligible(dag) ? 'exact' : 'simulated', rows, truncated: open.length > MAX_PATHS };
}

export interface SetRow {
  set: string[];
  /** The graph says the set is sufficient. */
  valid: boolean;
  tags: ('current' | 'minimal' | 'optimal')[];
  bias: Contrast | null;
  /** Large-sample SE at the chosen sample size, on each scale. */
  se: Contrast | null;
  biasSe?: Contrast;
  /** Simulated only: some propensity scores are below 0.01 or above 0.99, so the SE estimate is unstable and usually too small. */
  extremeWeights?: boolean;
}

export interface SetComparison {
  method: 'exact' | 'simulated';
  n: number;
  /** True marginal effect. */
  truth: Contrast;
  rows: SetRow[];
}

export function compareSets(dag: Dag, spec: AnalysisSpec, sets: { set: string[]; tags: SetRow['tags'] }[], cfg: Pick<SimConfig, 'seed' | 'modelForm' | 'n'>): SetComparison {
  let shared: Data | null = null;
  const noise = () => (shared ??= drawNoise(dag, SIM_N, new Rng((cfg.seed * 31 + 7) >>> 0)));
  const pop = population(dag, spec, cfg.modelForm ?? 'main', noise);
  const nAnalyzed = cfg.n * pop.pSel;
  const rows = sets.map(({ set, tags }): SetRow => {
    const valid = analyze(dag, set, spec.selectOn).valid;
    const r = pop.adjusted(set);
    if (!r) return { set, tags, valid, bias: null, se: null };
    const se: Contrast = {};
    for (const [k, v] of Object.entries(r.variance) as [Scale, number][]) se[k] = Math.sqrt(v / nAnalyzed);
    return { set, tags, valid, bias: minus(r.limit, pop.truth), se, biasSe: r.limitSe, extremeWeights: r.maxW !== undefined && r.maxW > 100 };
  });
  return { method: pop.method, n: cfg.n, truth: pop.truth, rows };
}
