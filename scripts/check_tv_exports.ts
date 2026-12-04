/**
 * Run the exported Python and R scripts for the sustained-strategy scenarios and check them
 * against DAGgl: the scripts' simulated truth must match DAGgl's exact truth, and the g-formula,
 * IPW and LTMLE must be unbiased with about 95% coverage (IPW, LTMLE).
 *   npx vite-node scripts/check_tv_exports.ts <outdir> [reps] [case]
 * Needs python3 with numpy and statsmodels, and Rscript.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { PRESETS } from '../src/daggl/presets';
import { effectiveSpec } from '../src/daggl/engine/missing';
import { tvSetup, tvTruth } from '../src/daggl/engine/timevarying';
import { toPythonTV, toRTV } from '../src/daggl/engine/tvexport';
import { DEFAULT_CFG } from '../src/daggl/state';
import type { AnalysisSpec, Dag, DagNode } from '../src/daggl/engine/types';

const out = process.argv[2] ?? 'out/tv';
const reps = +(process.argv[3] ?? 300);
mkdirSync(out, { recursive: true });
let bad = 0;
const b = (id: string, base: number, o: Partial<DagNode> = {}): DagNode => ({ id, label: id, x: 0, y: 0, kind: 'binary', base, noiseSd: 1, unobserved: false, ...o });
const e = (from: string, to: string, weight: number) => ({ id: `${from}${to}`, from, to, weight });
const preset = (id: string, strat?: AnalysisSpec['strategies']): [string, Dag, AnalysisSpec] => {
  const p = structuredClone(PRESETS.find((x) => x.id === id)!);
  return [id, p.dag, effectiveSpec(p.dag, { ...p.spec, ...(strat ? { strategies: strat } : {}) })];
};
const cases: [string, Dag, AnalysisSpec][] = [
  preset('timevarying'),
  preset('dynamic', [{ A0: '0', A1: 'if:L1', A2: 'if:L2' }, {}]),
  preset('survival'),
  // A rule on a variable that does not cause the exposure it sets (L0 does not cause A0).
  ['rule-not-a-cause', {
    nodes: [b('U', 0.5, { unobserved: true }), b('A0', 0.5), b('L0', 0.4), b('A1', 0.4), b('Y', 0.3)],
    edges: [e('U', 'L0', 1), e('U', 'A1', 0.8), e('L0', 'A1', 0.7), e('L0', 'Y', 1), e('A0', 'Y', 1), e('A1', 'Y', 1)], exposure: 'A0', outcome: 'Y',
  }, { adjust: ['L0'], selectOn: [], laterExposures: ['A1'], strategies: [{ A0: 'if:L0', A1: '0' }, { A0: '0', A1: '0' }] }],
  // Exposures the diagram does not order, chosen as A0, A2, A1; L2 (affected by A1) is not in A2's history.
  ['unordered', {
    nodes: [b('A0', 0.5), b('L1', 0.4), b('A1', 0.4), b('L2', 0.5), b('A2', 0.5), b('Y', 0.3)],
    edges: [e('A0', 'L1', 0.5), e('L1', 'A1', 0.4), e('L1', 'A2', 0.6), e('A0', 'A2', 0.3), e('A1', 'L2', 1.3), e('L2', 'Y', -0.7), e('A2', 'Y', -1.1), e('A0', 'Y', -0.5), e('L1', 'Y', 0.5)], exposure: 'A0', outcome: 'Y',
  }, { adjust: ['L1', 'L2'], selectOn: [], laterExposures: ['A2', 'A1'], strategies: [{ A0: '1', A1: 'if:L1', A2: 'ifnot:L1' }, { A0: '0', A1: '0', A2: '0' }] }],
];
for (const [id, dag, spec] of cases.filter(([c]) => !process.argv[4] || c === process.argv[4])) {
  const s = tvSetup(dag, spec);
  if ('reason' in s) throw new Error(`${id}: ${s.reason}`);
  if (!s.identified.every(Boolean)) throw new Error(`${id}: not identified`);
  const truth = tvTruth(dag, s, 1).marginal.RD!;
  for (const form of ['main', 'saturated'] as const) {
    const cfg = { ...DEFAULT_CFG, n: 2000, reps, seed: 7, modelForm: form, truncate: null };
    for (const [lang, file, cmd, args] of [
      ['py', `${out}/${id}_${form}.py`, 'python3', []],
      ['R', `${out}/${id}_${form}.R`, 'Rscript', []],
    ] as const) {
      writeFileSync(file, lang === 'py' ? toPythonTV(dag, s, cfg) : toRTV(dag, s, cfg));
      const txt = execFileSync(cmd, [...args, file], { encoding: 'utf8', maxBuffer: 1 << 24, stdio: ['ignore', 'pipe', 'pipe'] });
      const ownTruth = +(txt.match(/RD['"]?:? ?(-?[\d.]+(?:e[-+]?\d+)?)/)?.[1] ?? NaN);
      const problems: string[] = [];
      if (!(Math.abs(ownTruth - truth) < 0.003)) problems.push(`truth ${ownTruth} vs DAGgl ${truth.toFixed(4)}`);
      for (const est of ['gformula', 'ipw', 'ltmle']) {
        const row = txt.split('\n').find((l) => new RegExp(`^${est}\\s+RD\\b`).test(l));
        if (!row) { problems.push(`${est}: no RD row`); continue; }
        // Columns by header name (the R header writes "estimator scale" as one label).
        const header = txt.split('\n').find((l) => /\bmean\b.*\bbias\b/.test(l))!.trim().split(/\s+/).filter((h) => !['estimator', 'scale'].includes(h)).join(' ').replace('emp SE', 'empSE').split(' ');
        const nums = row.trim().split(/\s+/).slice(2).map(Number);
        const col = (name: string) => { const k = header.indexOf(name); if (k < 0) throw new Error(`no ${name} column`); return nums[k]; };
        const bias = col('bias'), mcse = col('MCSE'), cov = col('coverage');
        if (![bias, mcse, cov].every(Number.isFinite) && est !== 'gformula') problems.push(`${est}: unreadable row ${row}`);
        if (!(Math.abs(bias) <= 4 * mcse)) problems.push(`${est} bias ${bias} (MCSE ${mcse})`);
        if (est !== 'gformula' && Math.abs(cov - 0.95) > 4 * Math.sqrt(0.95 * 0.05 / reps)) problems.push(`${est} coverage ${cov}`);
      }
      console.log(`${id} ${form} ${lang}: ${problems.length ? `FAIL ${problems.join('; ')}` : 'ok'}`);
      bad += problems.length ? 1 : 0;
    }
  }
}
console.log(bad ? `${bad} script(s) failed` : 'all exported scripts agree with DAGgl');
process.exit(bad ? 1 : 0);
