import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ZodType, ZodTypeDef } from 'zod';
import { scrub } from '../util/scrub';

export class ArtifactStore {
  constructor(private root: string) {}
  dir(runId: string): string { return join(this.root, 'runs', runId); }
  write(runId: string, name: string, obj: unknown): void {
    const p = join(this.dir(runId), name);
    mkdirSync(dirname(p), { recursive: true });
    const tmp = `${p}.tmp-${process.pid}`;
    writeFileSync(tmp, scrub(typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2)));
    renameSync(tmp, p);
  }
  has(runId: string, name: string): boolean { return existsSync(join(this.dir(runId), name)); }
  readText(runId: string, name: string): string | undefined {
    return this.has(runId, name) ? readFileSync(join(this.dir(runId), name), 'utf8') : undefined;
  }
  readRaw(runId: string, name: string): unknown | undefined {
    return this.has(runId, name) ? JSON.parse(readFileSync(join(this.dir(runId), name), "utf8")) : undefined;
  }
  read<T>(runId: string, name: string, schema: ZodType<T, ZodTypeDef, any>): T {
    return schema.parse(JSON.parse(readFileSync(join(this.dir(runId), name), 'utf8')));
  }
  readOptional<T>(runId: string, name: string, schema: ZodType<T, ZodTypeDef, any>): T | undefined {
    return this.has(runId, name) ? this.read(runId, name, schema) : undefined;
  }
}
