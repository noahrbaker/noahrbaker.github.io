import { impliedIndependencies } from '../../src/daggl/engine/implications';
import { compareSets } from '../../src/daggl/engine/diagnostics';
import { exactEligible, walk } from '../../src/daggl/engine/exact';
import { topoOrder, analyze } from '../../src/daggl/engine/graph';
import { drawNoise, generate } from '../../src/daggl/engine/simulate';
import { estimate } from '../../src/daggl/engine/estimators';
import { Rng, sd } from '../../src/daggl/engine/stats';
import { randomAdjust, randomDag, rng } from './gen';
type G = { nodes: string[]; edges: [string, string][] };

function anc(g: G, set: Set<string>): Set<string> {
  const out = new Set(set);
  const stack = [...set];
  while (stack.length) {
    const v = stack.pop()!;
    for (const [f, t] of g.edges) if (t === v && !out.has(f)) { out.add(f); stack.push(f); }
  }
  return out;
}
function desc(g: G, v: string): Set<string> {
  const out = new Set([v]);
  const stack = [v];
  while (stack.length) {
    const u = stack.pop()!;
    for (const [f, t] of g.edges) if (f === u && !out.has(t)) { out.add(t); stack.push(t); }
  }
  return out;
}

/** true iff x ⫫ y | z (d-separated), via moralization of the ancestral graph. */
function dsep(g: G, x: string, y: string, z: Set<string>): boolean {
  const keep = anc(g, new Set([x, y, ...z]));
  const adj = new Map<string, Set<string>>([...keep].map((v) => [v, new Set()]));
  const link = (a: string, b: string) => { adj.get(a)!.add(b); adj.get(b)!.add(a); };
  for (const v of keep) {
    const pa = g.edges.filter(([f, t]) => t === v && keep.has(f)).map(([f]) => f);
    for (const p of pa) link(p, v);
    for (let i = 0; i < pa.length; i++) for (let j = i + 1; j < pa.length; j++) link(pa[i], pa[j]);
  }
  const seen = new Set([x]);
  const stack = [x];
  while (stack.length) {
    const v = stack.pop()!;
    if (v === y) return false;
    for (const w of adj.get(v)!) if (!seen.has(w) && !z.has(w)) { seen.add(w); stack.push(w); }
  }
  return true;
}


const r = rng(+(process.argv[2] ?? 1));
let ci = 0, ciFail = 0, unt = 0, untFail = 0, se = 0, seFail = 0; const ex: string[] = [];
for (let it = 0; it < 400; it++) {
  const d = randomDag(r, { scales: true, inter: true, measures: true });
  if (!d || !exactEligible(d) || d.nodes.length > 12) continue;
  const G = { nodes: d.nodes.map((n) => n.id), edges: d.edges.map((e) => [e.from, e.to] as [string, string]) };
  const { list, untestable } = impliedIndependencies(d);
  const pos = new Map(topoOrder(d).map((id, k) => [id, k]));
  const joint: { v: Float64Array; p: number }[] = [];
  walk(d, new Map(), { leaf: (v, p) => { joint.push({ v: Float64Array.from(v), p }); } });
  for (const im of list) {
    ci++;
    // P(x, y | given) = P(x | given) P(y | given) in the exact joint distribution.
    const t = new Map<string, number[]>();
    for (const { v, p } of joint) { const k = im.given.map((g) => v[pos.get(g)!]).join(); const c = t.get(k) ?? [0, 0, 0, 0]; c[2 * v[pos.get(im.x)!] + v[pos.get(im.y)!]] += p; t.set(k, c); }
    let ok = true;
    for (const c of t.values()) { const s = c[0] + c[1] + c[2] + c[3]; if (s < 1e-14) continue; const px = (c[2] + c[3]) / s, py = (c[1] + c[3]) / s; if (Math.abs(c[3] / s - px * py) > 1e-10) ok = false; }
    if (!ok) { ciFail++; if (ex.length < 4) ex.push(`not independent: ${im.x} _||_ ${im.y} | ${im.given} :: ${d.edges.map((e) => e.id).join(' ')}`); }
  }
  const measured = d.nodes.filter((n) => !n.unobserved).map((n) => n.id);
  for (const [u, v] of untestable) {
    unt++;
    const rest = measured.filter((w) => w !== u && w !== v);
    for (let m = 0; m < 1 << rest.length; m++) if (dsep(G, u, v, new Set(rest.filter((_, k) => m & (1 << k))))) { untFail++; if (ex.length < 8) ex.push(`untestable ${u},${v} but separated by ${rest.filter((_, k) => m & (1 << k))}`); break; }
  }
  // Large-sample SE of AIPW for the current set vs its spread across simulated studies.
  if (it % 8 === 0) {
    const Z = randomAdjust(r, d);
    if (!analyze(d, Z, []).valid) continue;
    const n = 2000;
    const cs = compareSets(d, { adjust: Z, selectOn: [] }, [{ set: Z, tags: ['current'] }], { seed: 1, modelForm: 'saturated', n });
    const pred = cs.rows[0].se?.RD; if (!pred) continue;
    const rr = new Rng(it + 9), draws: number[] = [];
    for (let k = 0; k < 400; k++) { const data = generate(d, drawNoise(d, n, rr), n); const o = estimate(data, 'A', 'Y', Z, true, { estimators: ['aipw'], truncate: null, bootstrap: 0, modelForm: 'saturated' }).out.aipw; if (o.ok) draws.push(o.theta.RD!); }
    if (draws.length < 380) continue;
    const emp = sd(Float64Array.from(draws)), ratio = emp / pred;
    se++;
    if (Math.abs(ratio - 1) > 0.15) { seFail++; if (ex.length < 10) ex.push(`SE predicted ${pred.toFixed(4)} empirical ${emp.toFixed(4)} Z=${Z}`); }
  }
}
console.log({ implications: [ci, ciFail], untestable: [unt, untFail], seCompare: [se, seFail] }); ex.forEach((e) => console.log(e));
