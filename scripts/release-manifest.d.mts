import type { ReleaseManifest } from '../electron/update-core.ts';
export function buildManifest(tag: string, dir: string, release: { body?: string; publishedAt?: string; url?: string }): ReleaseManifest;
