/**
 * Sustained-strategy estimators on identical data: DAGgl versus the R ltmle package
 * (Lendle et al. 2017). Each DAGgl step becomes an ltmle node with an explicit formula:
 *   - the exposure (or censoring) model uses the step's history;
 *   - the outcome regression for step k sits at a placeholder L node right after A_k, regressing on
 *     A_k * (history), which equals DAGgl's fit among people with A_k at the strategy's value.
 * Designs with earlier events are left out (ltmle treats them as a survival outcome).
 *
 *   npx vite-node scripts/audit/tvltmle.ts <outdir> <seed> <designs> [contY]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { simData, tvEstimate, tvSetup, type TVSetup } from '../../src/daggl/engine/timevarying';
import { SATURATED_MAX } from '../../src/daggl/engine/estimators';
import { Rng } from '../../src/daggl/engine/stats';
import { randomCase, rng } from './tvgen';

const out = process.argv[2], r = rng(+(process.argv[3] ?? 1)), K = +(process.argv[4] ?? 10), contY = process.argv[5] === 'contY';
mkdirSync(out, { recursive: true });
const N = 3000;
let done = 0, bad = 0, compared = 0, exactDesigns = 0;
for (let it = 0; done < K && it < 3000; it++) {
  const { dag, spec } = randomCase(r, { contY });
  const s0 = tvSetup(dag, spec);
  if ('reason' in s0 || s0.events.length) continue;
  const s = s0 as TVSetup;
  const form = r() < 0.5 ? 'main' as const : 'saturated' as const;
  const d = simData(dag, s, N, new Rng(500 + it));
  const est = tvEstimate(s, d, form, null, ['gformula', 'ipw', 'ltmle']).out;
  if (!est.gformula.ok || !est.ipw.ok || !est.ltmle.ok) continue;

  // Column order and formulas for ltmle.
  const kind = (v: string) => dag.nodes.find((n) => n.id === v)!.kind;
  const placed = new Set<string>(), cols: string[] = [], Lnodes: string[] = [], Anodes: string[] = [], Cnodes: string[] = [];
  const Qform: [string, string][] = [];
  const terms = (H: string[], sat: boolean) => (H.length ? H.join(sat ? ' * ' : ' + ') : '1');
  const satOK = (H: string[]) => form === 'saturated' && H.length <= SATURATED_MAX && H.every((v) => kind(v) === 'binary');
  // Earlier exposures enter later models through copies stored as L nodes: ltmle sets every A node in
  // a formula to the strategy value when it predicts, while DAGgl keeps the observed earlier values.
  const cp = (H: string[]) => H.map((v) => (s.exposures.includes(v) ? `c_${v}` : v));
  const qFor = (k: number) => {
    const st = s.steps[k], H = cp(st.history), sat = satOK(st.history);
    if (st.censoring) return `Q.kplus1 ~ ${terms(H, sat)}`; // fitted among the uncensored
    return `Q.kplus1 ~ ${st.node} * (${terms(H, sat)})`;
  };
  const gform: string[] = [];
  for (const v of s.steps[0].history) { cols.push(v); placed.add(v); }
  s.steps.forEach((st, k) => {
    // Block before this step's node (for k > 0): placeholder, then covariates new to its history.
    if (k > 0) {
      const prev = s.steps[k - 1].node, ph = `c_${prev}`; // the block opens with the copy of the previous exposure
      cols.push(ph); Lnodes.push(ph); Qform.push([ph, qFor(k - 1)]);
      for (const v of st.history) if (!placed.has(v) && !s.exposures.includes(v)) { cols.push(v); placed.add(v); Lnodes.push(v); Qform.push([v, 'Q.kplus1 ~ 1']); }
    }
    const node = st.censoring ? 'C' : st.node;
    cols.push(node); (st.censoring ? Cnodes : Anodes).push(node); placed.add(node);
    gform.push(`${node} ~ ${terms(cp(st.history), satOK(st.history))}`);
  });
  cols.push('Y'); Qform.push(['Y', qFor(s.steps.length - 1)]);

  // Data, with the strategy values for each exposure as abar matrices.
  const val = (v: string, i: number) => (v.startsWith('c_') ? d.cols.get(v.slice(2))![i] : v === 'C' ? d.cols.get(s.censor!)![i] : v === 'Y' ? d.y[i] : d.cols.get(v)![i]);
  const ruleVal = (rule: string, i: number) => (rule === '1' ? 1 : rule === '0' ? 0 : rule.startsWith('if:') ? d.cols.get(rule.slice(3))![i] : 1 - d.cols.get(rule.slice(6))![i]);
  const ex = s.steps.filter((st) => !st.censoring);
  const lines = [[...cols, ...ex.map((st) => `g0_${st.node}`), ...ex.map((st) => `g1_${st.node}`)].join(',')];
  for (let i = 0; i < N; i++) {
    lines.push([...cols.map((c) => { const x = val(c, i); return Number.isFinite(x) ? x : 'NA'; }), ...ex.map((st) => ruleVal(st.rules[0], i)), ...ex.map((st) => ruleVal(st.rules[1], i))].join(','));
  }
  writeFileSync(`${out}/t${it}.csv`, lines.join('\n'));
  const rv = (xs: string[]) => `c(${xs.map((x) => JSON.stringify(x)).join(', ')})`;
  writeFileSync(`${out}/t${it}.R`, `suppressMessages(library(ltmle)); library(jsonlite)
raw <- read.csv(${JSON.stringify(`${out}/t${it}.csv`)})
cols <- ${rv(cols)}; A <- ${rv(Anodes)}; L <- ${rv(Lnodes)}; Cn <- ${rv(Cnodes)}
data <- raw[cols]
if (length(Cn)) data$C <- BinaryToCensoring(is.uncensored = data$C == 1)
abar <- list(as.matrix(raw[paste0("g0_", A)]), as.matrix(raw[paste0("g1_", A)]))
Qform <- setNames(${rv(Qform.map((q) => q[1]))}, ${rv(Qform.map((q) => q[0]))})
gform <- ${rv(gform)}
run <- function(gcomp) suppressWarnings(suppressMessages(ltmle(data, Anodes = A, Cnodes = if (length(Cn)) Cn else NULL, Lnodes = if (length(L)) L else NULL, Ynodes = "Y",
  Qform = Qform, gform = gform, abar = abar, gbounds = c(1e-10, 1), stratify = FALSE, SL.library = "glm",
  estimate.time = FALSE, variance.method = "ic", gcomp = gcomp${contY ? ', Yrange = range(data$Y, na.rm = TRUE)' : ''})))
f <- run(FALSE); g <- run(TRUE)
pick <- function(fit, est) { m <- summary(fit, estimator = est)$effect.measures
  res <- list(RD = m$ATE$estimate, RD_se = m$ATE$std.dev)
  if (!is.null(m$RR)) { res$RR <- log(m$RR$estimate); res$RR_se <- m$RR$std.dev; res$OR <- log(m$OR$estimate); res$OR_se <- m$OR$std.dev }
  res }
# IPW standard errors rebuilt from ltmle's own fitted probabilities: ltmle normalizes the influence
# function by the expected mean weight (1), DAGgl by the sample mean weight (the Hajek form).
n <- nrow(data); Y <- data$Y; Y[is.na(Y)] <- 0
unc <- if (length(Cn)) raw$C == 1 else rep(TRUE, n)
hj <- lapply(1:2, function(s) {
  fol <- unc & apply(as.matrix(raw[A]) == abar[[s]], 1, all)
  cg <- f$cum.g[, dim(f$cum.g)[2], s]
  w <- ifelse(fol, 1 / cg, 0); mu <- sum(w * Y) / sum(w)
  list(mu = mu, ic_hajek = w * (Y - mu) / mean(w), ic_ltmle = w * (Y - mu)) })
sdv <- function(x) sqrt(var(x) / n)
ipw_check <- list(RD_se = sdv(hj[[1]]$ic_hajek - hj[[2]]$ic_hajek), RD_se_ltmle_form = sdv(hj[[1]]$ic_ltmle - hj[[2]]$ic_ltmle))
cat(toJSON(list(ltmle = pick(f, "tmle"), ipw = pick(f, "iptw"), gformula = pick(g, "gcomp"), ipw_hajek = ipw_check), digits = NA, auto_unbox = TRUE))
`);
  let txt: string;
  try { txt = execFileSync('Rscript', [`${out}/t${it}.R`], { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { bad++; console.log(`t${it}: R failed`, String((e as { stderr?: string }).stderr ?? e).slice(-500)); done++; continue; }
  done++;
  const R = JSON.parse(txt.slice(txt.indexOf('{'))) as Record<string, Record<string, number>>;
  const probs: string[] = [];
  const k0 = s.yBinary ? 'RD' : 'MD';
  // ltmle also fits a continuous outcome by logistic regression after rescaling it to [0, 1], where
  // DAGgl uses linear regression; the two agree only when the models are saturated.
  const dynamicMain = form === 'main' && (!s.yBinary || s.steps.some((st) => st.rules.some((x) => x.startsWith('if'))));
  if (!dynamicMain && s.yBinary) exactDesigns++;
  for (const e of ['gformula', 'ipw', 'ltmle'] as const) {
    // ltmle fluctuates a continuous outcome on the logistic scale after rescaling it, DAGgl on the
    // linear scale; both are valid TMLEs but they differ, so only binary-outcome LTMLE is compared.
    if (e === 'ltmle' && !s.yBinary) continue;
    // With a dynamic rule and main-effects models the two programs use different working models for
    // the outcome regressions (DAGgl: people whose exposure matched their rule; ltmle: each exposure
    // group, predicted at the rule), so only IPW is compared exactly.
    if (dynamicMain && e !== 'ipw') continue;
    for (const k of (s.yBinary ? ['RD', 'RR', 'OR'] : ['MD']) as ('RD' | 'RR' | 'OR' | 'MD')[]) for (const what of ['theta', 'se'] as const) {
      if (e === 'gformula' && what === 'se') continue; // ltmle gives no g-formula SE
      if (e === 'ipw' && what === 'se') continue; // compared below with the Hajek form
      const ours = what === 'theta' ? est[e].theta[k] : est[e].se[k];
      const theirs = R[e]?.[(k === 'MD' ? 'RD' : k) + (what === 'se' ? '_se' : '')];
      if (ours === undefined || theirs === undefined) continue;
      compared++;
      // ltmle's glm calls use R's default stopping rule, good to about 5 digits.
      if (!(Math.abs(ours - theirs) <= 2e-5 * Math.max(1, Math.abs(theirs)))) probs.push(`${e} ${k} ${what}: DAGgl ${ours} ltmle ${theirs}`);
    }
  }
  {
    const h = R.ipw_hajek, k = s.yBinary ? 'RD' : 'MD';
    compared += 2;
    if (!(Math.abs(est.ipw.se[k]! - h.RD_se) <= 2e-5 * h.RD_se + 1e-12)) probs.push(`ipw SE: DAGgl ${est.ipw.se[k]} vs Hajek form rebuilt from ltmle's g ${h.RD_se}`);
    if (!(Math.abs(R.ipw.RD_se - h.RD_se_ltmle_form) <= 2e-5 * h.RD_se_ltmle_form + 1e-12)) probs.push(`ltmle's own IPW SE ${R.ipw.RD_se} is not the unnormalized form ${h.RD_se_ltmle_form}`);
  }
  if (probs.length) { bad++; console.log(`t${it} ${form} ${JSON.stringify(spec)} censor ${s.censor} k0 ${k0}: ${probs.join('; ')}`); }
}
console.log(`${done} designs (${exactDesigns} with every estimator compared), ${compared} numbers compared, ${bad} designs with differences`);
