/**
 * Single-time estimators on identical data: DAGgl versus R (glm, lm, t.test and survey::svyglm).
 * For each random diagram one sample is drawn, DAGgl's estimates and SEs are computed, and an R
 * script refits every model from the raw data, including the model of being a complete case.
 *
 *   npx vite-node scripts/audit/rcompare.ts <outdir> <seed> <designs>
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { drawNoise, generate, observationWeights } from '../../src/daggl/engine/simulate';
import { estimate, SATURATED_MAX } from '../../src/daggl/engine/estimators';
import { effectiveSpec, observationCovariates } from '../../src/daggl/engine/missing';
import { Rng } from '../../src/daggl/engine/stats';
import type { EstimatorId, Scale } from '../../src/daggl/engine/types';
import { randomAdjust, randomDag, rng } from './gen';

const out = process.argv[2], r = rng(+(process.argv[3] ?? 1)), K = +(process.argv[4] ?? 20);
mkdirSync(out, { recursive: true });
const N = 3000;
let done = 0, bad = 0, compared = 0;
for (let it = 0; done < K && it < 2000; it++) {
  const d = randomDag(r, { scales: true, inter: true, contY: true, contL: true, measures: true, missing: r() < 0.5 });
  if (!d) continue;
  const spec = effectiveSpec(d, { adjust: randomAdjust(r, d), selectOn: [] });
  const form = r() < 0.5 ? 'main' as const : 'saturated' as const;
  const data = generate(d, drawNoise(d, N, new Rng(1000 + it)), N);
  const yb = d.nodes.find((n) => n.id === 'Y')!.kind === 'binary';
  const cov = observationCovariates(d, spec);
  const obsW = observationWeights(d, spec, data, form);
  if (obsW === null) continue;
  const keep: number[] = [];
  for (let i = 0; i < N; i++) if (spec.selectOn.every((s) => data.get(s)![i] === 1)) keep.push(i);
  const sub = new Map([...data].map(([k, v]) => [k, Float64Array.from(keep, (i) => v[i])]));
  const w = obsW ? Float64Array.from(keep, (i) => obsW[i]) : undefined;
  const ests: EstimatorId[] = ['crude', 'regression', 'gcomp', 'iptw', 'aipw', ...(cov ? ['ipcw' as EstimatorId] : [])];
  const res = estimate(sub, 'A', 'Y', spec.adjust, yb, { estimators: ests, truncate: null, bootstrap: 0, modelForm: form }, undefined, w).out;

  // Full data for R, with the complete-case indicator.
  const Z = spec.adjust, W = cov?.W ?? [];
  const cols = [...new Set(['A', 'Y', ...Z, ...W])];
  const cc = Array.from({ length: N }, (_, i) => (spec.selectOn.every((s) => data.get(s)![i] === 1) ? 1 : 0));
  const csv = [[...cols, 'cc'].join(','), ...Array.from({ length: N }, (_, i) => [...cols.map((c) => data.get(c)![i]), cc[i]].join(','))].join('\n');
  writeFileSync(`${out}/d${it}.csv`, csv);
  const bin = (vs: string[]) => vs.every((v) => d.nodes.find((n) => n.id === v)!.kind === 'binary');
  const satZ = form === 'saturated' && Z.length > 0 && bin(Z) && Z.length <= SATURATED_MAX; // with no Z both forms are intercept-only
  const satW = form === 'saturated' && W.length > 0 && bin(W) && W.length <= SATURATED_MAX;
  const rv = (xs: string[]) => `c(${xs.map((x) => JSON.stringify(x)).join(', ')})`;
  writeFileSync(`${out}/d${it}.R`, `suppressMessages(library(survey)); library(jsonlite)
full <- read.csv(${JSON.stringify(`${out}/d${it}.csv`)})
Z <- ${rv(Z)}; W <- ${rv(W)}; YB <- ${yb ? 'TRUE' : 'FALSE'}; SATZ <- ${satZ ? 'TRUE' : 'FALSE'}; SATW <- ${satW ? 'TRUE' : 'FALSE'}; IPCW <- ${cov ? 'TRUE' : 'FALSE'}
strata <- function(df, v) if (length(v)) factor(interaction(df[v], drop = TRUE)) else factor(rep(1, nrow(df)))
ctl <- glm.control(epsilon = 1e-14, maxit = 100)  # R's default stops early enough to move SEs in the 5th digit
rhs <- function(v) if (length(v)) paste(v, collapse = " + ") else "1"
out <- list()
# Observation weights from the full sample.
full$wobs <- 1
if (IPCW && length(W)) {
  f <- if (SATW) glm(cc ~ strata(full, W), binomial, data = full, control = ctl) else glm(as.formula(paste("cc ~", rhs(W))), binomial, data = full, control = ctl)
  full$wobs <- 1 / fitted(f)
} else if (IPCW) full$wobs <- 1 / mean(full$cc)
d <- full[full$cc == 1, ]
n <- nrow(d)
fam <- if (YB) binomial() else gaussian()
# Crude
m1 <- mean(d$Y[d$A == 1]); m0 <- mean(d$Y[d$A == 0])
if (YB) {
  out$crude <- list(RD = m1 - m0, RD_se = sqrt(m1 * (1 - m1) / sum(d$A == 1) + m0 * (1 - m0) / sum(d$A == 0)),
                    RR = log(m1 / m0), OR = log(m1 / (1 - m1)) - log(m0 / (1 - m0)))
} else out$crude <- list(MD = m1 - m0, MD_se = t.test(d$Y[d$A == 1], d$Y[d$A == 0])$stderr)
# Regression: the A coefficient of Y ~ A + Z
reg <- glm(as.formula(paste("Y ~ A", if (length(Z)) paste("+", rhs(Z)) else "")), fam, data = d, control = ctl)
k <- if (YB) "OR" else "MD"
out$regression <- setNames(list(coef(reg)[["A"]], sqrt(vcov(reg)["A", "A"])), c(k, paste0(k, "_se")))
# Outcome model for g-computation and AIPW
om <- if (SATZ) glm(Y ~ A * strata(d, Z), fam, data = d, control = ctl) else reg
d1 <- d; d1$A <- 1; d0 <- d; d0$A <- 0
if (SATZ) { s <- strata(d, Z); mu <- function(a) sapply(seq_len(n), function(i) mean(d$Y[d$A == a & s == s[i]])); p1 <- mu(1); p0 <- mu(0) } else {
  p1 <- predict(om, d1, type = "response"); p0 <- predict(om, d0, type = "response") }
contr <- function(a, b) if (YB) list(RD = a - b, RR = log(a / b), OR = log(a / (1 - a)) - log(b / (1 - b))) else list(MD = a - b)
out$gcomp <- contr(mean(p1), mean(p0))
# Propensity score
ps <- if (SATZ) fitted(glm(A ~ strata(d, Z), binomial, data = d, control = ctl)) else fitted(glm(as.formula(paste("A ~", rhs(Z))), binomial, data = d, control = ctl))
ps <- pmin(pmax(ps, 1e-8), 1 - 1e-8)
svy <- function(wt) {
  des <- svydesign(ids = ~1, weights = ~wt, data = cbind(d, wt = wt))
  f <- function(fam) { g <- svyglm(Y ~ A, des, family = fam, control = ctl); c(coef(g)[["A"]], sqrt(vcov(g)["A", "A"])) }
  if (YB) { a <- f(gaussian()); b <- f(quasipoisson()); c <- f(quasibinomial())
    list(RD = a[1], RD_se = a[2], RR = b[1], RR_se = b[2], OR = c[1], OR_se = c[2]) } else { a <- f(gaussian()); list(MD = a[1], MD_se = a[2]) }
}
tw <- ifelse(d$A == 1, 1 / ps, 1 / (1 - ps))
out$iptw <- svy(tw)
# AIPW with its influence function
phi1 <- d$A * (d$Y - p1) / ps + p1; phi0 <- (1 - d$A) * (d$Y - p0) / (1 - ps) + p0
a1 <- mean(phi1); a0 <- mean(phi0)
se <- function(f) sqrt(sum((f - mean(f))^2) / (n - 1) / n)
out$aipw <- if (YB) list(RD = a1 - a0, RD_se = se(phi1 - phi0), RR = log(a1 / a0), RR_se = se((phi1 - a1) / a1 - (phi0 - a0) / a0),
  OR = log(a1 / (1 - a1)) - log(a0 / (1 - a0)), OR_se = se((phi1 - a1) / (a1 * (1 - a1)) - (phi0 - a0) / (a0 * (1 - a0)))) else list(MD = a1 - a0, MD_se = se(phi1 - phi0))
# IPTW + IPCW: propensity fitted in complete cases weighted by the observation weights
if (IPCW) {
  psw <- if (SATZ) fitted(glm(A ~ strata(d, Z), quasibinomial, data = d, weights = d$wobs, control = ctl)) else fitted(glm(as.formula(paste("A ~", rhs(Z))), quasibinomial, data = d, weights = d$wobs, control = ctl))
  psw <- pmin(pmax(psw, 1e-8), 1 - 1e-8)
  out$ipcw <- svy(d$wobs * ifelse(d$A == 1, 1 / psw, 1 / (1 - psw)))
}
cat(toJSON(out, digits = NA, auto_unbox = TRUE))
`);
  let txt: string;
  try { txt = execFileSync('Rscript', [`${out}/d${it}.R`], { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { bad++; console.log(`d${it}: R failed`, String((e as { stderr?: string }).stderr ?? e).slice(-400)); done++; continue; }
  done++;
  const R = JSON.parse(txt.slice(txt.indexOf('{'))) as Record<string, Record<string, number>>;
  const probs: string[] = [];
  const scales: Scale[] = yb ? ['RD', 'RR', 'OR'] : ['MD'];
  for (const e of ests) {
    const o = res[e];
    if (!o.ok) { if (R[e] && Object.values(R[e]).every(Number.isFinite)) probs.push(`${e}: DAGgl failed, R did not`); continue; }
    for (const k of scales) for (const what of ['theta', 'se'] as const) {
      const ours = what === 'theta' ? o.theta[k] : o.se[k];
      const theirs = R[e]?.[what === 'theta' ? k : `${k}_se`];
      if (ours === undefined || theirs === undefined) continue;
      compared++;
      // Both fit to tight tolerances, so they should agree to about 7 digits.
      if (!(Math.abs(ours - theirs) <= 1e-7 * Math.max(1, Math.abs(theirs)))) probs.push(`${e} ${k} ${what}: DAGgl ${ours} R ${theirs}`);
    }
  }
  if (probs.length) { bad++; console.log(`d${it} [${d.nodes.map((n) => n.id + (n.kind === 'continuous' ? '(c)' : '') + (n.missingOf ? '(R)' : '')).join(' ')}] Z={${Z}} W={${W}} ${form}: ${probs.join('; ')}`); }
}
console.log(`${done} designs, ${compared} numbers compared, ${bad} designs with differences`);
