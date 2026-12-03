import { useEffect, useState } from 'react';

/** Where a drill-in came from, kept on the history entry so Back and reload both keep it. */
interface RouteState { backTo?: string; scrollY?: number }
const state = (): RouteState => (window.history.state as RouteState | null) ?? {};
const pathOf = (hash: string) => (hash.replace(/^#/, '') || '/').split('?')[0];

/** Tiny hash router: #/transactions?accountId=2 */
export function useRoute(): { path: string; params: URLSearchParams; backTo: string | null } {
  const [hash, setHash] = useState(() => window.location.hash);
  const [backTo, setBackTo] = useState(() => state().backTo ?? null);
  useEffect(() => {
    const on = () => { setHash(window.location.hash); setBackTo(state().backTo ?? null); };
    window.addEventListener('hashchange', on);
    window.addEventListener('popstate', on);
    return () => { window.removeEventListener('hashchange', on); window.removeEventListener('popstate', on); };
  }, []);
  const raw = hash.replace(/^#/, '') || '/';
  const [path, query = ''] = raw.split('?');
  return { path, params: new URLSearchParams(query), backTo };
}

/**
 * Go to another page. Opening a different page from inside one records where you came
 * from, so the top bar can offer a way back; `replace` swaps the current entry instead.
 */
export function navigate(to: string, opts: { replace?: boolean } = {}) {
  const next = `#${to}`;
  const here = window.location.hash || '#/';
  if (next === here) return;
  // Moving within a page (a tab, a filter) replaces the entry, so Back skips straight to the page before it.
  if (opts.replace || pathOf(next) === pathOf(here)) {
    window.history.replaceState(state(), '', next);
  } else {
    // Remember the scroll position so coming back lands where you left off.
    window.history.replaceState({ ...state(), scrollY: window.scrollY }, '', here);
    window.history.pushState({ backTo: here }, '', next);
  }
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

/** Back to the page this one was opened from, at the same scroll position. */
export function goBack() {
  const restore = () => {
    const y = state().scrollY;
    if (!y) return;
    // The page refills after its data loads, so try for a moment until it is tall enough.
    let tries = 0;
    const step = () => {
      if (document.documentElement.scrollHeight - window.innerHeight >= y || tries++ > 40) window.scrollTo(0, y);
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };
  window.addEventListener('popstate', restore, { once: true });
  window.history.back();
}

export function setParams(path: string, params: Record<string, string | number | null | undefined | boolean>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '' && v !== false) p.set(k, v === true ? '1' : String(v));
  const q = p.toString();
  const next = `#${path}${q ? `?${q}` : ''}`;
  // Keep the entry's state: changing filters must not lose the way back.
  if (window.location.hash !== next) window.history.replaceState(window.history.state, '', next), window.dispatchEvent(new HashChangeEvent('hashchange'));
}
