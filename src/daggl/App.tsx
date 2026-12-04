import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { analyze, wouldCreateCycle } from './engine/graph';
import type { SimResult } from './engine/simulate';
import type { DagEdge, DagNode, RiskScale, SimConfig } from './engine/types';
import { convertWeight, distOf, DIST_LABEL, enforceScales, invalidNodes, scaleOf, tidyDag } from './engine/scales';
import type { Interaction } from './engine/types';
import { toPython } from './engine/pyexport';
import { toPythonTV, toRTV } from './engine/tvexport';
import { toR } from './engine/rexport';
import { fromDagitty, toDagitty } from './engine/dagitty';
import { PRESETS, type Level } from './presets';
import { decodeState, encodeState, fromPreset, type LabState } from './state';
import { Canvas, type Selection, type Tool } from './components/Canvas';
import { Inspector, isMediatorCandidate } from './components/Inspector';
import { effectiveSpec, observationCovariates } from './engine/missing';
import { modifierOk } from './engine/exact';
import { descendantsOf } from './engine/simulate';
import { AnalysisPanel } from './components/AnalysisPanel';
import { ResultsPanel } from './components/ResultsPanel';
import { DiagnosticsPanel } from './components/DiagnosticsPanel';
import { TVPanel } from './components/TVPanel';
import { tvExposures, tvSetup } from './engine/timevarying';
import { ReferenceList, RichText } from '../shared/Cite';
import { ThemeToggle } from '../shared/theme';
import { CollapsibleCard, store } from './components/CollapsibleCard';


function initialState(): LabState {
  const h = location.hash.slice(1);
  if (h) {
    const s = decodeState(h);
    if (s) { enforceScales(s.dag); return s; }
  }
  return fromPreset('confounding');
}

/** Key over everything that affects the simulation (positions excluded). */
const modelKey = (s: LabState) =>
  JSON.stringify([s.dag.nodes.map(({ x: _x, y: _y, ...rest }) => rest), s.dag.edges, s.dag.exposure, s.dag.outcome, s.spec, s.cfg]);

export function App() {
  const [state, setState] = useState<LabState>(initialState);
  const [selection, setSelection] = useState<Selection>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [advanced, setAdvanced] = useState(() => store.get('daggl.mode') === 'advanced');
  const [showParams, setShowParams] = useState(true);
  const [highlight, setHighlight] = useState<string[] | null>(null);
  const [live, setLive] = useState(true);
  const [result, setResult] = useState<SimResult | null>(null);
  const [resultKey, setResultKey] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [showRefs, setShowRefs] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dagittyDialog, setDagittyDialog] = useState<null | 'export' | 'import'>(null);
  const [popover, setPopover] = useState<{ type: 'node' | 'edge'; id: string; x: number; y: number; flip: boolean } | null>(null);
  const [leftOpen, setLeftOpen] = useState(() => store.get('daggl.left') !== 'closed');
  const [rightOpen, setRightOpen] = useState(() => store.get('daggl.right') !== 'closed');
  useEffect(() => { store.set('daggl.left', leftOpen ? 'open' : 'closed'); }, [leftOpen]);
  useEffect(() => { store.set('daggl.right', rightOpen ? 'open' : 'closed'); }, [rightOpen]);
  // Close the node menu when the selection moves elsewhere or the node disappears.
  useEffect(() => {
    if (popover && (selection?.type !== popover.type || selection.id !== popover.id)) setPopover(null);
  }, [selection, popover]);

  const { dag, spec, cfg } = state;
  /** The spec as analyzed: complete-case restriction added for missing variables. */
  const effSpec = useMemo(() => effectiveSpec(dag, spec), [dag, spec]);
  const analysis = useMemo(() => analyze(dag, effSpec.adjust, effSpec.selectOn), [dag, effSpec]);
  const obsCov = useMemo(() => observationCovariates(dag, effSpec), [dag, effSpec]);
  const tvMode = tvExposures(dag, spec).length > 1;
  const tv = useMemo(() => (tvMode ? tvSetup(dag, effSpec) : null), [tvMode, dag, effSpec]);
  const preset = PRESETS.find((p) => p.id === state.presetId) ?? null;
  const key = modelKey(state);
  const invalid = useMemo(() => invalidNodes(dag).map((n) => ({ id: n.id, label: n.label })), [dag]);
  const canRun = analysis.ready && dag.nodes.find((n) => n.id === dag.exposure)?.kind === 'binary' && invalid.length === 0;

  const toastTimer = useRef<number | undefined>(undefined);
  const flash = (msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), Math.max(2600, msg.length * 60));
  };
  useEffect(() => { store.set('daggl.mode', advanced ? 'advanced' : 'basic'); }, [advanced]);

  // Keep the URL shareable.
  useEffect(() => {
    const t = window.setTimeout(() => history.replaceState(null, '', `#${encodeState(state)}`), 300);
    return () => window.clearTimeout(t);
  }, [state]);

  // ---- simulation worker ----
  const worker = useRef<Worker | null>(null);
  const runId = useRef(0);
  const busy = useRef(false);
  const run = useCallback(() => {
    if (!canRun) return;
    // A busy worker would finish its old run first, so start a fresh one.
    if (busy.current && worker.current) { worker.current.terminate(); worker.current = null; }
    if (!worker.current) {
      worker.current = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    }
    const id = ++runId.current;
    const k = key;
    setRunning(true); setProgress(0); setError(null);
    busy.current = true;
    worker.current.onmessage = (e) => {
      const m = e.data;
      if (m.runId !== id) return;
      if (m.type === 'progress') setProgress(m.done);
      else if (m.type === 'done') { busy.current = false; setResult(m.res); setResultKey(k); setRunning(false); }
      else if (m.type === 'error') { busy.current = false; setError(m.message); setRunning(false); }
    };
    worker.current.onerror = (e) => { if (runId.current === id) { busy.current = false; setError(e.message || 'The simulation worker failed to start.'); setRunning(false); } };
    worker.current.postMessage({ runId: id, dag, spec: effSpec, cfg });
  }, [canRun, key, dag, effSpec, cfg]);
  const runRef = useRef(run);
  runRef.current = run;

  useEffect(() => () => worker.current?.terminate(), []);
  useEffect(() => {
    if (!live || !canRun || key === resultKey) return;
    // Call the latest run when the timer fires, not the one from when it was set.
    const t = window.setTimeout(() => runRef.current(), 450);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, live, canRun]);

  // ---- undo / redo ----
  // Snapshots of the whole lab state. Rapid changes with the same tag (dragging a node,
  // moving a slider) collapse into one step.
  const past = useRef<LabState[]>([]);
  const future = useRef<LabState[]>([]);
  const lastTag = useRef<{ tag: string; t: number } | null>(null);
  const [, setHistVer] = useState(0);
  const record = (tag = 'edit') => {
    const now = Date.now();
    const last = lastTag.current;
    lastTag.current = { tag, t: now };
    if (tag !== 'edit' && last && last.tag === tag && now - last.t < 800) return;
    past.current.push(state);
    if (past.current.length > 100) past.current.shift();
    future.current = [];
    setHistVer((v) => v + 1);
  };
  const undo = () => {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.push(state);
    lastTag.current = null;
    setState(prev); setSelection(null); setPopover(null); setHistVer((v) => v + 1);
  };
  const redo = () => {
    const next = future.current.pop();
    if (!next) return;
    past.current.push(state);
    lastTag.current = null;
    setState(next); setSelection(null); setPopover(null); setHistVer((v) => v + 1);
  };

  // ---- state mutations ----
  /**
   * Apply a change. Afterwards, any risk-ratio or risk-difference variable whose causes now
   * have no limit (so no valid arrows exist) is moved to odds ratios, and the toast says why.
   */
  const update = (f: (s: LabState) => LabState, tag = 'edit', note?: string) => {
    record(tag);
    const next = f(structuredClone(state));
    const tidied = tidyDag(next.dag);
    const switched = enforceScales(next.dag);
    if (next.spec.modifier && (!next.dag.exposure || !modifierOk(next.dag, next.spec, descendantsOf(next.dag, next.dag.exposure)))) next.spec.modifier = null;
    if (next.spec.laterExposures?.length) {
      next.spec.laterExposures = next.spec.laterExposures.filter((id) => {
        const n = next.dag.nodes.find((x) => x.id === id);
        return n && n.kind === 'binary' && !n.unobserved && id !== next.dag.exposure && id !== next.dag.outcome;
      });
    }
    // The IPCW estimator only makes sense while some variable is sometimes missing.
    if (next.cfg.estimators.includes('ipcw') && !next.dag.nodes.some((n) => n.missingOf)) next.cfg.estimators = next.cfg.estimators.filter((e) => e !== 'ipcw');
    if (next.spec.mediator && !isMediatorCandidate(next.dag, next.spec.mediator)) next.spec.mediator = null;
    setState(next);
    const msgs = [note, ...tidied];
    if (switched.length) {
      msgs.push(`Arrows into ${switched.join(', ')} switched to odds ratios: a cause with no upper or lower limit would push a risk ratio or risk difference outside 0 to 1.`);
    }
    const m = msgs.filter(Boolean).join(' ');
    if (m) flash(m);
  };
  const label = (id: string) => dag.nodes.find((n) => n.id === id)?.label ?? id;

  const actions = {
    updateNode: (id: string, patch: Partial<DagNode>) => {
      const cur = dag.nodes.find((x) => x.id === id)!;
      if (patch.label !== undefined && dag.nodes.some((x) => x.id !== id && x.label === patch.label)) {
        flash(`Another variable is already called ${patch.label}.`); return;
      }
      let note: string | undefined;
      if (patch.kind && patch.kind !== cur.kind) {
        note = patch.kind === 'continuous'
          ? `${cur.label} is now continuous: ${DIST_LABEL[distOf(cur)].toLowerCase()} with mean ${patch.base ?? 0} and SD ${cur.noiseSd}. Arrows out of ${cur.label} now mean per 1-unit increase.`
          : `${cur.label} is now binary with baseline risk ${patch.base ?? cur.base}. Arrows out of ${cur.label} now compare ${cur.label} = 1 with ${cur.label} = 0.`;
      }
      update((s) => {
        const n = s.dag.nodes.find((x) => x.id === id)!;
        if (patch.label !== undefined && s.dag.nodes.some((x) => x.id !== id && x.label === patch.label)) return s;
        Object.assign(n, patch);
        if (patch.unobserved) s.spec.adjust = s.spec.adjust.filter((z) => z !== id);
        return s;
      }, `node:${id}:${Object.keys(patch).sort().join()}`, note);
    },
    setRole: (id: string, role: 'exposure' | 'outcome' | 'covariate') => update((s) => {
      // An exposure must be binary; converting changes what its arrows mean (see the note below).
      if (s.dag.exposure === id) s.dag.exposure = null;
      if (s.dag.outcome === id) s.dag.outcome = null;
      if (role !== 'covariate') {
        s.dag[role] = id;
        s.spec.adjust = s.spec.adjust.filter((z) => z !== id);
        s.spec.selectOn = s.spec.selectOn.filter((z) => z !== id);
        const n = s.dag.nodes.find((x) => x.id === id)!;
        n.unobserved = false;
        if (role === 'exposure' && n.kind !== 'binary') { n.kind = 'binary'; n.base = 0.3; }
      }
      return s;
    }, 'edit', role === 'exposure' && dag.nodes.find((x) => x.id === id)?.kind !== 'binary'
      ? `${label(id)} is now binary with baseline risk 0.3, because the exposure must be binary. Arrows out of it now compare 1 with 0.`
      : undefined),
    toggleAdjust: (id: string) => update((s) => {
      s.spec.adjust = s.spec.adjust.includes(id) ? s.spec.adjust.filter((z) => z !== id) : [...s.spec.adjust, id];
      return s;
    }),
    toggleModifier: (id: string) => update((s) => {
      s.spec.modifier = s.spec.modifier === id ? null : id;
      return s;
    }),
    addMissingness: (id: string) => {
      const src = dag.nodes.find((n) => n.id === id)!;
      let lab = `R_${src.label}`;
      while (dag.nodes.some((n) => n.label === lab)) lab += '_';
      const rid = `r${Date.now().toString(36)}`;
      update((s) => {
        s.dag.nodes.push({ id: rid, label: lab, x: src.x + 80, y: src.y - 70, kind: 'binary', base: 0.8, noiseSd: 1, unobserved: false, missingOf: id });
        if (!s.cfg.estimators.includes('ipcw')) s.cfg.estimators = [...s.cfg.estimators, 'ipcw'];
        return s;
      }, 'edit', `${lab} is 1 when ${src.label} is recorded (80% for now, completely at random). Draw arrows into ${lab} to make missingness depend on other variables.`);
      setSelection({ type: 'node', id: rid });
    },
    toggleLaterExposure: (id: string) => update((s) => {
      const cur = s.spec.laterExposures ?? [];
      s.spec.laterExposures = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
      s.spec.adjust = s.spec.adjust.filter((z) => z !== id);
      return s;
    }),
    toggleEventOf: (id: string, child: string) => update((s) => {
      const n = s.dag.nodes.find((x) => x.id === id)!;
      if (n.eventOf === child) delete n.eventOf; else n.eventOf = child;
      return s;
    }),
    toggleMediator: (id: string) => update((s) => {
      s.spec.mediator = s.spec.mediator === id ? null : id;
      return s;
    }),
    addProxy: (id: string) => {
      const src = dag.nodes.find((n) => n.id === id)!;
      let label = `${src.label}*`;
      while (dag.nodes.some((n) => n.label === label)) label += '*';
      const pid = `m${Date.now().toString(36)}`;
      const binary = src.kind === 'binary';
      const proxy: DagNode = {
        id: pid, label, x: src.x + 90, y: src.y + 70, kind: src.kind, unobserved: false, measures: id,
        base: binary ? 0.1 : 0, noiseSd: 0.5, ...(binary ? { scale: 'RD' as const } : { dist: 'normal' as const }),
      };
      const msg = binary
        ? `${label} measures ${src.label} with sensitivity 0.80 and specificity 0.90. ${src.label} is now unmeasured, so adjustment uses ${label}.`
        : `${label} measures ${src.label} with error SD 0.5. ${src.label} is now unmeasured, so adjustment uses ${label}.`;
      update((s) => {
        s.dag.nodes.push(proxy);
        s.dag.edges.push({ id: `e${pid}`, from: id, to: pid, weight: binary ? 0.7 : 1 });
        s.dag.nodes.find((n) => n.id === id)!.unobserved = true;
        if (s.spec.adjust.includes(id)) s.spec.adjust = s.spec.adjust.map((z) => (z === id ? pid : z));
        return s;
      }, 'edit', msg);
      setSelection({ type: 'node', id: pid });
    },
    setMeasurement: (id: string, se: number, sp: number) => update((s) => {
      const n = s.dag.nodes.find((x) => x.id === id)!;
      n.base = 1 - sp;
      const e = s.dag.edges.find((x) => x.to === id && x.from === n.measures);
      if (e) e.weight = se - (1 - sp);
      return s;
    }, `measure:${id}`),
    toggleSelectOn: (id: string) => update((s) => {
      s.spec.selectOn = s.spec.selectOn.includes(id) ? s.spec.selectOn.filter((z) => z !== id) : [...s.spec.selectOn, id];
      return s;
    }),
    deleteNode: (id: string) => {
      update((s) => {
        s.dag.nodes = s.dag.nodes.filter((n) => n.id !== id);
        s.dag.edges = s.dag.edges.filter((e) => e.from !== id && e.to !== id);
        if (s.dag.exposure === id) s.dag.exposure = null;
        if (s.dag.outcome === id) s.dag.outcome = null;
        s.spec.adjust = s.spec.adjust.filter((z) => z !== id);
        s.spec.selectOn = s.spec.selectOn.filter((z) => z !== id);
        return s;
      });
      setSelection(null);
    },
    updateEdge: (id: string, patch: Partial<DagEdge>) => update((s) => {
      Object.assign(s.dag.edges.find((e) => e.id === id)!, patch);
      return s;
    }, `edge:${id}:${Object.keys(patch).sort().join()}`),
    setScale: (id: string, scale: RiskScale, weights: Record<string, number>, inter?: Interaction[]) => update((s) => {
      const n = s.dag.nodes.find((x) => x.id === id)!;
      n.scale = scale;
      if (inter) n.inter = inter;
      for (const e of s.dag.edges) if (weights[e.id] !== undefined) e.weight = weights[e.id];
      return s;
    }),
    reverseEdge: (id: string) => {
      const e = dag.edges.find((x) => x.id === id)!;
      const without = { ...dag, edges: dag.edges.filter((x) => x.id !== id) };
      if (wouldCreateCycle(without, e.to, e.from)) { flash('Reversing this arrow would create a cycle.'); return; }
      const oc = dag.nodes.find((n) => n.id === e.to)!, nc = dag.nodes.find((n) => n.id === e.from)!;
      const meaning = nc.kind === 'continuous' ? `a change in the mean of ${nc.label}`
        : ({ OR: 'a log odds ratio', RR: 'a log risk ratio', RD: 'a risk difference' } as const)[scaleOf(nc)] + ` for ${nc.label}`;
      const note = oc.kind !== nc.kind ? `The weight ${e.weight.toFixed(2)} now means ${meaning}, so its size has a different meaning. Check it in the Inspector.` : undefined;
      update((s) => {
        const x = s.dag.edges.find((y) => y.id === id)!;
        const oldChild = s.dag.nodes.find((n) => n.id === x.to)!;
        const newChild = s.dag.nodes.find((n) => n.id === x.from)!;
        [x.from, x.to] = [x.to, x.from];
        // Keep the arrow's effect when the new child uses a different risk scale.
        if (oldChild.kind === 'binary' && newChild.kind === 'binary') x.weight = convertWeight(x.weight, newChild.base, scaleOf(oldChild), scaleOf(newChild));
        return s;
      }, 'edit', note);
    },
    deleteEdge: (id: string) => {
      update((s) => { s.dag.edges = s.dag.edges.filter((e) => e.id !== id); return s; });
      setSelection(null);
    },
  };

  const addNode = (x: number, y: number) => {
    let k = dag.nodes.length + 1;
    while (dag.nodes.some((n) => n.label === `V${k}` || n.id === `n${k}`)) k++;
    const node: DagNode = { id: `n${k}`, label: `V${k}`, x, y, kind: 'binary', base: 0.3, noiseSd: 1, unobserved: false };
    update((s) => { s.dag.nodes.push(node); return s; });
    setSelection({ type: 'node', id: node.id });
  };
  const addEdge = (from: string, to: string) => {
    if (dag.edges.some((e) => (e.from === from && e.to === to) || (e.from === to && e.to === from))) {
      flash('These variables are already connected.'); return;
    }
    if (wouldCreateCycle(dag, from, to)) { flash(`${label(from)} → ${label(to)} would create a cycle; DAGs must be acyclic.`); return; }
    const child = dag.nodes.find((n) => n.id === to)!;
    const parent = dag.nodes.find((n) => n.id === from)!;
    if (parent.missingOf) { flash(`${parent.label} only records whether ${label(parent.missingOf)} is missing, so it cannot cause anything.`); return; }
    if (child.measures) {
      flash(`${child.label} is a measurement of ${label(child.measures)}, so it can have no other causes. Differential measurement error is not supported yet.`);
      return;
    }
    const edge: DagEdge = { id: `e${Date.now().toString(36)}`, from, to, weight: child.kind !== 'binary' ? 0.5 : scaleOf(child) === 'RD' ? 0.1 : Math.log(2) };
    update((s) => { s.dag.edges.push(edge); return s; });
    setSelection({ type: 'edge', id: edge.id });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, select, textarea')) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selection) {
        e.preventDefault();
        if (selection.type === 'node') actions.deleteNode(selection.id); else actions.deleteEdge(selection.id);
      } else if (e.key === 'Escape') { setSelection(null); setTool('select'); setPopover(null); setMenuOpen(false); }
      else if (e.key === 'c' && !e.metaKey && !e.ctrlKey) setTool((x) => (x === 'connect' ? 'select' : 'connect'));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Stop any simulation still running for the previous diagram, so its result cannot arrive later.
  const cancelRun = () => { runId.current++; busy.current = false; worker.current?.terminate(); worker.current = null; setRunning(false); };
  const loadPreset = (id: string) => {
    record();
    cancelRun();
    setState(fromPreset(id));
    setSelection(null); setResult(null); setResultKey(null);
  };
  const exportR = () => {
    const blob = new Blob([toR(dag, effSpec)], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const el = document.createElement('a');
    el.href = url; el.download = `daggl-${state.presetId ?? 'model'}.R`; el.click();
    URL.revokeObjectURL(url);
  };
  const exportPython = () => {
    if (!canRun) { flash('Set a binary exposure and an outcome first.'); return; }
    const blob = new Blob([toPython(dag, effSpec, cfg)], { type: 'text/x-python' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `daggl_${state.presetId ?? 'custom'}.py`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const download = (text: string, name: string, type: string) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const exportTV = (lang: 'py' | 'R') => {
    if (!tv || 'reason' in tv) { flash(tv ? tv.reason : 'Mark a later exposure first.'); return; }
    const base = `daggl_${state.presetId ?? 'custom'}_strategies`;
    if (lang === 'py') download(toPythonTV(dag, tv, cfg), `${base}.py`, 'text/x-python');
    else download(toRTV(dag, tv, cfg), `${base}.R`, 'text/plain');
  };
  const share = async () => {
    const url = `${location.origin}${location.pathname}#${encodeState(state)}`;
    try { await navigator.clipboard.writeText(url); flash('Link to this exact scenario copied.'); }
    catch { flash('Copy the URL from the address bar to share this scenario.'); }
  };
  const isModified = preset ? modelKey(fromPreset(preset.id)) !== modelKey({ ...state, cfg: fromPreset(preset.id).cfg }) : false;
  const levels: Level[] = ['Foundations', 'Intermediate', 'Advanced'];

  return (
    <div className="lab-root">
      <header className="lab-header">
        <div className="brand">
          <a href="../../" className="btn home-btn">← Home</a>
          <h1>DAGgl</h1>
        </div>
        <div className="header-controls">
          <label className="scenario-pick">
            <span className="scenario-label">Scenario</span>
            <select value={state.presetId ?? ''} onChange={(e) => loadPreset(e.target.value)}>
              {!state.presetId && <option value="">Custom</option>}
              {PRESETS.filter((p) => p.level === 'Start').map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
              {levels.map((lv) => (
                <optgroup key={lv} label={lv}>
                  {PRESETS.filter((p) => p.level === lv).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          <div className="seg" role="group" aria-label="Interface depth">
            <button aria-pressed={!advanced} onClick={() => setAdvanced(false)}>Basic</button>
            <button aria-pressed={advanced} onClick={() => setAdvanced(true)}>Advanced</button>
          </div>
          <div className="menu-wrap">
            <button className="btn" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}>Share / Export ▾</button>
            {menuOpen && (
              <>
                <div className="menu-back" onClick={() => setMenuOpen(false)} />
                <div className="menu card" role="menu">
                  <button role="menuitem" onClick={() => { setMenuOpen(false); share(); }}>Copy link to this scenario</button>
                  <button role="menuitem" onClick={() => { setMenuOpen(false); exportPython(); }}>Export Python script</button>
                  <button role="menuitem" onClick={() => { setMenuOpen(false); exportR(); }}>Export R script (dagitty)</button>
                  {tv && <button role="menuitem" onClick={() => { setMenuOpen(false); exportTV('py'); }}>Export Python script (sustained strategies)</button>}
                  {tv && <button role="menuitem" onClick={() => { setMenuOpen(false); exportTV('R'); }}>Export R script (sustained strategies)</button>}
                  <button role="menuitem" onClick={() => { setMenuOpen(false); setDagittyDialog('export'); }}>Export to DAGitty</button>
                  <hr />
                  <button role="menuitem" onClick={() => { setMenuOpen(false); setDagittyDialog('import'); }}>Import from DAGitty</button>
                </div>
              </>
            )}
          </div>
          <button className="btn" onClick={() => setShowRefs(true)}>References</button>
          <a className="btn" href="../../glossary/" target="_blank" rel="noreferrer">Glossary</a>
          <ThemeToggle />
        </div>
      </header>

      <main className={`lab ${leftOpen ? '' : 'left-closed'} ${rightOpen ? '' : 'right-closed'}`}>
        <aside className="col-left">
          <PanelToggle side="left" open={leftOpen} onToggle={() => setLeftOpen((v) => !v)} label="Scenario & inspector" />
          {leftOpen && <>
          {preset && (
            <CollapsibleCard
              id="scenario"
              className="scenario"
              title={preset.title}
              aside={preset.level !== 'Start' ? <span className="level">{preset.level}</span> : undefined}
            >
                {preset.body.map((b, i) => <p key={i}><RichText text={b} /></p>)}
                <h3 className="sub">Try this</h3>
                <ol className="try">{preset.tryThis.map((t, i) => <li key={i}>{t}</li>)}</ol>
                {isModified && <button className="btn small" onClick={() => loadPreset(preset.id)}>Reset scenario</button>}
            </CollapsibleCard>
          )}
          <CollapsibleCard id="inspector" title="Inspector">
            <Inspector dag={dag} spec={spec} selection={selection} advanced={advanced} {...actions} />
          </CollapsibleCard>
          </>}
        </aside>

        <section className="col-center">
          <div className="card canvas-card">
            <div className="canvas-toolbar">
              <div className="seg" role="group" aria-label="Canvas tool">
                <button aria-pressed={tool === 'select'} onClick={() => setTool('select')}>Select / move</button>
                <button aria-pressed={tool === 'connect'} onClick={() => setTool('connect')} title="Shortcut: C">Connect</button>
              </div>
              <button className="btn small" onClick={() => addNode(300, 180)}>+ Variable</button>
              <div className="seg small-seg" role="group" aria-label="History">
                <button onClick={undo} disabled={!past.current.length} title="Undo (Ctrl+Z or ⌘Z)">Undo</button>
                <button onClick={redo} disabled={!future.current.length} title="Redo (Ctrl+Shift+Z or ⌘⇧Z)">Redo</button>
              </div>
              <label className="small"><input type="checkbox" checked={showParams} onChange={(e) => setShowParams(e.target.checked)} /> Show effect sizes</label>
              <span className="canvas-legend small muted">
                <span className="lg-node exposure" /> Exposure <span className="lg-node outcome" /> Outcome <span className="lg-box" /> Adjusted <span className="lg-box restricted" /> Restricted <span className="lg-dash" /> Unmeasured <span className="lg-cont">≈</span> Continuous
              </span>
            </div>
            <div className="canvas-wrap">
              <Canvas
                dag={dag} spec={effSpec} analysis={analysis} selection={selection} tool={tool}
                showParams={showParams} highlight={highlight}
                onSelect={setSelection}
                onMoveNode={(id, x, y) => { record(`move:${id}`); setState((s) => ({ ...s, dag: { ...s.dag, nodes: s.dag.nodes.map((n) => (n.id === id ? { ...n, x, y } : n)) } })); }}
                onAddNode={addNode}
                onAddEdge={addEdge}
                onLongPress={(target, anchor) => setPopover({ ...target, ...anchor })}
              />
              {popover && (() => {
                const n = popover.type === 'node' ? dag.nodes.find((x) => x.id === popover.id) : undefined;
                const ed = popover.type === 'edge' ? dag.edges.find((x) => x.id === popover.id) : undefined;
                if (!n && !ed) return null;
                const title = n ? n.label : `${label(ed!.from)} → ${label(ed!.to)}`;
                return (
                  <div
                    className={`node-pop card ${popover.flip ? 'flip' : ''}`}
                    style={{ left: popover.x, top: popover.y }}
                    role="dialog"
                    aria-label={`Options for ${title}`}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    <div className="node-pop-h">
                      <b>{title}</b>
                      <button className="icon-btn" onClick={() => setPopover(null)} aria-label="Close">×</button>
                    </div>
                    <Inspector dag={dag} spec={spec} selection={{ type: popover.type, id: popover.id }} advanced={advanced} hideTitle {...actions} />
                  </div>
                );
              })()}
            </div>
          </div>
          {tv && (
            <section className="section sim-section">
              <div className="card-h"><h2>Sustained treatment strategies</h2></div>
              <div className="card-b"><TVPanel dag={dag} spec={effSpec} cfg={cfg} setup={tv} modelKey={key} advanced={advanced}
                onStrategies={(st) => update((s) => { s.spec.strategies = st[0] && Object.keys(st[0]).length + Object.keys(st[1]).length ? st : undefined; return s; })} /></div>
            </section>
          )}
          <section className="section sim-section">
            <div className="card-h"><h2>{tv ? `Simulation: effect of ${label(dag.exposure!)} alone` : 'Simulation'}</h2></div>
            <div className="card-b">
              <ResultsPanel
                dag={dag} result={result} running={running} progress={progress} error={error}
                stale={resultKey !== null && resultKey !== key} cfg={cfg} live={live} advanced={advanced} canRun={canRun}
                graphValid={analysis.valid} invalid={invalid} adjust={spec.adjust} obsCov={obsCov}
                onSelectNode={(id) => setSelection({ type: 'node', id })}
                onRun={run} onLive={setLive}
                onCfg={(patch: Partial<SimConfig>) => { record(`cfg:${Object.keys(patch).sort().join()}`); setState((s) => ({ ...s, cfg: { ...s.cfg, ...patch } })); }}
              />
            </div>
          </section>
          <CollapsibleCard id="diagnostics" className="sim-section" title="Diagnostics">
            <DiagnosticsPanel
              dag={dag} spec={effSpec} cfg={cfg} analysis={analysis} modelKey={key} canRun={canRun}
              onHighlight={setHighlight}
              onApplySet={(set) => update((s) => { s.spec.adjust = [...set]; return s; })}
            />
          </CollapsibleCard>
        </section>

        <aside className="col-right">
          <PanelToggle side="right" open={rightOpen} onToggle={() => setRightOpen((v) => !v)} label="Paths & adjustment" />
          {rightOpen && (
            <AnalysisPanel
              dag={dag} spec={effSpec} analysis={analysis} advanced={advanced} n={cfg.n} tv={tv}
              onHighlight={setHighlight}
              onApplySet={(set) => update((s) => { s.spec.adjust = [...set]; return s; })}
            />
          )}
        </aside>
      </main>

      <footer className="lab-footer small muted">
        <p>
          DAGgl runs entirely in your browser; nothing is uploaded. The structural model, estimators and
          performance measures are documented in the exported Python script.{' '}
          <RichText text="Graphical rules follow [@pearl2009; @greenland1999dag; @shpitser2010]; see also DAGitty [@textor2016]." />
        </p>
      </footer>

      {showRefs && (
        <div className="modal-back" onClick={() => setShowRefs(false)}>
          <div className="card modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="References">
            <div className="card-h"><h2>References</h2><button className="btn small" onClick={() => setShowRefs(false)}>Close</button></div>
            <div className="card-b"><ReferenceList /></div>
          </div>
        </div>
      )}
      {dagittyDialog && (
        <DagittyDialog
          mode={dagittyDialog}
          code={dagittyDialog === 'export' ? toDagitty(dag, effSpec) : ''}
          onClose={() => setDagittyDialog(null)}
          onImport={(text) => {
            const r = fromDagitty(text);
            if (!r.ok) return r.error;
            record();
            cancelRun();
            setState((s) => ({ ...s, dag: r.dag, spec: r.spec, presetId: null }));
            setSelection(null); setResult(null); setResultKey(null);
            setDagittyDialog(null);
            flash(r.notes.join(' '));
            return null;
          }}
        />
      )}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

function PanelToggle({ side, open, onToggle, label }: { side: 'left' | 'right'; open: boolean; onToggle: () => void; label: string }) {
  // Arrow points the direction the panel will move.
  const arrow = side === 'left' ? (open ? '◀' : '▶') : (open ? '▶' : '◀');
  return (
    <button
      className={`panel-toggle ${side} ${open ? 'open' : 'closed'}`}
      onClick={onToggle}
      aria-expanded={open}
      title={open ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
    >
      <span className="arrow" aria-hidden>{arrow}</span>
      <span className="panel-toggle-label">{open ? 'Hide' : label}</span>
    </button>
  );
}

function DagittyDialog({ mode, code, onClose, onImport }: {
  mode: 'export' | 'import';
  code: string;
  onClose: () => void;
  onImport: (text: string) => string | null;
}) {
  const [text, setText] = useState(code);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); } catch { setCopied(false); }
  };
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="card modal dagitty-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={mode === 'export' ? 'Export to DAGitty' : 'Import from DAGitty'}>
        <div className="card-h">
          <h2>{mode === 'export' ? 'Export to DAGitty' : 'Import from DAGitty'}</h2>
          <button className="btn small" onClick={onClose}>Close</button>
        </div>
        <div className="card-b">
          <p className="small muted">
            {mode === 'export'
              ? <>Paste this into the Model code box at <a href="https://www.dagitty.net/dags.html" target="_blank" rel="noreferrer">dagitty.net</a>, or into <code>dagitty()</code> in R. Effect sizes are not included.</>
              : <>Paste DAGitty model code, from the Model code box at dagitty.net or from <code>print()</code> in R. This replaces the current diagram; Undo brings it back.</>}
          </p>
          <textarea
            className="dagitty-code"
            value={text}
            readOnly={mode === 'export'}
            onChange={(e) => { setText(e.target.value); setErr(null); }}
            spellCheck={false}
            rows={12}
            placeholder={'dag {\n  A [exposure]\n  Y [outcome]\n  L -> A\n  L -> Y\n  A -> Y\n}'}
            autoFocus
          />
          {err && <p className="warn-text small" role="alert">{err}</p>}
          <div className="dialog-actions">
            {mode === 'export'
              ? <button className="btn primary" onClick={copy}>{copied ? 'Copied' : 'Copy code'}</button>
              : <button className="btn primary" onClick={() => setErr(onImport(text))} disabled={!text.trim()}>Import</button>}
          </div>
        </div>
      </div>
    </div>
  );
}
