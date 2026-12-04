/**
 * Worked examples from the literature, run through DAGgl's estimators. Each expected value is the
 * published answer, also derived by hand in the comments.
 */
import { describe, expect, it } from 'vitest';
import { estimate } from './estimators';
import { eValue, eValueCI } from './sensitivity';
import { tvEstimate, tvSetup, type TVData, type TVSetup } from './timevarying';
import type { Dag, DagNode } from './types';

const b = (id: string, o: Partial<DagNode> = {}): DagNode => ({ id, label: id, x: 0, y: 0, kind: 'binary', base: 0.3, noiseSd: 1, unobserved: false, ...o });
const e = (from: string, to: string) => ({ id: from + to, from, to, weight: 0.5 });

describe('Hernán & Robins, What If, Table 2.2 (heart transplant, 20 people)', () => {
  // L, A, Y for Rheia, Kronos, Demeter, Hades, Hestia, Poseidon, Hera, Zeus, Artemis, Apollo, Leto,
  // Ares, Athena, Hephaestus, Aphrodite, Cyclope, Persephone, Hermes, Hebe, Dionysus.
  const rows = [
    [0, 0, 0], [0, 0, 1], [0, 0, 0], [0, 0, 0], [0, 1, 0], [0, 1, 0], [0, 1, 0], [0, 1, 1], [1, 0, 1], [1, 0, 1],
    [1, 0, 0], [1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 0], [1, 1, 0], [1, 1, 0],
  ];
  const col = (j: number) => Float64Array.from(rows, (r) => r[j]);
  const data = new Map([['L', col(0)], ['A', col(1)], ['Y', col(2)]]);

  it('crude risks 7/13 and 3/7; standardization, IP weighting and AIPW give 0.5 under both treatments', () => {
    // Within L = 0 the risk is 1/4 treated and untreated; within L = 1 it is 2/3 for both. With
    // P(L = 1) = 12/20 the standardized risk is 0.4 × 1/4 + 0.6 × 2/3 = 0.5 under either treatment.
    const out = estimate(data, 'A', 'Y', ['L'], true, { estimators: ['crude', 'regression', 'gcomp', 'iptw', 'aipw'], truncate: null, bootstrap: 0, modelForm: 'saturated' }).out;
    expect(out.crude.theta.RD).toBeCloseTo(7 / 13 - 3 / 7, 12);
    for (const k of ['gcomp', 'iptw', 'aipw'] as const) {
      expect(out[k].theta.RD).toBeCloseTo(0, 12);
      expect(out[k].theta.RR).toBeCloseTo(0, 12); // log scale
    }
    // The risks within L do not depend on A, so the logistic model Y ~ A + L fits exactly with no A term.
    expect(out.regression.theta.OR).toBeCloseTo(0, 7);
  });
});

describe('Hernán & Robins, What If, Table 21.1 (treatment-confounder feedback)', () => {
  // A0, L1, A1: number of people and mean outcome. L1 is affected by A0 and confounds A1, and
  // neither treatment has any effect on Y.
  const cells = [
    [0, 0, 0, 2400, 84], [0, 0, 1, 1600, 84], [0, 1, 0, 2400, 52], [0, 1, 1, 9600, 52],
    [1, 0, 0, 4800, 76], [1, 0, 1, 3200, 76], [1, 1, 0, 1600, 44], [1, 1, 1, 6400, 44],
  ];
  const dag: Dag = {
    nodes: [b('U', { unobserved: true }), b('A0'), b('L1'), b('A1'), b('Y', { kind: 'continuous', base: 0 })],
    edges: [e('A0', 'L1'), e('U', 'L1'), e('L1', 'A1'), e('U', 'Y')],
    exposure: 'A0', outcome: 'Y',
  };
  const s0 = tvSetup(dag, { adjust: ['L1'], selectOn: [], laterExposures: ['A1'] });
  const s = s0 as TVSetup;
  const col = (j: number) => Float64Array.from(cells, (c) => c[j]);
  const d: TVData = { cols: new Map([['A0', col(0)], ['L1', col(1)], ['A1', col(2)]]), y: col(4), w: col(3), n: cells.length };

  it('the g-formula, IPW and LTMLE give 60 under both "always" and "never" treat', () => {
    // P(L1 = 1 | A0 = 0) = 12000/16000 = 0.75 and P(L1 = 1 | A0 = 1) = 8000/16000 = 0.5, so
    // E[Y^{0,0}] = 0.25 × 84 + 0.75 × 52 = 60 and E[Y^{1,1}] = 0.5 × 76 + 0.5 × 44 = 60.
    expect('reason' in s0).toBe(false);
    const out = tvEstimate(s, d, 'saturated', null, ['crude', 'conventional', 'gformula', 'ipw', 'ltmle']).out;
    for (const k of ['gformula', 'ipw', 'ltmle'] as const) expect(out[k].theta.MD).toBeCloseTo(0, 10);
  });

  it('conventional adjustment for L1 and crude comparison are biased', () => {
    // Y = 84 − 8 A0 − 32 L1 exactly, so the regression on A0, A1 and L1 gives −8 for always versus never.
    // Crude: the mean among people with A0 = A1 = 1 minus the mean among people with A0 = A1 = 0.
    const out = tvEstimate(s, d, 'main', null, ['crude', 'conventional']).out;
    expect(out.conventional.theta.MD).toBeCloseTo(-8, 10);
    const always = (3200 * 76 + 6400 * 44) / 9600, never = (2400 * 84 + 2400 * 52) / 4800;
    expect(out.crude.theta.MD).toBeCloseTo(always - never, 10);
  });
});

describe('Pearl, Glymour & Jewell, Causal Inference in Statistics: A Primer, Table 1.1 (Simpson\'s paradox)', () => {
  // Recovery by treatment within each stratum (Charig et al. 1986): treatment 1 recovers 81/87 and
  // 192/263, treatment 0 recovers 234/270 and 55/80; 357 of 700 people are in the first stratum.
  const rows: number[][] = [];
  const add = (z: number, a: number, rec: number, n: number) => { for (let i = 0; i < n; i++) rows.push([z, a, i < rec ? 1 : 0]); };
  add(0, 1, 81, 87); add(1, 1, 192, 263); add(0, 0, 234, 270); add(1, 0, 55, 80);
  const col = (j: number) => Float64Array.from(rows, (r) => r[j]);
  const data = new Map([['Z', col(0)], ['A', col(1)], ['Y', col(2)]]);

  it('crude favors treatment 0; standardization reverses it (0.83 versus 0.78)', () => {
    const out = estimate(data, 'A', 'Y', ['Z'], true, { estimators: ['crude', 'gcomp', 'iptw'], truncate: null, bootstrap: 0, modelForm: 'saturated' }).out;
    expect(out.crude.theta.RD).toBeCloseTo(273 / 350 - 289 / 350, 12); // 78% versus 83%
    const mu1 = (357 / 700) * (81 / 87) + (343 / 700) * (192 / 263), mu0 = (357 / 700) * (234 / 270) + (343 / 700) * (55 / 80);
    // The Primer reports 0.832 and 0.7818, computed from stratum risks rounded to two digits
    // (0.93, 0.73 and 0.87, 0.69); unrounded they are 0.8325 and 0.7789.
    expect(0.51 * 0.93 + 0.49 * 0.73).toBeCloseTo(0.832, 4);
    expect(0.51 * 0.87 + 0.49 * 0.69).toBeCloseTo(0.7818, 4);
    expect(mu1).toBeCloseTo(0.8325, 4);
    expect(mu0).toBeCloseTo(0.7789, 4);
    for (const k of ['gcomp', 'iptw'] as const) {
      expect(out[k].theta.RD).toBeCloseTo(mu1 - mu0, 12);
      expect(out[k].theta.RR).toBeCloseTo(Math.log(mu1 / mu0), 12);
    }
  });
});

describe('VanderWeele & Ding (2017), E-value example', () => {
  it('risk ratio 3.9 (95% CI 1.8 to 8.7): E-value 7.26 for the estimate and 3.0 for the interval', () => {
    // 3.9 + sqrt(3.9 × 2.9) = 7.2630; 1.8 + sqrt(1.8 × 0.8) = 3.0.
    expect(eValue(3.9)).toBeCloseTo(7.26, 2);
    expect(eValue(3.9)).toBeCloseTo(3.9 + Math.sqrt(3.9 * 2.9), 12);
    expect(eValueCI(1.8, 8.7)).toBeCloseTo(3.0, 12);
    // A protective estimate uses its inverse.
    expect(eValue(1 / 3.9)).toBeCloseTo(eValue(3.9), 12);
  });
});
