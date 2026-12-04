/** Bootstrap SE of g-computation versus the spread of its estimates (200 studies, 100 resamples). */
import { estimate } from '../../src/daggl/engine/estimators';
import { modelCheck } from '../../src/daggl/engine/modelcheck';
import { drawNoise, generate } from '../../src/daggl/engine/simulate';
import { Rng, mean, sd } from '../../src/daggl/engine/stats';
import { randomAdjust, randomDag, rng } from './gen';
const r = rng(+(process.argv[2] ?? 1)), K = +(process.argv[3] ?? 5), REPS = 200, N = 1000;
let done = 0, fail = 0;
for (let it = 0; done < K && it < 500; it++) {
  const d = randomDag(r, { scales: true, contY: true, contL: true });
  if (!d) continue;
  const Z = randomAdjust(r, d), yb = d.nodes.find((n) => n.id === 'Y')!.kind === 'binary', k = yb ? 'RD' : 'MD';
  for (const form of ['main', 'saturated'] as const) {
    const mc = modelCheck(d, { adjust: Z, selectOn: [] }, { modelForm: form, truncate: null, seed: 1 });
    if (!mc.outcome.correct) continue;
    const t: number[] = [], s: number[] = [], rn = new Rng(5 + it), br = new Rng(99 + it);
    for (let rep = 0; rep < REPS; rep++) {
      const o = estimate(generate(d, drawNoise(d, N, rn), N), 'A', 'Y', Z, yb, { estimators: ['gcomp'], truncate: null, bootstrap: 100, modelForm: form }, br).out.gcomp;
      if (o.ok && Number.isFinite(o.se[k]!)) { t.push(o.theta[k]!); s.push(o.se[k]!); }
    }
    if (t.length < REPS * 0.95) continue;
    done++;
    // 200 studies: the SD is known to about 5%; bootstrap SEs with 100 resamples add a little more.
    const ratio = mean(s) / sd(t), ok = ratio > 0.82 && ratio < 1.2;
    if (!ok) fail++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} d${it} ${form} Z={${Z}} Y ${yb ? 'binary' : 'continuous'}: bootstrap SE / SD = ${ratio.toFixed(3)}`);
    break;
  }
}
console.log(`${done} designs, ${fail} fail`);
