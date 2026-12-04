/**
 * Point-treatment estimators for a binary exposure A and a binary or continuous outcome Y.
 * θ is stored on the analysis scale: RD, log RR, log OR, or mean difference.
 */
import { expit, logistic, ols, linpred, mean, sd, quantile, Rng, type Design } from './stats';
import type { EstimatorId, ModelForm, Scale, SimConfig } from './types';

export interface EstOut {
  theta: Partial<Record<Scale, number>>;
  se: Partial<Record<Scale, number>>;
  ok: boolean;
}
export interface WeightDiag { maxW: number; essFrac: number }

const FAIL: EstOut = { theta: {}, se: {}, ok: false };

/** Contrasts of two marginal means plus influence-function SEs. */
export function contrasts(mu1: number, mu0: number, phi1: Float64Array | null, phi0: Float64Array | null, yBinary: boolean): EstOut {
  const theta: Partial<Record<Scale, number>> = {};
  const se: Partial<Record<Scale, number>> = {};
  const n = phi1?.length ?? 0;
  const ifSe = (f: (i: number) => number) => {
    if (!phi1 || !phi0) return undefined;
    let s = 0, m = 0;
    for (let i = 0; i < n; i++) m += f(i);
    m /= n;
    for (let i = 0; i < n; i++) s += (f(i) - m) ** 2;
    return Math.sqrt(s / (n - 1) / n);
  };
  if (!yBinary) {
    theta.MD = mu1 - mu0;
    se.MD = ifSe((i) => phi1![i] - phi0![i]);
    return { theta, se, ok: Number.isFinite(theta.MD) };
  }
  theta.RD = mu1 - mu0;
  se.RD = ifSe((i) => phi1![i] - phi0![i]);
  if (mu1 > 0 && mu0 > 0) {
    theta.RR = Math.log(mu1 / mu0);
    se.RR = ifSe((i) => phi1![i] / mu1 - phi0![i] / mu0);
  }
  if (mu1 > 0 && mu1 < 1 && mu0 > 0 && mu0 < 1) {
    theta.OR = Math.log(mu1 / (1 - mu1)) - Math.log(mu0 / (1 - mu0));
    se.OR = ifSe((i) => phi1![i] / (mu1 * (1 - mu1)) - phi0![i] / (mu0 * (1 - mu0)));
  }
  return { theta, se, ok: Number.isFinite(theta.RD) };
}

/** Stratum index of person i from binary adjustment variables. */
function stratum(Zcols: Float64Array[], i: number): number {
  let k = 0;
  for (let j = 0; j < Zcols.length; j++) if (Zcols[j][i] === 1) k |= 1 << j;
  return k;
}

/** Saturated models need every adjustment variable to be binary (0/1) and few enough strata. */
export const SATURATED_MAX = 8;
export function saturatedPossible(Zcols: Float64Array[]): boolean {
  if (Zcols.length > SATURATED_MAX) return false;
  return Zcols.every((c) => c.every((v) => v === 0 || v === 1));
}

/**
 * Predicted outcome mean for everyone under A = 1 and A = 0. Main effects: Y ~ A + Z
 * (logistic or linear). Saturated: the mean of Y in each (A, Z) stratum, which is correct
 * for any true model; it fails when a stratum present in the data has no one with A = 1 or
 * no one with A = 0.
 */
function outcomeMeans(form: ModelForm, A: Float64Array, Y: Float64Array, Zcols: Float64Array[], yBinary: boolean, start?: number[]): { m1: Float64Array; m0: Float64Array; coef?: number[] } | null {
  const n = A.length;
  const m1 = new Float64Array(n), m0 = new Float64Array(n);
  if (form === 'saturated') {
    const K = 1 << Zcols.length;
    const s = [new Float64Array(K), new Float64Array(K)], c = [new Float64Array(K), new Float64Array(K)];
    const key = new Int32Array(n);
    for (let i = 0; i < n; i++) { key[i] = stratum(Zcols, i); const a = A[i]; s[a][key[i]] += Y[i]; c[a][key[i]]++; }
    for (let i = 0; i < n; i++) {
      const k = key[i];
      if (c[1][k] === 0 || c[0][k] === 0) return null;
      m1[i] = s[1][k] / c[1][k]; m0[i] = s[0][k] / c[0][k];
    }
    return { m1, m0 };
  }
  const ones = new Float64Array(n).fill(1);
  const X: Design = [ones, A, ...Zcols];
  const fit = yBinary ? logistic(X, Y, 30, start ? 1e-7 : 1e-8, start) : ols(X, Y);
  if (!fit.ok) return null;
  const a1: Design = [ones, ones, ...Zcols];
  const a0: Design = [ones, new Float64Array(n), ...Zcols];
  for (let i = 0; i < n; i++) {
    const l1 = linpred(a1, fit.coef, i), l0 = linpred(a0, fit.coef, i);
    m1[i] = yBinary ? expit(l1) : l1;
    m0[i] = yBinary ? expit(l0) : l0;
  }
  return { m1, m0, coef: fit.coef };
}

/** Propensity score P(A = 1 | Z): main-effects logistic, or the share exposed in each Z stratum. */
/** Propensity scores; `cw` are optional case weights (observation weights for IPCW). */
function propensity(form: ModelForm, A: Float64Array, Zcols: Float64Array[], cw?: Float64Array): Float64Array | null {
  const n = A.length;
  const ps = new Float64Array(n);
  const wt = (i: number) => (cw ? cw[i] : 1);
  if (Zcols.length === 0) {
    let n1 = 0, d = 0;
    for (let i = 0; i < n; i++) { n1 += wt(i) * A[i]; d += wt(i); }
    return ps.fill(n1 / d);
  }
  if (form === 'saturated') {
    const K = 1 << Zcols.length;
    const s = new Float64Array(K), c = new Float64Array(K);
    const key = new Int32Array(n);
    for (let i = 0; i < n; i++) { key[i] = stratum(Zcols, i); s[key[i]] += wt(i) * A[i]; c[key[i]] += wt(i); }
    for (let i = 0; i < n; i++) {
      const p = s[key[i]] / c[key[i]];
      if (p <= 0 || p >= 1) return null;
      ps[i] = p;
    }
    return ps;
  }
  const ones = new Float64Array(n).fill(1);
  const fit = logistic([ones, ...Zcols], A, 30, 1e-8, undefined, cw);
  if (!fit.ok) return null;
  for (let i = 0; i < n; i++) ps[i] = Math.min(Math.max(expit(linpred([ones, ...Zcols], fit.coef, i)), 1e-8), 1 - 1e-8);
  return ps;
}

export function estimate(
  data: Map<string, Float64Array>,
  aId: string,
  yId: string,
  Z: string[],
  yBinary: boolean,
  cfg: Pick<SimConfig, 'estimators' | 'truncate' | 'bootstrap' | 'modelForm'>,
  bootRng?: Rng,
  /** Inverse probability of being a complete case, for each analyzed person (IPCW). */
  obsW?: Float64Array,
): { out: Record<EstimatorId, EstOut>; diag: WeightDiag | null } {
  const A = data.get(aId)!;
  const Y = data.get(yId)!;
  const n = A.length;
  const want = new Set(cfg.estimators);
  const out: Record<EstimatorId, EstOut> = { crude: FAIL, regression: FAIL, gcomp: FAIL, iptw: FAIL, aipw: FAIL, ipcw: FAIL };
  let n1 = 0;
  for (let i = 0; i < n; i++) n1 += A[i];
  const n0 = n - n1;
  if (n < Z.length + 5 || n1 < 2 || n0 < 2) return { out, diag: null };
  const ones = new Float64Array(n).fill(1);
  const Zcols = Z.map((z) => data.get(z)!);
  const form: ModelForm = cfg.modelForm === 'saturated' && saturatedPossible(Zcols) ? 'saturated' : 'main';

  // --- Crude (unadjusted) contrast with classical Wald SEs ---
  if (want.has('crude')) {
    let s1 = 0, s0 = 0, ss1 = 0, ss0 = 0;
    for (let i = 0; i < n; i++) {
      if (A[i] === 1) { s1 += Y[i]; ss1 += Y[i] * Y[i]; } else { s0 += Y[i]; ss0 += Y[i] * Y[i]; }
    }
    const m1 = s1 / n1, m0 = s0 / n0;
    if (!yBinary) {
      const v1 = (ss1 - n1 * m1 * m1) / (n1 - 1);
      const v0 = (ss0 - n0 * m0 * m0) / (n0 - 1);
      out.crude = { theta: { MD: m1 - m0 }, se: { MD: Math.sqrt(v1 / n1 + v0 / n0) }, ok: true };
    } else {
      const a = s1, b = n1 - s1, c = s0, d = n0 - s0;
      const theta: Partial<Record<Scale, number>> = { RD: m1 - m0 };
      const se: Partial<Record<Scale, number>> = { RD: Math.sqrt((m1 * (1 - m1)) / n1 + (m0 * (1 - m0)) / n0) };
      if (a > 0 && c > 0) { theta.RR = Math.log(m1 / m0); se.RR = Math.sqrt(1 / a - 1 / n1 + 1 / c - 1 / n0); }
      if (a > 0 && b > 0 && c > 0 && d > 0) { theta.OR = Math.log((a * d) / (b * c)); se.OR = Math.sqrt(1 / a + 1 / b + 1 / c + 1 / d); }
      out.crude = { theta, se, ok: true };
    }
  }

  // --- Outcome regression: the A coefficient of the main-effects model Y ~ A + Z ---
  if (want.has('regression')) {
    const fit = yBinary ? logistic([ones, A, ...Zcols], Y) : ols([ones, A, ...Zcols], Y);
    if (fit.ok) {
      const key: Scale = yBinary ? 'OR' : 'MD';
      out.regression = { theta: { [key]: fit.coef[1] }, se: { [key]: fit.se[1] }, ok: true };
    }
  }

  // --- Outcome model predictions for g-computation and AIPW ---
  let m1: Float64Array | null = null, m0: Float64Array | null = null;
  if (want.has('gcomp') || want.has('aipw')) {
    const om = outcomeMeans(form, A, Y, Zcols, yBinary);
    if (om) {
      m1 = om.m1; m0 = om.m0;
      // g-computation / standardization (Robins 1986; Snowden et al. 2011)
      const g = contrasts(mean(m1), mean(m0), null, null, yBinary);
      const B = cfg.bootstrap ?? 0;
      if (want.has('gcomp') && B > 1 && bootRng) g.se = bootstrapGcomp(form, A, Y, Zcols, yBinary, B, bootRng, om.coef);
      out.gcomp = g;
    }
  }

  // --- Propensity score model: A ~ Z ---
  let diag: WeightDiag | null = null;
  if (want.has('iptw') || want.has('aipw')) {
    const ps = propensity(form, A, Zcols);
    if (ps) {
      let w = new Float64Array(n);
      for (let i = 0; i < n; i++) w[i] = A[i] === 1 ? 1 / ps[i] : 1 / (1 - ps[i]);
      let maxW = 0, sw = 0, sw2 = 0;
      for (let i = 0; i < n; i++) { maxW = Math.max(maxW, w[i]); sw += w[i]; sw2 += w[i] * w[i]; }
      diag = { maxW, essFrac: (sw * sw) / sw2 / n };
      if (cfg.truncate) {
        const s = Float64Array.from(w).sort();
        const lo = quantile(s, cfg.truncate), hi = quantile(s, 1 - cfg.truncate);
        w = w.map((v) => Math.min(Math.max(v, lo), hi));
      }
      if (want.has('iptw')) {
        // Hájek (normalized) IPTW; SEs ignore PS estimation → conservative (Lunceford & Davidian 2004)
        let num1 = 0, den1 = 0, num0 = 0, den0 = 0;
        for (let i = 0; i < n; i++) {
          if (A[i] === 1) { num1 += w[i] * Y[i]; den1 += w[i]; } else { num0 += w[i] * Y[i]; den0 += w[i]; }
        }
        const mu1 = num1 / den1, mu0 = num0 / den0;
        const phi1 = new Float64Array(n), phi0 = new Float64Array(n);
        for (let i = 0; i < n; i++) {
          phi1[i] = A[i] === 1 ? (w[i] * (Y[i] - mu1)) / (den1 / n) : 0;
          phi0[i] = A[i] === 0 ? (w[i] * (Y[i] - mu0)) / (den0 / n) : 0;
        }
        out.iptw = contrasts(mu1, mu0, phi1, phi0, yBinary);
      }
      if (want.has('aipw') && m1 && m0) {
        // Augmented IPW (Robins, Rotnitzky & Zhao 1994; Bang & Robins 2005) with untruncated PS
        const phi1 = new Float64Array(n), phi0 = new Float64Array(n);
        for (let i = 0; i < n; i++) {
          phi1[i] = (A[i] * (Y[i] - m1[i])) / ps[i] + m1[i];
          phi0[i] = ((1 - A[i]) * (Y[i] - m0[i])) / (1 - ps[i]) + m0[i];
        }
        const mu1 = mean(phi1), mu0 = mean(phi0);
        for (let i = 0; i < n; i++) { phi1[i] -= mu1; phi0[i] -= mu0; }
        out.aipw = contrasts(mu1, mu0, phi1, phi0, yBinary);
      }
    }
  }
  // --- IPTW combined with inverse probability of observation weights (complete cases) ---
  if (want.has('ipcw')) {
    const rw = obsW ?? new Float64Array(n).fill(1);
    // Propensity model fitted in the complete cases, weighted to represent everyone, with the same
    // model form and truncation as IPTW (truncation applies to the treatment weights).
    const ps = propensity(form, A, Zcols, rw);
    if (ps) {
      let tw = new Float64Array(n);
      for (let i = 0; i < n; i++) tw[i] = A[i] === 1 ? 1 / ps[i] : 1 / (1 - ps[i]);
      if (cfg.truncate) {
        const sorted = Float64Array.from(tw).sort();
        const lo = quantile(sorted, cfg.truncate), hi = quantile(sorted, 1 - cfg.truncate);
        tw = tw.map((v) => Math.min(Math.max(v, lo), hi));
      }
      const w = new Float64Array(n);
      for (let i = 0; i < n; i++) w[i] = rw[i] * tw[i];
      let num1 = 0, den1 = 0, num0 = 0, den0 = 0;
      for (let i = 0; i < n; i++) {
        if (A[i] === 1) { num1 += w[i] * Y[i]; den1 += w[i]; } else { num0 += w[i] * Y[i]; den0 += w[i]; }
      }
      const mu1 = num1 / den1, mu0 = num0 / den0;
      const phi1 = new Float64Array(n), phi0 = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        phi1[i] = A[i] === 1 ? (w[i] * (Y[i] - mu1)) / (den1 / n) : 0;
        phi0[i] = A[i] === 0 ? (w[i] * (Y[i] - mu0)) / (den0 / n) : 0;
      }
      out.ipcw = contrasts(mu1, mu0, phi1, phi0, yBinary);
    }
  }
  return { out, diag };
}

/**
 * Nonparametric bootstrap SE for g-computation: resample individuals with replacement,
 * refit the outcome model and re-standardize in each resample (Snowden et al. 2011;
 * Hernán & Robins 2020, ch. 13). Resamples whose model fails are skipped.
 */
function bootstrapGcomp(form: ModelForm, A: Float64Array, Y: Float64Array, Zcols: Float64Array[], yBinary: boolean, B: number, rng: Rng, start?: number[]): Partial<Record<Scale, number>> {
  const n = A.length;
  const draws: Partial<Record<Scale, number[]>> = {};
  const Ab = new Float64Array(n), Yb = new Float64Array(n);
  const Zb = Zcols.map(() => new Float64Array(n));
  for (let b = 0; b < B; b++) {
    for (let i = 0; i < n; i++) {
      const j = Math.min(n - 1, Math.floor(rng.uniform() * n));
      Ab[i] = A[j]; Yb[i] = Y[j];
      for (let k = 0; k < Zcols.length; k++) Zb[k][i] = Zcols[k][j];
    }
    // Start from the full-sample fit; the resample estimates are close to it.
    const om = outcomeMeans(form, Ab, Yb, Zb, yBinary, start);
    if (!om) continue;
    const th = contrasts(mean(om.m1), mean(om.m0), null, null, yBinary).theta;
    for (const [k, v] of Object.entries(th) as [Scale, number][]) {
      if (Number.isFinite(v)) (draws[k] ??= []).push(v);
    }
  }
  const se: Partial<Record<Scale, number>> = {};
  for (const [k, v] of Object.entries(draws) as [Scale, number[]][]) if (v.length >= Math.max(10, B / 2)) se[k] = sd(v);
  return se;
}
