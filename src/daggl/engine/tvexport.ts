/**
 * Standalone Python (numpy + statsmodels) and R (base) scripts that reproduce a DAGgl study of
 * sustained treatment strategies: the same structural model, strategies, censoring and earlier
 * events, and the same five estimators.
 */
import { topoOrder } from './graph';
import { distOf, interactionsOf, priorEvents, scaleOf } from './scales';
import { pyPrelude } from './pyexport';
import { SATURATED_MAX } from './estimators';
import { regimeDag, type TVSetup } from './timevarying';
import type { Dag, SimConfig } from './types';

const num = (x: number) => (Number.isInteger(x) ? `${x}.0` : `${x}`);

function header(dag: Dag, setup: TVSetup, lang: 'Python' | 'R') {
  const L = (id: string) => dag.nodes.find((n) => n.id === id)!.label;
  const c = lang === 'Python' ? '' : '# ';
  const lines = [
    `Sustained treatment strategies exported from DAGgl (${new Date().toISOString().slice(0, 10)}).`,
    '',
    `Exposure times: ${setup.exposures.map(L).join(', ')}   Outcome: ${L(dag.outcome!)}`,
    `Strategy 1: ${setup.names[0]}`,
    `Strategy 2: ${setup.names[1]}`,
    ...(setup.events.length ? [`Earlier events (once 1, the outcome is 1 and later exposures do not matter): ${setup.events.map(L).join(', ')}`] : []),
    ...(setup.censor ? [`The outcome is recorded only when ${L(setup.censor)} = 1; both strategies also set ${L(setup.censor)} = 1.`] : []),
    '',
    'Estimators: crude comparison of followers; conventional regression on all exposures and',
    'covariates; g-formula by iterated conditional expectations (Bang & Robins 2005); IPW (Hajek,',
    'Robins, Hernan & Brumback 2000); LTMLE (van der Laan & Gruber 2012).',
    'SEs: influence function for crude, IPW (weights treated as known) and LTMLE. The g-formula and',
    'conventional SEs (DAGgl: bootstrap) are not exported.',
    'Results agree with DAGgl in distribution; they are not bit-identical because the random number',
    'generators differ.',
  ];
  return lines.map((l) => `${c}${l}`.trimEnd()).join('\n');
}

function steps(dag: Dag, setup: TVSetup) {
  const L = (id: string) => dag.nodes.find((n) => n.id === id)!.label;
  const rule = (r: string) => (r === '1' || r === '0' ? r : r.replace(/^(if|ifnot):(.*)$/, (_m, k, v) => `${k}:${L(v)}`));
  return setup.steps.map((s) => ({ node: L(s.node), censoring: s.censoring, history: s.history.map(L), eventsBefore: s.eventsBefore.map(L), rules: s.rules.map(rule) }));
}

const saturatedOk = (dag: Dag, setup: TVSetup, cfg: SimConfig) => cfg.modelForm === 'saturated'
  && setup.steps.every((s) => s.history.length <= SATURATED_MAX && s.history.every((z) => dag.nodes.find((n) => n.id === z)!.kind === 'binary'));

export function toPythonTV(dag: Dag, setup: TVSetup, cfg: SimConfig): string {
  const L = (id: string) => dag.nodes.find((n) => n.id === id)!.label;
  const q = (id: string) => JSON.stringify(L(id));
  const py = (v: unknown): string => (v === true ? 'True' : v === false ? 'False' : Array.isArray(v) ? `[${v.map(py).join(', ')}]`
    : v && typeof v === 'object' ? `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${py(x)}`).join(', ')}}` : JSON.stringify(v));
  const st = steps(dag, setup).map((s) => ({ node: s.node, censoring: s.censoring, history: s.history, events_before: s.eventsBefore, rules: s.rules }));
  return `"""
${header(dag, setup, 'Python')}

Requires: numpy, statsmodels.
"""
import warnings
import numpy as np
import statsmodels.api as sm
from statsmodels.tools.sm_exceptions import PerfectSeparationWarning

SEED = ${cfg.seed}
N = ${cfg.n}
REPS = ${cfg.reps}
TRUTH_N = ${cfg.truthN ?? 200000}
OUTCOME = ${q(dag.outcome!)}
BINARY_OUTCOME = ${setup.yBinary ? 'True' : 'False'}
EXPOSURES = [${setup.exposures.map(q).join(', ')}]
COVARIATES = [${setup.covariates.map(q).join(', ')}]  # used by the conventional regression
EVENTS = [${setup.events.map(q).join(', ')}]
CENSOR = ${setup.censor ? q(setup.censor) : 'None'}
# One entry per intervention time. rules[s] is strategy s's rule: "1", "0", "if:X" (1 when X = 1) or "ifnot:X".
STEPS = [
${st.map((s) => `    ${py(s)},`).join('\n')}
]
MODEL_FORM = "${saturatedOk(dag, setup, cfg) ? 'saturated' : 'main'}"  # "main" effects or "saturated" models
TRUNCATE = ${cfg.truncate ?? 'None'}  # IPW weight truncation percentile, or None
Z95 = 1.959964

${pyPrelude(dag, regimeDag(dag, setup))}

def rule_value(rule, d, n):
    if rule in ("1", "0"):
        return np.full(n, float(rule))
    kind, v = rule.split(":", 1)
    return (d[v] == (1.0 if kind == "if" else 0.0)).astype(float)


def observed_outcome(d):
    """The outcome, NaN when it is not recorded (and the person has not had an earlier event)."""
    y = d[OUTCOME].copy()
    if CENSOR:
        dead = np.any([d[e] == 1 for e in EVENTS], axis=0) if EVENTS else np.zeros(len(y), bool)
        y[(d[CENSOR] == 0) & ~dead] = np.nan
    return y


def arm(d, s, n):
    """Strategy values, alive indicators and cumulative followers at each step."""
    g, alive, cum = [], [], []
    prev = np.ones(n, bool)
    for st in STEPS:
        gt = rule_value(st["rules"][s], d, n)
        al = ~np.any([d[e] == 1 for e in st["events_before"]], axis=0) if st["events_before"] else np.ones(n, bool)
        c = prev & (~al | (d[st["node"]] == gt))
        g.append(gt); alive.append(al); cum.append(c)
        prev = c
    return g, alive, cum


def check_fit(fit, X, target, binary):
    """Fits DAGgl counts as failed: collinear columns, and separation in 0/1 data
    (no convergence, or a coefficient of 25 or more)."""
    if np.linalg.matrix_rank(X) < X.shape[1]:
        raise ValueError("two model terms are collinear among the people fitted")
    if binary and np.all((target == 0) | (target == 1)) and (not fit.converged or np.max(np.abs(fit.params)) >= 25):
        raise ValueError("the model separates the data (a coefficient is effectively infinite)")


def model(H, target, keep, need, binary):
    """Fit E[target | H] on usable rows with keep, predict for all rows (NaN where not needed)."""
    n = len(target)
    rows = keep & np.isfinite(target)
    if MODEL_FORM == "saturated":
        key = (np.column_stack(H).astype(int) * (1 << np.arange(len(H)))).sum(axis=1) if H else np.zeros(n, int)
        out = np.full(n, np.nan)
        for k in np.unique(key[need]):
            r = rows & (key == k)
            if not r.any():
                raise ValueError("a history stratum has nobody following the strategy (positivity)")
            out[need & (key == k)] = target[r].mean()
        return out
    X = sm.add_constant(np.column_stack(H), has_constant="add") if H else np.ones((n, 1))
    family = sm.families.Binomial() if binary else sm.families.Gaussian()
    with warnings.catch_warnings():
        if binary and np.any((target[rows] != 0) & (target[rows] != 1)):
            # An iterated regression can reproduce its target (the previous step's predictions)
            # exactly, which statsmodels reports as perfect separation although the fit is fine.
            warnings.simplefilter("ignore", PerfectSeparationWarning)
        fit = sm.GLM(target[rows], X[rows], family=family).fit()
    check_fit(fit, X[rows], target[rows], binary)
    return fit.predict(X)


def exposure_probs(d, a, n):
    g, alive, _ = a
    out = []
    for t, st in enumerate(STEPS):
        H = [d[z] for z in st["history"]]
        ps = model(H, d[st["node"]], alive[t], alive[t], True)
        pi = np.where(alive[t], np.where(g[t] == 1, ps, 1 - ps), 1.0)
        if np.any(~(pi > 0)):
            raise ValueError("an estimated exposure probability is 0 (positivity)")
        out.append(pi)
    return out


def iterated(d, y, a, cum_w=None):
    """Iterated conditional expectations; with cum_w, an LTMLE targeting step at each time."""
    g, alive, _ = a
    n = len(y)
    cur = y.copy()
    D = np.zeros(n) if cum_w is not None else None
    for t in reversed(range(len(STEPS))):
        st = STEPS[t]
        H = [d[z] for z in st["history"]]
        al = alive[t]
        keep = al & (d[st["node"]] == g[t])
        pred = model(H, cur, keep, al, BINARY_OUTCOME)
        if cum_w is not None:
            W = cum_w[t]
            inT = al & (W > 0) & np.isfinite(cur)
            if BINARY_OUTCOME:
                off = logit(np.clip(np.where(al, pred, 0.5), 1e-9, 1 - 1e-9))
                eps = 0.0
                for _ in range(50):
                    p = expit(off[inT] + eps)
                    h = np.sum(W[inT] * p * (1 - p))
                    if h <= 0:
                        break
                    step = np.sum(W[inT] * (cur[inT] - p)) / h
                    eps += step
                    if abs(step) < 1e-12:
                        break
                pred = np.where(al, np.clip(expit(off + eps), 1e-9, 1 - 1e-9), pred)
            else:
                eps = np.sum(W[inT] * (cur[inT] - pred[inT])) / np.sum(W[inT])
                pred = np.where(al, pred + eps, pred)
            D[inT] += W[inT] * (cur[inT] - pred[inT])
        cur = np.where(al, pred, 1.0)
    psi = cur.mean()
    if D is not None:
        D += cur - psi
    return psi, D


def contrasts(mu1, mu0, phi1=None, phi0=None):
    """Effect estimates and, given influence functions, their SEs."""
    def se(f):
        return None if phi1 is None else float(np.std(f, ddof=1) / np.sqrt(len(f)))
    if not BINARY_OUTCOME:
        return {"MD": (mu1 - mu0, se(None if phi1 is None else phi1 - phi0))}
    return {
        "RD": (mu1 - mu0, se(None if phi1 is None else phi1 - phi0)),
        "logRR": (np.log(mu1 / mu0), se(None if phi1 is None else phi1 / mu1 - phi0 / mu0)),
        "logOR": (np.log(mu1 / (1 - mu1)) - np.log(mu0 / (1 - mu0)),
                  se(None if phi1 is None else phi1 / (mu1 * (1 - mu1)) - phi0 / (mu0 * (1 - mu0)))),
    }


def hajek(y, w, keep):
    k = keep & np.isfinite(y)
    mu = np.sum(w[k] * y[k]) / np.sum(w[k])
    mw = np.mean(np.where(keep, w, 0.0))
    phi = np.where(k, w * (np.nan_to_num(y) - mu), 0.0) / mw
    return mu, phi


def attempt(f):
    """Run one estimator; None when its models cannot be fitted (as in DAGgl, only that estimator fails)."""
    try:
        return f()
    except (ValueError, np.linalg.LinAlgError, ZeroDivisionError):
        return None


def estimate(d):
    n = len(d[OUTCOME])
    y = observed_outcome(d)
    arms = [arm(d, 0, n), arm(d, 1, n)]
    fol = [a[2][-1] for a in arms]
    out = {}
    ones = np.ones(n)

    def crude():
        if not (fol[0].any() and fol[1].any()):
            raise ValueError("nobody followed one of the strategies")
        (m1, p1), (m0, p0) = hajek(y, ones, fol[0]), hajek(y, ones, fol[1])
        return contrasts(m1, m0, p1, p0)
    out["crude"] = attempt(crude)

    def conventional():
        X = sm.add_constant(np.column_stack([d[a] for a in EXPOSURES] + [d[z] for z in COVARIATES]), has_constant="add")
        rows = np.isfinite(y)
        family = sm.families.Binomial() if BINARY_OUTCOME else sm.families.Gaussian()
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", PerfectSeparationWarning)
            fit = sm.GLM(y[rows], X[rows], family=family).fit()
        check_fit(fit, X[rows], y[rows], BINARY_OUTCOME)
        mus = []
        for a in arms:
            Xs = X.copy()
            for k in range(len(EXPOSURES)):
                Xs[:, 1 + k] = a[0][k]
            mus.append(fit.predict(Xs).mean())
        return contrasts(mus[0], mus[1])
    out["conventional"] = attempt(conventional)

    out["gformula"] = attempt(lambda: contrasts(iterated(d, y, arms[0])[0], iterated(d, y, arms[1])[0]))

    def weights():
        cum_w = []
        for a in arms:
            pi = exposure_probs(d, a, n)
            w, res = np.ones(n), []
            for t in range(len(STEPS)):
                w = np.where(a[2][t], w / pi[t], 0.0)
                res.append(w)
            cum_w.append(res)
        return cum_w
    cum_w = attempt(weights)

    def ipw():
        if not (fol[0].any() and fol[1].any()):
            raise ValueError("nobody followed one of the strategies")
        w = [cum_w[0][-1].copy(), cum_w[1][-1].copy()]
        if TRUNCATE:
            for s in range(2):
                f = fol[s]
                lo, hi = np.quantile(w[s][f], TRUNCATE), np.quantile(w[s][f], 1 - TRUNCATE)
                w[s][f] = np.clip(w[s][f], lo, hi)
        (m1, p1), (m0, p0) = hajek(y, w[0], fol[0]), hajek(y, w[1], fol[1])
        return contrasts(m1, m0, p1, p0)

    def ltmle():
        (m1, D1), (m0, D0) = iterated(d, y, arms[0], cum_w[0]), iterated(d, y, arms[1], cum_w[1])
        return contrasts(m1, m0, D1, D0)
    # IPW and LTMLE both need the exposure models.
    out["ipw"] = attempt(ipw) if cum_w is not None else None
    out["ltmle"] = attempt(ltmle) if cum_w is not None else None
    return out, [float(f.mean()) for f in fol]


def truth(rng):
    noise = draw_noise(TRUTH_N, rng)
    means = []
    for s in range(2):
        do = {st["node"]: (lambda d, r=st["rules"][s]: rule_value(r, d, TRUTH_N)) for st in STEPS if not st["censoring"]}
        means.append(generate(noise, do)[OUTCOME].mean())
    return {k: v for k, (v, _) in contrasts(*means).items()}


def main():
    rng = np.random.default_rng(SEED)
    true = truth(np.random.default_rng(SEED + 1))
    results, follow = {}, []
    failed = {est: 0 for est in ("crude", "conventional", "gformula", "ipw", "ltmle")}
    for _ in range(REPS):
        d = generate(draw_noise(N, rng))
        est_out, fol = estimate(d)
        follow.append(fol)
        for est, vals in est_out.items():
            if vals is None:
                failed[est] += 1
                continue
            for scale, v in vals.items():
                results.setdefault((est, scale), []).append(v)
    for est, k in failed.items():
        if k:
            print(f"{est}: its models could not be fitted in {k} of {REPS} studies (for example, a history stratum with nobody following the strategy); its row uses the other studies")
    print("True effects:", {k: round(float(v), 4) for k, v in true.items()})
    print("Share following each strategy:", np.round(np.mean(follow, axis=0), 3))
    print(f"{'estimator':<13} {'scale':<6} {'mean':>9} {'bias':>9} {'MCSE':>8} {'emp SE':>8} {'RMSE':>8} {'coverage':>9} {'failed':>7}")
    for (est, scale), v in results.items():
        th = np.array([x[0] for x in v])
        se = np.array([np.nan if x[1] is None else x[1] for x in v])
        target = true[scale]
        cov = np.mean(np.abs(th - target) <= Z95 * se) if np.all(np.isfinite(se)) else np.nan
        sd = th.std(ddof=1) if len(th) > 1 else np.nan
        print(f"{est:<13} {scale:<6} {th.mean():9.4f} {th.mean() - target:9.4f} {sd / np.sqrt(len(th)):8.4f} "
              f"{sd:8.4f} {np.sqrt(np.mean((th - target) ** 2)):8.4f} {cov:9.3f} {failed[est]:7d}")

if __name__ == "__main__":
    main()
`;
}

export function toRTV(dag: Dag, setup: TVSetup, cfg: SimConfig): string {
  const L = (id: string) => dag.nodes.find((n) => n.id === id)!.label;
  const q = (id: string) => JSON.stringify(L(id));
  const vec = (xs: string[]) => (xs.length ? `c(${xs.map((x) => JSON.stringify(x)).join(', ')})` : 'character(0)');
  const order = topoOrder(regimeDag(dag, setup));
  const eq: string[] = [];
  for (const id of order) {
    const node = dag.nodes.find((n) => n.id === id)!;
    const terms = dag.edges.filter((e) => e.to === id).map((e) => ` + ${num(e.weight)} * d[[${q(e.from)}]]`).join('')
      + interactionsOf(dag, node).map((t) => ` + ${num(t.weight)} * d[[${q(t.a)}]] * d[[${q(t.b)}]]`).join('');
    eq.push(`  if (!is.null(do[[${q(id)}]])) {`);
    eq.push(`    v <- do[[${q(id)}]]`);
    eq.push(`    d[[${q(id)}]] <- if (is.function(v)) as.numeric(v(d)) else rep(as.numeric(v), n)`);
    eq.push('  } else {');
    if (node.kind === 'binary') {
      const sc = scaleOf(node);
      const risk = sc === 'OR' ? `plogis(qlogis(${num(node.base)})${terms})`
        : sc === 'RR' ? `pmin(pmax(${num(node.base)} * exp(0${terms}), 0), 1)` : `pmin(pmax(${num(node.base)}${terms}, 0), 1)`;
      eq.push(`    d[[${q(id)}]] <- as.numeric(noise[[${q(id)}]] < ${risk})`);
      for (const pe of priorEvents(dag, node)) eq.push(`    d[[${q(id)}]] <- pmax(d[[${q(id)}]], d[[${q(pe)}]])  # once ${L(pe)} has occurred, ${L(id)} has occurred`);
    } else {
      eq.push(`    d[[${q(id)}]] <- ${num(node.base)}${terms} + ${num(node.noiseSd)} * noise[[${q(id)}]]`);
    }
    eq.push('  }');
  }
  const noiseOf = (id: string) => {
    const n = dag.nodes.find((x) => x.id === id)!;
    if (n.kind === 'binary') return 'runif(n)';
    const dist = distOf(n);
    return dist === 'uniform' ? 'runif(n, -sqrt(3), sqrt(3))' : dist === 'skewed' ? 'rexp(n) - 1' : dist === 'heavy' ? 'rt(n, 5) * sqrt(3 / 5)' : 'rnorm(n)';
  };
  const st = steps(dag, setup);
  return `${header(dag, setup, 'R')}
#
# Base R only. Run with: Rscript this_file.R

SEED <- ${cfg.seed}
N <- ${cfg.n}
REPS <- ${cfg.reps}
TRUTH_N <- ${cfg.truthN ?? 200000}
OUTCOME <- ${q(dag.outcome!)}
BINARY_OUTCOME <- ${setup.yBinary ? 'TRUE' : 'FALSE'}
EXPOSURES <- ${vec(setup.exposures.map(L))}
COVARIATES <- ${vec(setup.covariates.map(L))}
EVENTS <- ${vec(setup.events.map(L))}
CENSOR <- ${setup.censor ? q(setup.censor) : 'NULL'}
# One entry per intervention time. rules[s] is strategy s's rule: "1", "0", "if:X" (1 when X = 1) or "ifnot:X".
STEPS <- list(
${st.map((s) => `  list(node = ${JSON.stringify(s.node)}, censoring = ${s.censoring ? 'TRUE' : 'FALSE'}, history = ${vec(s.history)}, events_before = ${vec(s.eventsBefore)}, rules = ${vec(s.rules)})`).join(',\n')}
)
MODEL_FORM <- "${saturatedOk(dag, setup, cfg) ? 'saturated' : 'main'}"
TRUNCATE <- ${cfg.truncate ?? 'NULL'}

draw_noise <- function(n) {
  list(${order.map((id) => `${q(id)} = ${noiseOf(id)}`).join(', ')})
}

generate <- function(noise, do = list()) {
  n <- length(noise[[1]])
  d <- list()
${eq.join('\n')}
  d
}

rule_value <- function(rule, d, n) {
  if (rule %in% c("1", "0")) return(rep(as.numeric(rule), n))
  kind <- sub(":.*$", "", rule); v <- sub("^[^:]*:", "", rule)
  as.numeric(d[[v]] == (if (kind == "if") 1 else 0))
}

any_event <- function(d, ev, n) if (length(ev)) Reduce(\`|\`, lapply(ev, function(e) d[[e]] == 1)) else rep(FALSE, n)

observed_outcome <- function(d) {
  y <- d[[OUTCOME]]
  if (!is.null(CENSOR)) y[d[[CENSOR]] == 0 & !any_event(d, EVENTS, length(y))] <- NA
  y
}

arm <- function(d, s, n) {
  g <- list(); alive <- list(); cum <- list(); prev <- rep(TRUE, n)
  for (t in seq_along(STEPS)) {
    st <- STEPS[[t]]
    g[[t]] <- rule_value(st$rules[s], d, n)
    alive[[t]] <- !any_event(d, st$events_before, n)
    cum[[t]] <- prev & (!alive[[t]] | d[[st$node]] == g[[t]])
    prev <- cum[[t]]
  }
  list(g = g, alive = alive, cum = cum)
}

# Fits DAGgl counts as failed: collinear columns, and separation in 0/1 data
# (no convergence, or a coefficient of 25 or more).
check_fit <- function(fit, target, binary) {
  b <- fit$coefficients
  if (anyNA(b)) stop("two model terms are collinear among the people fitted")
  if (binary && all(target %in% c(0, 1)) && (!fit$converged || max(abs(b)) >= 25)) stop("the model separates the data (a coefficient is effectively infinite)")
  b
}

model <- function(H, target, keep, need, binary) {
  n <- length(target)
  rows <- keep & !is.na(target)
  if (MODEL_FORM == "saturated") {
    key <- if (length(H)) Reduce(\`+\`, Map(function(h, j) h * 2^(j - 1), H, seq_along(H))) else rep(0, n)
    out <- rep(NA_real_, n)
    for (k in unique(key[need])) {
      r <- rows & key == k
      if (!any(r)) stop("a history stratum has nobody following the strategy (positivity)")
      out[need & key == k] <- mean(target[r])
    }
    return(out)
  }
  X <- if (length(H)) cbind(1, do.call(cbind, H)) else matrix(1, n, 1)
  fam <- if (binary) quasibinomial() else gaussian()
  fit <- suppressWarnings(glm.fit(X[rows, , drop = FALSE], target[rows], family = fam))
  b <- check_fit(fit, target[rows], binary)
  eta <- drop(X %*% b)
  if (binary) plogis(eta) else eta
}

exposure_probs <- function(d, a, n) {
  lapply(seq_along(STEPS), function(t) {
    st <- STEPS[[t]]
    ps <- model(lapply(st$history, function(z) d[[z]]), d[[st$node]], a$alive[[t]], a$alive[[t]], TRUE)
    pi <- ifelse(a$alive[[t]], ifelse(a$g[[t]] == 1, ps, 1 - ps), 1)
    if (any(!(pi > 0))) stop("an estimated exposure probability is 0 (positivity)")
    pi
  })
}

iterated <- function(d, y, a, cum_w = NULL) {
  n <- length(y); cur <- y; D <- if (is.null(cum_w)) NULL else rep(0, n)
  for (t in rev(seq_along(STEPS))) {
    st <- STEPS[[t]]; al <- a$alive[[t]]
    keep <- al & d[[st$node]] == a$g[[t]]
    pred <- model(lapply(st$history, function(z) d[[z]]), cur, keep, al, BINARY_OUTCOME)
    if (!is.null(cum_w)) {
      W <- cum_w[[t]]; inT <- al & W > 0 & !is.na(cur)
      if (BINARY_OUTCOME) {
        off <- qlogis(pmin(pmax(ifelse(al, pred, 0.5), 1e-9), 1 - 1e-9)); eps <- 0
        for (it in 1:50) {
          p <- plogis(off[inT] + eps); h <- sum(W[inT] * p * (1 - p))
          if (h <= 0) break
          step <- sum(W[inT] * (cur[inT] - p)) / h; eps <- eps + step
          if (abs(step) < 1e-12) break
        }
        pred <- ifelse(al, pmin(pmax(plogis(off + eps), 1e-9), 1 - 1e-9), pred)
      } else {
        eps <- sum(W[inT] * (cur[inT] - pred[inT])) / sum(W[inT])
        pred <- ifelse(al, pred + eps, pred)
      }
      D[inT] <- D[inT] + W[inT] * (cur[inT] - pred[inT])
    }
    cur <- ifelse(al, pred, 1)
  }
  psi <- mean(cur)
  if (!is.null(D)) D <- D + cur - psi
  list(psi = psi, IF = D)
}

contrasts <- function(mu1, mu0, phi1 = NULL, phi0 = NULL) {
  se <- function(f) if (is.null(phi1)) NA_real_ else sd(f) / sqrt(length(f))
  if (!BINARY_OUTCOME) return(list(MD = c(mu1 - mu0, se(phi1 - phi0))))
  list(RD = c(mu1 - mu0, se(phi1 - phi0)),
       logRR = c(log(mu1 / mu0), se(phi1 / mu1 - phi0 / mu0)),
       logOR = c(qlogis(mu1) - qlogis(mu0), se(phi1 / (mu1 * (1 - mu1)) - phi0 / (mu0 * (1 - mu0)))))
}

hajek <- function(y, w, keep) {
  k <- keep & !is.na(y)
  mu <- sum(w[k] * y[k]) / sum(w[k])
  mw <- mean(ifelse(keep, w, 0))
  phi <- ifelse(k, w * (ifelse(is.na(y), 0, y) - mu), 0) / mw
  list(mu = mu, phi = phi)
}

# Run one estimator; NULL when its models cannot be fitted (as in DAGgl, only that estimator fails).
attempt <- function(f) tryCatch(f(), error = function(err) NULL)

estimate <- function(d) {
  n <- length(d[[OUTCOME]]); y <- observed_outcome(d)
  arms <- list(arm(d, 1, n), arm(d, 2, n))
  fol <- lapply(arms, function(a) a$cum[[length(STEPS)]])
  anyone <- function() if (!any(fol[[1]]) || !any(fol[[2]])) stop("nobody followed one of the strategies")
  out <- list()
  out$crude <- attempt(function() {
    anyone()
    h1 <- hajek(y, rep(1, n), fol[[1]]); h0 <- hajek(y, rep(1, n), fol[[2]])
    contrasts(h1$mu, h0$mu, h1$phi, h0$phi)
  })

  out$conventional <- attempt(function() {
    X <- cbind(1, do.call(cbind, lapply(c(EXPOSURES, COVARIATES), function(v) d[[v]])))
    rows <- !is.na(y)
    fit <- suppressWarnings(glm.fit(X[rows, , drop = FALSE], y[rows], family = if (BINARY_OUTCOME) binomial() else gaussian()))
    b <- check_fit(fit, y[rows], BINARY_OUTCOME)
    mus <- sapply(arms, function(a) {
      Xs <- X
      for (k in seq_along(EXPOSURES)) Xs[, 1 + k] <- a$g[[k]]
      eta <- drop(Xs %*% b); mean(if (BINARY_OUTCOME) plogis(eta) else eta)
    })
    contrasts(mus[1], mus[2])
  })

  out$gformula <- attempt(function() contrasts(iterated(d, y, arms[[1]])$psi, iterated(d, y, arms[[2]])$psi))

  # IPW and LTMLE both need the exposure models.
  cum_w <- attempt(function() lapply(arms, function(a) {
    pi <- exposure_probs(d, a, n); w <- rep(1, n); res <- list()
    for (t in seq_along(STEPS)) { w <- ifelse(a$cum[[t]], w / pi[[t]], 0); res[[t]] <- w }
    res
  }))
  out$ipw <- if (is.null(cum_w)) NULL else attempt(function() {
    anyone()
    w <- lapply(cum_w, function(c) c[[length(STEPS)]])
    if (!is.null(TRUNCATE)) for (s in 1:2) {
      f <- fol[[s]]; qs <- quantile(w[[s]][f], c(TRUNCATE, 1 - TRUNCATE), type = 7)
      w[[s]][f] <- pmin(pmax(w[[s]][f], qs[1]), qs[2])
    }
    h1 <- hajek(y, w[[1]], fol[[1]]); h0 <- hajek(y, w[[2]], fol[[2]])
    contrasts(h1$mu, h0$mu, h1$phi, h0$phi)
  })
  out$ltmle <- if (is.null(cum_w)) NULL else attempt(function() {
    l1 <- iterated(d, y, arms[[1]], cum_w[[1]]); l0 <- iterated(d, y, arms[[2]], cum_w[[2]])
    contrasts(l1$psi, l0$psi, l1$IF, l0$IF)
  })
  list(out = out, follow = sapply(fol, mean))
}

truth <- function() {
  noise <- draw_noise(TRUTH_N)
  means <- sapply(1:2, function(s) {
    do <- list()
    for (st in STEPS) if (!st$censoring) do[[st$node]] <- local({ r <- st$rules[s]; function(d) rule_value(r, d, TRUTH_N) })
    mean(generate(noise, do)[[OUTCOME]])
  })
  sapply(contrasts(means[1], means[2]), function(v) v[1])
}

set.seed(SEED + 1)
true <- truth()
set.seed(SEED)
ESTIMATORS <- c("crude", "conventional", "gformula", "ipw", "ltmle")
res <- list(); follow <- NULL; failed <- setNames(integer(5), ESTIMATORS)
for (r in seq_len(REPS)) {
  d <- generate(draw_noise(N))
  e <- estimate(d)
  follow <- rbind(follow, e$follow)
  for (est in ESTIMATORS) {
    if (is.null(e$out[[est]])) { failed[est] <- failed[est] + 1; next }
    for (sc in names(e$out[[est]])) { k <- paste(est, sc); res[[k]] <- rbind(res[[k]], e$out[[est]][[sc]]) }
  }
}
for (est in ESTIMATORS) if (failed[est] > 0) cat(est, ": its models could not be fitted in ", failed[est], " of ", REPS, " studies (for example, a history stratum with nobody following the strategy); its row uses the other studies\\n", sep = "")
cat("True effects:", paste(names(true), round(true, 4), collapse = "  "), "\\n")
cat("Share following each strategy:", round(colMeans(follow), 3), "\\n")
cat(sprintf("%-20s %9s %9s %8s %8s %9s %7s\\n", "estimator scale", "mean", "bias", "MCSE", "emp SE", "coverage", "failed"))
for (k in names(res)) {
  th <- res[[k]][, 1]; se <- res[[k]][, 2]; target <- true[[sub("^\\\\S+ ", "", k)]]
  est <- sub(" .*$", "", k)
  cov <- if (all(!is.na(se))) mean(abs(th - target) <= 1.959964 * se) else NA
  cat(sprintf("%-20s %9.4f %9.4f %8.4f %8.4f %9.3f %7d\\n", k, mean(th), mean(th) - target, sd(th) / sqrt(length(th)), sd(th), cov, failed[[est]]))
}
`;
}

