import { parseEnv } from 'node:util';

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Names that change how the factory's own child processes run. Never accepted from a paste. */
const RESERVED = new Set(['path', 'node_options', 'ld_preload', 'ld_library_path', 'dyld_insert_libraries', 'home', 'userprofile', 'systemroot', 'comspec', 'pathext', 'temp', 'tmp', 'tmpdir']);
const MAX_KEYS = 100; const MAX_VALUE = 10_000; const MAX_TOTAL = 64_000;

/** Names whose values are credentials or connection strings: these are registered for redaction. */
export const isSecretKey = (key: string): boolean => /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|DSN|_URL$|_URI$|^DATABASE_URL$)/i.test(key);

/** Parse pasted `.env` text. Error messages name variables but never include a value. */
export function parseEnvText(text: string): { ok: true; env: Record<string, string> } | { ok: false; error: string } {
  let parsed: Record<string, string>;
  try { parsed = parseEnv(text) as Record<string, string>; } catch { return { ok: false, error: 'That does not look like a .env file.' }; }
  const keys = Object.keys(parsed);
  if (!keys.length) return { ok: false, error: 'No variables found. Paste lines like NAME=value.' };
  if (keys.length > MAX_KEYS) return { ok: false, error: `Too many variables (${keys.length}); the limit is ${MAX_KEYS}.` };
  let total = 0;
  for (const k of keys) {
    if (!NAME.test(k)) return { ok: false, error: `"${k}" is not a valid variable name.` };
    if (RESERVED.has(k.toLowerCase())) return { ok: false, error: `${k} cannot be set here: it would change how the factory runs commands.` };
    const v = parsed[k] ?? '';
    if (v.length > MAX_VALUE) return { ok: false, error: `The value of ${k} is longer than ${MAX_VALUE} characters.` };
    total += k.length + v.length;
  }
  if (total > MAX_TOTAL) return { ok: false, error: 'The environment is too large.' };
  return { ok: true, env: parsed };
}
