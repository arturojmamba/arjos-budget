/**
 * Where the money went, as a flow (a Sankey diagram): money in on the left, what it paid for in the
 * middle, spending categories on the right. Each stream is as thick as the money in it. Point at a
 * stream or a bar to follow it end to end; click a category to look inside. The flows come from
 * server/moneyflow.ts.
 */
import React, { useMemo, useState } from 'react';
import { money } from '../format.ts';
import { useWidth } from './viz.tsx';

export interface FlowNode { id: string; label: string; amount: number; column: 0 | 1 | 2 | 3; kind: string; colour: string; categoryId?: number }
export interface FlowLink { from: string; to: string; amount: number }
export interface MoneyFlowData { income: number; spending: number; saved: number; nodes: FlowNode[]; links: FlowLink[] }

const NODE_W = 8;
const GAP = 14;
/** Room each node needs for its two-line label, however little money it carries. */
const SLOT = 32;
const BODY = 340;
/** Room for labels left of the first column and right of the last. */
const ROOM = { full: { left: 132, right: 168 }, compact: { left: 128, right: 116 } };
/** Narrower than this (a phone), the chart starts at what the money went on: where it came from needs the width. */
const COMPACT_BELOW = 560;

interface Placed extends FlowNode { x: number; y: number; h: number }
interface Ribbon extends FlowLink { i: number; sy: number; ty: number; t: number; colour: string }

function layout(data: MoneyFlowData, width: number, room: { left: number; right: number }) {
  const cols: FlowNode[][] = [[], [], [], []];
  for (const n of data.nodes) cols[n.column].push(n);
  const used = cols.map((c, i) => (c.length ? i : -1)).filter((i) => i >= 0);
  const x0 = room.left, x3 = width - room.right - NODE_W;
  const xOf = (col: number) => {
    const at = used.indexOf(col);
    return used.length < 2 ? x0 : x0 + ((x3 - x0) * at) / (used.length - 1);
  };
  // One scale for every column, so the same money is the same thickness everywhere.
  const k = Math.min(...cols.filter((c) => c.length).map((c) => (BODY - GAP * (c.length - 1)) / Math.max(1, c.reduce((s, n) => s + n.amount, 0))));
  const ext = cols.map((c) => c.reduce((s, n) => s + Math.max(n.amount * k, SLOT), 0) + GAP * Math.max(0, c.length - 1));
  const height = Math.max(...ext);
  const placed = new Map<string, Placed>();
  cols.forEach((c, col) => {
    let y = (height - ext[col]) / 2;
    for (const n of c) {
      const h = Math.max(2, n.amount * k);
      const slot = Math.max(h, SLOT);
      placed.set(n.id, { ...n, x: xOf(col), y: y + (slot - h) / 2, h });
      y += slot + GAP;
    }
  });
  // Streams leave and arrive stacked in the order of what's at the other end, so they don't cross at a bar.
  const outAt = new Map<string, number>(), inAt = new Map<string, number>();
  const order = [...data.links].map((l, i) => ({ ...l, i }));
  const ribbons = new Map<number, Ribbon>();
  for (const l of [...order].sort((a, b) => placed.get(a.to)!.y - placed.get(b.to)!.y)) {
    const s = placed.get(l.from)!; const t = l.amount * k;
    const off = outAt.get(l.from) ?? 0; outAt.set(l.from, off + t);
    const from = placed.get(l.from)!, to = placed.get(l.to)!;
    ribbons.set(l.i, { ...l, sy: s.y + off, ty: 0, t, colour: from.column === 1 ? to.colour : from.colour });
  }
  for (const l of [...order].sort((a, b) => placed.get(a.from)!.y - placed.get(b.from)!.y)) {
    const r = ribbons.get(l.i)!;
    const off = inAt.get(l.to) ?? 0; inAt.set(l.to, off + r.t);
    r.ty = placed.get(l.to)!.y + off;
  }
  const first = used[0] ?? 0;
  return { nodes: [...placed.values()], ribbons: [...ribbons.values()], height, first, total: cols[first].reduce((s, n) => s + n.amount, 0) };
}

function ribbonPath(a: number, b: number, sy: number, ty: number, t: number) {
  const m = (a + b) / 2;
  return `M${a},${sy}C${m},${sy} ${m},${ty} ${b},${ty}L${b},${ty + t}C${m},${ty + t} ${m},${sy + t} ${a},${sy + t}Z`;
}

/** Everything a node or stream connects to, upstream and downstream. */
function traced(links: FlowLink[], start: { node?: string; link?: number }) {
  const on = new Set<number>();
  const walk = (id: string, dir: 'up' | 'down') => links.forEach((l, i) => {
    if (on.has(i) || (dir === 'up' ? l.to : l.from) !== id) return;
    on.add(i); walk(dir === 'up' ? l.from : l.to, dir);
  });
  if (start.link != null) { on.add(start.link); walk(links[start.link].from, 'up'); walk(links[start.link].to, 'down'); }
  if (start.node) { walk(start.node, 'up'); walk(start.node, 'down'); }
  const nodes = new Set<string>(start.node ? [start.node] : []);
  on.forEach((i) => { nodes.add(links[i].from); nodes.add(links[i].to); });
  return { links: on, nodes };
}

/** A share that never rounds to nothing or to everything unless it is. */
function pct(x: number, of: number): string {
  if (of <= 0) return '';
  const p = (x / of) * 100;
  if (p > 0 && p < 1) return '<1%';
  return `${x < of ? Math.min(99, Math.round(p)) : Math.round(p)}%`;
}

export function MoneyFlowChart({ data, onCategory }: { data: MoneyFlowData; onCategory: (id: number) => void }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const compact = w > 0 && w < COMPACT_BELOW;
  const width = w;
  // On a phone: what the money went on, and the categories it went on.
  const shown = useMemo<MoneyFlowData>(() => {
    if (!compact) return data;
    const keep = new Set(data.nodes.filter((n) => n.column >= 2).map((n) => n.id));
    const nodes = data.nodes.filter((n) => keep.has(n.id)).map((n) => (n.kind === 'left' ? { ...n, label: 'Left over' } : n));
    return { ...data, nodes, links: data.links.filter((l) => keep.has(l.from) && keep.has(l.to)) };
  }, [data, compact]);
  const { nodes, ribbons, height, total, first } = useMemo(() => layout(shown, width, ROOM[compact ? 'compact' : 'full']), [shown, width, compact]);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const [focus, setFocus] = useState<{ node?: string; link?: number } | null>(null);
  const [tip, setTip] = useState<{ x: number; y: number; title: string; rows: string[] } | null>(null);
  const lit = useMemo(() => (focus ? traced(shown.links, focus) : null), [focus, shown.links]);

  const point = (e: React.PointerEvent, title: string, rows: string[]) => {
    const box = ref.current!.getBoundingClientRect();
    setTip({ x: e.clientX - box.left + ref.current!.scrollLeft, y: e.clientY - box.top, title, rows });
  };
  const leave = () => { setFocus(null); setTip(null); };
  // Hover highlights only for a mouse: on a touchscreen, Safari treats a tap that changes the page on
  // hover as a hover and swallows the click, so a tap goes straight to what it opens.
  const hover = (e: React.PointerEvent, f: { node?: string; link?: number }) => { if (e.pointerType === 'mouse') setFocus(f); };
  const pad = 16;
  const svgH = height + pad * 2;
  const describe = `Where the money went: ${money(data.income, { whole: true })} came in, ${money(data.spending, { whole: true })} was spent and ${money(data.saved, { whole: true })} saved.`;

  return (
    <div className="flow-wrap" ref={ref} onPointerLeave={leave}>
      {compact && <p className="muted small flow-in">{money(data.income, { whole: true })} came in{data.nodes.some((n) => n.kind === 'shortfall' || n.kind === 'fromSavings') ? ', and the rest came from your balances and savings' : ''}.</p>}
      {w > 0 && (
        <svg className="flow-chart" width={width} height={svgH} viewBox={`0 ${-pad} ${width} ${svgH}`} role="img" aria-label={describe}>
          <g className="flow-ribbons">
            {ribbons.map((r) => {
              const a = byId.get(r.from)!, b = byId.get(r.to)!;
              const on = !lit || lit.links.has(r.i);
              // A stream into a category opens it, like the category itself.
              const into = b.categoryId;
              return (
                <path key={r.i} d={ribbonPath(a.x + NODE_W, b.x, r.sy, r.ty, r.t)} fill={r.colour}
                  className={`flow-ribbon ${on ? '' : 'dim'} ${lit && on ? 'lit' : ''} ${into != null ? 'drill' : ''}`}
                  onClick={into != null ? () => onCategory(into) : undefined}
                  onPointerEnter={(e) => hover(e, { link: r.i })}
                  onPointerMove={(e) => { if (e.pointerType === 'mouse') point(e, `${a.label} → ${b.label}`, [money(r.amount, { whole: true }), `${pct(r.amount, a.amount)} of ${a.label}`]); }} />
              );
            })}
          </g>
          {nodes.map((n) => {
            const on = !lit || lit.nodes.has(n.id);
            const drill = n.categoryId != null;
            // The first column is labelled on its left; everything after it on its right.
            const right = n.column !== first;
            const lx = right ? n.x + NODE_W + 8 : n.x - 8;
            const ly = n.y + n.h / 2;
            const share = pct(n.amount, total);
            const go = () => drill && onCategory(n.categoryId!);
            return (
              <g key={n.id} className={`flow-node ${on ? '' : 'dim'} ${drill ? 'drill' : ''} ${right && n.column !== 3 ? 'mid' : ''}`}
                role={drill ? 'button' : undefined} tabIndex={drill ? 0 : undefined}
                aria-label={drill ? `${n.label}, ${money(n.amount, { whole: true })}. Look inside` : undefined}
                onClick={go} onKeyDown={(e) => { if (drill && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); go(); } }}
                onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) setFocus({ node: n.id }); }} onBlur={leave}
                onPointerEnter={(e) => hover(e, { node: n.id })}
                onPointerMove={(e) => { if (e.pointerType === 'mouse') point(e, n.label, [money(n.amount, { whole: true }), share && `${share} of the money`].filter(Boolean) as string[]); }}>
                {/* A category's whole row answers a click: the bar, the gap, the name and the amount, out to the
                    edge. Other bars only cover themselves, so the streams around them stay easy to point at. */}
                {drill
                  ? <rect fill="transparent" x={n.x - 4} width={width - n.x + 4} y={Math.min(n.y - 4, ly - 18)} height={Math.max(n.h + 8, 40)} />
                  : <rect fill="transparent" x={n.x - 4} y={n.y - 4} width={NODE_W + 8} height={n.h + 8} />}
                <rect className="flow-bar" x={n.x} y={n.y} width={NODE_W} height={n.h} rx={Math.min(3, n.h / 2)} fill={n.colour} />
                <text x={lx} y={ly - 2} textAnchor={right ? 'start' : 'end'} className="flow-label">{n.label}</text>
                <text x={lx} y={ly + 14} textAnchor={right ? 'start' : 'end'} className="flow-amount">
                  {money(n.amount, { whole: true })}{share && ` · ${share}`}
                </text>
              </g>
            );
          })}
        </svg>
      )}
      {tip && (
        <div className="viz-tip" style={{ left: Math.min(tip.x + 14, width - 200), top: Math.max(0, tip.y - 12) }} role="status">
          <div className="viz-tip-title">{tip.title}</div>
          {tip.rows.map((r, i) => <div key={i} className={`viz-tip-row ${i === 0 ? 'strong' : ''}`}>{r}</div>)}
        </div>
      )}
    </div>
  );
}
