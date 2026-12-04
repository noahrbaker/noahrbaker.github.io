import { pathLabel, type Analysis } from '../engine/graph';
import { coefficientMeanings, optimalSet } from '../engine/covariates';
import { useMemo, useState } from 'react';
import { impliedIndependencies, parseCsv, testImplication, type ImplicationTest } from '../engine/implications';
import { drawNoise, generate } from '../engine/simulate';
import { Rng } from '../engine/stats';
import type { AnalysisSpec, Dag } from '../engine/types';
import { CiteGroup, RichText } from '../../shared/Cite';
import { CollapsibleCard } from './CollapsibleCard';
import { TermHelp } from '../../shared/TermHelp';

interface Props {
  dag: Dag;
  spec: AnalysisSpec;
  analysis: Analysis;
  advanced: boolean;
  onHighlight: (edgeIds: string[] | null) => void;
  onApplySet: (set: string[]) => void;
  /** Sustained-strategy setup when several exposure times are marked. */
  tv?: import('../engine/timevarying').TVSetup | { reason: string } | null;
  /** Sample size used to test implications on simulated data. */
  n?: number;
}

export function AnalysisPanel(p: Props) {
  const label = (id: string) => p.dag.nodes.find((n) => n.id === id)?.label ?? id;
  const a = p.analysis;
  if (!a.ready) {
    return (
      <section className="section">
        <p className="muted small">Choose one exposure and one outcome (select a variable, then Role) to analyze the diagram.</p>
      </section>
    );
  }
  const setText = (s: string[]) => (s.length ? `{${s.map(label).join(', ')}}` : '∅ (no adjustment)');
  const current = [...p.spec.adjust].sort();
  return (
    <>
      <CollapsibleCard
        id="paths" className="analysis" title="Paths"
        aside={<span className="muted small">{a.paths.length}{a.truncated ? '+' : ''} between {label(p.dag.exposure!)} and {label(p.dag.outcome!)}</span>}
      >
        {a.truncated && (
          <p className="small warn-text">
            This diagram has more than 5,000 paths between exposure and outcome; only the first 5,000 are listed.
            The adjustment verdict and minimal sets are computed exactly and are unaffected.
          </p>
        )}
        <ul className="paths" onMouseLeave={() => p.onHighlight(null)}>
          {a.paths.map((path, i) => {
            const cls = path.causal ? 'causal' : path.status.open ? 'biasing' : 'blocked';
            let why = '';
            if (!path.status.open) {
              const bits = [];
              if (path.status.blockedBy.length) bits.push(`blocked by conditioning on ${path.status.blockedBy.map(label).join(', ')}`);
              if (path.status.closedColliders.length) bits.push(`closed at collider ${path.status.closedColliders.map(label).join(', ')}`);
              why = bits.join("; "); why = why.charAt(0).toUpperCase() + why.slice(1);
            } else if (path.status.openedColliders.length) {
              why = `Opened by conditioning on ${path.status.openedColliders.map((o) => label(o.via)).join(', ')}`;
            }
            return (
              <li
                key={i}
                className={cls}
                onMouseEnter={() => p.onHighlight(path.edgeIds)}
                onFocus={() => p.onHighlight(path.edgeIds)}
                tabIndex={0}
              >
                <span className="path-txt mono">{pathLabel(path, label)}</span>
                <span className="path-tags">
                  <span className={`tag ${path.causal ? 'causal' : 'noncausal'}`}>{path.causal ? 'Causal' : 'Non-causal'}</span>
                  <span className={`tag ${path.status.open ? 'open' : 'closed'}`}>{path.status.open ? 'Open' : 'Blocked'}</span>
                </span>
                {(p.advanced || !path.status.open || path.status.openedColliders.length > 0) && why && <span className="path-why small muted">{why}</span>}
              </li>
            );
          })}
        </ul>
        <p className="small muted legend legend-keys">
          <span><span className="lg causal" /> Open causal</span>
          <span><span className="lg biasing" /> Open non-causal (biasing)</span>
          <span><span className="lg blocked" /> Blocked</span>
        </p>
        <p className="small muted">
          Path rules: <RichText text="d-separation [@pearl2009; @greenland1999dag]. Verdicts are computed exactly on the moralized ancestral graph [@lauritzen1990]." /> <TermHelp id="d-separation" root="../../" />
        </p>
      </CollapsibleCard>

      <CollapsibleCard id="minimal" className="analysis" title="Minimal sets">
        <p className="small muted section-lede">Sets of measured variables that are sufficient for the total effect and from which no variable can be removed. Click one to apply it. <TermHelp id="minimal-set" root="../../" /></p>
        {a.minimalSets.length ? (
          <div className="chips">
            {a.minimalSets.map((s) => {
              const active = JSON.stringify([...s].sort()) === JSON.stringify(current);
              return (
                <button key={s.join('|') || 'empty'} className={`chip ${active ? 'active' : ''}`} onClick={() => p.onApplySet(s)} title="Apply this adjustment set">
                  {setText(s)}
                </button>
              );
            })}
          </div>
        ) : (
          <p className="small warn-text">
            <RichText text="None among the measured variables: the effect is not identifiable by covariate adjustment in this diagram. Other strategies (instruments, front-door, bias analysis) may apply [@pearl2009; @hernan2020]." />
          </p>
        )}
        {a.minimalSetsTruncated && <p className="small muted">Search limited to sets of ≤ 4 variables.</p>}
        <OptimalSetNote {...p} label={label} setText={setText} current={current} />
      </CollapsibleCard>

      {p.spec.adjust.length > 0 && <CoefficientCard {...p} label={label} />}

      <ImplicationsCard {...p} label={label} />

      {p.tv && (
        <p className="small selection-note">
          Several exposure times are marked. The cards below concern the total effect of {label(p.dag.exposure!)} alone, for which adjusting for a
          variable it affects is overadjustment. For the comparison of always and never treating, see Sustained treatment strategies.
        </p>
      )}
      <CollapsibleCard id="adjustment" className="analysis" title="Adjustment set">
        <div className={`verdict ${a.valid ? 'ok' : 'bad'}`}>
          <div className="verdict-h">
            <span className="verdict-icon" aria-hidden>{a.valid ? '✓' : '✗'}</span>
            <div>
              <b>{setText(p.spec.adjust)}</b>
              {p.spec.selectOn.length > 0 && <span className="small"> in the sample restricted to {p.spec.selectOn.map((s) => `${label(s)} = 1`).join(', ')}</span>}
              <div className="small">
                {a.valid
                  ? <>blocks every biasing path from {label(p.dag.exposure!)} to {label(p.dag.outcome!)}{p.spec.selectOn.length ? ' within the selected sample' : ''} without blocking any causal path (adjustment criterion <CiteGroup keys={['shpitser2010', 'perkovic2018']} />).</>
                  : <>is <b>not</b> sufficient for the total effect.</>}
              </div>
            </div>
          </div>
          {a.selection && a.valid && (
            <div className="selection-note small">
              <b>From the sample to the source population. </b>
              {a.selection.outcomeIndependent ? (
                <RichText text={`${label(p.dag.outcome!)} is d-separated from selection given ${label(p.dag.exposure!)}${p.spec.adjust.length ? ' and the adjustment set' : ''}, so effects conditional on the adjustment set are the same in the sample and the source population [@bareinboim2014]. Marginal estimates (g-computation, IPTW, AIPW) are standardized to the sample's covariate distribution, so they can still differ from the source-population effect when the effect varies across covariates on that scale [@lu2022].`} />
              ) : (
                <RichText text={`${label(p.dag.outcome!)} is not d-separated from selection given ${label(p.dag.exposure!)}${p.spec.adjust.length ? ' and the adjustment set' : ''}: even conditional effects estimated in the sample need not equal those in the source population [@bareinboim2014; @lu2022].`} />
              )}
            </div>
          )}
          {a.selection?.oddsRatioPreserved && !a.valid && (
            <div className="selection-note small">
              <b>Outcome-dependent sampling. </b>
              <RichText text={`Selection depends on ${label(p.dag.exposure!)} only through ${label(p.dag.outcome!)}${p.spec.adjust.length ? ' and the adjustment set' : ''}, and ${setText(p.spec.adjust)} would be sufficient without the selection. The odds ratio ${p.spec.adjust.length ? 'conditional on the adjustment set ' : ''}is then the same in the sample as in the source population, as in a case-control study, while risk ratios and risk differences are not [@didelez2010].`} />
            </div>
          )}
          {a.problems.length > 0 && (
            <ul className="problems">
              {a.problems.map((pr, i) => (
                <li key={i}>
                  {pr.message} <CiteGroup keys={pr.cite} />
                  {pr.paths && pr.paths.length > 0 && <PathList paths={pr.paths} />}
                </li>
              ))}
            </ul>
          )}
          {!a.hasCausalPath && (
            <p className="small">There is no directed path from exposure to outcome: the true effect is null.</p>
          )}
        </div>
      </CollapsibleCard>
    </>
  );
}

/** Paths named by a problem; long lists start collapsed. */
function PathList({ paths }: { paths: string[] }) {
  const SHOW = 3;
  if (paths.length <= SHOW) {
    return <ul className="problem-paths">{paths.map((t) => <li key={t} className="mono">{t}</li>)}</ul>;
  }
  return (
    <details className="problem-paths-more">
      <summary>Show the {paths.length} paths</summary>
      <ul className="problem-paths">{paths.map((t) => <li key={t} className="mono">{t}</li>)}</ul>
    </details>
  );
}

function OptimalSetNote(p: Props & { label: (id: string) => string; setText: (s: string[]) => string; current: string[] }) {
  const o = optimalSet(p.dag, p.spec.selectOn);
  if (!o.set) return null;
  const active = JSON.stringify([...o.set].sort()) === JSON.stringify(p.current);
  if (o.unmeasured.length) {
    return (
      <p className="small muted">
        <RichText text={`The optimal adjustment set, ${p.setText(o.set)}, includes the unmeasured ${o.unmeasured.map(p.label).join(', ')}, so it is not available [@henckel2022].`} />
      </p>
    );
  }
  return (
    <div className="optimal-set small">
      <span>Optimal set <TermHelp id="optimal-set" root="../../" />:</span>{' '}
      <button className={`chip ${active ? 'active' : ''}`} onClick={() => p.onApplySet(o.set!)} title="Apply the optimal adjustment set">{p.setText(o.set)}</button>
      <p className="muted"><RichText text="The valid set with the smallest large-sample variance: it is made of the causes of the outcome, and of the variables on its causal paths, that the exposure does not affect, and it leaves out variables that affect only the exposure [@henckel2022; @rotnitzky2020]. Compare sets under Diagnostics." /></p>
    </div>
  );
}

const KIND_TAG = { total: 'Total effect', direct: 'Direct effect', zero: 'Estimates zero', none: 'No causal meaning' } as const;

/** What the other coefficients in the outcome regression estimate (the Table 2 fallacy). */
function CoefficientCard(p: Props & { label: (id: string) => string }) {
  const ms = coefficientMeanings(p.dag, p.spec.adjust, p.spec.selectOn);
  const Y = p.label(p.dag.outcome!), A = p.label(p.dag.exposure!);
  return (
    <CollapsibleCard id="coefficients" className="analysis" title="Other coefficients">
      <p className="small muted section-lede">
        <RichText text={`In a regression of ${Y} on ${A} and the adjustment set, the coefficient of ${A} is the one the set was chosen for. The other coefficients need not estimate anything causal; reporting them as effects is the Table 2 fallacy [@westreich2013].`} />{' '}
        <TermHelp id="table2-fallacy" root="../../" />
      </p>
      <ul className="coef-list">
        {ms.map((m) => (
          <li key={m.id}>
            <b>{p.label(m.id)}</b> <span className={`tag coef-${m.kind}`}>{KIND_TAG[m.kind]}</span>
            <div className="small">{m.text}</div>
            {m.kind === 'none' && m.problems.length > 1 && <PathList paths={m.problems} />}
          </li>
        ))}
      </ul>
      <p className="small muted">These meanings come from the diagram alone. With a logistic model they are conditional odds ratios, which also assume no effect modification by the other variables.</p>
    </CollapsibleCard>
  );
}

/** Conditional independencies the diagram implies, testable against simulated or uploaded data. */
function ImplicationsCard(p: Props & { label: (id: string) => string }) {
  const { list, untestable } = useMemo(() => impliedIndependencies(p.dag), [p.dag]);
  const sig = JSON.stringify(list);
  const [tests, setTests] = useState<{ sig: string; source: string; rows: (ImplicationTest | { x: string; y: string; given: string[]; missing: string[] })[] } | null>(null);
  const L = p.label;
  const text = (i: { x: string; y: string; given: string[] }) => `${L(i.x)} ⫫ ${L(i.y)}${i.given.length ? ` | ${i.given.map(L).join(', ')}` : ''}`;
  const runOn = (data: Map<string, Float64Array>, source: string, byLabel: boolean) => {
    const col = (id: string) => (byLabel ? data.get(L(id)) : data.get(id));
    setTests({
      sig,
      source,
      rows: list.map((imp) => {
        const missing = [imp.x, imp.y, ...imp.given].filter((v) => !col(v));
        if (missing.length) return { ...imp, missing };
        const d = new Map([imp.x, imp.y, ...imp.given].map((v) => [v, col(v)!]));
        return testImplication(d, imp);
      }),
    });
  };
  const simulate = () => {
    const n = p.n ?? 1000;
    runOn(generate(p.dag, drawNoise(p.dag, n, new Rng(Date.now() >>> 0)), n), `a sample of ${n.toLocaleString('en-US')} simulated from this model`, false);
  };
  const upload = (f: File) => {
    f.text().then((t) => {
      const r = parseCsv(t);
      const cols = new Map([...r.columns].filter(([k]) => !r.bad.includes(k)));
      runOn(cols, `${f.name} (${r.rows.toLocaleString('en-US')} rows${r.bad.length ? `; columns with missing or non-numeric values skipped: ${r.bad.join(', ')}` : ''})`, true);
    });
  };
  if (tests && tests.sig !== sig) setTests(null);
  const live = tests && tests.sig === sig ? tests : null;
  const k = live ? live.rows.filter((r) => 'p' in r && r.ok).length : 0;
  return (
    <CollapsibleCard id="implications" className="analysis" title="Testable implications" aside={<span className="muted small">{list.length}</span>}>
      <p className="small muted section-lede">
        <RichText text="Independencies among measured variables that must hold in data if the diagram is right. A failed test is evidence against the diagram, or against the linear or logistic form of the test when a conditioning variable is continuous; passing tests cannot confirm the diagram [@textor2016; @pearl2009]." />
      </p>
      {list.length === 0 ? <p className="small">This diagram implies no testable independence among its measured variables.</p> : (
        <>
          <ul className="implications mono small">
            {list.map((imp, i) => {
              const t = live?.rows[i];
              return (
                <li key={i}>
                  {text(imp)}
                  {t && ('missing' in t
                    ? <span className="muted">: no column for {t.missing.map(L).join(', ')}</span>
                    : t.ok ? <span className={t.p < 0.05 / Math.max(1, k) ? 'warn-text' : t.p < 0.05 ? '' : 'muted'}> p = {t.p < 0.001 ? '< 0.001' : t.p.toFixed(3)}</span> : <span className="muted"> could not be fitted</span>)}
                </li>
              );
            })}
          </ul>
          <div className="row-btns">
            <button className="btn small" onClick={simulate}>Test on simulated data</button>
            <label className="btn small file-btn">Test on a CSV file<input type="file" accept=".csv,text/csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} /></label>
          </div>
          {live && (
            <p className="small muted">
              Tested on {live.source}. Each test regresses the second variable on the first and the conditioning set (logistic or linear; strata when the
              set is binary) and reports the Wald p-value for the first. With {k} tests, about {(0.05 * k).toFixed(1)} would fall below 0.05 by chance
              if the diagram were right; values in red are below the Bonferroni threshold {(0.05 / Math.max(1, k)).toFixed(4)}. The file stays in your browser; its
              column names must match the variable names.
            </p>
          )}
        </>
      )}
      {untestable.length > 0 && <p className="small muted">{untestable.length} non-adjacent pair{untestable.length > 1 ? 's are' : ' is'} connected through unmeasured variables, so {untestable.length > 1 ? 'they imply' : 'it implies'} no testable independence.</p>}
    </CollapsibleCard>
  );
}
