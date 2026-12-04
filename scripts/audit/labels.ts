import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { toPython } from '../../src/daggl/engine/pyexport';
import { toR } from '../../src/daggl/engine/rexport';
import { toDagitty, fromDagitty } from '../../src/daggl/engine/dagitty';
import { toPythonTV, toRTV } from '../../src/daggl/engine/tvexport';
import { tvSetup, type TVSetup } from '../../src/daggl/engine/timevarying';
import { DEFAULT_CFG } from '../../src/daggl/state';
import { cleanLabel, uniqueLabels } from '../../src/daggl/engine/scales';
import type { Dag } from '../../src/daggl/engine/types';
const out = process.argv[2]; mkdirSync(out, { recursive: true });
const weird = ['x\\N', 'a"""b', "o'k", 'a"b', 'Ä_ß', 'L:1', '%d%s', '$x', 'if', 'class', 'NULL', '1st', 'a.b', 'a-b', '{x}', 'x\\', '#c', 'T', 'TRUE', 'é\\u0041'];
const base: Dag = {
  nodes: ['A0', 'L1', 'A1', 'Y', 'R'].map((id, i) => ({ id, label: id, x: 50 + i * 100, y: 100, kind: 'binary' as const, base: 0.3, noiseSd: 1, unobserved: false, ...(id === 'R' ? { missingOf: 'Y' } : {}) })),
  edges: [['A0', 'L1'], ['L1', 'A1'], ['A0', 'A1'], ['L1', 'Y'], ['A0', 'Y'], ['A1', 'Y'], ['L1', 'R']].map(([f, t]) => ({ id: f + t, from: f, to: t, weight: 0.5 })),
  exposure: 'A0', outcome: 'Y',
};
let bad = 0;
for (let k = 0; k < weird.length; k += 4) {
  const d = structuredClone(base);
  d.nodes.slice(0, 4).forEach((n, j) => { n.label = (k === 0 && j === 1) ? 'my var' : cleanLabel(weird[(k + j) % weird.length]) || 'V' + j; });
  uniqueLabels(d);
  const lab = d.nodes.map((n) => n.label).join(' ');
  const spec = { adjust: ['L1'], selectOn: ['R'], laterExposures: ['A1'], strategies: [{ A0: '1', A1: 'if:L1' }, { A0: '0', A1: '0' }] as [Record<string, string>, Record<string, string>] };
  const cfg = { ...DEFAULT_CFG, n: 500, reps: 5, truthN: 20000 };
  const run = (name: string, cmd: string, code: string) => {
    const f = `${out}/${name}_${k}`; writeFileSync(f, code);
    try { execFileSync(cmd, [f], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }); }
    catch (e) { bad++; console.log(`[${lab}] ${name} FAILED:`, String((e as { stderr?: string }).stderr).split('\n').filter(Boolean).slice(-2).join(' | ')); }
  };
  run('single.py', 'python3', toPython(d, { adjust: ['L1'], selectOn: ['R'] }, cfg));
  const s = tvSetup(d, spec) as TVSetup;
  run('tv.py', 'python3', toPythonTV(d, s, cfg));
  run('tv.R', 'Rscript', toRTV(d, s, cfg));
  run('dagitty.R', 'Rscript', toR(d, { adjust: ['L1'], selectOn: [] }).replace(/^library\(ggdag\)$/m, '').replace(/^ggdag.*$/gm, ''));
  const back = fromDagitty(toDagitty(d, { adjust: ['L1'], selectOn: [] }));
  if (!back.ok) { bad++; console.log(`[${lab}] dagitty round trip FAILED: ${back.error}`); }
  else {
    const L = (dd: Dag) => dd.edges.map((e) => `${dd.nodes.find((n) => n.id === e.from)!.label}>${dd.nodes.find((n) => n.id === e.to)!.label}`).sort().join();
    if (L(back.dag) !== L(d) || back.dag.nodes.map((n) => n.label).sort().join() !== d.nodes.map((n) => n.label).sort().join()) { bad++; console.log(`[${lab}] dagitty round trip changed the graph`); }
  }
}
console.log(bad ? `${bad} failures` : 'all exports ran with every label');
