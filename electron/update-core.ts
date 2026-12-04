/**
 * The parts of the updater that don't need Electron (so they're tested with the rest):
 * reading GitHub's latest release, choosing the right file, checking a download is intact,
 * and the small script that swaps the app on a Mac.
 */
import fs from 'node:fs';
import crypto from 'node:crypto';

export interface ReleaseAsset { name: string; url: string; size: number; sha256: string | null }
export interface Available { version: string; tag: string; notes: string; publishedAt: string; page: string; asset: ReleaseAsset }

/** "v1.2.10" → [1, 2, 10]; anything else → null. */
export function parseVersion(v: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function isNewer(candidate: string, current: string): boolean {
  const a = parseVersion(candidate), b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/** The installer for this computer, named as the build names them (`prefix` Ledger before the app was renamed Coil). */
export function assetName(version: string, platform: string, arch: string, prefix = 'Ledger'): string | null {
  if (platform === 'darwin') return `${prefix}-${version}-mac-${arch === 'arm64' ? 'arm64' : 'x64'}.dmg`;
  if (platform === 'win32') return `${prefix}-Setup-${version}.exe`;
  return null;
}
/** Release files may be named Coil-… or (as the earlier versions expect) Ledger-…; Coil is preferred. */
export const ASSET_PREFIXES = ['Coil', 'Ledger'];

/** The small file each release publishes, so checking for updates doesn't use GitHub's API (see RELEASE_MANIFEST). */
export interface ReleaseManifest {
  version: string; tag: string; notes: string; publishedAt: string; page: string;
  files: { name: string; size: number; sha256: string }[];
}
export const RELEASE_MANIFEST = 'latest.json';

const HEADERS = { 'User-Agent': 'Coil-desktop-updater' };

/**
 * Looks at the latest GitHub release and returns it if it's newer than this version and has a file
 * for this computer, with the SHA-256 we check the download against.
 *   1. The release's latest.json, from its download link. GitHub doesn't limit those the way it
 *      limits its API (60 an hour for everyone on a connection without signing in).
 *   2. GitHub's API, for a release published before latest.json existed, or in the minutes before
 *      the release's latest.json is uploaded.
 */
export async function latestRelease(repo: string, current: string, platform: string, arch: string, fetchImpl: typeof fetch = fetch, token?: string): Promise<Available | null> {
  const manifest = await fetchManifest(repo, fetchImpl);
  if (manifest) return fromManifest(repo, manifest, current, platform, arch);
  return fromApi(repo, current, platform, arch, fetchImpl, token);
}

async function fetchManifest(repo: string, fetchImpl: typeof fetch): Promise<ReleaseManifest | null> {
  let res: Response;
  try {
    res = await fetchImpl(`https://github.com/${repo}/releases/latest/download/${RELEASE_MANIFEST}`, { headers: HEADERS });
  } catch { return null; } // the API answers with the reason
  if (!res.ok) return null;
  try { return readManifest(await res.json()); } catch { return null; }
}

/** A manifest as published, or an error if it isn't one. */
export function readManifest(m: any): ReleaseManifest {
  const ok = m && typeof m === 'object' && parseVersion(String(m.version ?? '')) && typeof m.tag === 'string' && Array.isArray(m.files)
    && m.files.every((f: any) => f && typeof f.name === 'string' && Number.isInteger(f.size) && f.size > 0 && /^[0-9a-f]{64}$/.test(String(f.sha256)));
  if (!ok) throw new Error('The release information is unreadable');
  return { version: m.version, tag: m.tag, notes: String(m.notes ?? ''), publishedAt: String(m.publishedAt ?? ''), page: String(m.page ?? ''), files: m.files };
}

function fromManifest(repo: string, m: ReleaseManifest, current: string, platform: string, arch: string): Available | null {
  if (!isNewer(m.version, current)) return null;
  for (const prefix of ASSET_PREFIXES) {
    const want = assetName(m.version, platform, arch, prefix);
    const f = m.files.find((x) => x.name === want);
    if (f) {
      return {
        version: m.version, tag: m.tag, notes: m.notes.trim(), publishedAt: m.publishedAt, page: m.page,
        asset: { name: f.name, url: `https://github.com/${repo}/releases/download/${encodeURIComponent(m.tag)}/${encodeURIComponent(f.name)}`, size: f.size, sha256: f.sha256 },
      };
    }
  }
  return null;
}

/** GitHub's answer when its limit for checks without signing in is used up, said plainly. */
export function rateLimitMessage(res: { status: number; headers?: { get(name: string): string | null } }): string | null {
  if (res.status !== 403 && res.status !== 429) return null;
  if (res.headers?.get('x-ratelimit-remaining') !== '0') return null;
  const reset = Number(res.headers.get('x-ratelimit-reset'));
  const at = Number.isFinite(reset) && reset > 0
    ? new Date(reset * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : null;
  return `GitHub's limit for update checks on this internet connection is used up. Try again ${at ? `after ${at}` : 'in an hour'}.`;
}

async function fromApi(repo: string, current: string, platform: string, arch: string, fetchImpl: typeof fetch, token?: string): Promise<Available | null> {
  // No sign-in needed for a public repo. A token is only used by the build's update test
  // (GitHub's shared build machines can hit the anonymous rate limit).
  const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', ...HEADERS, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (res.status === 404) return null; // no releases yet
  if (!res.ok) throw new Error(rateLimitMessage(res) ?? `GitHub answered ${res.status}`);
  const r: any = await res.json();
  if (r.draft || r.prerelease) return null;
  const version = String(r.tag_name ?? '').replace(/^v/, '');
  if (!parseVersion(version) || !isNewer(version, current)) return null;
  let a: any = null;
  for (const prefix of ASSET_PREFIXES) {
    const want = assetName(version, platform, arch, prefix);
    a = (r.assets ?? []).find((x: any) => x.name === want) ?? null;
    if (a) break;
  }
  if (!a) return null;
  const digest = typeof a.digest === 'string' && a.digest.startsWith('sha256:') ? a.digest.slice(7).toLowerCase() : null;
  return {
    version, tag: r.tag_name, notes: String(r.body ?? '').trim(), publishedAt: r.published_at, page: r.html_url,
    asset: { name: a.name, url: a.browser_download_url, size: a.size, sha256: digest },
  };
}

export async function sha256File(file: string): Promise<string> {
  const h = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/** The download is the size GitHub says and (when GitHub gives one) has the right SHA-256. */
export async function verifyDownload(file: string, asset: ReleaseAsset): Promise<void> {
  const size = fs.statSync(file).size;
  if (size !== asset.size) throw new Error(`The download is incomplete (${size} of ${asset.size} bytes)`);
  if (asset.sha256) {
    const got = await sha256File(file);
    if (got !== asset.sha256) throw new Error("The download doesn't match the release (checksum differs)");
  }
}

/** Where a Mac app can be replaced in place; null with a reason when it can't. */
export function macAppPath(execPath: string, writable: (dir: string) => boolean): { app: string } | { reason: string } {
  const i = execPath.indexOf('.app/Contents/MacOS/');
  if (i < 0) return { reason: "Coil isn't running as an installed app" };
  const app = execPath.slice(0, i + 4);
  if (app.startsWith('/Volumes/')) return { reason: 'Coil is running from the disk image. Drag it to Applications first.' };
  if (app.includes('/AppTranslocation/')) return { reason: 'macOS is running Coil from a temporary location. Move it to Applications (or open it once from there) and try again.' };
  const dir = app.slice(0, app.lastIndexOf('/'));
  if (!writable(dir)) return { reason: `Coil can't write to ${dir}.` };
  return { app };
}

/**
 * Runs after the app quits: mounts the new disk image, copies the new app next to the old one,
 * swaps them, and opens it. If anything fails, the old app is put back and the disk image is
 * opened so the update can be installed by hand. Nothing is ever left half-replaced.
 */
export function macInstallScript(): string {
  return `#!/bin/bash
# Coil updater: $1 = PID to wait for, $2 = new .dmg, $3 = installed .app, $4 = log file, $5 = "norelaunch" in tests
PID="$1"; DMG="$2"; APP="$3"; LOG="$4"; MODE="$5"
exec >>"$LOG" 2>&1
echo "$(date) updating $APP from $DMG"
for i in $(seq 1 150); do kill -0 "$PID" 2>/dev/null || break; sleep 0.2; done
MNT="$(mktemp -d /tmp/ledger-update.XXXXXX)"
fail() {
  echo "failed: $1"
  if [ ! -d "$APP" ] && [ -d "$APP.previous" ]; then mv "$APP.previous" "$APP"; fi
  hdiutil detach "$MNT" -quiet 2>/dev/null
  [ "$MODE" = "norelaunch" ] || { open "$DMG"; open "$APP"; }
  exit 1
}
hdiutil attach -nobrowse -noverify -readonly -mountpoint "$MNT" "$DMG" || fail "could not open the disk image"
SRC="$(ls -d "$MNT"/*.app 2>/dev/null | head -1)"
[ -n "$SRC" ] || fail "no app in the disk image"
NEW="$APP.new"
rm -rf "$NEW" "$APP.previous"
ditto "$SRC" "$NEW" || fail "could not copy the new version"
xattr -dr com.apple.quarantine "$NEW" 2>/dev/null
mv "$APP" "$APP.previous" || fail "could not move the old version aside"
mv "$NEW" "$APP" || fail "could not put the new version in place"
rm -rf "$APP.previous"
hdiutil detach "$MNT" -quiet
rm -f "$DMG"
echo "$(date) updated"
[ "$MODE" = "norelaunch" ] || open "$APP"
`;
}

/** What to tell you when Windows wouldn't start the installer. */
export function windowsBlockedReason(e: Error & { code?: string; errno?: number }): string {
  const text = `${e.code ?? ''} ${e.message ?? ''}`;
  if (/4551|policy|blocked|EPERM|EACCES|UNKNOWN/i.test(text)) {
    return "Windows blocked the installer. This usually means Smart App Control is on: it blocks apps that don't have a paid code-signing certificate, and there's no way to allow just one app. Your data is safe and this version still works. To update, turn Smart App Control off (Windows Security → App & browser control → Smart App Control), click Restart to update again, then turn it back on.";
  }
  return `Windows couldn't start the installer (${e.message}). Your data is safe and this version still works.`;
}
