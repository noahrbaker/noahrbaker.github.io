import { confoundingBounds } from '../../src/daggl/engine/sensitivity';
import { randomAdjust, randomDag, rng } from './gen';
const r = rng(+(process.argv[2] ?? 1));
let strata = 0, fail = 0, graphs = 0; const ex: string[] = [];
for (let it = 0; it < 3000; it++) {
  const d = randomDag(r, { scales: true, inter: true });
  if (!d) continue;
  const res = confoundingBounds(d, { adjust: randomAdjust(r, d), selectOn: [] });
  if ('reason' in res) continue;
  graphs++;
  for (const s of res.strata) { strata++; if (!s.holds) { fail++; if (ex.length < 3) ex.push(JSON.stringify({ e: d.edges.map((x) => x.id), s })); } }
}
console.log({ graphs, strata, fail }); ex.forEach((e) => console.log(e));
