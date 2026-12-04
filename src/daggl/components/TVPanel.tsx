import { useEffect, useRef, useState } from 'react';
import { TV_ESTIMATORS, TV_INFO, ruleOf, type TVResult, type TVSetup } from '../engine/timevarying';
import { descendants, indexGraph } from '../engine/graph';
import type { AnalysisSpec, Dag, Scale, SimConfig } from '../engine/types';
import { RichText } from '../../shared/Cite';
import { TermHelp } from '../../shared/TermHelp';

const ROOT = '../../';
const isRatio = (s: Scale) => s === 'RR' || s === 'OR';
const show = (v: number | undefined, s: Scale) => (v === undefined || !Number.isFinite(v) ? 'NA' : isRatio(s) ? Math.exp(v).toFixed(2) : v.toFixed(3));
const biasText = (b: number, s: Scale) => {
  if (!Number.isFinite(b)) return 'NA';
  if (isRatio(s)) { const r = Math.round(100 * (Math.exp(b) - 1)); return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r)}%`; }
  const r = +b.toFixed(3);
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toFixed(3)}`;
};

interface Props {
  dag: Dag; spec: AnalysisSpec; cfg: SimConfig; setup: TVSetup | { reason: string }; modelKey: string; advanced: boolean;
  onStrategies: (s: [Record<string, string>, Record<string, string>]) => void;
}

/** Sustained treatment strategies: identification, truth, and a Monte Carlo study of four estimators. */
export function TVPanel(p: Props) {
  const lab = (id: string) => p.dag.nodes.find((n) => n.id === id)?.label ?? id;
  const L = (s: string[]) => (s.length ? `{${s.map(lab).join(', ')}}` : 'nothing');
  const [res, setRes] = useState<TVResult | null>(null);
  const [resKey, setResKey] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [scale, setScale] = useState<Scale>('RD');
  const worker = useRef<Worker | null>(null);
  const runId = useRef(0);
  useEffect(() => () => worker.current?.terminate(), []);
  const ok = !('reason' in p.setup);
  const run = () => {
    if (!ok) return;
    worker.current?.terminate();
    worker.current = new Worker(new URL('../tvWorker.ts', import.meta.url), { type: 'module' });
    const id = ++runId.current, k = p.modelKey;
    setRunning(true); setError(null); setProgress(0);
    worker.current.onmessage = (e) => {
      const m = e.data;
      if (m.runId !== id) return;
      if (m.type === 'progress') setProgress(m.done);
      else if (m.type === 'done') { setRes(m.res); setResKey(k); setRunning(false); }
      else { setError(m.message); setRunning(false); }
    };
    worker.current.onerror = (e) => { if (runId.current === id) { setError(e.message || 'The worker failed.'); setRunning(false); } };
    worker.current.postMessage({ runId: id, dag: p.dag, spec: p.spec, cfg: p.cfg });
  };
  if (!ok) return (
    <div className="tv">
      <p className="small warn-text">{(p.setup as { reason: string }).reason}</p>
      {p.spec.strategies && <button className="btn small" onClick={() => p.onStrategies([{}, {}])}>Reset to always versus never treat</button>}
    </div>
  );
  const s = p.setup as TVSetup;
  const allOk = s.identified.every(Boolean);
  const yBinary = s.yBinary;
  const scales: Scale[] = yBinary ? ['RD', 'RR', 'OR'] : ['MD'];
  const sc = scales.includes(scale) ? scale : scales[0];
  const stale = res && resKey !== p.modelKey;
  return (
    <div className="tv">
      <p className="small">
        Compares two strategies: <b>{s.names[0]}</b> versus <b>{s.names[1]}</b>.{' '}
        <TermHelp id="time-varying" root={ROOT} />
      </p>
      <StrategyEditor {...p} setup={s} />
      {s.events.length > 0 && (
        <p className="small muted">
          {s.events.map(lab).join(', ')} {s.events.length > 1 ? 'are earlier occurrences' : 'is an earlier occurrence'} of {lab(p.dag.outcome!)}: once it happens, {lab(p.dag.outcome!)} = 1 and later exposures do not matter, so the person counts as following both strategies from then on.
        </p>
      )}
      {s.censor && (
        <p className="small muted">
          <RichText text={`${lab(p.dag.outcome!)} is not recorded when ${lab(s.censor)} = 0 (loss to follow-up). Both strategies also set ${lab(s.censor)} = 1: the g-methods model whether the outcome is recorded as one more time, which is inverse probability of censoring weighting for IPW [@robins2000].`} />
        </p>
      )}
      <div className={`verdict ${allOk ? 'ok' : 'bad'}`}>
        <div className="verdict-h"><span className="verdict-icon" aria-hidden>{allOk ? '✓' : '✗'}</span>
          <b>{allOk ? 'The g-formula identifies the effect of the strategies' : 'The strategies’ effect is not identified with these covariates'}</b></div>
        <ul className="small mediation-conds">
          {s.steps.map((st, k) => (
            <li key={st.node} className={s.identified[k] ? 'ok-text' : 'warn-text'}>
              {s.identified[k] ? '✓' : '✗'} {lab(st.node)}{st.censoring ? ' (outcome recorded)' : ''}: {s.identified[k] ? 'no open back-door path given' : 'a back-door path stays open given'} {L([...st.history, ...st.eventsBefore])}
            </li>
          ))}
        </ul>
        <p className="small muted">
          <RichText text="The history before each exposure is the earlier exposures, any earlier event, and every covariate (adjusted, or used by a strategy's rule) that neither that exposure nor a later one affects. At each time, the history must block every back-door path from that exposure to the outcome, with later exposures set by the strategy (the sequential back-door criterion) [@robins1986; @pearl1995]. Under a dynamic strategy, a later exposure set by a rule is caused only by the variable the rule reads, so the check is stricter [@dawid2010]." />
        </p>
      </div>
      <div className="run-bar">
        <button className="btn" onClick={run} disabled={running}>{running ? `Simulating… ${progress}/${p.cfg.reps}` : res ? 'Run again' : 'Run simulation'}</button>
        {scales.length > 1 && (
          <div className="seg scale-seg" role="group" aria-label="Scale">
            {scales.map((x) => <button key={x} aria-pressed={x === sc} onClick={() => setScale(x)}>{x}</button>)}
          </div>
        )}
        <span className="small muted">
          {p.cfg.reps} studies of {p.cfg.n.toLocaleString('en-US')} people, from the settings under Simulation.
          {(p.cfg.bootstrap ?? 0) > 1 && ` The bootstrap refits the g-formula and conventional models ${p.cfg.bootstrap} times per study, so a run can take a minute.`}
        </span>
      </div>
      {error && <p className="warn-text small">{error}</p>}
      {res && (
        <div className={stale ? 'stale' : ''}>
          {stale && <div className="stale-note small">The diagram or the settings changed, so these results are out of date.</div>}
          <p className="small">
            True {sc}: <b>{show(res.truth.marginal[sc], sc)}</b> ({res.truth.method === 'exact' ? 'exact' : `simulated, ± ${(1.96 * (res.truth.se[sc] ?? 0)).toFixed(3)}`}).
            On average {(100 * res.follow[0]).toFixed(1)}% of each sample followed strategy 1 and {(100 * res.follow[1]).toFixed(1)}% strategy 2. The crude comparison uses only these people; the others still inform the g-formula, IPW and LTMLE through the fitted models.
          </p>
          <div className="table-wrap"><table className="metrics">
            <thead><tr>
              <th>Estimator</th><th title="Mean estimate across studies">Mean</th><th title="Mean minus truth, ± Monte Carlo SE">Bias</th>
              <th title={`Value with an infinite sample (${res.limits.method === 'exact' ? 'exact' : '200,000 simulated people'})`}>Large-sample bias</th>
              <th title="Share of 95% intervals containing the truth">Coverage</th>
              {p.advanced && <th>Emp. SE</th>}{p.advanced && <th>Failed</th>}
            </tr></thead>
            <tbody>
              {TV_ESTIMATORS.map((e) => {
                const m = res.metrics.find((x) => x.estimator === e && x.scale === sc);
                const lim = res.limits.est.out[e].theta[sc];
                const lb = lim !== undefined ? lim - res.truth.marginal[sc]! : NaN;
                return (
                  <tr key={e}>
                    <td title={TV_INFO[e].name}>{TV_INFO[e].short}</td>
                    <td className="num">{m ? show(m.mean, sc) : 'NA'}</td>
                    <td className="num">{m ? (Number.isFinite(m.biasSe) ? `${biasText(m.bias, sc)} ± ${isRatio(sc) ? `${(100 * Math.exp(m.bias) * m.biasSe).toFixed(1)}%` : m.biasSe.toFixed(3)}` : biasText(m.bias, sc)) : 'NA'}</td>
                    <td className="num">{biasText(lb, sc)}</td>
                    <td className="num">{m?.coverage == null ? "n/a" : `${(100 * m.coverage).toFixed(1)}%`}</td>
                    {p.advanced && <td className="num">{m ? m.empSE.toFixed(3) : 'NA'}</td>}
                    {p.advanced && <td className="num">{m?.nFailed ?? 'NA'}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table></div>
          {(() => {
            const bad = res.metrics.filter((m) => m.scale === sc && m.nFailed > 0.05 * (m.nOk + m.nFailed));
            if (!bad.length) return null;
            return (
              <p className="small warn-text">
                {bad.map((m) => `${TV_INFO[m.estimator].short} failed in ${Math.round((100 * m.nFailed) / (m.nOk + m.nFailed))}%`).join('; ')} of
                the simulated studies (for example, a combination of history values in which nobody followed the strategy). Their bias and coverage describe
                only the studies where the fit worked, so they can look better or worse than the estimator really is. A larger sample
                {p.cfg.modelForm === 'saturated' ? ', or main-effects models under Advanced,' : ''} helps.
              </p>
            );
          })()}
          <p className="small muted">
            {res.bootstrap > 1
              ? `Standard errors: influence function for crude, IPW and LTMLE; a nonparametric bootstrap with ${res.bootstrap} resamples per study for the g-formula and conventional adjustment.`
              : 'Coverage needs a standard error: crude, IPW and LTMLE have one; the g-formula and conventional adjustment get one from the bootstrap (g-comp bootstrap under Simulation, Advanced mode).'}{' '}
            Models are {p.cfg.modelForm === 'saturated' ? 'saturated where every history variable is binary' : 'main effects (logistic or linear)'}; IPW weights {p.cfg.truncate ? `are truncated at the ${100 * p.cfg.truncate}th and ${100 - 100 * p.cfg.truncate}th percentiles` : 'are not truncated'}.
            {res.meanMaxWeight !== null && ` The largest IPW weight averaged ${res.meanMaxWeight.toFixed(1)}.`}
          </p>
          <ul className="small">
            {TV_ESTIMATORS.map((e) => <li key={e}><b>{TV_INFO[e].short}.</b> <RichText text={TV_INFO[e].note} /></li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Two strategies, one rule per exposure time. */
function StrategyEditor(p: Props & { setup: TVSetup }) {
  const lab = (id: string) => p.dag.nodes.find((n) => n.id === id)?.label ?? id;
  const g = indexGraph(p.dag);
  const ex = p.setup.exposures;
  const get = (s: 0 | 1, a: string) => ruleOf(p.spec, s, a);
  const set = (s: 0 | 1, a: string, r: string) => {
    const cur: [Record<string, string>, Record<string, string>] = [{ ...(p.spec.strategies?.[0] ?? {}) }, { ...(p.spec.strategies?.[1] ?? {}) }];
    cur[s][a] = r;
    p.onStrategies(cur);
  };
  const options = (k: number) => {
    // The same conditions tvSetup checks: measured, binary, and affected by neither this exposure,
    // a later one, nor the outcome.
    const now = ex.slice(k).map((b) => descendants(g, b));
    const dY = p.dag.outcome ? descendants(g, p.dag.outcome) : new Set<string>();
    const vars = p.dag.nodes.filter((n) => n.kind === 'binary' && !n.unobserved && !n.missingOf && n.id !== p.dag.outcome && !dY.has(n.id)
      && !ex.slice(k).includes(n.id) && !now.some((d) => d.has(n.id)) && !p.setup.events.includes(n.id));
    return [
      { v: '1', t: 'treat (1)' }, { v: '0', t: 'do not treat (0)' },
      ...vars.flatMap((n) => [{ v: `if:${n.id}`, t: `treat if ${n.label} = 1` }, { v: `ifnot:${n.id}`, t: `treat if ${n.label} = 0` }]),
    ];
  };
  return (
    <div className="table-wrap"><table className="metrics strategies">
      <thead><tr><th>Exposure</th><th>Strategy 1</th><th>Strategy 2</th></tr></thead>
      <tbody>
        {ex.map((a, k) => (
          <tr key={a}>
            <td>{lab(a)}</td>
            {([0, 1] as const).map((s) => (
              <td key={s}>
                <select aria-label={`Strategy ${s + 1} at ${lab(a)}`} value={get(s, a)} onChange={(e) => set(s, a, e.target.value)}>
                  {options(k).map((o) => <option key={o.v} value={o.v}>{o.t}</option>)}
                </select>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}
