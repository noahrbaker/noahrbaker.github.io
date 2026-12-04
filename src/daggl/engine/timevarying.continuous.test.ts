import { describe, expect, it } from 'vitest';
import { runTV, simData, tvEstimate, tvLimits, tvSetup, tvTruth, type TVSetup } from './timevarying';
import { estimate } from './estimators';
import { Rng } from './stats';
import type { AnalysisSpec, Dag, DagNode } from './types';

const b = (id: string, base: number, o: Partial<DagNode> = {}): DagNode => ({ id, label: id, x: 0, y: 0, kind: 'binary', base, noiseSd: 1, unobserved: false, ...o });
const e = (from: string, to: string, weight: number) => ({ id: `${from}${to}`, from, to, weight });
const expit = (x: number) => 1 / (1 + Math.exp(-x));
const logit = (p: number) => Math.log(p / (1 - p));
const spec: AnalysisSpec = { adjust: ['L1'], selectOn: [], laterExposures: ['A1'] };
const S = (d: Dag, sp: AnalysisSpec = spec) => { const s = tvSetup(d, sp); if ('reason' in s) throw new Error(s.reason); return s as TVSetup; };

/**
 * Continuous outcome: Y = 1 + 0.5 A0 + 0.8 L1 + 0.7 A1 + 0.6 A0 L1 + noise, with L1 affected by A0
 * and confounding A1. Always versus never treat:
 *   E[Y(1,1)] - E[Y(0,0)] = 0.5 + 0.7 + 1.4 P(L1 = 1 | A0 = 1) - 0.8 P(L1 = 1 | A0 = 0).
 * The A0 x L1 term makes a main-effects outcome regression wrong, while the exposure models stay right.
 */
function continuousY(): Dag {
  return {
    nodes: [b('A0', 0.4), b('L1', 0.3), b('A1', 0.3), b('Y', 1, { kind: 'continuous', noiseSd: 1, inter: [{ a: 'A0', b: 'L1', weight: 0.6 }] })],
    edges: [e('A0', 'L1', 1.2), e('L1', 'A1', 1.5), e('A0', 'A1', 0.5), e('A0', 'Y', 0.5), e('L1', 'Y', 0.8), e('A1', 'Y', 0.7)],
    exposure: 'A0', outcome: 'Y',
  };
}
const p1 = expit(logit(0.3) + 1.2), p0 = 0.3;
const TRUE_MD = 0.5 + 0.7 + 1.4 * p1 - 0.8 * p0;

describe('sustained strategies with a continuous outcome', () => {
  it('the truth matches the hand calculation, exactly and by simulation', () => {
    const d = continuousY(), s = S(d);
    expect(s.yBinary).toBe(false);
    const t = tvTruth(d, s, 1);
    expect(t.method).toBe('exact');
    expect(t.marginal.MD).toBeCloseTo(TRUE_MD, 10);
    // A continuous variable the analysis does not use forces the simulated truth.
    const d2 = continuousY();
    d2.nodes.push({ id: 'C', label: 'C', x: 0, y: 0, kind: 'continuous', base: 0, noiseSd: 1, unobserved: false });
    d2.edges.push(e('C', 'Y', 0.3));
    const t2 = tvTruth(d2, S(d2), 1);
    expect(t2.method).toBe('simulated');
    expect(Math.abs(t2.marginal.MD! - TRUE_MD)).toBeLessThan(4.5 * t2.se.MD!);
  });

  it('IPW and LTMLE are consistent with a wrong outcome model; the g-formula is not', () => {
    const d = continuousY(), s = S(d), lim = tvLimits(d, s, 'main', 1);
    expect(lim.method).toBe('exact');
    expect(lim.est.out.ipw.theta.MD).toBeCloseTo(TRUE_MD, 9);
    expect(lim.est.out.ltmle.theta.MD).toBeCloseTo(TRUE_MD, 9);
    expect(Math.abs(lim.est.out.gformula.theta.MD! - TRUE_MD)).toBeGreaterThan(0.01);
    // Saturated models are correct, so all three are exact.
    const sat = tvLimits(d, s, 'saturated', 1).est.out;
    for (const k of ['gformula', 'ipw', 'ltmle'] as const) expect(sat[k].theta.MD).toBeCloseTo(TRUE_MD, 9);
  });

  it('simulated studies: IPW and LTMLE unbiased, and their standard errors match the spread', () => {
    const r = runTV(continuousY(), spec, { n: 1500, reps: 300, seed: 3, truncate: null, modelForm: 'main', bootstrap: 0 });
    for (const k of ['ipw', 'ltmle'] as const) {
      const m = r.metrics.find((x) => x.estimator === k && x.scale === 'MD')!;
      expect(m.nFailed).toBe(0);
      expect(Math.abs(m.bias)).toBeLessThan(4 * m.biasSe);
      expect(Math.abs(m.coverage! - 0.95)).toBeLessThan(4 * Math.sqrt(0.95 * 0.05 / 300) + 0.02);
    }
  });
});

describe('LTMLE when nobody who followed a strategy has the outcome', () => {
  it('the fluctuation goes to its bound and the estimate is still produced', () => {
    // Three times and a rare outcome. Followers of "always treat" are the people with A0 = A1 = 1
    // among those treated at A2, a corner that a main-effects model cannot separate, so the last
    // outcome regression is fine even when none of these followers has Y = 1.
    const d: Dag = {
      nodes: [b('A0', 0.2), b('L1', 0.3), b('A1', 0.2), b('A2', 0.2), b('Y', 0.02)],
      edges: [e('A0', 'L1', 1), e('L1', 'A1', 1), e('L1', 'Y', 1.5), e('A2', 'Y', 0.5), e('A0', 'Y', 0.3)],
      exposure: 'A0', outcome: 'Y',
    };
    const s = S(d, { adjust: ['L1'], selectOn: [], laterExposures: ['A1', 'A2'] });
    let zero = 0, ok = 0;
    for (let k = 0; k < 80; k++) {
      const data = simData(d, s, 500, new Rng(1000 + k));
      const A0 = data.cols.get('A0')!, A1 = data.cols.get('A1')!, A2 = data.cols.get('A2')!;
      let ev = 0;
      for (let i = 0; i < data.n; i++) if (A0[i] && A1[i] && A2[i] && data.y[i]) ev++;
      if (ev > 0) continue;
      const est = tvEstimate(s, data, 'main', null, ['gformula', 'ltmle']);
      if (!est.out.gformula.ok) continue; // a separated outcome model fails both, as it should
      zero++;
      if (est.out.ltmle.ok && Number.isFinite(est.out.ltmle.theta.RD!)) ok++;
    }
    expect(zero).toBeGreaterThan(5);
    expect(ok).toBe(zero);
  });
});

describe('weight truncation', () => {
  /** Percentile with linear interpolation (numpy's and R's default), written out independently. */
  const pct = (v: number[], q: number) => { const s = [...v].sort((x, y) => x - y), h = (s.length - 1) * q, lo = Math.floor(h); return s[lo] + (h - lo) * ((s[Math.ceil(h)] ?? s[lo]) - s[lo]); };

  it('single-time IPTW clips the weights at the chosen percentiles', () => {
    const rng = new Rng(7), n = 500;
    const Z = new Float64Array(n), A = new Float64Array(n), Y = new Float64Array(n);
    for (let i = 0; i < n; i++) { Z[i] = rng.uniform() < 0.4 ? 1 : 0; A[i] = rng.uniform() < (Z[i] ? 0.9 : 0.2) ? 1 : 0; Y[i] = rng.uniform() < 0.2 + 0.2 * A[i] + 0.3 * Z[i] ? 1 : 0; }
    const data = new Map([['Z', Z], ['A', A], ['Y', Y]]);
    // Saturated propensity: the share treated in each Z stratum.
    const share = [0, 1].map((z) => { let a = 0, c = 0; for (let i = 0; i < n; i++) if (Z[i] === z) { c++; a += A[i]; } return a / c; });
    const w0 = Array.from(A, (a, i) => (a ? 1 / share[Z[i]] : 1 / (1 - share[Z[i]])));
    for (const tr of [0.01, 0.1, 0.25]) {
      const lo = pct(w0, tr), hi = pct(w0, 1 - tr), w = w0.map((x) => Math.min(Math.max(x, lo), hi));
      const m = (a: number) => { let s = 0, t = 0; for (let i = 0; i < n; i++) if (A[i] === a) { s += w[i] * Y[i]; t += w[i]; } return s / t; };
      const out = estimate(data, 'A', 'Y', ['Z'], true, { estimators: ['iptw'], truncate: tr, bootstrap: 0, modelForm: 'saturated' }).out;
      expect(out.iptw.theta.RD).toBeCloseTo(m(1) - m(0), 12);
    }
  });

  it('sustained-strategy IPW clips the cumulative weights among each strategy\'s followers', () => {
    const d: Dag = {
      nodes: [b('A0', 0.4), b('L1', 0.3), b('A1', 0.3), b('Y', 0.2)],
      edges: [e('A0', 'L1', 1.2), e('L1', 'A1', 2), e('A0', 'A1', 0.5), e('L1', 'Y', 1), e('A0', 'Y', 0.4), e('A1', 'Y', 0.6)],
      exposure: 'A0', outcome: 'Y',
    };
    const s = S(d), data = simData(d, s, 3000, new Rng(11));
    const A0 = data.cols.get('A0')!, L1 = data.cols.get('L1')!, A1 = data.cols.get('A1')!, Y = data.y, n = data.n;
    const pA0 = A0.reduce((x, y) => x + y, 0) / n;
    const pA1 = (a0: number, l1: number) => { let a = 0, c = 0; for (let i = 0; i < n; i++) if (A0[i] === a0 && L1[i] === l1) { c++; a += A1[i]; } return a / c; };
    for (const tr of [0.02, 0.2]) {
      const mean = (g: number) => {
        const idx: number[] = [], w: number[] = [];
        for (let i = 0; i < n; i++) if (A0[i] === g && A1[i] === g) {
          idx.push(i);
          w.push(1 / ((g ? pA0 : 1 - pA0) * (g ? pA1(A0[i], L1[i]) : 1 - pA1(A0[i], L1[i]))));
        }
        const lo = pct(w, tr), hi = pct(w, 1 - tr), wc = w.map((x) => Math.min(Math.max(x, lo), hi));
        return idx.reduce((s2, i, j) => s2 + wc[j] * Y[i], 0) / wc.reduce((x, y) => x + y, 0);
      };
      const out = tvEstimate(s, data, 'saturated', tr, ['ipw']).out;
      expect(out.ipw.theta.RD).toBeCloseTo(mean(1) - mean(0), 12);
    }
  });
});
