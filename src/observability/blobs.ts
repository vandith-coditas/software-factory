import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scrub } from '../util/scrub';
import type { BlobPutter } from './types';

export class BlobStore implements BlobPutter {
  constructor(private deps: { dirOf: (runId: string) => string; captureContent: () => boolean; maxBytes: () => number }) {}

  put(runId: string, text: string): string | undefined {
    if (!this.deps.captureContent()) return undefined;
    let body = scrub(text);
    const max = this.deps.maxBytes();
    const bytes = Buffer.byteLength(body);
    if (bytes > max) body = `${Buffer.from(body).subarray(0, max).toString('utf8')}\n…[truncated ${bytes - max} bytes]`;
    const sha = createHash('sha256').update(body).digest('hex');
    const dir = join(this.deps.dirOf(runId), 'trace');
    const file = join(dir, `${sha}.txt`);
    if (!existsSync(file)) { mkdirSync(dir, { recursive: true }); writeFileSync(file, body); }
    return sha;
  }

  get(runId: string, sha: string): string | undefined {
    if (!/^[0-9a-f]{64}$/.test(sha)) return undefined;
    const file = join(this.deps.dirOf(runId), 'trace', `${sha}.txt`);
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  }
}
