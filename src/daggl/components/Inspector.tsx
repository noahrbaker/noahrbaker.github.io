import { useEffect, useId, useMemo, useState } from 'react';
import type { AnalysisSpec, Dag, DagEdge, DagNode } from '../engine/types';
import type { Selection } from './Canvas';
import { edgeMeaning } from '../edgeMeaning';
import {
  arrowFix, baseFix, convertNode, DIST_HINT, interactionsOf, seSp, DIST_LABEL, distDensity, distOf, nodeRanges, scaleAvailable, scaleOf, SCALE_LABEL, validity,
  priorEvents, cleanLabel,
} from '../engine/scales';
import { prevalence, solveBase } from '../engine/prevalence';
import type { Interaction, NoiseDist, RiskScale } from '../engine/types';
import { ancestors, descendants, indexGraph } from '../engine/graph';
import { drawNoise, generate } from '../engine/simulate';
import { Rng } from '../engine/stats';
import { TermHelp } from '../../shared/TermHelp';
import { mechanism } from '../engine/missing';

/** Path from this page to the site root, for glossary links. */
const ROOT = '../../';

export interface InspectorActions {
  updateNode: (id: string, patch: Partial<DagNode>) => void;
  setRole: (id: string, role: 'exposure' | 'outcome' | 'covariate') => void;
  toggleAdjust: (id: string) => void;
  toggleSelectOn: (id: string) => void;
  deleteNode: (id: string) => void;
  updateEdge: (id: string, patch: Partial<DagEdge>) => void;
  /** Change a binary node's scale and convert its incoming arrows and interactions in one step. */
  setScale: (id: string, scale: RiskScale, weights: Record<string, number>, inter?: Interaction[]) => void;
  toggleModifier: (id: string) => void;
  toggleMediator: (id: string) => void;
  toggleLaterExposure: (id: string) => void;
  toggleEventOf: (id: string, child: string) => void;
  /** Add a mismeasured copy of a variable and use it in place of the variable. */
  addProxy: (id: string) => void;
  /** Add an observation indicator R_X (1 = X recorded). */
  addMissingness: (id: string) => void;
  /** Set a binary measurement's sensitivity and specificity in one step. */
  setMeasurement: (id: string, se: number, sp: number) => void;
  reverseEdge: (id: string) => void;
  deleteEdge: (id: string) => void;
}

interface Props extends InspectorActions {
  dag: Dag;
  spec: AnalysisSpec;
  selection: Selection;
  advanced: boolean;
  /** Omit the edge heading (when shown inside a popover that already titles it). */
  hideTitle?: boolean;
}

export function Inspector(p: Props) {
  if (!p.selection) {
    return (
      <div className="inspector-empty muted small">
        Select a variable or arrow to edit it, or click and hold (or right-click) it to open its menu.
        Double-click empty canvas to add a variable; use <b>Connect</b> to draw arrows. <kbd>Delete</kbd> removes
        the selection.
      </div>
    );
  }
  if (p.selection.type === 'edge') {
    const e = p.dag.edges.find((x) => x.id === p.selection!.id);
    if (!e) return null;
    return <EdgeInspector {...p} edge={e} />;
  }
  const n = p.dag.nodes.find((x) => x.id === p.selection!.id);
  if (!n) return null;
  return <NodeInspector {...p} node={n} />;
}

function NodeInspector(p: Props & { node: DagNode }) {
  const n = p.node;
  const role = n.id === p.dag.exposure ? 'exposure' : n.id === p.dag.outcome ? 'outcome' : 'covariate';
  const adjusted = p.spec.adjust.includes(n.id);
  const selected = p.spec.selectOn.includes(n.id);
  const isAY = role !== 'covariate';
  const root = !p.dag.edges.some((e) => e.to === n.id);
  const descA = p.dag.exposure ? descendants(indexGraph(p.dag), p.dag.exposure) : new Set<string>();
  const modOk = n.kind === 'binary' && !isAY && !descA.has(n.id);
  const proxyOf = p.dag.nodes.find((x) => x.measures === n.id);
  return (
    <div className="inspector">
      <label className="field">
        <span>Name</span>
        <input value={n.label} maxLength={12} onChange={(e) => p.updateNode(n.id, { label: cleanLabel(e.target.value) || n.label })} />
      </label>

      <div className="field">
        <span>Role</span>
        <div className="seg">
          {(['exposure', 'outcome', 'covariate'] as const).map((r) => (
            <button key={r} aria-pressed={role === r} onClick={() => p.setRole(n.id, r)}>{r[0].toUpperCase() + r.slice(1)}</button>
          ))}
        </div>
      </div>

      <div className="field">
        <span>Type</span>
        <div className="seg">
          {(['binary', 'continuous'] as const).map((k) => (
            <button
              key={k}
              aria-pressed={n.kind === k}
              disabled={(k === 'continuous' && (role === 'exposure' || selected)) || (!!n.measures && n.kind !== k)}
              title={n.measures && n.kind !== k ? `A measurement has the same type as the variable it measures` : k === 'continuous' && role === 'exposure' ? 'The exposure must be binary' : undefined}
              onClick={() => p.updateNode(n.id, { kind: k, base: k === 'binary' ? 0.3 : 0 })}
            >
              {k === 'binary' ? 'Binary' : 'Continuous'}
            </button>
          ))}
        </div>
      </div>

      <div className="toggles">
        <div className="toggle-row">
          <label className={isAY ? 'disabled' : ''} title={isAY ? 'The exposure and outcome are always measured' : undefined}>
            <input type="checkbox" checked={n.unobserved} disabled={isAY} onChange={() => p.updateNode(n.id, { unobserved: !n.unobserved })} />
            Unmeasured
          </label>
          <TermHelp id="unmeasured" root={ROOT} />
        </div>
        <div className="toggle-row">
          <label className={isAY || n.unobserved || selected ? 'disabled' : ''}>
            <input type="checkbox" checked={adjusted} disabled={isAY || n.unobserved || selected} onChange={() => p.toggleAdjust(n.id)} />
            Adjust for
          </label>
          <TermHelp id="adjust" root={ROOT} />
        </div>
        <div className="toggle-row">
          <label className={isAY || n.kind !== 'binary' || adjusted || n.missingOf ? 'disabled' : ''} title={n.missingOf ? 'Complete-case analysis restricts on it whenever the analysis uses the variable it records' : n.kind !== 'binary' ? 'Only binary variables can restrict the sample' : undefined}>
            <input type="checkbox" checked={selected || !!n.missingOf} disabled={isAY || n.kind !== 'binary' || adjusted || !!n.missingOf} onChange={() => p.toggleSelectOn(n.id)} />
            Restrict to {n.label} = 1
          </label>
          <TermHelp id="restriction" root={ROOT} />
        </div>
        {modOk && (
          <div className="toggle-row">
            <label>
              <input type="checkbox" checked={p.spec.modifier === n.id} onChange={() => p.toggleModifier(n.id)} />
              Show the effect within levels of {n.label}
            </label>
            <TermHelp id="effect-modification" root={ROOT} />
          </div>
        )}
        {n.kind === 'binary' && !n.missingOf && !n.measures && !(p.spec.laterExposures ?? []).includes(n.id) && n.id !== p.dag.exposure
          && p.dag.edges.filter((e) => e.from === n.id).map((e) => p.dag.nodes.find((x) => x.id === e.to)!)
            .filter((c) => c.kind === 'binary' && (c.id === p.dag.outcome || c.eventOf))
            .map((c) => (
              <div className="toggle-row" key={c.id}>
                <label>
                  <input type="checkbox" checked={n.eventOf === c.id} onChange={() => p.toggleEventOf(n.id, c.id)} />
                  Earlier occurrence of {c.label}: once {n.label} = 1, {c.label} = 1
                </label>
                <TermHelp id="time-varying" root={ROOT} />
              </div>
            ))}
        {!isAY && n.kind === 'binary' && !n.unobserved && !n.missingOf && !n.measures && !n.eventOf && p.dag.exposure && p.dag.outcome && (
          <div className="toggle-row">
            <label>
              <input type="checkbox" checked={(p.spec.laterExposures ?? []).includes(n.id)} onChange={() => p.toggleLaterExposure(n.id)} />
              Also an exposure: compare always and never treating
            </label>
            <TermHelp id="time-varying" root={ROOT} />
          </div>
        )}
        {isMediatorCandidate(p.dag, n.id) && (
          <div className="toggle-row">
            <label>
              <input type="checkbox" checked={p.spec.mediator === n.id} onChange={() => p.toggleMediator(n.id)} />
              Split the effect into the part through {n.label} and the rest
            </label>
            <TermHelp id="mediation" root={ROOT} />
          </div>
        )}
      </div>

      {n.measures && <MeasurementControls {...p} node={n} />}

      {n.kind === 'binary' && !n.measures && (
        <div className="field">
          <span className="field-label">Arrows into {n.label} <TermHelp id="effect-scale" root={ROOT} /></span>
          <div className="seg" role="group" aria-label={`Scale of the arrows into ${n.label}`}>
            {(['OR', 'RR', 'RD'] as const).map((s) => {
              const ok = scaleAvailable(p.dag, n, s);
              return (
                <button
                  key={s}
                  aria-pressed={scaleOf(n) === s}
                  disabled={!ok}
                  title={ok ? SCALE_LABEL[s] : `${SCALE_LABEL[s]}: not available. A cause of ${n.label} has no upper or lower limit, so on this scale some risks would fall outside 0 to 1. Odds ratios never do. Give that cause a uniform distribution to use this scale.`}
                  onClick={() => switchScale(p, n, s)}
                >
                  {s}
                </button>
              );
            })}
          </div>
          <ValidityNote {...p} node={n} />
        </div>
      )}

      {n.measures ? null : n.kind === 'binary' ? (
        root ? (
          <Slider
            label="Prevalence"
            hint={`P(${n.label} = 1): the share of people with ${n.label} = 1`}
            min={0.01} max={0.99} step={0.01} value={n.base}
            inputMin={0.001} inputMax={0.999} inputStep={0.01} digits={3}
            onChange={(v) => p.updateNode(n.id, { base: v })}
          />
        ) : (
          <>
            <Slider
              label="Baseline risk"
              hint={`P(${n.label} = 1) when all its causes are 0`}
              min={0.01} max={0.99} step={0.01} value={n.base}
              inputMin={0.001} inputMax={0.999} inputStep={0.01} digits={3}
              onChange={(v) => p.updateNode(n.id, { base: v })}
            />
            <PrevalenceBox {...p} node={n} />
          </>
        )
      ) : (
        <>
          <div className="field">
            <label htmlFor={`dist-${n.id}`}>{root ? 'Distribution' : 'Error distribution'}</label>
            <select id={`dist-${n.id}`} value={distOf(n)} onChange={(e) => p.updateNode(n.id, { dist: e.target.value as NoiseDist })}>
              {(Object.keys(DIST_LABEL) as NoiseDist[]).map((d) => <option key={d} value={d}>{DIST_LABEL[d]}</option>)}
            </select>
            <DistPreview dist={distOf(n)} />
            <em className="hint">{DIST_HINT[distOf(n)]}{root ? '' : ` This is the shape of the part of ${n.label} that its causes do not explain.`}</em>
          </div>
          <Slider label={root ? 'Mean' : 'Intercept'} hint={root ? undefined : 'Mean when all its causes are 0'} min={-5} max={5} step={0.1} value={n.base} inputMin={-100} inputMax={100} inputStep={0.1} digits={3} onChange={(v) => p.updateNode(n.id, { base: v })} />
          <Slider label={root ? 'SD' : 'Error SD'} min={0.1} max={5} step={0.1} value={n.noiseSd} inputMin={0.01} inputMax={100} inputStep={0.1} digits={3} onChange={(v) => p.updateNode(n.id, { noiseSd: v })} />
        </>
      )}

      {!n.measures && <Interactions {...p} node={n} />}

      {!isAY && !n.measures && !proxyOf && !n.missingOf && (
        <div className="field">
          <button className="btn small" onClick={() => p.addProxy(n.id)}>Add a mismeasured version of {n.label}</button>
          <em className="hint">Makes {n.label} unmeasured and gives the analyst {n.label}*, a version of it measured with error.</em>
        </div>
      )}
      {!n.unobserved && !n.missingOf && !n.measures && !p.dag.nodes.some((x) => x.missingOf === n.id) && (
        <div className="field">
          <button className="btn small" onClick={() => p.addMissingness(n.id)}>Make {n.label} sometimes missing</button>
          <em className="hint">Adds R_{n.label}, which is 1 when {n.label} is recorded. Draw arrows into it to set what missingness depends on.</em>
        </div>
      )}
      {n.missingOf && <MissingnessNote dag={p.dag} node={n} />}

      <p className="small muted eq">
        {n.kind === 'binary'
          ? <Equation dag={p.dag} node={n} />
          : <>{n.label} = {n.base}{parentsTerm(p.dag, n.id)} + {n.noiseSd}·ε, ε {DIST_LABEL[distOf(n)].toLowerCase()} with mean 0 and SD 1</>}
      </p>

      <button className="btn small danger" onClick={() => p.deleteNode(n.id)}>Delete variable</button>
    </div>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function parentsTerm(dag: Dag, id: string) {
  const lab = (x: string) => dag.nodes.find((n) => n.id === x)?.label;
  const node = dag.nodes.find((n) => n.id === id)!;
  const term = (w: number, v: string) => { const r = +w.toFixed(2); return `${r < 0 ? ' − ' : ' + '}${Math.abs(r)}·${v}`; };
  // An earlier occurrence of the same event sets the node to 1 instead of entering the sum.
  const prior = new Set(priorEvents(dag, node));
  return dag.edges.filter((e) => e.to === id && !prior.has(e.from)).map((e) => term(e.weight, lab(e.from)!)).join('')
    + interactionsOf(dag, node).map((t) => term(t.weight, `${lab(t.a)}·${lab(t.b)}`)).join('');
}

/** The structural equation for a binary node on its chosen scale. */
function Equation({ dag, node: n }: { dag: Dag; node: DagNode }) {
  const b = String(+n.base.toPrecision(3));
  const terms = parentsTerm(dag, n.id);
  const P = `P(${n.label} = 1)`;
  const prior = priorEvents(dag, n).map((id) => dag.nodes.find((x) => x.id === id)!.label);
  const pre = prior.length ? `${n.label} = 1 if ${prior.map((x) => `${x} = 1`).join(' or ')}; otherwise ` : '';
  if (scaleOf(n) === 'OR') return <>{pre}logit {P} = logit({b}){terms}</>;
  if (scaleOf(n) === 'RR') return <>{pre}log {P} = log({b}){terms}</>;
  return <>{pre}{P} = {b}{terms}</>;
}

function switchScale(p: InspectorActions & { dag: Dag }, n: DagNode, s: RiskScale) {
  if (scaleOf(n) === s) return;
  const c = convertNode(p.dag, n, s);
  p.setScale(n.id, s, c.edges, n.inter ? c.inter : undefined);
}

const fmtRisk = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : v > 0 ? 'no upper limit' : 'no lower limit');

/**
 * A risk-ratio or risk-difference model is valid only when every risk it can produce is
 * between 0 and 1. When it is not, say so and offer the nearest valid settings.
 */
function ValidityNote(p: Props & { node: DagNode }) {
  const node = p.node;
  const ranges = nodeRanges(p.dag);
  const v = validity(p.dag, node, ranges);
  if (v.ok) return null;
  const lab = (id: string) => p.dag.nodes.find((x) => x.id === id)!.label;
  const fixes = p.dag.edges
    .filter((e) => e.to === node.id)
    .map((e) => ({ e, w: arrowFix(p.dag, node, e.id, ranges) }))
    .filter((f): f is { e: DagEdge; w: number } => f.w !== null);
  const base = baseFix(p.dag, node, ranges);
  const shortW = (w: number) => (scaleOf(node) === 'RD' ? `RD ${w.toFixed(3)}` : `RR ${Math.exp(w).toFixed(2)}`);
  return (
    <div className="fix-box small" role="alert">
      <p className="warn-text">
        With these arrows the risk of {node.label} ranges from {fmtRisk(v.risk[0])} to {fmtRisk(v.risk[1])}. A risk must be between 0 and 1,
        so this model is not valid and the simulation will not run. Any of these fixes makes it valid:
      </p>
      <div className="fix-btns">
        {fixes.map(({ e, w }) => (
          <button key={e.id} className="btn small" onClick={() => p.updateEdge(e.id, { weight: w })}>
            Set {lab(e.from)} → {node.label} to {shortW(w)}
          </button>
        ))}
        {base !== null && base !== node.base && (
          <button className="btn small" onClick={() => p.updateNode(node.id, { base })}>Set baseline risk to {base}</button>
        )}
        <button className="btn small" onClick={() => switchScale(p, node, 'OR')}>Use odds ratios</button>
      </div>
    </div>
  );
}

/** Prevalence of a binary variable with causes; editing it solves for the baseline risk. */
function PrevalenceBox(p: Props & { node: DagNode }) {
  const n = p.node;
  const id = useId();
  const prev = useMemo(() => prevalence(p.dag, n.id), [p.dag, n.id]);
  const shown = prev.value.toFixed(3);
  const [text, setText] = useState(shown);
  const [focused, setFocused] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => { if (!focused) setText(shown); }, [shown, focused]);
  useEffect(() => setNote(null), [n.id]);
  const commit = () => {
    const t = parseFloat(text);
    if (!Number.isFinite(t) || Math.abs(t - prev.value) < 5e-4) return;
    const target = Math.min(Math.max(t, 0.001), 0.999);
    const r = solveBase(p.dag, n.id, target);
    p.updateNode(n.id, { base: r.base });
    setNote(Math.abs(r.prevalence - target) > 0.002
      ? `The closest prevalence these arrows allow is ${r.prevalence.toFixed(3)}.`
      : `Baseline risk set to ${r.base} to give this prevalence.`);
  };
  return (
    <div className="field">
      <label htmlFor={id}>
        Prevalence
        <em className="hint">
          P({n.label} = 1) in the population. Type a value to set the baseline risk that gives it.
        </em>
      </label>
      <div className="prev-row">
        <input
          id={id} type="number" className="num-box" min={0.001} max={0.999} step={0.01} value={text}
          onFocus={() => setFocused(true)}
          onBlur={() => { setFocused(false); commit(); }}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        />
        {!prev.exact && <span className="small muted" title="A cause is continuous, so this is estimated from 40,000 simulated people">approximate</span>}
      </div>
      {note && <p className="small muted">{note}</p>}
    </div>
  );
}

/** Small density curve of the standardized error distribution. */
function DistPreview({ dist }: { dist: NoiseDist }) {
  const W = 160, H = 36, xs = Array.from({ length: 121 }, (_, i) => -3.5 + (7 * i) / 120);
  const ys = xs.map((x) => distDensity(dist, x));
  const top = Math.max(...ys, 0.45);
  const pts = xs.map((x, i) => `${((x + 3.5) / 7) * W},${H - 2 - (ys[i] / top) * (H - 6)}`);
  return (
    <svg className="dist-preview" width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      <polyline points={pts.join(' ')} fill="none" stroke="currentColor" strokeWidth="1.8" />
      <line x1="0" x2={W} y1={H - 1} y2={H - 1} stroke="currentColor" strokeOpacity="0.3" />
    </svg>
  );
}

function EdgeInspector(p: Props & { edge: DagEdge }) {
  const e = p.edge;
  const from = p.dag.nodes.find((n) => n.id === e.from)!;
  const to = p.dag.nodes.find((n) => n.id === e.to)!;
  const binaryChild = to.kind === 'binary';
  const meaning = edgeMeaning(from, to, e.weight);
  return (
    <div className="inspector">
      {!p.hideTitle && <div className="edge-title"><b>{from.label}</b> → <b>{to.label}</b></div>}
      <p className="arrow-kind small">
        <span className={`kind-tag ${from.kind}`}>{cap(from.kind)}</span> → <span className={`kind-tag ${to.kind}`}>{cap(to.kind)}</span>
      </p>
      {to.measures === from.id ? (
        <MeasurementControls {...p} node={to} />
      ) : meaning.ratio ? (
        <Slider
          label={meaning.label}
          hint={meaning.hint}
          min={-3} max={3} step={0.01} value={e.weight}
          toDisplay={Math.exp} fromDisplay={Math.log}
          inputMin={0.01} inputMax={100} inputStep={0.05} digits={3}
          onChange={(v) => p.updateEdge(e.id, { weight: v })}
          ticks={['0.05', '1', '20']}
        />
      ) : binaryChild ? (
        <Slider
          label={meaning.label}
          hint={meaning.hint}
          min={-1} max={1} step={0.01} value={e.weight}
          inputMin={-1} inputMax={1} inputStep={0.01} digits={3}
          onChange={(v) => p.updateEdge(e.id, { weight: v })}
          ticks={['−1', '0', '1']}
        />
      ) : (
        <Slider
          label={meaning.label}
          hint={meaning.hint}
          min={-3} max={3} step={0.01} value={e.weight}
          inputMin={-50} inputMax={50} inputStep={0.05} digits={3}
          onChange={(v) => p.updateEdge(e.id, { weight: v })}
          ticks={['−3', '0', '3']}
        />
      )}
      {p.advanced && binaryChild && scaleOf(to) !== 'RD' && <p className="small muted eq">log-{scaleOf(to)} = {e.weight.toFixed(4)}</p>}
      {binaryChild && <ValidityNote {...p} node={to} />}
      <div className="row-btns">
        {to.measures !== from.id && <button className="btn small" onClick={() => p.updateEdge(e.id, { weight: 0 })}>Set to null</button>}
        {to.measures !== from.id && <button className="btn small" onClick={() => p.reverseEdge(e.id)}>Reverse</button>}
        <button className="btn small danger" onClick={() => p.deleteEdge(e.id)}>Delete</button>
      </div>
    </div>
  );
}

/**
 * Slider for coarse exploration plus a number box for exact values. The number box works in
 * display units (e.g. odds ratios), the slider and stored value in model units (e.g. log-OR).
 */
function Slider(props: {
  label: string; hint?: string; min: number; max: number; step: number; value: number;
  onChange: (v: number) => void;
  toDisplay?: (v: number) => number; fromDisplay?: (d: number) => number;
  inputMin: number; inputMax: number; inputStep: number; digits: number;
  ticks?: [string, string, string] | string[];
}) {
  const id = useId();
  const toD = props.toDisplay ?? ((v: number) => v);
  const fromD = props.fromDisplay ?? ((d: number) => d);
  const shown = String(+toD(props.value).toFixed(props.digits));
  const [text, setText] = useState(shown);
  const [focused, setFocused] = useState(false);
  useEffect(() => { if (!focused) setText(shown); }, [shown, focused]);
  const commit = (t: string) => {
    const d = parseFloat(t);
    if (!Number.isFinite(d)) return;
    props.onChange(fromD(Math.min(Math.max(d, props.inputMin), props.inputMax)));
  };
  return (
    <div className="field slider">
      <label htmlFor={id}>
        {props.label}
        {props.hint && <em className="hint">{props.hint}</em>}
      </label>
      <div className="slider-row">
        <input
          type="range" aria-label={`${props.label} slider`}
          min={props.min} max={props.max} step={props.step}
          value={Math.min(Math.max(props.value, props.min), props.max)}
          onChange={(e) => props.onChange(+e.target.value)}
        />
        <input
          id={id} type="number" className="num-box" inputMode="decimal"
          min={props.inputMin} max={props.inputMax} step={props.inputStep}
          value={text}
          onFocus={() => setFocused(true)}
          onBlur={() => { setFocused(false); commit(text); }}
          onChange={(e) => { setText(e.target.value); commit(e.target.value); }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        />
      </div>
      {props.ticks && <span className="scale-ticks small muted">{props.ticks.map((t) => <i key={t}>{t}</i>)}</span>}
    </div>
  );
}

const INTER_LABEL: Record<RiskScale | 'MD', { label: string; ratio: boolean; hint: string }> = {
  OR: { label: 'Ratio of odds ratios', ratio: true, hint: 'How much the odds ratio for one cause is multiplied when the other cause is 1 rather than 0' },
  RR: { label: 'Ratio of risk ratios', ratio: true, hint: 'How much the risk ratio for one cause is multiplied when the other cause is 1 rather than 0' },
  RD: { label: 'Difference in risk differences', ratio: false, hint: 'How much the risk difference for one cause changes when the other cause is 1 rather than 0' },
  MD: { label: 'Difference in mean differences', ratio: false, hint: 'How much the mean difference for one cause changes per unit of the other cause' },
};

/** Product terms between two causes of this node. */
function Interactions(p: Props & { node: DagNode }) {
  const n = p.node;
  const pa = p.dag.edges.filter((e) => e.to === n.id).map((e) => e.from);
  if (pa.length < 2) return null;
  const lab = (id: string) => p.dag.nodes.find((x) => x.id === id)!.label;
  const list = interactionsOf(p.dag, n);
  const pairs: [string, string][] = [];
  for (let i = 0; i < pa.length; i++) for (let j = i + 1; j < pa.length; j++) {
    if (!list.some((t) => (t.a === pa[i] && t.b === pa[j]) || (t.a === pa[j] && t.b === pa[i]))) pairs.push([pa[i], pa[j]]);
  }
  const kind = n.kind === 'binary' ? scaleOf(n) : 'MD';
  const info = INTER_LABEL[kind];
  const set = (k: number, w: number) => p.updateNode(n.id, { inter: list.map((t, j) => (j === k ? { ...t, weight: w } : t)) });
  return (
    <div className="field interactions">
      <span className="field-label">Interactions in {n.label} <TermHelp id="effect-modification" root={ROOT} /></span>
      {list.map((t, k) => (
        <div key={`${t.a}-${t.b}`} className="inter-row">
          {info.ratio ? (
            <Slider label={`${lab(t.a)} × ${lab(t.b)}: ${info.label.toLowerCase()}`} hint={info.hint} min={-3} max={3} step={0.01} value={t.weight}
              toDisplay={Math.exp} fromDisplay={Math.log} inputMin={0.01} inputMax={100} inputStep={0.05} digits={3} onChange={(w) => set(k, w)} />
          ) : (
            <Slider label={`${lab(t.a)} × ${lab(t.b)}: ${info.label.toLowerCase()}`} hint={info.hint} min={kind === 'RD' ? -1 : -3} max={kind === 'RD' ? 1 : 3} step={0.01} value={t.weight}
              inputMin={kind === 'RD' ? -1 : -50} inputMax={kind === 'RD' ? 1 : 50} inputStep={0.01} digits={3} onChange={(w) => set(k, w)} />
          )}
          <button className="btn small" onClick={() => p.updateNode(n.id, { inter: list.filter((_, j) => j !== k) })}>Remove {lab(t.a)} × {lab(t.b)}</button>
        </div>
      ))}
      {pairs.length > 0 && (
        <select value="" aria-label={`Add an interaction to ${n.label}`} onChange={(e) => {
          const [a, b] = e.target.value.split('|');
          if (a && b) p.updateNode(n.id, { inter: [...list, { a, b, weight: 0 }] });
        }}>
          <option value="">Add an interaction…</option>
          {pairs.map(([a, b]) => <option key={`${a}|${b}`} value={`${a}|${b}`}>{lab(a)} × {lab(b)}</option>)}
        </select>
      )}
    </div>
  );
}

/** Sensitivity and specificity (binary) or error SD (continuous) of a measurement node. */
function MeasurementControls(p: Props & { node: DagNode }) {
  const n = p.node;
  const src = p.dag.nodes.find((x) => x.id === n.measures);
  const edge = p.dag.edges.find((e) => e.to === n.id && e.from === n.measures);
  const reliability = useMemo(() => {
    if (n.kind === 'binary' || !src) return null;
    const sub = { ...p.dag, exposure: null, outcome: null };
    const d = generate(sub, drawNoise(sub, 40_000, new Rng(11)), 40_000).get(src.id)!;
    let m = 0, v = 0;
    for (const x of d) m += x;
    m /= d.length;
    for (const x of d) v += (x - m) ** 2;
    v /= d.length;
    return v / (v + n.noiseSd ** 2);
  }, [p.dag, n.kind, n.noiseSd, src]);
  if (!src || !edge) return null;
  if (n.kind === 'binary') {
    const { se, sp } = seSp(p.dag, n);
    const setBoth = (se2: number, sp2: number) => p.setMeasurement(n.id, se2, sp2);
    return (
      <div className="field measurement">
        <p className="small muted">{n.label} is {src.label} measured with error <TermHelp id="measurement-error" root={ROOT} /></p>
        <Slider label="Sensitivity" hint={`P(${n.label} = 1 | ${src.label} = 1)`} min={0} max={1} step={0.01} value={se}
          inputMin={0} inputMax={1} inputStep={0.01} digits={3} onChange={(v) => setBoth(v, sp)} />
        <Slider label="Specificity" hint={`P(${n.label} = 0 | ${src.label} = 0)`} min={0} max={1} step={0.01} value={sp}
          inputMin={0} inputMax={1} inputStep={0.01} digits={3} onChange={(v) => setBoth(se, v)} />
      </div>
    );
  }
  return (
    <div className="field measurement">
      <p className="small muted">{n.label} = {src.label} + measurement error <TermHelp id="measurement-error" root={ROOT} /></p>
      <Slider label="Measurement error SD" min={0} max={3} step={0.05} value={n.noiseSd}
        inputMin={0} inputMax={50} inputStep={0.05} digits={3} onChange={(v) => p.updateNode(n.id, { noiseSd: v })} />
      {reliability !== null && <p className="small muted">Reliability {reliability.toFixed(2)}: the share of the variance of {n.label} that is true variation in {src.label}.</p>}
    </div>
  );
}

/** A mediator lies on a causal path from the exposure to the outcome. */
export function isMediatorCandidate(dag: Dag, id: string): boolean {
  const a = dag.exposure, y = dag.outcome;
  if (!a || !y || id === a || id === y) return false;
  const g = indexGraph(dag);
  return descendants(g, a).has(id) && ancestors(g, y).has(id);
}

function MissingnessNote({ dag, node }: { dag: Dag; node: DagNode }) {
  const x = dag.nodes.find((v) => v.id === node.missingOf);
  const m = mechanism(dag, node);
  return (
    <div className="field">
      <p className="small">
        {node.label} = 1 when {x?.label} is recorded. Analyses that use {x?.label} keep only complete cases.{' '}
        <b>{m.kind === 'MCAR' ? 'Missing completely at random' : m.kind === 'MAR' ? 'Missing at random' : 'Missing not at random'}</b>: {m.why} <TermHelp id="missing-data" root={ROOT} />
      </p>
      <p className="small muted">Its baseline risk is the share recorded when all its causes are 0.</p>
    </div>
  );
}
