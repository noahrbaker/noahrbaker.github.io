/** Emit random DAG cases with DAGgl's answers, for scripts/check_networkx.py.
 *   npx vite-node scripts/dsep_cases.ts > cases.json */
import { analyze } from '../src/daggl/engine/graph';
import { Rng } from '../src/daggl/engine/stats';
import type { Dag } from '../src/daggl/engine/types';

const rng = new Rng(7);
const out = [];
for (let k = 0; k < 3000; k++) {
  const n = 3 + Math.floor(rng.uniform() * 8);
  const p = 0.15 + rng.uniform() * 0.5;
  const nodes = Array.from({ length: n }, (_, i) => `V${i}`);
  const edges: [string, string][] = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (rng.uniform() < p) edges.push([nodes[i], nodes[j]]);
  const a = nodes[Math.floor(rng.uniform() * n)];
  let y = a;
  while (y === a) y = nodes[Math.floor(rng.uniform() * n)];
  const adjust = nodes.filter((v) => v !== a && v !== y && rng.uniform() < 0.35);
  const dag: Dag = {
    nodes: nodes.map((id) => ({ id, label: id, x: 0, y: 0, kind: 'binary', base: 0.3, noiseSd: 1, unobserved: false })),
    edges: edges.map(([from, to], i) => ({ id: `e${i}`, from, to, weight: 1 })),
    exposure: a, outcome: y,
  };
  const res = analyze(dag, adjust, []);
  out.push({ nodes, edges, a, y, adjust, connected: res.dConnected, pathsAgree: res.truncated || res.paths.some((q) => q.status.open) === res.dConnected, valid: res.valid, minimal: res.minimalSets });
}
console.log(JSON.stringify(out));
