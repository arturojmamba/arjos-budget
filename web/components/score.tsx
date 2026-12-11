/**
 * The Coil score: a ring of three parts, the weeks behind it as points on a line, and what it means.
 * See server/score.ts for how it's worked out.
 */
import React, { useState } from 'react';
import { Modal, Money } from './ui.tsx';
import { Icon } from './Icon.tsx';
import { useWidth } from './viz.tsx';
import { shortDate } from '../format.ts';

export type Band = 'Very low' | 'Low' | 'OK' | 'High' | 'Very high';
export interface Surprise { kind: 'budget' | 'one-off' | 'overdue' | 'interest'; label: string; date?: string; amount?: number }
export interface WeekScore {
  from: string; to: string; upTo: string; current: boolean; days: number; score: number; band: Band;
  parts: { spending: number; steadiness: number; surprises: number };
  spending: { dayToDay: number; usual: number; usualWeeks: number };
  steadiness: { steadyDays: number; days: number; limit: number };
  surprises: Surprise[];
  /** Big one-offs that cost nothing: purchases confirmed in Can I afford it? and matched to their payment. */
  planned: { label: string; date: string; amount: number; plan: string; boughtAt: string | null }[];
}
export interface ScoreData {
  week: WeekScore | null;
  history: { from: string; score: number; band: Band; current: boolean }[];
  lastFull: WeekScore | null;
  parts: { spending: number; steadiness: number; surprises: number };
}

/** The three parts, in the ring's order (clockwise from the top), each with its own colour. */
export const PARTS: { key: keyof WeekScore['parts']; label: string; max: number; colour: string }[] = [
  { key: 'spending', label: 'Spending', max: 50, colour: 'var(--score-spending)' },
  { key: 'steadiness', label: 'Steadiness', max: 30, colour: 'var(--score-steadiness)' },
  { key: 'surprises', label: 'Surprises', max: 20, colour: 'var(--score-surprises)' },
];

export const BANDS: { band: Band; range: string }[] = [
  { band: 'Very low', range: '0–40' }, { band: 'Low', range: '41–60' }, { band: 'OK', range: '61–80' }, { band: 'High', range: '81–95' }, { band: 'Very high', range: '96–100' },
];

/**
 * The ring: a segment per part, sized by what it's worth (50, 30, 20), filled by what it earned.
 * Like everything that fills a circle in Coil, it goes clockwise from the top.
 */
export function ScoreRing({ score, size = 168, label }: { score: WeekScore; size?: number; label?: string }) {
  const stroke = Math.round(size * 0.1);
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  // A gap between segments that still shows once the round caps are drawn.
  const gap = stroke + c * 0.012;
  let at = 0;
  return (
    <svg className="score-ring" width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img"
      aria-label={`${label ?? 'Coil score'}: ${score.score} out of 100, ${score.band}`}>
      <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
        {PARTS.map((p) => {
          const len = (c * p.max) / 100 - gap;
          const fill = Math.max(0.001, (len * score.parts[p.key]) / p.max);
          const offset = -(at + gap / 2);
          at += (c * p.max) / 100;
          return (
            <g key={p.key}>
              <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={p.colour} strokeOpacity={0.22} strokeWidth={stroke} strokeLinecap="round"
                strokeDasharray={`${len} ${c}`} strokeDashoffset={offset} />
              {score.parts[p.key] > 0 && (
                <circle className="score-arc" cx={size / 2} cy={size / 2} r={r} fill="none" stroke={p.colour} strokeWidth={stroke} strokeLinecap="round"
                  strokeDasharray={`${fill} ${c}`} strokeDashoffset={offset} />
              )}
            </g>
          );
        })}
      </g>
      <text x="50%" y="50%" dy="0.36em" textAnchor="middle" className="score-number" style={{ fontSize: Math.round(size * 0.3) }}>{score.score}</text>
    </svg>
  );
}

/** One line per part: its points, and the numbers behind them. */
export function ScoreParts({ score }: { score: WeekScore }) {
  const s = score;
  const so = s.current ? ' so far' : '';
  const why: Record<string, React.ReactNode> = {
    spending: <>
      <Money value={s.spending.dayToDay} /> day-to-day{so}, against a usual <Money value={s.spending.usual} />{s.current && s.days < 7 ? ` for ${s.days} day${s.days === 1 ? '' : 's'}` : ''}.
    </>,
    steadiness: <>{s.steadiness.steadyDays} of {s.steadiness.days} days{so} stayed under <Money value={s.steadiness.limit} />, twice a usual day.</>,
    surprises: <>{s.surprises.length === 0 ? <>Nothing knocked the plan{so}.</> : <>{s.surprises.map((x, i) => (
      <React.Fragment key={i}>{i > 0 && (i === s.surprises.length - 1 ? ' and ' : ', ')}{surpriseText(x)}</React.Fragment>
    ))}.</>}{(s.planned ?? []).map((p, i) => <React.Fragment key={`p${i}`}> {niceDesc(p.label)}, <Money value={p.amount} />, was planned in Can I afford it?: no points lost.</React.Fragment>)}</>,
  };
  return (
    <ul className="score-parts">
      {PARTS.map((p) => (
        <li key={p.key}>
          <i style={{ background: p.colour }} aria-hidden="true" />
          <span className="grow">
            <span className="score-part-head"><strong>{p.label}</strong><span className="score-part-pts"><strong>{s.parts[p.key]}</strong> of {p.max}</span></span>
            <span className="muted small">{why[p.key]}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Why Surprises scored what it did, a line per thing: what cost 5 points and what was planned and cost nothing.
 * Shown on Overview under the parts when there's anything to say.
 */
export function SurpriseNote({ score }: { score: WeekScore }) {
  const planned = score.planned ?? [];
  const oneOffs = score.surprises.filter((x) => x.kind === 'one-off');
  if (!planned.length && !score.surprises.length) return null;
  const n = score.surprises.length;
  const day = (iso?: string) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');
  return (
    <div className="surprise-note">
      <p className="surprise-head"><strong>Surprises: {n === 0 ? 'none' : n === 1 ? 'one' : n}{planned.length ? `, ${planned.length} planned` : ''}</strong> <span className="muted">−{n * 5}</span></p>
      <ul>
        {planned.map((p, i) => <li key={`p${i}`}>{niceDesc(p.label)}, <Money value={p.amount} /> on {day(p.date)}: <strong>planned</strong>. You confirmed {p.plan} in Can I afford it? and it matched its payment. No points lost.</li>)}
        {score.surprises.map((x, i) => <li key={i}>{surpriseLine(x, day)} <span className="muted">−5</span></li>)}
      </ul>
      {oneOffs.length > 0 && <p className="small muted">A purchase you planned counts once you confirm it in Can I afford it? and its payment matches. A saved simulation doesn't.</p>}
    </div>
  );
}

function surpriseLine(x: Surprise, day: (iso?: string) => string): React.ReactNode {
  switch (x.kind) {
    case 'budget': return <>{x.label} went over budget.</>;
    case 'one-off': return <>{niceDesc(x.label)}, <Money value={x.amount ?? 0} />{x.date ? ` on ${day(x.date)}` : ''}: a one-off of £250 or more.</>;
    case 'overdue': return <>{x.label} is overdue.</>;
    case 'interest': return <><Money value={x.amount ?? 0} /> of interest or fees.</>;
  }
}

function surpriseText(x: Surprise): React.ReactNode {
  switch (x.kind) {
    case 'budget': return <>{x.label} went over budget</>;
    case 'one-off': return <>a one-off of <Money value={x.amount ?? 0} /> at {niceDesc(x.label)}</>;
    case 'overdue': return <>{x.label} is overdue</>;
    case 'interest': return <><Money value={x.amount ?? 0} /> of interest or fees</>;
  }
}
const niceDesc = (d: string) => d.replace(/\s+\d[\d\s*/-]*$/, '').toLowerCase().replace(/\b\w/g, (m) => m.toUpperCase()).trim() || d;

/**
 * The weeks behind it: a point for each week on a thin line, the y-axis on the right, a dashed line
 * at the start of each month. Point at a week for its score; click to open it.
 */
export function ScoreHistory({ history, selected, onPick, height = 180 }: {
  history: ScoreData['history']; selected?: string | null; onPick?: (from: string) => void; height?: number;
}) {
  const [ref, W] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  if (history.length === 0) return null;
  const padL = 8, padR = 36, padT = 10, padB = 22;
  const plotW = Math.max(10, W - padL - padR), plotH = height - padT - padB;
  const min = Math.min(...history.map((h) => h.score));
  const lo = Math.max(0, Math.min(60, Math.floor((min - 5) / 20) * 20));
  const ticks = Array.from({ length: (100 - lo) / 20 + 1 }, (_, i) => lo + i * 20);
  const step = history.length > 1 ? plotW / (history.length - 1) : 0;
  const x = (i: number) => padL + (history.length > 1 ? i * step : plotW / 2);
  const y = (v: number) => padT + plotH - ((v - lo) / (100 - lo)) * plotH;
  // The first week of each month gets a dashed line and the month's name.
  const months = history.map((h, i) => ({ i, m: h.from.slice(0, 7) })).filter((p, i, a) => i === 0 || p.m !== a[i - 1].m);
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const h = hover != null ? history[hover] : null;
  return (
    <div className="viz score-history" ref={ref}>
      <div className="viz-plot" style={{ height }} onMouseLeave={() => setHover(null)}>
        {W > 0 && (
          <svg width={W} height={height} role="img" aria-label={`Coil score, last ${history.length} weeks`}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} className="viz-grid" />
                <text x={W - padR + 8} y={y(t)} dy="0.32em" className="viz-axis">{t}</text>
              </g>
            ))}
            {months.map((p) => (
              <g key={p.m}>
                <line x1={x(p.i)} x2={x(p.i)} y1={padT} y2={padT + plotH} className="score-month" />
                {x(p.i) + 24 < W - padR && <text x={x(p.i) + 4} y={height - 6} className="viz-axis">{MON[Number(p.m.slice(5)) - 1]}</text>}
              </g>
            ))}
            <polyline points={history.map((d, i) => `${x(i)},${y(d.score)}`).join(' ')} className="score-line" />
            {history.map((d, i) => (
              <g key={d.from}>
                <rect x={x(i) - Math.max(6, step / 2)} y={padT} width={Math.max(12, step)} height={plotH} className={`viz-hit ${onPick ? 'clickable' : ''}`}
                  tabIndex={0} aria-label={`Week of ${shortDate(d.from)}: ${d.score}, ${d.band}${d.current ? ' so far' : ''}`}
                  onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                  onClick={() => onPick?.(d.from)} onKeyDown={(e) => { if (e.key === 'Enter') onPick?.(d.from); }} />
                <circle cx={x(i)} cy={y(d.score)} r={hover === i ? 5 : 3.5}
                  className={`score-point ${d.from === selected ? 'on' : ''} ${d.current ? 'current' : ''}`} pointerEvents="none" />
              </g>
            ))}
          </svg>
        )}
        {h && hover != null && (
          <div className="viz-tip" style={{ left: Math.min(Math.max(0, x(hover) + 12), Math.max(0, W - 170)), top: 0 }} role="status">
            <div className="viz-tip-title">Week of {shortDate(h.from)}{h.current ? ' (so far)' : ''}</div>
            <div className="viz-tip-row strong"><i className="lk-none" /><span className="v">{h.score}</span><span className="l">{h.band}</span></div>
          </div>
        )}
      </div>
    </div>
  );
}

/** What the score is and how it's worked out, in the way Health explains its sleep score. */
export function ScoreAbout({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="About your Coil score" onClose={onClose}>
      <div className="form score-about">
        <p>Your Coil score is worked out each week, Monday to Sunday, from your day-to-day spending (50 points), how steady it was through the week (30 points) and surprises that knocked your plan (20 points). Your total score ranges from Very low to Very high:</p>
        <ul className="score-bands">{BANDS.map((b) => <li key={b.band}><strong>{b.band}</strong><span className="muted">{b.range}</span></li>)}</ul>
        <ul className="score-parts">
          <li><i style={{ background: PARTS[0].colour }} aria-hidden="true" /><span className="grow"><strong>Spending, 50 points.</strong> <span className="muted">Your day-to-day spending against a usual week (the middle of your last 8). Full marks at or under usual; it falls as you go over, to nothing at 75% more. Rent, bills and other fixed costs are left out, and so are one-offs.</span></span></li>
          <li><i style={{ background: PARTS[1].colour }} aria-hidden="true" /><span className="grow"><strong>Steadiness, 30 points.</strong> <span className="muted">How many days stayed under twice a usual day. A week of even spending scores higher than the same amount in one splurge.</span></span></li>
          <li><i style={{ background: PARTS[2].colour }} aria-hidden="true" /><span className="grow"><strong>Surprises, 20 points.</strong> <span className="muted">You lose 5 for each: a budget going over that week, a one-off purchase of £250 or more, a bill still overdue, and interest or fees. A purchase you confirmed in Can I afford it? (“I've bought it”) costs nothing once its payment matches; a simulation you saved but never confirmed isn't a plan.</span></span></li>
        </ul>
        <p className="muted small">The score compares you with your own usual week, not with anyone else, so it needs two weeks of spending to start. It's worked out from your transactions, so it changes if you recategorise or import more. During the week it shows the score so far.</p>
      </div>
    </Modal>
  );
}

/** The (i) button that opens it. */
export function ScoreAboutButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="icon-btn sm" aria-label="About your Coil score" title="About your Coil score" onClick={() => setOpen(true)}><Icon name="info" size={16} /></button>
      {open && <ScoreAbout onClose={() => setOpen(false)} />}
    </>
  );
}
