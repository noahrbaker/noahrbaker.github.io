import { encodeState, decodeState, DEFAULT_CFG } from '../../src/daggl/state';
import { computeTruth } from '../../src/daggl/engine/simulate';
import { prevalence, solveBase } from '../../src/daggl/engine/prevalence';
import { descendants, indexGraph } from '../../src/daggl/engine/graph';
import { exactEligible } from '../../src/daggl/engine/exact';
import { randomAdjust, randomDag, rng } from './gen';
const r = rng(+(process.argv[2] ?? 1));
const c = { state: [0, 0], mod: [0, 0], prev: [0, 0] }; const ex: string[] = [];
for (let it = 0; it < 400; it++) {
  const d = randomDag(r, { scales: true, inter: true, contY: true, contL: true, measures: true, select: true, missing: true });
  if (!d) continue;
  // Shared link round trip.
  const s = { dag: d, spec: { adjust: randomAdjust(r, d), selectOn: d.nodes.filter((n) => n.id === 'S').map((n) => n.id), modifier: null, laterExposures: [] as string[] }, cfg: { ...DEFAULT_CFG, n: 1234, seed: 99 }, presetId: null };
  const back = decodeState(encodeState(s));
  c.state[0]++;
  const norm = (x: unknown) => JSON.stringify(x, (k, v) => (v === undefined ? undefined : v));
  if (!back || norm(back.dag) !== norm(s.dag) || norm(back.spec.adjust) !== norm(s.spec.adjust) || back.cfg.n !== 1234) { c.state[1]++; if (ex.length < 3) ex.push('state round trip changed something'); }
  // Modifier truth table: exact vs simulated.
  if (exactEligible(d)) {
    const g = indexGraph(d), deA = descendants(g, 'A');
    const m = d.nodes.find((n) => n.kind === 'binary' && !deA.has(n.id) && n.id !== 'A' && n.id !== 'Y' && !n.missingOf && n.id !== 'S');
    if (m) {
      const sp = { adjust: [], selectOn: [], modifier: m.id };
      const e = computeTruth(d, sp, 1), si = computeTruth(d, sp, 5, 600_000, 'simulate');
      const k = d.nodes.find((n) => n.id === 'Y')!.kind === 'binary' ? 'RD' : 'MD';
      if (e.byModifier && si.byModifier) for (const lev of [0, 1]) {
        c.mod[0]++;
        const a = e.byModifier[lev], b = si.byModifier[lev];
        if (!(Math.abs(a.marginal[k]! - b.marginal[k]!) <= 4.5 * (b.se[k] ?? 0) + 1e-9) || !(Math.abs(a.share - b.share) < 0.005)) { c.mod[1]++; if (ex.length < 6) ex.push(`modifier ${m.id}=${lev}: exact ${a.marginal[k]} sim ${b.marginal[k]} se ${b.se[k]} share ${a.share} vs ${b.share}`); }
      }
    }
  }
  // Prevalence solver: the solved base gives the target prevalence.
  const bn = d.nodes.filter((n) => n.kind === 'binary' && !n.measures && !n.missingOf);
  const node = bn[Math.floor(r() * bn.length)];
  if (node) {
    const target = 0.1 + 0.8 * r();
    const sol = solveBase(d, node.id, target);
    const d2 = structuredClone(d); d2.nodes.find((n) => n.id === node.id)!.base = sol.base;
    const p = prevalence(d2, node.id);
    c.prev[0]++;
    if (Math.abs(p.value - sol.prevalence) > (p.exact ? 1e-6 : 0.01)) { c.prev[1]++; if (ex.length < 9) ex.push(`prevalence reported ${sol.prevalence} actual ${p.value}`); }
  }
}
console.log(c); ex.forEach((e) => console.log(e));
