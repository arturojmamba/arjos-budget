/**
 * Keeps other websites out. Coil's server runs on this computer, so any page open in the
 * browser could otherwise send it requests:
 *  - a form or fetch from another site (cross-site request forgery) could change data;
 *  - a site whose name is pointed at 127.0.0.1 (DNS rebinding) could read it.
 * So a request must be addressed to this computer by name, must not come from another site,
 * and anything that sends data must send JSON, which another site can't do without asking first.
 *
 * To open Coil from your other devices (through Tailscale, say), you can allow exact addresses in
 * Settings (devices.ts). Another site can't use those names, so they're as safe as localhost.
 */
import type http from 'node:http';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** The host name of a Host header ("127.0.0.1:45454" → "127.0.0.1", "[::1]:80" → "[::1]"). */
function hostName(host: string): string {
  return host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
}

/**
 * Why a request is refused, or null to let it through. `bindHost` is the address the server
 * listens on: when someone has deliberately opened it to their network (HOST=0.0.0.0), any
 * Host name is allowed, but requests from other sites are still refused.
 */
export function refuse(req: http.IncomingMessage, bindHost = '127.0.0.1', allowed: ReadonlySet<string> = new Set()): string | null {
  const host = (req.headers.host ?? '').toLowerCase();
  if (!host) return 'Missing Host';
  const local = LOOPBACK.has(bindHost);
  const name = hostName(host);
  if (local && !LOOPBACK.has(name) && !allowed.has(name)) return 'Unknown host';

  // Browsers say where a request came from. Requests from the app itself are same-origin;
  // typing the address or opening it from the desktop app is "none".
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return 'Cross-site request';
  const origin = req.headers.origin;
  // The same site over https too: an allowed address is usually reached through a proxy that adds it.
  if (origin && origin !== 'null' && origin.toLowerCase() !== `http://${host}` && origin.toLowerCase() !== `https://${host}`) return 'Cross-site request';
  if (origin === 'null') return 'Cross-site request';

  // Anything that sends data must send JSON: another site can only send JSON after the
  // browser has asked permission, which this server never gives.
  const method = req.method ?? 'GET';
  const hasBody = Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding'] !== undefined;
  if (method !== 'GET' && method !== 'HEAD' && hasBody && !/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return 'Send JSON';
  return null;
}
