// Secret redaction. Patterns must never consume JSON delimiters (quotes, backslashes) so scrubbed JSON text stays valid.
const RULES: Array<[RegExp, string]> = [
  [/gsk_[A-Za-z0-9]{10,}/g, '***REDACTED***'],
  [/sk-[A-Za-z0-9_-]{16,}/g, '***REDACTED***'],
  [/(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{16,}/g, '***REDACTED***'],
  [/AIza[0-9A-Za-z_-]{20,}/g, '***REDACTED***'],
  [/xox[abp]-[A-Za-z0-9-]{10,}/g, '***REDACTED***'],
  [/Bearer\s+[A-Za-z0-9._~+\/=-]+/g, '***REDACTED***'],
  [/(_authToken=)[^\s"'\\]+/g, '$1***'],
  [/(\/\/)[^\s\/@"'\\:]+(?::[^\s\/@"'\\]*)?@/g, '$1***@'], // URL userinfo
];
const secrets = new Set<string>();

/** Register an exact secret value (e.g. a resolved API key) so it is redacted whatever its format. */
export function registerSecret(value?: string): void { if (value && value.length >= 8) secrets.add(value); }

export function scrub(text: string): string {
  let out = text;
  for (const s of secrets) out = out.split(s).join('***REDACTED***');
  for (const [re, rep] of RULES) out = out.replace(re, rep);
  return out;
}
