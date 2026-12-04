/** Generate a standalone, readable Python (numpy + statsmodels) script reproducing a DAGgl study. */
import { topoOrder } from './graph';
import { distOf, interactionsOf, priorEvents, scaleOf } from './scales';
import type { AnalysisSpec, Dag, SimConfig } from './types';
import { SATURATED_MAX } from './estimators';

const num = (x: number) => (Number.isInteger(x) ? `${x}.0` : `${x}`);

export function toPython(dag: Dag, spec: AnalysisSpec, cfg: SimConfig): string {
  const L = (id: string) => dag.nodes.find((n) => n.id === id)!.label;
  const q = (id: string) => JSON.stringify(L(id));
  const yNode = dag.nodes.find((n) => n.id === dag.outcome)!;
  const yBinary = yNode.kind === 'binary';


  return `"""
Reproducible simulation exported from DAGgl (${new Date().toISOString().slice(0, 10)}).

Structural causal model
  binary node, OR scale: P(X=1 | pa) = expit(logit(base) + sum(beta * pa))   beta = log odds ratio
  binary node, RR scale: P(X=1 | pa) = base * exp(sum(beta * pa))           beta = log risk ratio
  binary node, RD scale: P(X=1 | pa) = base + sum(beta * pa)                beta = risk difference
  continuous node:       X = base + sum(beta * pa) + sd * e,  e standardized to mean 0, SD 1:
                         normal, uniform, right-skewed (Exp(1) - 1) or heavy-tailed (t5 * sqrt(3/5))
DAGgl only exports RR- and RD-scale models whose risks stay within [0, 1] for every value of the causes.

Exposure: ${L(dag.exposure!)}   Outcome: ${L(dag.outcome!)} (${yNode.kind})
Adjustment set: {${spec.adjust.map(L).join(', ')}}${spec.selectOn.length ? `\nSample restricted to: ${spec.selectOn.map((s) => `${L(s)} = 1`).join(', ')}` : ''}

Requires: numpy, statsmodels. Results agree with DAGgl in distribution;
they are not bit-identical because the random number generators differ.

Performance measures follow Morris, White & Crowther (2019), Stat Med 38:2074-2102.

Not exported: the IPTW + IPCW estimator, standard errors, confidence intervals, coverage and the
g-computation bootstrap. Complete-case restriction for missing data is included as SELECT_ON.
"""
import numpy as np
import statsmodels.api as sm

SEED = ${cfg.seed}
N = ${cfg.n}            # sample size per simulated study
REPS = ${cfg.reps}         # number of simulated studies
TRUTH_N = ${cfg.truthN ?? 200000}  # size of the counterfactual population used to compute the truth (DAGgl computes it exactly when every variable is binary)
EXPOSURE, OUTCOME = ${q(dag.exposure!)}, ${q(dag.outcome!)}
ADJUST = [${spec.adjust.map(q).join(', ')}]
SELECT_ON = [${spec.selectOn.map(q).join(', ')}]
TRUNCATE = ${cfg.truncate ?? 'None'}  # IP-weight truncation percentile, or None
BINARY_OUTCOME = ${yBinary ? 'True' : 'False'}
MODEL_FORM = "${cfg.modelForm === 'saturated' && spec.adjust.length <= SATURATED_MAX && spec.adjust.every((z) => dag.nodes.find((n) => n.id === z)!.kind === 'binary') ? 'saturated' : 'main'}"  # outcome and propensity models: "main" effects or "saturated"

${pyPrelude(dag)}

def contrasts(mu1, mu0):
    if not BINARY_OUTCOME:
        return {"MD": mu1 - mu0}
    return {"RD": mu1 - mu0, "logRR": np.log(mu1 / mu0),
            "logOR": np.log(mu1 / (1 - mu1)) - np.log(mu0 / (1 - mu0))}


def estimate(d):
    """Crude, outcome regression, g-computation, IPTW (Hajek) and AIPW point estimates."""
    a, y = d[EXPOSURE], d[OUTCOME]
    Z = np.column_stack([d[z] for z in ADJUST]) if ADJUST else np.empty((len(a), 0))
    out = {"crude": contrasts(y[a == 1].mean(), y[a == 0].mean())}

    family = sm.families.Binomial() if BINARY_OUTCOME else sm.families.Gaussian()
    X = sm.add_constant(np.column_stack([a, Z]), has_constant="add")
    fit = sm.GLM(y, X, family=family).fit()
    out["regression"] = {"logOR" if BINARY_OUTCOME else "MD": fit.params[1]}  # conditional on Z
    if MODEL_FORM == "saturated" and ADJUST:
        # A separate mean in every (A, Z) stratum and a separate exposure share in every Z stratum.
        key = (Z.astype(int) * (1 << np.arange(Z.shape[1]))).sum(axis=1)
        m1, m0, ps = np.empty(len(a)), np.empty(len(a)), np.empty(len(a))
        for k in np.unique(key):
            s = key == k
            if a[s].min() == a[s].max():
                raise ValueError("A stratum of the adjustment set has no exposed or no unexposed people")
            m1[s], m0[s], ps[s] = y[s & (a == 1)].mean(), y[s & (a == 0)].mean(), a[s].mean()
    else:
        X1, X0 = X.copy(), X.copy()
        X1[:, 1], X0[:, 1] = 1.0, 0.0
        m1, m0 = fit.predict(X1), fit.predict(X0)
        if ADJUST:
            ps = sm.GLM(a, sm.add_constant(Z, has_constant="add"), family=sm.families.Binomial()).fit().predict()
        else:
            ps = np.full(len(a), a.mean())
    out["gcomp"] = contrasts(m1.mean(), m0.mean())

    ps = np.clip(ps, 1e-8, 1 - 1e-8)
    w = np.where(a == 1, 1 / ps, 1 / (1 - ps))
    if TRUNCATE:
        w = np.clip(w, np.quantile(w, TRUNCATE), np.quantile(w, 1 - TRUNCATE))
    out["iptw"] = contrasts(np.average(y[a == 1], weights=w[a == 1]), np.average(y[a == 0], weights=w[a == 0]))
    mu1 = np.mean(a * (y - m1) / ps + m1)
    mu0 = np.mean((1 - a) * (y - m0) / (1 - ps) + m0)
    out["aipw"] = contrasts(mu1, mu0)
    return out


def truth(rng):
    noise = draw_noise(TRUTH_N, rng)
    y1 = generate(noise, {EXPOSURE: 1.0})[OUTCOME]
    y0 = generate(noise, {EXPOSURE: 0.0})[OUTCOME]
    return contrasts(y1.mean(), y0.mean())


def main():
    rng = np.random.default_rng(SEED)
    true = truth(np.random.default_rng(SEED + 1))
    results = {}
    failed = 0
    for _ in range(REPS):
        d = generate(draw_noise(N, rng))
        if SELECT_ON:
            keep = np.all([d[s] == 1 for s in SELECT_ON], axis=0)
            d = {k: v[keep] for k, v in d.items()}
        try:
            est_out = estimate(d)
        except ValueError:
            failed += 1  # as in DAGgl, a study whose models cannot be fitted is skipped
            continue
        for est, vals in est_out.items():
            for scale, v in vals.items():
                results.setdefault((est, scale), []).append(v)

    if failed:
        print(f"{failed} of {REPS} studies skipped: a stratum had no exposed or no unexposed people")
    print("True marginal effects:", {k: round(float(v), 4) for k, v in true.items()})
    print("(the regression row targets a conditional estimand; its bias is shown vs the marginal truth)\\n")
    print(f"{'estimator':<11} {'scale':<6} {'mean':>9} {'bias':>9} {'MCSE':>8} {'emp SE':>8} {'RMSE':>8}")
    for (est, scale), v in results.items():
        v = np.asarray(v)
        target = true[scale]
        bias = v.mean() - target
        print(f"{est:<11} {scale:<6} {v.mean():9.4f} {bias:9.4f} {v.std(ddof=1) / np.sqrt(len(v)):8.4f} "
              f"{v.std(ddof=1):8.4f} {np.sqrt(np.mean((v - target) ** 2)):8.4f}")


if __name__ == "__main__":
    main()
`;
}

/**
 * Lines of the Python generate() body: the structural equations in causal order. orderDag, when
 * given, sets the order only (sustained strategies put each rule's variable before its exposure).
 */
export function pyEquations(dag: Dag, orderDag: Dag = dag): string[] {
  const L = (id: string) => dag.nodes.find((n) => n.id === id)!.label;
  const q = (id: string) => JSON.stringify(L(id));
  const order = topoOrder(orderDag);
  const eqLines: string[] = [];
  for (const id of order) {
    const node = dag.nodes.find((n) => n.id === id)!;
    const terms = dag.edges.filter((e) => e.to === id).map((e) => ` + ${num(e.weight)} * d[${q(e.from)}]`).join('')
      + interactionsOf(dag, node).map((t) => ` + ${num(t.weight)} * d[${q(t.a)}] * d[${q(t.b)}]`).join('');
    const role = id === dag.exposure ? '  # exposure' : id === dag.outcome ? '  # outcome' : node.unobserved ? '  # unobserved' : '';
    eqLines.push(`    if ${q(id)} in do and callable(do[${q(id)}]):${role}`);
    eqLines.push(`        d[${q(id)}] = np.asarray(do[${q(id)}](d), dtype=float)  # a rule computed from earlier variables`);
    eqLines.push(`    elif ${q(id)} in do:`);
    eqLines.push(`        d[${q(id)}] = np.broadcast_to(np.asarray(do[${q(id)}], dtype=float), (n,)).copy()`);
    eqLines.push(`    else:`);
    if (node.kind === 'binary') {
      const sc = scaleOf(node);
      const risk = sc === 'OR' ? `expit(logit(${num(node.base)})${terms})`
        : sc === 'RR' ? `np.clip(${num(node.base)} * np.exp(0.0${terms}), 0, 1)  # risk-ratio scale (DAGgl checked every risk is in [0, 1]; clip guards rounding only)`
          : `np.clip(${num(node.base)}${terms}, 0, 1)  # risk-difference scale (DAGgl checked every risk is in [0, 1]; clip guards rounding only)`;
      if (sc === 'OR') eqLines.push(`        d[${q(id)}] = (noise[${q(id)}] < ${risk}).astype(float)`);
      else {
        eqLines.push(`        p = ${risk}`);
        eqLines.push(`        d[${q(id)}] = (noise[${q(id)}] < p).astype(float)`);
      }
      for (const pe of priorEvents(dag, node)) eqLines.push(`        d[${q(id)}] = np.maximum(d[${q(id)}], d[${q(pe)}])  # once ${L(pe)} has occurred, ${L(id)} has occurred`);
    } else {
      eqLines.push(`        d[${q(id)}] = ${num(node.base)}${terms} + ${num(node.noiseSd)} * noise[${q(id)}]`);
    }
  }
  return eqLines;
}

/** Python helpers shared by the exports: noise draws and generate(noise, do). */
export function pyPrelude(dag: Dag, orderDag: Dag = dag): string {
  const L = (id: string) => dag.nodes.find((n) => n.id === id)!.label;
  const q = (id: string) => JSON.stringify(L(id));
  const order = topoOrder(orderDag);
  const eqLines = pyEquations(dag, orderDag);
  const binaryNodes = order.filter((id) => dag.nodes.find((n) => n.id === id)!.kind === 'binary').map(q);
  return `expit = lambda x: 1.0 / (1.0 + np.exp(-x))
logit = lambda p: np.log(p / (1.0 - p))
BINARY_NODES = [${binaryNodes.join(', ')}]
ORDER = [${order.map(q).join(', ')}]
NOISE = {${dag.nodes.filter((n) => n.kind !== 'binary').map((n) => `${q(n.id)}: ${JSON.stringify(distOf(n))}`).join(', ')}}


def std_noise(dist, n, rng):
    """Standardized error draws (mean 0, SD 1) of the given shape."""
    if dist == "uniform":
        return rng.uniform(-np.sqrt(3), np.sqrt(3), size=n)
    if dist == "skewed":
        return rng.exponential(size=n) - 1.0
    if dist == "heavy":
        return rng.standard_t(5, size=n) * np.sqrt(3 / 5)
    return rng.normal(size=n)


def draw_noise(n, rng):
    """Exogenous noise, shared across counterfactual worlds."""
    return {v: rng.uniform(size=n) if v in BINARY_NODES else std_noise(NOISE[v], n, rng) for v in ORDER}


def generate(noise, do=None):
    """Evaluate the structural equations in topological order; \`do\` fixes nodes (interventions)."""
    do = do or {}
    n = len(next(iter(noise.values())))
    d = {}
${eqLines.join('\n')}
    return d
`;
}
