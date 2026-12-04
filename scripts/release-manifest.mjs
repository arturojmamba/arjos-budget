#!/usr/bin/env node
/**
 * Writes a release's latest.json: its version, notes and every installer with its size and SHA-256.
 * The desktop app reads it from the release's download link to check for updates, so checking
 * doesn't use GitHub's API, which allows only 60 checks an hour per connection without signing in.
 *
 *   node scripts/release-manifest.mjs <tag> <folder with the installers> <gh release view --json body,publishedAt,url output>
 *
 * Prints the JSON. No dependencies, so the release workflow runs it without installing anything.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

/** The manifest for a release, from its installers and GitHub's release details. */
export function buildManifest(tag, dir, release) {
  const version = String(tag).replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Not a release tag: ${tag}`);
  const files = fs.readdirSync(dir)
    .filter((n) => /\.(dmg|exe)$/.test(n))
    .sort()
    .map((name) => {
      const bytes = fs.readFileSync(path.join(dir, name));
      return { name, size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
    });
  if (!files.length) throw new Error(`No installers in ${dir}`);
  return { version, tag, notes: String(release.body ?? '').trim(), publishedAt: release.publishedAt ?? '', page: release.url ?? '', files };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [tag, dir, releaseJson] = process.argv.slice(2);
  if (!tag || !dir || !releaseJson) { console.error('Usage: release-manifest.mjs <tag> <dir> <release.json>'); process.exit(2); }
  const manifest = buildManifest(tag, dir, JSON.parse(fs.readFileSync(releaseJson, 'utf8')));
  process.stdout.write(JSON.stringify(manifest, null, 2) + '\n');
}
