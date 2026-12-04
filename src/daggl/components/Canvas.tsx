import { useRef, useState } from 'react';
import type { Analysis } from '../engine/graph';
import type { AnalysisSpec, Dag } from '../engine/types';
import { edgeMeaning } from '../edgeMeaning';
export { fmtOR } from '../edgeMeaning';

export type Selection = { type: 'node' | 'edge'; id: string } | null;
export type Tool = 'select' | 'connect';

export const W = 600, H = 360, R = 24;

interface Props {
  dag: Dag;
  spec: AnalysisSpec;
  analysis: Analysis;
  selection: Selection;
  tool: Tool;
  showParams: boolean;
  highlight: string[] | null;
  onSelect: (s: Selection) => void;
  onMoveNode: (id: string, x: number, y: number) => void;
  onAddNode: (x: number, y: number) => void;
  onAddEdge: (from: string, to: string) => void;
  /** Click-and-hold (or right-click) on a node; anchor in px relative to the canvas element. */
  onLongPress: (target: { type: 'node' | 'edge'; id: string }, anchor: { x: number; y: number; flip: boolean }) => void;
}

const HOLD_MS = 450;

export function Canvas(p: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ id: string; dx: number; dy: number; x0: number; y0: number; moved: boolean } | null>(null);
  const holdTimer = useRef<number | null>(null);
  const holdStart = useRef<{ x: number; y: number } | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [pressing, setPressing] = useState<string | null>(null);
  const cancelHold = () => {
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    holdTimer.current = null;
    holdStart.current = null;
    setPressing(null);
  };

  const toSvg = (e: { clientX: number; clientY: number }) => {
    const svg = svgRef.current!;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const r = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    return { x: r.x, y: r.y };
  };
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
  const anchorOf = (x: number, y: number) => {
    const svg = svgRef.current!;
    const m = svg.getScreenCTM()!;
    const box = svg.getBoundingClientRect();
    const px = m.a * x + m.e - box.left, py = m.d * y + m.f - box.top;
    return { x: px, y: py, flip: px > box.width / 2 };
  };

  // Color edges by the open paths they belong to (DAGitty-style convention).
  const biasing = new Set<string>();
  const causal = new Set<string>();
  for (const path of p.analysis.paths) {
    if (!path.status.open) continue;
    for (const e of path.edgeIds) (path.causal ? causal : biasing).add(e);
  }
  const hl = new Set(p.highlight ?? []);
  const nodeById = new Map(p.dag.nodes.map((n) => [n.id, n]));
  const adjust = new Set(p.spec.adjust);
  const sel = new Set(p.spec.selectOn);

  return (
    <svg
      ref={svgRef}
      className={`dag-canvas tool-${p.tool}`}
      viewBox={`0 0 ${W} ${H}`}
      role="application"
      aria-label="Causal diagram editor. Double-click to add a variable."
      onPointerDown={(e) => {
        if (e.target === svgRef.current) { p.onSelect(null); setSource(null); }
      }}
      onDoubleClick={(e) => {
        if (e.target !== svgRef.current) return;
        const { x, y } = toSvg(e);
        p.onAddNode(clamp(x, 30, W - 30), clamp(y, 30, H - 30));
      }}
      onContextMenu={(e) => e.preventDefault()}
      onPointerMove={(e) => {
        const hs = holdStart.current;
        if (hs && !drag.current) {
          const q = toSvg(e);
          if (Math.hypot(q.x - hs.x, q.y - hs.y) >= 4) cancelHold();
        }
        const d = drag.current;
        if (!d) return;
        const { x, y } = toSvg(e);
        if (!d.moved && Math.hypot(x - d.x0, y - d.y0) < 4) return;
        if (!d.moved) cancelHold();
        d.moved = true;
        p.onMoveNode(d.id, clamp(x - d.dx, R + 4, W - R - 4), clamp(y - d.dy, R + 4, H - R - 4));
      }}
      onPointerUp={() => {
        const d = drag.current;
        if (d && !d.moved) p.onSelect({ type: 'node', id: d.id });
        drag.current = null;
        cancelHold();
      }}
      onPointerCancel={() => { drag.current = null; cancelHold(); }}
    >
      <defs>
        {(['neutral', 'causal', 'biasing', 'hl'] as const).map((k) => (
          <marker key={k} id={`arrow-${k}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className={`arrowhead ${k}`} />
          </marker>
        ))}
      </defs>

      {p.dag.edges.map((e) => {
        const a = nodeById.get(e.from), b = nodeById.get(e.to);
        if (!a || !b) return null;
        const dx = b.x - a.x, dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len, uy = dy / len;
        const x1 = a.x + ux * (R + 2), y1 = a.y + uy * (R + 2);
        const x2 = b.x - ux * (R + 6), y2 = b.y - uy * (R + 6);
        const kind = hl.has(e.id) ? 'hl' : biasing.has(e.id) ? 'biasing' : causal.has(e.id) ? 'causal' : 'neutral';
        const isSel = p.selection?.type === 'edge' && p.selection.id === e.id;
        const child = nodeById.get(e.to)!;
        const lbl = edgeMeaning(a, child, e.weight).short;
        const mx = (x1 + x2) / 2 - uy * 12, my = (y1 + y2) / 2 + ux * 12;
        return (
          <g
            key={e.id}
            className={`edge ${pressing === e.id ? 'pressing' : ''}`}
            onPointerDown={(ev) => {
              ev.stopPropagation();
              const target = { type: 'edge' as const, id: e.id };
              p.onSelect(target);
              const mid = { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
              if (ev.button === 2) { p.onLongPress(target, anchorOf(mid.x, mid.y)); return; }
              holdStart.current = toSvg(ev);
              setPressing(e.id);
              holdTimer.current = window.setTimeout(() => {
                holdTimer.current = null;
                holdStart.current = null;
                setPressing(null);
                p.onLongPress(target, anchorOf(mid.x, mid.y));
              }, HOLD_MS);
            }}
          >
            <line x1={x1} y1={y1} x2={x2} y2={y2} className="edge-hit" />
            {isSel && <line x1={x1} y1={y1} x2={x2} y2={y2} className="edge-sel" />}
            <line x1={x1} y1={y1} x2={x2} y2={y2} className={`edge-line ${kind}`} markerEnd={`url(#arrow-${kind})`} />
            {p.showParams && <text x={mx} y={my} className="edge-label" textAnchor="middle" dominantBaseline="middle">{lbl}</text>}
          </g>
        );
      })}

      {p.dag.nodes.map((n) => {
        const role = n.id === p.dag.exposure || (p.spec.laterExposures ?? []).includes(n.id) ? 'exposure' : n.id === p.dag.outcome ? 'outcome' : null;
        const isSel = p.selection?.type === 'node' && p.selection.id === n.id;
        return (
          <g
            key={n.id}
            className={`node ${role ?? ''} ${n.unobserved ? 'unobserved' : ''} ${source === n.id ? 'source' : ''}`}
            transform={`translate(${n.x},${n.y})`}
            onPointerDown={(ev) => {
              ev.stopPropagation();
              if (p.tool === 'connect') {
                if (!source) { setSource(n.id); p.onSelect({ type: 'node', id: n.id }); }
                else if (source !== n.id) { p.onAddEdge(source, n.id); setSource(null); }
                else setSource(null);
                return;
              }
              if (ev.button === 2) { p.onSelect({ type: 'node', id: n.id }); p.onLongPress({ type: 'node', id: n.id }, anchorOf(n.x, n.y)); return; }
              const { x, y } = toSvg(ev);
              drag.current = { id: n.id, dx: x - n.x, dy: y - n.y, x0: x, y0: y, moved: false };
              (ev.currentTarget.ownerSVGElement as SVGSVGElement).setPointerCapture(ev.pointerId);
              setPressing(n.id);
              holdTimer.current = window.setTimeout(() => {
                holdTimer.current = null;
                setPressing(null);
                drag.current = null;
                p.onSelect({ type: 'node', id: n.id });
                p.onLongPress({ type: 'node', id: n.id }, anchorOf(n.x, n.y));
              }, HOLD_MS);
            }}
          >
            {isSel && <circle r={R + 10} className="node-sel" />}
            {pressing === n.id && <circle r={R + 6} className="hold-ring" pathLength={100} transform="rotate(-90)" />}
            {adjust.has(n.id) && <rect x={-R - 5} y={-R - 5} width={2 * R + 10} height={2 * R + 10} rx={4} className="node-box adjusted" />}
            {sel.has(n.id) && (
              <>
                <rect x={-R - 5} y={-R - 5} width={2 * R + 10} height={2 * R + 10} rx={4} className="node-box selected-on" />
                <rect x={-R - 9} y={-R - 9} width={2 * R + 18} height={2 * R + 18} rx={6} className="node-box selected-on" />
              </>
            )}
            <circle r={R} className="node-circle" />
            <text className="node-label" textAnchor="middle" dominantBaseline="central">{n.label.length > 5 ? n.label.slice(0, 5) + '…' : n.label}</text>
            {role && <text className="node-role" y={R + (adjust.has(n.id) || sel.has(n.id) ? 22 : 14)} textAnchor="middle">{role === 'exposure' ? 'Exposure' : 'Outcome'}</text>}
            {n.kind === 'continuous' && <text className="node-kind" x={R - 4} y={-R + 6} textAnchor="middle">≈</text>}
          </g>
        );
      })}
      {p.tool === 'connect' && (
        <text x={10} y={H - 10} className="canvas-hint">
          {source ? `Click a target for ${nodeById.get(source)?.label} → …  (click it again to cancel)` : 'Connect: click a cause, then its effect'}
        </text>
      )}
    </svg>
  );
}
