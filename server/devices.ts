/**
 * Other devices: the exact addresses Coil answers on besides this computer, so you can open it from
 * your phone through Tailscale (or another private network you control). The server still only
 * listens on this computer; something like `tailscale serve` passes requests in. The guard
 * (guard.ts) lets these names through and still refuses other sites.
 */
import { type DB, getSetting, setSetting } from './db.ts';
import { ValidationError } from './money.ts';

const KEY = 'allowed_hosts';
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function allowedHosts(db: DB): string[] {
  try {
    const v = JSON.parse(getSetting(db, KEY, '[]'));
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch { return []; }
}

/** An address as typed or pasted ("https://my-mac.tail1234.ts.net/" → "my-mac.tail1234.ts.net"). */
export function hostOf(input: string): string {
  const s = input.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[/?#]/)[0].replace(/:\d+$/, '').replace(/\.$/, '');
  if (!s || s.length > 253 || !s.split('.').every((l) => LABEL.test(l))) throw new ValidationError(`“${input.trim()}” isn't an address: enter a name like my-mac.tail1234.ts.net`);
  if (LOOPBACK.has(s)) throw new ValidationError('This computer is always allowed');
  return s;
}

export function setAllowedHosts(db: DB, input: unknown): string[] {
  if (!Array.isArray(input)) throw new ValidationError('Send a list of addresses');
  const hosts = [...new Set(input.map((x) => hostOf(String(x))))];
  if (hosts.length > 10) throw new ValidationError('Allow 10 addresses at most');
  setSetting(db, KEY, JSON.stringify(hosts));
  return hosts;
}
