import { useEffect, useRef, useState } from 'react';
import type { Analysis } from '../engine/graph';
import type { PathBias, SetComparison, SetRow } from '../engine/diagnostics';
import { eValue, type Sensitivity } from '../engine/sensitivity';
import type { MediationCheck, MediationEstimate, MediationValues } from '../engine/mediation';
import { optimalSet } from '../engine/covariates';
import type { identificationScan } from '../engine/identification';
import { exactEligible, exactReason } from '../engine/exact';
import type { AnalysisSpec, Dag, Scale, SimConfig } from '../engine/types';
import { RichText } from '../../shared/Cite';
import { TermHelp } from '../../shared/TermHelp';

interface Props {
  dag: Dag;
  spec: AnalysisSpec;
  cfg: SimConfig;
  analysis: Analysis;
  /** Changes whenever anything that affects the diagnostics changes. */
  modelKey: string;
  canRun: boolean;
  onHighlight: (edgeIds: string[] | null) => void;
  onApplySet: (set: string[]) => void;
}

interface MediationRes { m: string; truth: MediationValues & { method: 'exact' | 'simulated'; se?: { nde: number; nie: number } }; check: MediationCheck; est: MediationEstimate | null }
interface Res { paths: PathBias; sets: SetComparison; bounds: Sensitivity | { reason: string }; mediation: MediationRes | null; ident: ReturnType<typeof identificationScan> }

const isRatio = (s: Scale) => s === 'RR' || s === 'OR';
const ROOT = '../../';

function biasText(b: number | undefined, s: Scale): string {
  if (b === undefined || !Number.isFinite(b)) return 'NA';
  if (isRatio(s)) {
    const pct = Math.round(100 * (Math.exp(b) - 1));
    return `${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(pct)}%`;
  }
  const r = +b.toFixed(3);
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toFixed(3)}`;
}
/** Monte Carlo SE of a bias. On ratio scales the bias is shown as a percent, so the SE is converted to percentage points (delta method). */
const seText = (se: number | undefined, s: Scale, b?: number) => (se === undefined || !Number.isFinite(se) ? '' : isRatio(s) ? ` ± ${(100 * Math.exp(b ?? 0) * se).toFixed(1)}%` : ` ± ${se.toFixed(3)}`);

/** Candidate sets: the current one, every minimal set, and the optimal set when it is measured. */
export function candidateSets(dag: Dag, spec: AnalysisSpec, analysis: Analysis): { set: string[]; tags: SetRow['tags'] }[] {
  const out = new Map<string, { set: string[]; tags: SetRow['tags'] }>();
  const keyOf = (s: string[]) => [...s].sort().join('|');
  const add = (s: string[], tag: SetRow['tags'][number]) => {
    const k = keyOf(s);
    const cur = out.get(k) ?? { set: [...s], tags: [] };
    if (!cur.tags.includes(tag)) cur.tags.push(tag);
    out.set(k, cur);
  };
  add(spec.adjust, 'current');
  for (const s of analysis.minimalSets.slice(0, 10)) add(s, 'minimal');
  const o = optimalSet(dag, spec.selectOn);
  if (o.set && !o.unmeasured.length) add(o.set, 'optimal');
  return [...out.values()];
}

export function DiagnosticsPanel(p: Props) {
  const [res, setRes] = useState<Res | null>(null);
  const [resKey, setResKey] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scalePref, setScale] = useState<Scale>('RR');
  const worker = useRef<Worker | null>(null);
  const runId = useRef(0);
  const yBinary = p.dag.nodes.find((n) => n.id === p.dag.outcome)?.kind === 'binary';
  const scales: Scale[] = yBinary ? ['RD', 'RR', 'OR'] : ['MD'];
  const scale = scales.includes(scalePref) ? scalePref : scales[0];
  const exact = exactEligible(p.dag);

  const run = () => {
    if (!p.canRun) return;
    worker.current?.terminate();
    worker.current = new Worker(new URL('../diagWorker.ts', import.meta.url), { type: 'module' });
    const id = ++runId.current;
    const k = p.modelKey;
    setRunning(true); setError(null);
    worker.current.onmessage = (e) => {
      const m = e.data;
      if (m.runId !== id) return;
      if (m.type === 'done') { setRes(m.res); setResKey(k); }
      else setError(m.message);
      setRunning(false);
    };
    worker.current.postMessage({ runId: id, dag: p.dag, spec: p.spec, cfg: p.cfg, sets: candidateSets(p.dag, p.spec, p.analysis) });
  };
  useEffect(() => () => worker.current?.terminate(), []);
  // Exact diagnostics take milliseconds, so keep them current once they have been run.
  useEffect(() => {
    if (!exact || resKey === null || resKey === p.modelKey) return;
    const t = window.setTimeout(run, 300);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.modelKey, exact]);

  const stale = res !== null && resKey !== p.modelKey;
  const lab = (id: string) => p.dag.nodes.find((n) => n.id === id)?.label ?? id;
  const setText = (s: string[]) => (s.length ? `{${s.map(lab).join(', ')}}` : '∅');

  return (
    <div className="diagnostics">
      <div className="run-bar">
        <button className="btn" onClick={run} disabled={!p.canRun || running}>{running ? 'Computing…' : res ? 'Recompute' : 'Run diagnostics'}</button>
        {scales.length > 1 && (
          <div className="seg scale-seg" role="group" aria-label="Diagnostics scale">
            {scales.map((s) => <button key={s} aria-pressed={s === scale} onClick={() => setScale(s)}>{s}</button>)}
          </div>
        )}
      </div>
      {!res && !running && (
        <p className="small muted">
          Uses the numbers in the causal model to show how much bias each open path carries and how precise each valid
          adjustment set is. {exact ? `Here ${exactReason(p.dag)}, so this is exact and fast.` : `Here ${exactReason(p.dag)}, so this simulates 200,000 people and takes a few seconds.`}
        </p>
      )}
      {error && <p className="warn-text small">Diagnostics failed: {error}</p>}
      {res && (
        <div className={stale ? 'stale' : ''}>
          {stale && !running && <div className="stale-note small">The diagram changed, so these diagnostics are out of date.</div>}
          <PathTable r={res.paths} scale={scale} onHighlight={p.onHighlight} />
          <SetTable r={res.sets} scale={scale} setText={setText} current={p.spec.adjust} onApplySet={p.onApplySet} />
          {yBinary && <SensitivityBlock r={res} current={p.spec.adjust} lab={lab} setText={setText} />}
          {res.mediation ? <MediationBlock r={res.mediation} yBinary={yBinary} lab={lab} setText={setText} adjust={p.spec.adjust} exposure={lab(p.dag.exposure!)} />
            : <p className="small muted">To split the effect into a direct and an indirect part, select a variable on a causal path from the exposure and tick "Split the effect".</p>}
          <IdentBlock r={res.ident} lab={lab} valid={p.analysis.valid} diff={yBinary ? 'RD' : 'MD'} />
        </div>
      )}
    </div>
  );
}

function PathTable({ r, scale, onHighlight }: { r: PathBias; scale: Scale; onHighlight: (e: string[] | null) => void }) {
  const exact = r.method === 'exact';
  const tiny = isRatio(scale) ? 1e-3 : 1e-4;
  const all = r.rows.find((x) => x.kind === 'all')!;
  const none = r.rows.find((x) => x.kind === 'none')!;
  const paths = r.rows.filter((x) => x.kind === 'path');
  const sig = (row: typeof all) => {
    const b = row.bias?.[scale];
    if (b === undefined) return false;
    const se = row.biasSe?.[scale] ?? 0;
    return Math.abs(b) > Math.max(tiny, 3 * se);
  };
  const label = { all: 'The model as drawn', none: 'No non-causal path' } as const;
  return (
    <div className="diag-block">
      <h4>Bias by path <TermHelp id="bias-by-path" root={ROOT} /></h4>
      <div className="metrics-wrap">
        <table className="metrics">
          <thead><tr><th>Open non-causal paths</th><th title={isRatio(scale) ? 'Large-sample bias as a ratio of the estimate to the truth' : 'Large-sample bias'}>Bias{exact ? '' : ' ± SE'}</th></tr></thead>
          <tbody onMouseLeave={() => onHighlight(null)}>
            {r.rows.map((row, i) => (
              <tr key={i} onMouseEnter={() => onHighlight(row.edgeIds ?? null)} className={row.kind === 'path' ? 'path-row' : ''}>
                <td className={row.kind === 'path' ? 'mono' : ''}>{row.kind === 'path' ? `Only ${row.path}` : label[row.kind]}</td>
                <td className={`num ${sig(row) ? 'bias-flag' : ''}`} title={row.note}>{row.bias ? `${biasText(row.bias[scale], scale)}${exact ? '' : seText(row.biasSe?.[scale], scale, row.bias[scale])}` : 'NA'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {r.truncated && <p className="small muted">Only the first 8 open paths are listed.</p>}
      <p className="small muted">
        Each path row keeps the arrows on causal paths and on that one path, sets every other arrow to zero, and recomputes both the
        truth and the analysis{exact ? ' exactly' : ' with AIPW in 200,000 simulated people'}. Outside linear models, bias does not in general add
        across paths, so the rows need not sum to the first one. Arrows from a path's variables that lie on no open path, such as the arrow to an adjusted proxy, are kept.
      </p>
      {paths.length === 0 && !sig(all) && <p className="small">No non-causal path is open, and the analysis converges to the truth.</p>}
      {sig(none) && (
        <p className="small explain">
          With every non-causal arrow removed, {biasText(none.bias![scale], scale)} bias remains. It does not come from a non-causal path:
          it comes from {exact ? 'adjusting for or selecting on a variable the exposure affects, or, with selection, from effect modification by the selected variables' : 'adjusting for or selecting on a variable the exposure affects, from effect modification by selected variables, or from the main-effects working models'}.
        </p>
      )}
    </div>
  );
}

function SetTable({ r, scale, setText, current, onApplySet }: { r: SetComparison; scale: Scale; setText: (s: string[]) => string; current: string[]; onApplySet: (s: string[]) => void }) {
  const exact = r.method === 'exact';
  const valid = r.rows.filter((x) => x.valid && x.se?.[scale] !== undefined);
  const best = valid.length ? Math.min(...valid.map((x) => x.se![scale]!)) : NaN;
  const cur = [...current].sort().join('|');
  const tagName = { current: 'current', minimal: 'minimal', optimal: 'optimal' } as const;
  return (
    <div className="diag-block">
      <h4>Compare adjustment sets <TermHelp id="optimal-set" root={ROOT} /></h4>
      <div className="metrics-wrap">
        <table className="metrics">
          <thead>
            <tr>
              <th>Set</th>
              <th title="The diagram says the set is sufficient">Valid</th>
              <th title="Large-sample bias against the true marginal effect">Bias</th>
              <th title={`Smallest large-sample SE for an estimator adjusting for this set, at n = ${r.n}${isRatio(scale) ? ', on the log scale' : ''}`}>SE{isRatio(scale) ? ' (log)' : ''}</th>
              <th title="Variance relative to the most precise valid set; 1.25 means 25% more variance, or 25% more people needed for the same precision">Rel. variance</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {r.rows.map((row) => {
              const se = row.se?.[scale];
              const isCur = [...row.set].sort().join('|') === cur;
              return (
                <tr key={row.set.join('|') || 'empty'}>
                  <td className="mono">{setText(row.set)} <span className="muted small">{row.tags.map((t) => tagName[t]).join(', ')}</span></td>
                  <td className="num">{row.valid ? <span className="ok-text">yes</span> : <span className="warn-text">no</span>}</td>
                  <td className="num">{row.bias ? `${biasText(row.bias[scale], scale)}${exact ? '' : seText(row.biasSe?.[scale], scale, row.bias[scale])}` : 'NA'}</td>
                  <td className="num">{se === undefined ? <span className="muted" title="Some combination of this set has no exposed or no unexposed people">NA</span> : se.toFixed(3)}</td>
                  <td className="num">{row.valid && se !== undefined && Number.isFinite(best) ? ((se / best) ** 2).toFixed(2) : ''}</td>
                  <td>{!isCur && <button className="btn small" onClick={() => onApplySet(row.set)}>Use</button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="small muted">
        <RichText text={`The SE is the smallest any estimator that adjusts for the set without a parametric model can reach, the variance of its efficient influence function [@hahn1998]. AIPW with correct models reaches it in large samples. Valid sets can differ a lot in precision: causes of the outcome reduce the SE, and variables that affect only the exposure increase it [@brookhart2006; @henckel2022].${exact ? '' : ' Here it is estimated from AIPW in 200,000 simulated people, so it also reflects the working models.'}`} />
        {r.rows.some((x) => x.extremeWeights) && <> Some propensity scores for {r.rows.filter((x) => x.extremeWeights).map((x) => setText(x.set)).join(', ')} are below 0.01 or above 0.99. The variance then depends on rare people with huge weights, so the simulated SE varies from seed to seed and is usually too small.</>}
      </p>
    </div>
  );
}

/** E-value of the large-sample estimate, and the bounding factor checked against the actual confounder. */
function SensitivityBlock({ r, current, lab, setText }: { r: Res; current: string[]; lab: (id: string) => string; setText: (s: string[]) => string }) {
  const cur = [...current].sort().join('|');
  const row = r.sets.rows.find((x) => [...x.set].sort().join('|') === cur);
  const tRR = r.sets.truth.RR;
  if (!row?.bias?.RR || tRR === undefined) return null;
  const obs = Math.exp(row.bias.RR + tRR), truth = Math.exp(tRR);
  const e = eValue(obs);
  const b = r.bounds;
  const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '∞');
  const cText = (c: Record<string, number>) => Object.entries(c).map(([k, v]) => `${lab(k)} = ${v}`).join(', ') || 'everyone';
  return (
    <div className="diag-block">
      <h4>Sensitivity to unmeasured confounding <TermHelp id="e-value" root={ROOT} /></h4>
      <p className="small">
        {current.length ? <>Adjusting for {setText(current)}, the</> : <>Without adjustment, the</>} analysis converges to RR {f2(obs)} (the truth is {f2(truth)}). Its E-value is <b>{f2(e)}</b>:
        an unmeasured confounder associated with both {setText(current) === '∅' ? 'the exposure and the outcome' : 'the exposure and the outcome, given the adjustment set,'} by a
        risk ratio of {f2(e)} each could move it to 1. A confounder with both associations weaker than that could not, although one with a
        stronger association on one side and a weaker one on the other could. <RichText text="The E-value is defined for the risk ratio within strata of the measured covariates; here it is applied to the marginal estimate, so read it as approximate [@vanderweele2017]." />
      </p>
      {'reason' in b ? (
        <p className="small muted">{b.reason}</p>
      ) : (
        <>
          <p className="small">
            <RichText text={`Here the unmeasured confounding comes from ${b.U.map(lab).join(', ')}. Within each stratum of the adjustment set, its actual strength gives the bounding factor B, which caps how far the observed risk ratio can be from the true one [@ding2016].`} />
          </p>
          <div className="metrics-wrap">
            <table className="metrics">
              <thead>
                <tr>
                  <th>Stratum</th>
                  <th title="Observed risk ratio in this stratum">Observed</th>
                  <th title="True causal risk ratio in this stratum">True</th>
                  <th title="Largest ratio of P(U = u) between exposed and unexposed">RR<sub>AU</sub></th>
                  <th title="Largest ratio of the outcome risk across values of U, within an exposure level">RR<sub>UY</sub></th>
                  <th title="B = RR_AU·RR_UY / (RR_AU + RR_UY − 1): the observed RR can be at most B times the true one (or 1/B)">B</th>
                  <th title="E-value of the actual bias, observed / true">E-value of bias</th>
                </tr>
              </thead>
              <tbody>
                {b.strata.slice(0, 8).map((s, i) => (
                  <tr key={i}>
                    <td>{cText(s.c)} <span className="muted">({(100 * s.share).toFixed(0)}%)</span></td>
                    <td className="num">{f2(s.observed)}</td>
                    <td className="num">{f2(s.truth)}</td>
                    <td className="num">{f2(s.rrEU)}</td>
                    <td className="num">{f2(s.rrUD)}</td>
                    <td className="num">{f2(s.bound)}</td>
                    <td className="num">{f2(s.eBias)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small muted">
            The bias ratio (observed / true) lies between 1/B and B, which DAGgl checks in every stratum. The E-value of the bias is the equal strength
            of both associations that would produce it; the actual confounder can reach it with one association weaker and the other stronger.
            These checks are conditional on the adjustment set, as the bound is.
          </p>
        </>
      )}
    </div>
  );
}

function MediationBlock({ r, yBinary, lab, setText, adjust, exposure }: { r: MediationRes; yBinary: boolean; lab: (id: string) => string; setText: (s: string[]) => string; adjust: string[]; exposure: string }) {
  const M = lab(r.m);
  const t = r.truth, e = r.est;
  const d = (x: number) => (Number.isFinite(x) ? `${x >= 0 ? '' : '−'}${Math.abs(x).toFixed(3)}` : 'NA');
  const q = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : 'NA');
  const exact = t.method === 'exact';
  const diff = yBinary ? 'RD' : 'MD';
  const rows: { name: string; title: string; tD: number; eD?: number; tR?: number; eR?: number }[] = [
    { name: 'Total effect', title: 'E[Y(1)] − E[Y(0)]', tD: t.y1 - t.y0, eD: e ? e.y1 - e.y0 : undefined, tR: t.y1 / t.y0, eR: e ? e.y1 / e.y0 : undefined },
    { name: 'Natural direct effect', title: `E[Y(1, ${M}(0))] − E[Y(0)]: the effect of ${exposure} with ${M} kept at the value it would take without exposure`, tD: t.y10 - t.y0, eD: e ? e.y10 - e.y0 : undefined, tR: t.y10 / t.y0, eR: e ? e.y10 / e.y0 : undefined },
    { name: 'Natural indirect effect', title: `E[Y(1)] − E[Y(1, ${M}(0))]: the effect of moving ${M} from its unexposed to its exposed value, with ${exposure} = 1`, tD: t.y1 - t.y10, eD: e ? e.y1 - e.y10 : undefined, tR: t.y1 / t.y10, eR: e ? e.y1 / e.y10 : undefined },
  ];
  if (t.cde) {
    rows.push({ name: `Controlled direct effect, ${M} = 0`, title: `E[Y(1, ${M} = 0)] − E[Y(0, ${M} = 0)]`, tD: t.cde.m0[1] - t.cde.m0[0], tR: t.cde.m0[1] / t.cde.m0[0] });
    rows.push({ name: `Controlled direct effect, ${M} = 1`, title: `E[Y(1, ${M} = 1)] − E[Y(0, ${M} = 1)]`, tD: t.cde.m1[1] - t.cde.m1[0], tR: t.cde.m1[1] / t.cde.m1[0] });
  }
  const pm = (t.y1 - t.y10) / (t.y1 - t.y0);
  return (
    <div className="diag-block">
      <h4>Mediation through {M} <TermHelp id="mediation" root={ROOT} /></h4>
      <div className="metrics-wrap">
        <table className="metrics">
          <thead>
            <tr>
              <th>Effect</th>
              <th title={exact ? 'Exact' : 'Simulated with common noise'}>True {diff}</th>
              {e && <th title={`Large-sample value of the mediation formula with covariates ${setText(adjust)}`}>Estimated {diff}</th>}
              {yBinary && <th>True RR</th>}
              {yBinary && e && <th>Estimated RR</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.name} title={row.title}>
                <td>{row.name}</td>
                <td className="num">{d(row.tD)}</td>
                {e && <td className={`num ${row.eD !== undefined && Math.abs(row.eD - row.tD) > 1e-4 ? 'bias-flag' : ''}`}>{row.eD === undefined ? '' : d(row.eD)}</td>}
                {yBinary && <td className="num">{row.tR === undefined ? '' : q(row.tR)}</td>}
                {yBinary && e && <td className="num">{row.eR === undefined ? '' : q(row.eR)}</td>}
              </tr>
            ))}
            {e && (
              <tr title={`What adjusting for ${M} in a regression estimates, standardized over ${M} and the covariates`}>
                <td>Adjusting for {M} instead</td>
                <td className="num muted">no single target</td>
                <td className="num">{d(e.adjustedForM)}</td>
                {yBinary && <td></td>}
                {yBinary && <td></td>}
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {Number.isFinite(pm) && Math.abs(t.y1 - t.y0) > 1e-6 && <p className="small">{pm >= 0 && pm <= 1 ? <>The natural indirect effect is {(100 * pm).toFixed(0)}% of the total effect on the {diff === 'RD' ? 'risk difference' : 'mean difference'} scale.</> : <>The natural direct and indirect effects have opposite signs, so a proportion mediated ({(100 * pm).toFixed(0)}%) is not meaningful here.</>}</p>}
      {!exact && t.se && <p className="small muted">True values are simulated from 400,000 people (SE about {t.se.nde.toFixed(4)} for the direct and {t.se.nie.toFixed(4)} for the indirect effect).</p>}
      <p className="small"><b>{r.check.identified ? 'Graphical conditions met' : 'Graphical conditions not met'}</b> with covariates {setText(adjust)}:</p>
      <ul className="small mediation-conds">
        {r.check.conditions.map((c, i) => <li key={i} className={c.ok ? 'ok-text' : 'warn-text'}>{c.ok ? '✓' : '✗'} <RichText text={c.text} /></li>)}
      </ul>
      {!e && <p className="small muted">The large-sample estimate needs {M} and every variable other than the outcome to be binary, with at most 14 binary variables.</p>}
      <p className="small muted">
        <RichText text={`The natural effects add up to the total effect on the difference scale and multiply to it on the ratio scale. They also assume no confounding of ${M} and the outcome across the two counterfactual worlds, which holds in this simulated model but cannot be checked in data. The controlled direct effects fix ${M} for everyone and differ from the natural direct effect when ${exposure} and ${M} interact. Adjusting for ${M} in a regression estimates neither in general, and it is biased when ${M} and the outcome share a cause that is not adjusted for [@robins1992; @cole2002].`} />
      </p>
    </div>
  );
}

/** Instruments and front-door variables found in the diagram, with their exact large-sample values. */
function IdentBlock({ r, lab, valid, diff }: { r: ReturnType<typeof identificationScan>; lab: (id: string) => string; valid: boolean; diff: string }) {
  if (!r.iv.length && !r.fd.length) return null;
  const f = (x: number) => (Number.isFinite(x) ? x.toFixed(3) : 'n/a');
  return (
    <div className="diag-block">
      <h4>Other routes to the effect</h4>
      <p className="small muted">
        {valid ? 'An adjustment set already identifies the effect; these are alternatives that do not need one.' : 'No measured adjustment set identifies the effect, but these designs might.'}
      </p>
      {r.iv.map((x) => (
        <div key={x.z} className="small ident-item">
          <b>{lab(x.z)} as an instrument.</b>{' '}
          <RichText text={`The Wald ratio converges to ${f(x.wald)}. ${x.valid ? `That is the average effect among compliers, the ${(100 * x.compliers).toFixed(1)}% of people whose exposure follows ${lab(x.z)} [@angrist1996; @hernan2006iv].` : `The true effect among compliers is ${f(x.late)}.`} The average effect in everyone is ${f(x.ate)} (${diff}).`} />
          <ul className="mediation-conds">{x.conditions.map((c, i) => <li key={i} className={c.ok ? 'ok' : 'bad'}>{c.ok ? '✓' : '✗'} {c.text}</li>)}</ul>
        </div>
      ))}
      {r.fd.map((x) => (
        <div key={x.m} className="small ident-item">
          <b>Front door through {lab(x.m)}.</b>{' '}
          <RichText text={`${x.conditions.map((c) => c.text).join(' ')} The front-door formula gives ${x.est ? f(x.est.y1 - x.est.y0) : 'n/a'}; the true ${diff} is ${f(x.truth.y1 - x.truth.y0)} [@pearl2009].`} />
        </div>
      ))}
    </div>
  );
}
