import { useEffect, useRef, useState } from 'react';
import type { Metric, SimResult } from '../engine/simulate';
import type { Dag, DagNode, EstimatorId, ModelForm, Scale, SimConfig } from '../engine/types';
import { seSp } from '../engine/scales';
import { ALL_ESTIMATORS, ESTIMATOR_INFO } from '../state';
import { RichText } from '../../shared/Cite';
import { exactEligible, exactReason } from '../engine/exact';
import type { Truth } from '../engine/simulate';
import type { ModelCheck } from '../engine/modelcheck';

interface Props {
  dag: Dag;
  result: SimResult | null;
  running: boolean;
  progress: number;
  stale: boolean;
  error: string | null;
  cfg: SimConfig;
  live: boolean;
  advanced: boolean;
  canRun: boolean;
  /** The graph says the adjustment set is valid (no open biasing paths). */
  graphValid: boolean;
  /** Current adjustment set (for the model-form option). */
  adjust: string[];
  /** Covariates of the IPCW observation model, and whether they make the weights remove the bias. */
  obsCov: { W: string[]; sufficient: boolean } | null;
  /** Variables whose arrows give risks outside 0 to 1; the simulation cannot run. */
  invalid: { id: string; label: string }[];
  onSelectNode: (id: string) => void;
  onRun: () => void;
  onLive: (v: boolean) => void;
  onCfg: (patch: Partial<SimConfig>) => void;
}

const SCALE_NAME: Record<Scale, string> = { RD: 'Risk difference', RR: 'Risk ratio', OR: 'Odds ratio', MD: 'Mean difference' };
const isRatio = (s: Scale) => s === 'RR' || s === 'OR';

export function ResultsPanel(p: Props) {
  const [scalePref, setScale] = useState<Scale>('RR');
  const [truthInfo, setTruthInfo] = useState(false);
  const satOk = p.adjust.length <= 8 && p.adjust.every((z) => p.dag.nodes.find((n) => n.id === z)?.kind === 'binary');
  const exactHere = p.dag.exposure && p.dag.outcome ? exactEligible(p.dag) : false;
  const r = p.result;
  const scale: Scale = r ? (r.scales.includes(scalePref) ? scalePref : r.scales[0]) : scalePref;
  const rows = r ? r.metrics.filter((m) => m.scale === scale) : [];
  const exposure = p.dag.nodes.find((n) => n.id === p.dag.exposure)?.label ?? 'A';

  return (
    <div className="results">
      <div className="run-bar">
        <button className="btn primary" onClick={p.onRun} disabled={!p.canRun || p.running}>
          {p.running ? 'Simulating…' : 'Run simulation'}
        </button>
        <label className="small live">
          <input type="checkbox" checked={p.live} onChange={(e) => p.onLive(e.target.checked)} /> Re-run on every change
        </label>
        {r && r.scales.length > 1 && (
          <div className="seg scale-seg" role="group" aria-label="Effect scale">
            {r.scales.map((s) => (
              <button key={s} aria-pressed={s === scale} onClick={() => setScale(s)}>{s}</button>
            ))}
          </div>
        )}
      </div>
      {p.running && <div className="progress"><div style={{ width: `${(100 * p.progress) / p.cfg.reps}%` }} /></div>}

      {p.advanced && (
        <div className="cfg-grid">
          <label>Sample size per study<IntInput value={p.cfg.n} lo={50} hi={50000} step={50} onChange={(n) => p.onCfg({ n })} /></label>
          <label>Simulated studies<IntInput value={p.cfg.reps} lo={10} hi={2000} step={10} onChange={(reps) => p.onCfg({ reps })} /></label>
          <label>Seed<input type="number" value={p.cfg.seed} onChange={(e) => p.onCfg({ seed: clampInt(e.target.value, 0, 2 ** 31) })} /></label>
          <label title={exactHere ? `Here ${exactReason(p.dag)}, so the truth is computed exactly and this setting is not used` : 'People simulated to compute the true effect; more people narrow its interval but slow each run'}>
            Truth population{exactHere && <span className="muted"> (exact here)</span>}
            <select value={p.cfg.truthN ?? 200000} disabled={exactHere} onChange={(e) => p.onCfg({ truthN: +e.target.value })}>
              <option value="200000">200,000 people</option>
              <option value="500000">500,000 people</option>
              <option value="1000000">1,000,000 people</option>
            </select>
          </label>
          <label title={satOk ? 'Saturated models give every combination of the adjustment variables its own parameter, so they cannot be misspecified' : 'Saturated models need every adjustment variable to be binary (at most 8)'}>
            Outcome and propensity models
            <select value={satOk ? p.cfg.modelForm ?? 'main' : 'main'} disabled={!satOk} onChange={(e) => p.onCfg({ modelForm: e.target.value as ModelForm })}>
              <option value="main">Main effects</option>
              <option value="saturated">Saturated</option>
            </select>
          </label>
          <label title="Applies to the IPTW and IPTW + IPCW rows only; AIPW uses the untruncated propensity score">IPTW weight truncation
            <select value={p.cfg.truncate ?? ''} onChange={(e) => p.onCfg({ truncate: e.target.value ? +e.target.value : null })}>
              <option value="">None</option>
              <option value="0.01">1st / 99th pct</option>
              <option value="0.05">5th / 95th pct</option>
            </select>
          </label>
          <label>g-comp bootstrap
            <select value={p.cfg.bootstrap ?? 0} onChange={(e) => p.onCfg({ bootstrap: +e.target.value })}>
              <option value="0">Off</option>
              <option value="100">100 resamples</option>
              <option value="200">200 resamples</option>
              <option value="500">500 resamples</option>
            </select>
          </label>
          <fieldset>
            <legend>Estimators</legend>
            {ALL_ESTIMATORS.filter((e) => e !== 'ipcw' || p.dag.nodes.some((n) => n.missingOf)).map((e) => (
              <label key={e} className="chk">
                <input
                  type="checkbox"
                  checked={p.cfg.estimators.includes(e)}
                  onChange={() => {
                    const has = p.cfg.estimators.includes(e);
                    const next = has ? p.cfg.estimators.filter((x) => x !== e) : ALL_ESTIMATORS.filter((x) => x === e || p.cfg.estimators.includes(x));
                    if (next.length) p.onCfg({ estimators: next });
                  }}
                />
                {ESTIMATOR_INFO[e].short}
              </label>
            ))}
          </fieldset>
        </div>
      )}

      {p.invalid.length > 0 && (
        <p className="warn-text small invalid-note">
          The arrows into{' '}
          {p.invalid.map((n, k) => (
            <span key={n.id}>{k > 0 && (k === p.invalid.length - 1 ? ' and ' : ', ')}<button className="link-btn" onClick={() => p.onSelectNode(n.id)}>{n.label}</button></span>
          ))}{' '}
          give risks outside 0 to 1, so the model is not valid. Select {p.invalid.length > 1 ? 'each one' : 'it'} to see the fixes, then run.
        </p>
      )}
      {p.error && <p className="warn-text small">Simulation failed: {p.error}</p>}
      {!r && !p.running && !p.error && (
        <p className="muted small">
          Each run draws {p.cfg.reps} independent studies of n = {p.cfg.n} from the causal model above, applies each estimator,
          and compares the estimates with the true causal effect computed from counterfactuals.
        </p>
      )}

      {r && (
        <div className={`result-body ${p.stale ? 'stale' : ''}`}>
          {p.stale && !p.running && <div className="stale-note small">The diagram or the settings changed, so these results are out of date.</div>}
          <p className="truth-line">
            True marginal effect: <b>{SCALE_NAME[scale]} = {fmt(r.truth.marginal[scale]!, scale)}</b>{' '}
            <TruthPrecision truth={r.truth} theta={r.truth.marginal[scale]!} se={r.truth.se[scale]} scale={scale} />
            <InfoButton open={truthInfo} onToggle={() => setTruthInfo((v) => !v)} label="How the true effect is computed" />
            <span className="small muted">
              {' '}The {r.scales.length > 1 ? 'risk' : 'mean'} is {r.truth.mu1.toFixed(3)} under do({exposure}=1) and {r.truth.mu0.toFixed(3)} under do({exposure}=0).
            </span>
          </p>
          {truthInfo && <TruthInfo truth={r.truth} dag={p.dag} exposure={exposure} />}
          {r.truth.selected && (
            <p className="truth-line small">
              <span className="sel-label">Effect in the selected population:</span>{' '}
              <b>{SCALE_NAME[scale]} = {fmt(r.truth.selected.marginal[scale]!, scale)}</b>{' '}
              <TruthPrecision truth={r.truth} theta={r.truth.selected.marginal[scale]!} se={r.truth.selectedSe[scale]} scale={scale} />
              <span className="muted">. Bias below is measured against the source-population effect.</span>
            </p>
          )}
          {r.truth.byModifier && <ModifierTable r={r} dag={p.dag} />}
          <IntervalPlot rows={rows} scale={scale} marginal={r.truth.marginal[scale]!} selected={r.truth.selected?.marginal[scale]} />
          <MetricsTable rows={rows} scale={scale} advanced={p.advanced} />
          {rows.some((m) => m.nFailed > 0.05 * (m.nOk + m.nFailed)) && (
            <p className="small warn-text">
              {rows.filter((m) => m.nFailed > 0.05 * (m.nOk + m.nFailed)).map((m) => `${ESTIMATOR_INFO[m.estimator].short} failed in ${Math.round((100 * m.nFailed) / (m.nOk + m.nFailed))}%`).join('; ')} of
              the simulated studies (for example, a stratum with no exposed or no unexposed people). Their bias and coverage describe only the studies where
              the fit worked, so they can look better or worse than the estimator really is. A larger sample size helps.
            </p>
          )}
          {p.obsCov && rows.some((m) => m.estimator === 'ipcw') && (
            <p className={`small ${p.obsCov.sufficient ? 'muted' : 'warn-text'}`}>
              {p.obsCov.sufficient
                ? (p.obsCov.W.length
                  ? `IPTW + IPCW models being a complete case on ${p.obsCov.W.map((w) => p.dag.nodes.find((n) => n.id === w)?.label ?? w).join(', ')}: given ${p.obsCov.W.length > 1 ? 'these variables' : 'this variable'}, being a complete case does not depend on the exposure, the outcome or the adjustment set.`
                  : 'Being a complete case does not depend on the exposure, the outcome or the adjustment set, so IPTW + IPCW gives every complete case the same observation weight.')
                : 'No set of variables recorded for everyone makes being a complete case independent of the exposure, the outcome and the adjustment set, so the diagram gives no guarantee that IPTW + IPCW removes bias from the missing data.'}
            </p>
          )}
          {p.graphValid && !p.stale && rows.some((m) => m.estimator !== 'crude' && biasFlag(m)) && (
            <p className="small explain">
              {r.truth.selected ? (
                <RichText text="The diagram says no biasing path is open, yet some estimates miss the source-population effect. With selection on pre-exposure variables, one reason is expected: the marginal effect in the selected sample (purple line) differs from that in the source population when the effect varies across the selected covariates [@lu2022]. Estimates that also miss the purple line point to the models or the sample size (see the notes below)." />
              ) : (
                <>The diagram says no biasing path is open, so this bias is not confounding or collider bias. It comes from the estimators' models, from weight truncation, from a regression target that differs from the marginal effect, or from the finite sample size; the notes below separate these.</>
              )}
            </p>
          )}
          <ProxyNote r={r} dag={p.dag} graphValid={p.graphValid} />
          <ModelCheckNote r={r} dag={p.dag} scale={scale} graphValid={p.graphValid} />
          {r.adjust.length === 0 && rows.some((m) => m.estimator === 'gcomp' || m.estimator === 'iptw' || m.estimator === 'aipw') && (
            <p className="small muted">With no adjustment set, g-comp, IPTW and AIPW reduce to the crude comparison, so their estimates match the Crude row.</p>
          )}
          {r.config.estimators.includes('gcomp') && (
            <p className="small muted">
              {(r.config.bootstrap ?? 0) > 1
                ? <RichText text={`g-comp standard errors come from a nonparametric bootstrap with ${r.config.bootstrap} resamples per study [@snowden2011; @hernan2020].`} />
                : <RichText text="DAGgl computes g-comp standard errors only by bootstrap, so its coverage needs one [@snowden2011]. Turn it on under Advanced; it makes each run several seconds slower." />}
            </p>
          )}
          {scale === 'OR' && r.adjust.length > 0 && rows.some((m) => m.estimator === 'regression' && m.targetKind === 'marginal') && (
            <p className="small muted">
              <RichText text={`The adjustment set contains a variable that ${exposure} affects, so the regression has no conditional target defined by a randomized trial. Its odds ratio is compared with the marginal one, and part of the gap is non-collapsibility, not bias [@greenland1999collapse].`} />
            </p>
          )}
          {r.config.estimators.includes('regression') && scale !== 'OR' && scale !== 'MD' && (
            <p className="small muted">Outcome regression estimates a conditional odds ratio; switch to the OR scale to see it.</p>
          )}
          <p className="small muted">
            Based on {r.config.reps} simulated studies of n = {r.config.n}
            {r.meanAnalyzedN < r.config.n - 0.5 && <> (on average {Math.round(r.meanAnalyzedN)} analyzed after selection)</>}
            , seed {r.config.seed}, run in {(r.elapsedMs / 1000).toFixed(1)} s. {r.truth.method === 'exact' ? 'The truth is exact.' : `The truth is simulated from ${r.truth.n.toLocaleString('en-US')} people.`}
            {' '}<RichText text="Performance measures follow [@morris2019]." />
          </p>
          {p.advanced && r.iptw && (
            <p className="small diag">
              <b>Weight diagnostics</b> (mean across studies, before truncation): largest weight {r.iptw.meanMaxWeight.toFixed(1)};
              effective sample size {(100 * r.iptw.meanEssFrac).toFixed(0)}% of n.{' '}
              <RichText text="Large weights and low ESS signal near-positivity violations [@cole2008; @petersen2012]." />
            </p>
          )}
          <details className="est-notes">
            <summary>About the estimators</summary>
            <dl>
              {r.config.estimators.map((e) => (
                <div key={e}><dt>{ESTIMATOR_INFO[e].name}</dt><dd><RichText text={ESTIMATOR_INFO[e].note} /></dd></div>
              ))}
            </dl>
          </details>
        </div>
      )}
    </div>
  );
}

function clampInt(v: string, lo: number, hi: number) {
  const x = Math.round(+v);
  return Number.isFinite(x) ? Math.min(Math.max(x, lo), hi) : lo;
}

/** A number box that accepts free typing and applies the clamped value on blur or Enter. */
function IntInput({ value, lo, hi, step, onChange }: { value: number; lo: number; hi: number; step: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => { const v = clampInt(text, lo, hi); setText(String(v)); if (v !== value) onChange(v); };
  return <input type="number" min={lo} max={hi} step={step} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); }} />;
}

export function fmt(theta: number, scale: Scale): string {
  if (!Number.isFinite(theta)) return 'NA';
  const t = isRatio(scale) ? Math.exp(theta).toFixed(2) : theta.toFixed(3);
  return /^-0\.0+$/.test(t) ? t.slice(1) : t;
}

function relBias(m: Metric): string {
  if (!Number.isFinite(m.bias)) return 'NA';
  const pct = isRatio(m.scale) ? 100 * (Math.exp(m.bias) - 1) : Math.abs(m.target) < 1e-9 ? NaN : (100 * m.bias) / Math.abs(m.target);
  if (!Number.isFinite(pct)) return 'NA';
  const r = Math.round(pct);
  return `${r === 0 ? 0 : r > 0 ? `+${r}` : r}%`;
}

/** Bias that is both statistically (> 3 MCSE) and practically (> ~3% / 0.005) distinguishable from zero. */
function biasFlag(m: Metric): boolean {
  if (!Number.isFinite(m.bias)) return false;
  const practical = isRatio(m.scale) ? 0.03 : 0.005 * Math.max(1, Math.abs(m.target));
  return Math.abs(m.bias) > 3 * m.biasSe && Math.abs(m.bias) > practical;
}

function MetricsTable({ rows, scale, advanced }: { rows: Metric[]; scale: Scale; advanced: boolean }) {
  const ratio = isRatio(scale);
  return (
    <div className="table-wrap">
      <div className="metrics-wrap"><table className="metrics">
        <thead>
          <tr>
            <th>Estimator</th>
            {advanced && <th title="Estimand the estimator is compared against">Target</th>}
            <th title={ratio ? 'Geometric mean of estimates' : 'Mean of estimates'}>Mean est.</th>
            <th title={ratio ? 'Bias of the log estimate, as a ratio' : 'Bias relative to the target'}>Rel. bias</th>
            {advanced && <th title={`${ratio ? 'On the log scale. ' : ''}± is the SE of the bias: Monte Carlo error from the studies plus, when the truth is simulated, the truth's own error`}>Bias{ratio ? ' (log)' : ''}</th>}
            {advanced && <th title="SD of estimates across studies">Emp. SE</th>}
            {advanced && <th>RMSE</th>}
            <th title="Proportion of 95% CIs containing the target. Hover a value for its Monte Carlo SE; with few simulated studies, coverage a few points from 95% is within that error">Coverage</th>
            {advanced && <th title="Fits that failed (e.g. separation)">Failed</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => {
            const big = biasFlag(m);
            return (
              <tr key={m.estimator}>
                <td>
                  {ESTIMATOR_INFO[m.estimator].short}
                  {m.targetKind === 'conditional' && <span className="cond-tag" title="Targets the conditional estimand"> (conditional)</span>}
                </td>
                {advanced && <td className="num">{fmt(m.target, scale)}</td>}
                <td className="num">{fmt(m.mean, scale)}</td>
                <td className={`num ${big ? 'bias-flag' : ''}`}>{relBias(m)}</td>
                {advanced && <td className="num">{m.bias.toFixed(3)} <span className="muted" title={m.truthSe > 0 ? `Monte Carlo SE ${m.mcseBias.toFixed(4)} from the studies, combined with the truth's own simulation SE ${m.truthSe.toFixed(4)}` : 'Monte Carlo SE from the studies; the truth is exact'}>± {m.biasSe.toFixed(3)}</span></td>}
                {advanced && <td className="num">{m.empSE.toFixed(3)}</td>}
                {advanced && <td className="num">{m.rmse.toFixed(3)}</td>}
                <td className="num">{m.coverage === null ? <span className="muted" title={m.estimator === 'gcomp' ? 'Turn on the g-comp bootstrap in Advanced to estimate coverage' : 'No standard error for this estimator'}>NA</span> : <span title={`Monte Carlo SE ${(100 * (m.coverageSe ?? 0)).toFixed(1)} percentage points${m.nWithSe < m.nOk ? `. Over the ${m.nWithSe} of ${m.nOk} studies where the standard error could be computed` : ''}`}>{(100 * m.coverage).toFixed(0)}%{m.nWithSe < m.nOk && <sup>*</sup>}{advanced && <span className="muted"> ± {(100 * (m.coverageSe ?? 0)).toFixed(1)}</span>}</span>}</td>
                {advanced && <td className="num">{m.nFailed}</td>}
              </tr>
            );
          })}
        </tbody>
      </table></div>
    </div>
  );
}

function niceTicks(lo: number, hi: number, ratio: boolean): number[] {
  if (ratio) {
    const cands = [0.05, 0.1, 0.2, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5, 10, 20, 50];
    let t = cands.filter((c) => Math.log(c) >= lo && Math.log(c) <= hi);
    while (t.length > 7) t = t.filter((_, i) => i % 2 === 0 || t[i] === 1);
    return t.map(Math.log);
  }
  const span = hi - lo;
  const step0 = Math.pow(10, Math.floor(Math.log10(span / 5)));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * step0).find((s) => span / s <= 6)!;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-12; v += step) out.push(+v.toPrecision(10));
  return out;
}

function useWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

function IntervalPlot(props: { rows: Metric[]; scale: Scale; marginal: number; selected?: number }) {
  const [ref, w] = useWidth<HTMLDivElement>(640);
  return <div ref={ref} className="plot-wrap"><IntervalSvg {...props} W={w} /></div>;
}

function IntervalSvg({ rows, scale, marginal, selected, W }: { rows: Metric[]; scale: Scale; marginal: number; selected?: number; W: number }) {
  const left = 110, right = 20, rowH = 36, top = 14;
  const H = top + rows.length * rowH + 34;
  const vals = rows.flatMap((m) => [m.q[0], m.q[4], m.target]).concat(marginal, selected ?? NaN).filter(Number.isFinite);
  if (!vals.length) return null;
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = (hi - lo || 0.1) * 0.08;
  lo -= pad; hi += pad;
  const x = (v: number) => left + ((v - lo) / (hi - lo)) * (W - left - right);
  const ratio = isRatio(scale);
  const ticks = niceTicks(lo, hi, ratio);
  return (
    <svg className="interval-plot" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Sampling distributions of each estimator on the ${scale} scale`}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={top - 4} y2={H - 26} className="grid" />
          <text x={x(t)} y={H - 10} textAnchor="middle" className="tick">{ratio ? +Math.exp(t).toFixed(2) : +t.toFixed(3)}</text>
        </g>
      ))}
      <line x1={x(marginal)} x2={x(marginal)} y1={top - 6} y2={H - 26} className="truth" />
      {selected !== undefined && Number.isFinite(selected) && (
        <line x1={x(selected)} x2={x(selected)} y1={top - 6} y2={H - 26} className="truth-selected" />
      )}
      {rows.map((m, i) => {
        const cy = top + i * rowH + rowH / 2;
        return (
          <g key={m.estimator}>
            <text x={left - 10} y={cy} textAnchor="end" dominantBaseline="central" className="row-label">{ESTIMATOR_INFO[m.estimator].short}</text>
            {m.nOk > 0 && (
              <>
                <line x1={x(m.q[0])} x2={x(m.q[4])} y1={cy} y2={cy} className="whisker" />
                <rect x={x(m.q[1])} width={Math.max(1, x(m.q[3]) - x(m.q[1]))} y={cy - 7} height={14} rx={3} className="iqr" />
                <circle cx={x(m.q[2])} cy={cy} r={3.5} className="median" />
              </>
            )}
            {m.targetKind === 'conditional' && (
              <path d={`M${x(m.target)},${cy - 11} l5,5 l-5,5 l-5,-5 z`} className="cond-marker" />
            )}
          </g>
        );
      })}
      <text x={x(marginal)} y={top - 0} dx={4} dy={2} className="truth-label">Truth</text>
    </svg>
  );
}


/** "(exact)" or a 95% interval for a simulated true value. */
function TruthPrecision({ truth, theta, se, scale }: { truth: Truth; theta: number; se: number | undefined; scale: Scale }) {
  if (truth.method === 'exact') return <span className="small muted">(exact)</span>;
  if (se === undefined || !Number.isFinite(se)) return null;
  const d = isRatio(scale) ? 3 : 4;
  const f = (v: number) => (isRatio(scale) ? Math.exp(v) : v).toFixed(d);
  return <span className="small muted">(95% CI {f(theta - 1.96 * se)} to {f(theta + 1.96 * se)})</span>;
}

function InfoButton({ open, onToggle, label }: { open: boolean; onToggle: () => void; label: string }) {
  return (
    <button className="info-btn" aria-expanded={open} aria-label={label} title={label} onClick={onToggle}>i</button>
  );
}

function TruthInfo({ truth, dag, exposure }: { truth: Truth; dag: Dag; exposure: string }) {
  const k = dag.nodes.filter((n) => n.kind === 'binary').length;
  return (
    <div className="truth-info small">
      {truth.method === 'exact' ? (
        <p>
          Every variable in this diagram is binary{dag.nodes.some((n) => n.kind !== 'binary') ? ' apart from the outcome' : ''}, so the causal model
          defines a finite list of combinations of values (at most 2<sup>{k}</sup> = {(2 ** k).toLocaleString('en-US')}). DAGgl adds up the probability
          of each combination under do({exposure}=1) and under do({exposure}=0), which gives the true effect with no simulation error. The ± on the
          bias in the table therefore reflects only the simulated studies.
        </p>
      ) : (
        <p>
          {exactEligible(dag) ? 'The truth is set to be simulated here.' : `In this diagram ${exactReason(dag)}.`} DAGgl simulates
          {' '}{truth.n.toLocaleString('en-US')} people and gives each one an outcome under do({exposure}=1) and under do({exposure}=0), using
          the same random noise for both. The average difference is the true effect, but it carries its own simulation error, and the interval
          shows that error. The ± on the bias in the table combines it with the error from the simulated studies. A larger truth population
          (Advanced) narrows the interval but makes each run slower.
        </p>
      )}
    </div>
  );
}

const EST_NAME: Partial<Record<EstimatorId, string>> = { gcomp: 'g-comp', iptw: 'IPTW', aipw: 'AIPW' };

/**
 * Are the outcome and propensity models correctly specified, and how much bias does the
 * model form alone cause as the sample grows? Separates that from bias due to the
 * adjustment set, so the notes never blame the wrong source.
 */
function ModelCheckNote({ r, dag, scale, graphValid }: { r: SimResult; dag: Dag; scale: Scale; graphValid: boolean }) {
  const c = r.check;
  if (!c || r.adjust.length === 0) return null;
  const lab = (id: string) => dag.nodes.find((n) => n.id === id)?.label ?? id;
  const A = lab(dag.exposure!), Y = lab(dag.outcome!);
  const Z = r.adjust.map(lab).join(', ');
  const yBinary = r.scales.length > 1;
  const est = r.config.estimators;
  const usesOutcome = est.some((e) => e === 'gcomp' || e === 'aipw' || e === 'regression');
  const usesPs = est.some((e) => e === 'iptw' || e === 'aipw');
  const sat = c.form === 'saturated';
  const outDesc = sat ? `saturated: a separate mean of ${Y} for each combination of ${A}, ${Z}` : `${yBinary ? 'logistic' : 'linear'}, main effects of ${A}, ${Z}`;
  const psDesc = sat ? `saturated: the share exposed in each combination of ${Z}` : `logistic, main effects of ${Z}`;
  const status = (m: ModelCheck['outcome']) => {
    if (m.correct === true) return <><b className="ok-text">correctly specified</b>{c.method === 'exact' ? ' (checked exactly).' : '.'}</>;
    if (m.correct === false) return <><b className="warn-text">misspecified.</b> {m.why.length ? m.why.join(' ') : 'The true conditional mean is not of this form.'}</>;
    return m.why.length ? <><b className="warn-text">may be misspecified.</b> {m.why.join(' ')}</> : <>no structural reason for misspecification; see the large-sample check below.</>;
  };
  const ratio = isRatio(scale);
  const v = (x: number | undefined) => (x === undefined || !Number.isFinite(x) ? 'NA' : `${scale} ${fmt(x, scale)}`);
  const tiny = ratio ? 1e-3 : 1e-4;

  // Large-sample bias from model form, per estimator.
  const lines: { e: EstimatorId; text: string }[] = [];
  for (const e of ['gcomp', 'iptw', 'aipw'] as const) {
    if (!est.includes(e)) continue;
    const lim = c.limits[e]?.[scale];
    if (lim === undefined) continue;
    if (c.method === 'exact' && c.standardized) {
      const ref = c.standardized[scale]!;
      if (Math.abs(lim - ref) > tiny) {
        lines.push({ e, text: `${EST_NAME[e]} converges to ${v(lim)} rather than ${v(ref)} as the sample grows: the difference is bias from the model form alone.` });
      }
    } else if (c.method === 'simulated' && graphValid && !r.truth.selected) {
      const t = r.truth.marginal[scale]!;
      const se = Math.hypot(c.limitSe[e]?.[scale] ?? 0, r.truth.se[scale] ?? 0);
      const practical = ratio ? 0.03 : 0.005 * Math.max(1, Math.abs(t));
      if (Math.abs(lim - t) > 3 * se && Math.abs(lim - t) > practical) {
        lines.push({ e, text: `In 200,000 simulated people ${EST_NAME[e]} gives ${v(lim)} rather than the true ${v(t)}, more than its simulation error explains: likely bias from the model form.` });
      }
    }
  }
  const misspec = (usesOutcome && c.outcome.correct !== true && (c.outcome.correct === false || c.outcome.why.length > 0))
    || (usesPs && c.ps.correct !== true && (c.ps.correct === false || c.ps.why.length > 0));

  // Regression coefficient: its target is defined in a randomized trial.
  let regNote: string | null = null;
  const regLim = c.limits.regression?.[scale];
  if (est.includes('regression') && (scale === 'OR' || scale === 'MD') && regLim !== undefined && r.truth.conditional !== null && c.outcome.correct !== true) {
    const se = c.method === 'simulated' ? Math.hypot(c.limitSe.regression?.[scale] ?? 0, r.truth.conditionalSe) : 0;
    if (Math.abs(regLim - r.truth.conditional) > Math.max(tiny, 3 * se)) {
      regNote = `Because the outcome model does not match the true one, the coefficient of ${A} has no single conditional meaning. Its target in the table is its value in a randomized trial (${v(r.truth.conditional)}); in these observational data it converges to ${v(regLim)}.`;
    }
  }
  const idGap = c.method === 'exact' && c.standardized && Math.abs(c.standardized[scale]! - r.truth.marginal[scale]!) > tiny && !r.truth.selected;

  return (
    <div className="model-check small">
      <h4>Working models</h4>
      <ul>
        {usesOutcome && <li>Outcome model ({outDesc}): {status(c.outcome)}</li>}
        {usesPs && <li>Propensity model ({psDesc}): {status(c.ps)}</li>}
      </ul>
      {lines.map((l) => <p key={l.e}>{l.text}</p>)}
      {c.method === 'exact' && lines.length === 0 && misspec && (
        <p>For g-computation, IPTW and AIPW, the misspecification causes no large-sample bias on this scale.</p>
      )}
      {c.method === 'simulated' && lines.length === 0 && graphValid && !r.truth.selected && (
        <p>A check on 200,000 simulated people finds no bias from the model form larger than its simulation error.</p>
      )}
      {idGap && (
        <p>Even with correct models, adjusting for {Z} converges to {v(c.standardized![scale])}, not the true {v(r.truth.marginal[scale])}. That gap comes from the adjustment set, not the model form.</p>
      )}
      {regNote && <p>{regNote}</p>}
      {misspec && (
        <p>
          <RichText text="g-computation relies on the outcome model and IPTW on the propensity model. AIPW converges to the truth if either one is correct, but can do poorly when both are wrong [@bang2005; @kang2007]." />{' '}
          {sat ? '' : c.saturatedAvailable
            ? 'Choose saturated models under Advanced: with binary adjustment variables they cannot be misspecified.'
            : 'Saturated models would remove this, but they need every adjustment variable to be binary.'}
        </p>
      )}
      {sat && c.positivityViolated && (
        <p className="warn-text">Some combinations of {Z} have no exposed or no unexposed people, so the saturated models cannot be fitted. Main-effects models extrapolate across those combinations instead.</p>
      )}
      {c.method === 'exact' && r.config.truncate && est.includes('iptw') && (
        <p className="muted">The IPTW value above assumes untruncated weights.</p>
      )}
    </div>
  );
}

/** The true effect of A within each level of the chosen modifier, on every scale. */
function ModifierTable({ r, dag }: { r: SimResult; dag: Dag }) {
  const levels = r.truth.byModifier!;
  const mLabel = dag.nodes.find((n) => n.id === r.modifier)?.label ?? 'the modifier';
  const A = dag.nodes.find((n) => n.id === dag.exposure)?.label ?? 'A';
  const exact = r.truth.method === 'exact';
  // Is the effect the same in both levels on this scale (within simulation error)?
  const same = (s: Scale) => {
    const d = levels[1].marginal[s]! - levels[0].marginal[s]!;
    const se = Math.hypot(levels[0].se[s] ?? 0, levels[1].se[s] ?? 0);
    return Math.abs(d) < (exact ? 1e-9 : Math.max(3 * se, 1e-9));
  };
  const change = (s: Scale) => {
    const d = levels[1].marginal[s]! - levels[0].marginal[s]!;
    return isRatio(s) ? `ratio ${Math.exp(d).toFixed(2)}` : `difference ${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(3)}`;
  };
  const sameOn = r.scales.filter(same), diffOn = r.scales.filter((s) => !same(s));
  const list = (xs: Scale[]) => xs.join(xs.length > 2 ? ', ' : ' and ').replace(/, ([^,]*)$/, ', and $1');
  return (
    <div className="modifier small">
      <b>True effect of {A} within levels of {mLabel}</b>
      <div className="metrics-wrap">
        <table className="metrics">
          <thead><tr><th></th>{r.scales.map((s) => <th key={s}>{s}</th>)}</tr></thead>
          <tbody>
            {levels.map((l) => (
              <tr key={l.value}>
                <td>{mLabel} = {l.value} <span className="muted">({(100 * l.share).toFixed(0)}%)</span></td>
                {r.scales.map((s) => <td key={s} className="num">{fmt(l.marginal[s]!, s)}</td>)}
              </tr>
            ))}
            <tr>
              <td>Modification</td>
              {r.scales.map((s) => <td key={s} className="num">{same(s) ? <span className="muted">none</span> : change(s)}</td>)}
            </tr>
          </tbody>
        </table>
      </div>
      {r.scales.length > 1 && sameOn.length > 0 && diffOn.length > 0 ? (
        <p><RichText text={`The effect is the same across ${mLabel} on the ${list(sameOn)} scale${sameOn.length > 1 ? 's' : ''} but differs on the ${list(diffOn)} scale${diffOn.length > 1 ? 's' : ''}. Whether ${mLabel} modifies the effect of ${A} depends on the scale [@vanderweele2014interaction].`} /></p>
      ) : diffOn.length === r.scales.length ? (
        <p><RichText text={`The effect differs across ${mLabel}${r.scales.length > 1 ? ' on every scale' : ''}. The estimators in the table estimate one marginal effect, which averages over ${mLabel} [@knol2012].`} /></p>
      ) : (
        <p>The effect is the same in both levels of {mLabel}{r.scales.length > 1 ? ' on every scale. That happens only when the effect is null or both levels have the same risk without exposure' : ''}.</p>
      )}
      {!exact && <p className="muted">These values are simulated; differences within their simulation error count as none.</p>}
    </div>
  );
}

/** Adjusting for a mismeasured variable controls confounding only partly. */
function ProxyNote({ r, dag, graphValid }: { r: SimResult; dag: Dag; graphValid: boolean }) {
  const proxies = r.adjust.map((id) => dag.nodes.find((n) => n.id === id)).filter((n): n is DagNode => !!n?.measures);
  if (!proxies.length) return null;
  const lab = (id: string) => dag.nodes.find((n) => n.id === id)?.label ?? id;
  // A copy with no error equals the true variable, which the diagram cannot show.
  const perfect = (n: DagNode) => {
    if (n.kind !== 'binary') return n.noiseSd === 0;
    const { se, sp } = seSp(dag, n);
    return (se >= 1 - 1e-9 && sp >= 1 - 1e-9) || (se <= 1e-9 && sp <= 1e-9);
  };
  const allPerfect = proxies.every(perfect);
  return (
    <p className="small explain">
      {proxies.map((n, k) => (
        <span key={n.id}>{k > 0 && ' '}You adjust for {n.label}, a version of {lab(n.measures!)} measured {perfect(n) ? 'without error here' : 'with error'}.</span>
      ))}{' '}
      {allPerfect ? (
        <>With no error, the measured version carries the same information as the true variable, so adjusting for it blocks the same paths. The diagram shows only which arrows exist, not how strong they are, so its verdict still treats the true variable as unmeasured.</>
      ) : graphValid ? (
        <>The diagram shows no open biasing path with this adjustment set, so the measurement error does not bias the effect here. It would if the true variable were needed to block a path.</>
      ) : (
        <RichText text="If the true variable is needed to block a back-door path, conditioning on its mismeasured version blocks that path only partly, so some confounding remains (residual confounding) [@greenland1980; @hernan2009measurement]." />
      )}
    </p>
  );
}
