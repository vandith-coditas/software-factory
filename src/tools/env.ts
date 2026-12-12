const SENSITIVE = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i;

/** Environment for child processes: everything except variables that look like credentials. */
export function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!SENSITIVE.test(k)) env[k] = v;
  return { ...env, CI: '1', FORCE_COLOR: '0', ...extra };
}
