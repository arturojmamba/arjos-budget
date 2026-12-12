/**
 * "Try with demo data" (docs/specs/demo.md): a fictional household this browser can look around in, built in
 * memory on the server, with your own data untouched. While it's on, a banner and a "Leave demo" button in the
 * top bar say so on every page.
 */
import React, { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { Card, useApp } from './ui.tsx';
import { Icon } from './Icon.tsx';

let known: boolean | null = null;
const listeners = new Set<(on: boolean) => void>();

/** Whether this browser is looking at demo data. */
export function useDemo(): boolean {
  const [on, setOn] = useState(known ?? false);
  useEffect(() => {
    listeners.add(setOn);
    if (known === null) api.get<{ on: boolean }>('/api/demo').then((r) => { known = r.on; listeners.forEach((l) => l(r.on)); }).catch(() => {});
    return () => { listeners.delete(setOn); };
  }, []);
  return on;
}

/** Start (or restart) the demo, or leave it, then reload on Overview so nothing from the other data stays on screen. */
async function go(path: '/api/demo/start' | '/api/demo/exit') {
  await api.post(path, {});
  location.hash = '#/';
  location.reload();
}
export const startDemo = () => go('/api/demo/start');
export const leaveDemo = () => go('/api/demo/exit');

export function DemoBanner() {
  const on = useDemo();
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  if (!on) return null;
  return (
    <div className="demo-banner" role="status">
      <Icon name="sparkles" size={16} />
      <span className="grow"><strong>You’re looking at demo data.</strong> Alex and everything here are made up. Changes last until you leave; your own data isn’t touched.</span>
      <button className="btn btn-sm" disabled={busy} onClick={async () => { setBusy(true); try { await startDemo(); } catch (e: any) { toast(e.message, 'error'); setBusy(false); } }}>Start again</button>
      <button className="btn btn-sm btn-primary" disabled={busy} onClick={async () => { setBusy(true); try { await leaveDemo(); } catch (e: any) { toast(e.message, 'error'); setBusy(false); } }}>Leave the demo</button>
    </div>
  );
}

/** The top-bar way out, on every page while the demo is on. */
export function LeaveDemoButton() {
  const on = useDemo();
  if (!on) return null;
  return <button className="btn demo-pill lit" onClick={() => leaveDemo()} title="Back to your own data" aria-label="Leave demo, back to your own data"><Icon name="x" size={14} /> <span>Leave demo</span></button>;
}

/** Settings › Data. */
export function DemoCard() {
  const on = useDemo();
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<void>) => { setBusy(true); try { await f(); } catch (e: any) { toast(e.message, 'error'); setBusy(false); } };
  return (
    <Card title="Try with demo data">
      <p className="muted">Look around Coil with a made-up household: a year of transactions, bills, budgets, goals, a credit card and a Trading 212 ISA. It’s built fresh in memory, only for this browser. Your own data, backups and Trading 212 aren’t touched, and Coil’s passcode still applies.</p>
      <div className="row gap wrap">
        {on ? <>
          <button className="btn btn-primary" disabled={busy} onClick={() => run(leaveDemo)}>Leave the demo</button>
          <button className="btn" disabled={busy} onClick={() => run(startDemo)}>Start again</button>
        </> : <button className="btn btn-primary" disabled={busy} onClick={() => run(startDemo)}><Icon name="sparkles" size={16} /> Try with demo data</button>}
      </div>
    </Card>
  );
}
