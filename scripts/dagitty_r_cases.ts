/**
 * Cross-check DAGgl's graph engine against the R dagitty package.
 *   npx vite-node scripts/dagitty_r_cases.ts > out/check.R && Rscript out/check.R
 * Needs install.packages("dagitty"). For every preset and 300 random DAGs, compares the minimal
 * sufficient adjustment sets and the verdict for random adjustment sets; prints mismatches.
 */
import { PRESETS } from '../src/daggl/presets';
import { toDagitty } from '../src/daggl/engine/dagitty';
import { analyze } from '../src/daggl/engine/graph';
import { Rng } from '../src/daggl/engine/stats';
import type { Dag } from '../src/daggl/engine/types';

const rng = new Rng(20261124);
const cases: { name: string; dag: Dag; adjust: string[] }[] = PRESETS.filter((p) => p.dag.exposure && p.dag.outcome && !p.spec.selectOn.length && !p.dag.nodes.some((n) => n.missingOf))
  .map((p) => ({ name: p.id, dag: p.dag, adjust: p.spec.adjust }));
for (let t = 0; t < 300; t++) {
  const n = 5 + Math.floor(rng.uniform() * 4);
  const ids = Array.from({ length: n }, (_, i) => `V${i}`);
  const edges = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (rng.uniform() < 0.35) edges.push({ id: `e${i}_${j}`, from: ids[i], to: ids[j], weight: 1 });
  const ai = Math.floor(rng.uniform() * (n - 1));
  const yi = ai + 1 + Math.floor(rng.uniform() * (n - ai - 1));
  const nodes = ids.map((id) => ({ id, label: id, x: 0, y: 0, kind: 'binary' as const, base: 0.3, noiseSd: 1, unobserved: rng.uniform() < 0.15 && id !== ids[ai] && id !== ids[yi] }));
  const dag: Dag = { nodes, edges, exposure: ids[ai], outcome: ids[yi] };
  const adjust = ids.filter((id) => id !== dag.exposure && id !== dag.outcome && !nodes.find((x) => x.id === id)!.unobserved && rng.uniform() < 0.4);
  cases.push({ name: `random${t}`, dag, adjust });
}
const q = (s: string) => `"${s.replace(/"/g, '\\"')}"`;
const lines = ['library(dagitty)', 'bad <- 0', 'norm <- function(sets) sort(as.character(vapply(sets, function(s) paste(sort(as.character(unlist(s))), collapse = ","), "")))'];
for (const c of cases) {
  const lab = (id: string) => c.dag.nodes.find((n) => n.id === id)!.label;
  const an = analyze(c.dag, c.adjust, []);
  const ours = an.minimalSets.map((s) => s.map(lab).sort().join(',')).sort();
  const code = toDagitty(c.dag, { adjust: [], selectOn: [] }).replace(/'/g, "\\'");
  lines.push(`g <- dagitty('${code}')`);
  lines.push(`theirs <- norm(adjustmentSets(g, type = "minimal", effect = "total"))`);
  lines.push(`ours <- sort(as.character(c(${ours.map(q).join(', ')})))`);
  lines.push(`if (!identical(theirs, ours)) { bad <- bad + 1; cat(${q(c.name)}, "minimal sets differ: dagitty", paste(theirs, collapse = " | "), "DAGgl", paste(ours, collapse = " | "), "\\n") }`);
  lines.push(`v <- isAdjustmentSet(g, c(${c.adjust.map((z) => q(lab(z))).join(', ')}))`);
  lines.push(`if (v != ${an.valid ? 'TRUE' : 'FALSE'}) { bad <- bad + 1; cat(${q(c.name)}, "verdict differs for {${c.adjust.map(lab).join(', ')}}: dagitty", v, "\\n") }`);
}
lines.push(`cat("cases:", ${cases.length}, " mismatches:", bad, "\\n")`);
console.log(lines.join('\n'));
