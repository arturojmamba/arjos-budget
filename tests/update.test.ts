import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { isNewer, assetName, latestRelease, verifyDownload, macAppPath, readManifest } from '../electron/update-core.ts';
import { buildManifest } from '../scripts/release-manifest.mjs';

test('versions: only a strictly newer release counts', () => {
  assert.equal(isNewer('1.2.1', '1.2.0'), true);
  assert.equal(isNewer('v1.10.0', '1.9.9'), true, 'numeric, not alphabetical');
  assert.equal(isNewer('1.2.0', '1.2.0'), false);
  assert.equal(isNewer('1.1.9', '1.2.0'), false);
  assert.equal(isNewer('nonsense', '1.0.0'), false);
});

test('the right installer for each computer', () => {
  assert.equal(assetName('1.2.1', 'darwin', 'arm64'), 'Ledger-1.2.1-mac-arm64.dmg');
  assert.equal(assetName('1.2.1', 'darwin', 'x64'), 'Ledger-1.2.1-mac-x64.dmg');
  assert.equal(assetName('1.2.1', 'win32', 'x64'), 'Ledger-Setup-1.2.1.exe');
  assert.equal(assetName('1.2.1', 'linux', 'x64'), null);
});

const release = (tag: string, extra: Record<string, unknown> = {}) => ({
  tag_name: tag, body: '- Passcode lock', published_at: '2026-11-13T19:00:00Z', html_url: `https://github.com/o/r/releases/tag/${tag}`, draft: false, prerelease: false,
  assets: [
    { name: `Ledger-${tag.slice(1)}-mac-arm64.dmg`, browser_download_url: 'https://example/arm.dmg', size: 10, digest: 'sha256:ABC' },
    { name: `Ledger-Setup-${tag.slice(1)}.exe`, browser_download_url: 'https://example/setup.exe', size: 20 },
  ],
  ...extra,
});
/** GitHub's API answers with `body`; the release has no latest.json (as before it existed). */
const fakeFetch = (status: number, body: unknown, headers: Record<string, string> = {}) => (async (url: string) => (url.startsWith('https://api.github.com/')
  ? { ok: status === 200, status, json: async () => body, headers: new Headers(headers) }
  : { ok: false, status: 404, json: async () => ({}), headers: new Headers() })) as unknown as typeof fetch;

test('reads the latest GitHub release', async () => {
  const mac = await latestRelease('o/r', '1.2.0', 'darwin', 'arm64', fakeFetch(200, release('v1.2.1')));
  assert.equal(mac?.version, '1.2.1');
  assert.equal(mac?.asset.url, 'https://example/arm.dmg');
  assert.equal(mac?.asset.sha256, 'abc');
  assert.equal(mac?.notes, '- Passcode lock');
  const win = await latestRelease('o/r', '1.2.0', 'win32', 'x64', fakeFetch(200, release('v1.2.1')));
  assert.equal(win?.asset.sha256, null, 'no digest published: size check only');
  assert.equal(await latestRelease('o/r', '1.2.1', 'darwin', 'arm64', fakeFetch(200, release('v1.2.1'))), null, 'already up to date');
  assert.equal(await latestRelease('o/r', '1.2.0', 'darwin', 'x64', fakeFetch(200, release('v1.2.1'))), null, 'no file for this computer');
  assert.equal(await latestRelease('o/r', '1.2.0', 'darwin', 'arm64', fakeFetch(200, release('v1.3.0', { prerelease: true }))), null);
  assert.equal(await latestRelease('o/r', '1.2.0', 'darwin', 'arm64', fakeFetch(404, {})), null, 'no releases yet');
  await assert.rejects(latestRelease('o/r', '1.2.0', 'darwin', 'arm64', fakeFetch(403, {})), /GitHub answered 403/);
});

test('release files named Coil-… are preferred, Ledger-… still found', async () => {
  assert.equal(assetName('1.5.0', 'darwin', 'arm64', 'Coil'), 'Coil-1.5.0-mac-arm64.dmg');
  const both = release('v1.5.0', { assets: [
    { name: 'Ledger-1.5.0-mac-arm64.dmg', browser_download_url: 'https://example/old.dmg', size: 10 },
    { name: 'Coil-1.5.0-mac-arm64.dmg', browser_download_url: 'https://example/new.dmg', size: 10 },
  ] });
  assert.equal((await latestRelease('o/r', '1.4.0', 'darwin', 'arm64', fakeFetch(200, both)))?.asset.url, 'https://example/new.dmg');
  const coilOnly = release('v1.5.0', { assets: [{ name: 'Coil-Setup-1.5.0.exe', browser_download_url: 'https://example/c.exe', size: 10 }] });
  assert.equal((await latestRelease('o/r', '1.4.0', 'win32', 'x64', fakeFetch(200, coilOnly)))?.asset.url, 'https://example/c.exe');
});

test('downloads are checked before installing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  const file = path.join(dir, 'x.dmg');
  fs.writeFileSync(file, 'new version');
  const sha = crypto.createHash('sha256').update('new version').digest('hex');
  await verifyDownload(file, { name: 'x.dmg', url: '', size: 11, sha256: sha });
  await assert.rejects(verifyDownload(file, { name: 'x.dmg', url: '', size: 12, sha256: null }), /incomplete/);
  await assert.rejects(verifyDownload(file, { name: 'x.dmg', url: '', size: 11, sha256: 'f'.repeat(64) }), /checksum/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a Mac app is only replaced where it can be', () => {
  const ok = () => true;
  assert.deepEqual(macAppPath('/Applications/Ledger.app/Contents/MacOS/Ledger', ok), { app: '/Applications/Ledger.app' });
  assert.match((macAppPath('/Volumes/Ledger 1.2.0/Ledger.app/Contents/MacOS/Ledger', ok) as any).reason, /disk image/);
  assert.match((macAppPath('/private/var/folders/x/AppTranslocation/ABC/d/Ledger.app/Contents/MacOS/Ledger', ok) as any).reason, /temporary location/);
  assert.match((macAppPath('/Applications/Ledger.app/Contents/MacOS/Ledger', () => false) as any).reason, /can't write/);
  assert.match((macAppPath('/usr/bin/node', ok) as any).reason, /installed app/);
});

test('when Windows blocks the installer, the reason says what to do', async () => {
  const { windowsBlockedReason } = await import('../electron/update-core.ts');
  const blocked = Object.assign(new Error('spawn UNKNOWN'), { code: 'UNKNOWN', errno: -4094 });
  assert.match(windowsBlockedReason(blocked), /Smart App Control/);
  assert.match(windowsBlockedReason(blocked), /data is safe/);
  assert.doesNotMatch(windowsBlockedReason(Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })), /Smart App Control/);
});

const SHA = 'a'.repeat(64);
const manifest = (version: string) => ({
  version, tag: `v${version}`, notes: '- Faster', publishedAt: '2026-12-04T11:00:00Z', page: `https://github.com/o/r/releases/tag/v${version}`,
  files: [{ name: `Coil-${version}-mac-arm64.dmg`, size: 10, sha256: SHA }, { name: `Coil-Setup-${version}.exe`, size: 20, sha256: SHA }],
});

test("the release's latest.json is read first, so GitHub's API isn't used", async () => {
  const asked: string[] = [];
  const f = (async (url: string) => {
    asked.push(url);
    if (url === 'https://github.com/o/r/releases/latest/download/latest.json') return { ok: true, status: 200, json: async () => manifest('1.3.0'), headers: new Headers() };
    return { ok: false, status: 403, json: async () => ({}), headers: new Headers({ 'x-ratelimit-remaining': '0' }) };
  }) as unknown as typeof fetch;
  const mac = await latestRelease('o/r', '1.2.0', 'darwin', 'arm64', f);
  assert.deepEqual(mac?.asset, { name: 'Coil-1.3.0-mac-arm64.dmg', url: 'https://github.com/o/r/releases/download/v1.3.0/Coil-1.3.0-mac-arm64.dmg', size: 10, sha256: SHA });
  assert.equal(mac?.notes, '- Faster');
  assert.equal(await latestRelease('o/r', '1.3.0', 'darwin', 'arm64', f), null, 'already up to date');
  assert.equal(await latestRelease('o/r', '1.2.0', 'darwin', 'x64', f), null, 'no file for this computer');
  assert.ok(asked.every((u) => !u.startsWith('https://api.github.com/')), 'the API was never asked');
});

test("without a readable latest.json, GitHub's API is asked", async () => {
  const f = (bad: unknown) => (async (url: string) => (url.startsWith('https://api.github.com/')
    ? { ok: true, status: 200, json: async () => release('v1.2.1'), headers: new Headers() }
    : { ok: true, status: 200, json: async () => bad, headers: new Headers() })) as unknown as typeof fetch;
  assert.equal((await latestRelease('o/r', '1.2.0', 'darwin', 'arm64', f({ version: '1.3.0' })))?.version, '1.2.1', 'no files');
  assert.equal((await latestRelease('o/r', '1.2.0', 'darwin', 'arm64', f({ ...manifest('1.3.0'), files: [{ name: 'x.dmg', size: 1, sha256: 'nope' }] })))?.version, '1.2.1', 'no SHA-256');
  assert.throws(() => readManifest(null));
});

test("GitHub's hourly limit is said plainly, with when to try again", async () => {
  const reset = Math.floor(Date.UTC(2026, 11, 4, 11, 45) / 1000);
  const at = new Date(reset * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  await assert.rejects(
    latestRelease('o/r', '1.2.0', 'darwin', 'arm64', fakeFetch(403, {}, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) })),
    { message: `GitHub's limit for update checks on this internet connection is used up. Try again after ${at}.` },
  );
  await assert.rejects(latestRelease('o/r', '1.2.0', 'darwin', 'arm64', fakeFetch(429, {}, { 'x-ratelimit-remaining': '0' })), /Try again in an hour/);
  await assert.rejects(latestRelease('o/r', '1.2.0', 'darwin', 'arm64', fakeFetch(403, {}, { 'x-ratelimit-remaining': '12' })), /GitHub answered 403/, 'another refusal keeps its code');
});

test('the release workflow writes latest.json with every installer, its size and SHA-256', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-'));
  fs.writeFileSync(path.join(dir, 'Coil-1.3.0-mac-arm64.dmg'), 'mac');
  fs.writeFileSync(path.join(dir, 'Coil-Setup-1.3.0.exe'), 'windows');
  fs.writeFileSync(path.join(dir, 'notes.md'), 'not an installer');
  const m = buildManifest('v1.3.0', dir, { body: ' - Faster \n', publishedAt: '2026-12-04T11:00:00Z', url: 'https://github.com/o/r/releases/tag/v1.3.0' });
  assert.deepEqual(m.files.map((f: any) => [f.name, f.size]), [['Coil-1.3.0-mac-arm64.dmg', 3], ['Coil-Setup-1.3.0.exe', 7]]);
  assert.equal(m.files[0].sha256, crypto.createHash('sha256').update('mac').digest('hex'));
  assert.equal(readManifest(JSON.parse(JSON.stringify(m))).version, '1.3.0', 'the app reads what the workflow writes');
  assert.throws(() => buildManifest('latest', dir, {}), /Not a release tag/);
});
