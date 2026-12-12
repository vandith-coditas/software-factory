import { useEffect, useState } from 'react';
import { Alert, AlertDescription, AlertTitle, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Checkbox, Field, FieldDescription, FieldGroup, FieldLabel, Input, NativeSelect, NativeSelectOption, Page, PageHeader, PageState, Section, Stack, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, toast } from '@coditas-ai/sunset-ui';
import { ArrowLeftIcon, PlusIcon } from '@phosphor-icons/react';
import { api, useApiMutation, useConfig } from '../api/hooks';
import { AddProviderDialog } from '../components/AddProviderDialog';
import { ProviderModelsDialog } from '../components/ProviderModelsDialog';

const GATES = ['secrets', 'stray-files', 'tests-added', 'sunset-only', 'potato-auth', 'repo-checks'];

function RoleRow({ role, providers, current }: { role: string; providers: string[]; current?: { provider: string; model: string } }) {
  const [provider, setProvider] = useState(current?.provider ?? providers[0] ?? '');
  const [model, setModel] = useState(current?.model ?? '');
  useEffect(() => { setProvider(current?.provider ?? providers[0] ?? ''); setModel(current?.model ?? ''); }, [current?.provider, current?.model]);
  const apply = useApiMutation((v: { provider: string; model: string }) => api.put(`/api/models/${role}`, v), [['config']]);
  return (
    <TableRow>
      <TableCell>{role}</TableCell>
      <TableCell><NativeSelect aria-label={`${role} provider`} value={provider} onChange={(e) => setProvider(e.target.value)}>{providers.map((p) => <NativeSelectOption key={p} value={p}>{p}</NativeSelectOption>)}</NativeSelect></TableCell>
      <TableCell><Input aria-label={`${role} model`} value={model} onChange={(e) => setModel(e.target.value)} placeholder={role === 'default' ? 'model id' : 'uses default'} /></TableCell>
      <TableCell><Button size="small" loading={apply.isPending} disabled={!provider || !model.trim()} onClick={() => apply.mutate({ provider, model }, { onSuccess: () => toast.success(`${role} switched`), onError: (e) => toast.error((e as Error).message) })}>Apply</Button></TableCell>
    </TableRow>
  );
}

export default function SettingsPage() {
  const cfg = useConfig();
  const [addOpen, setAddOpen] = useState(false);
  const [modelsFor, setModelsFor] = useState<string | null>(null);
  const [reporterUrl, setReporterUrl] = useState('');
  const [reporterToken, setReporterToken] = useState('');
  const [interval, setInterval_] = useState('60');
  const [retries, setRetries] = useState('3');
  const [escalations, setEscalations] = useState('3');
  const [disabled, setDisabled] = useState<string[]>([]);
  const [pubEnabled, setPubEnabled] = useState(false);
  const [pubRemote, setPubRemote] = useState('origin');
  const [pubTrunk, setPubTrunk] = useState('main');
  const [pubPrefix, setPubPrefix] = useState('v');
  const [sqUrl, setSqUrl] = useState('');
  const [sqKey, setSqKey] = useState('');
  const [sqModel, setSqModel] = useState('');
  const [sqCtx, setSqCtx] = useState('32000');
  const [gitName, setGitName] = useState('');
  const [gitEmail, setGitEmail] = useState('');
  const c = cfg.data?.config;
  useEffect(() => {
    if (!c) return;
    setReporterUrl(c.reporter.url ?? ''); setReporterToken(''); setInterval_(String(c.reporter.intervalSec));
    setRetries(String(c.limits.maxBuildRetries)); setEscalations(String(c.limits.maxEscalationsPerRun)); setDisabled(c.gates.disabled);
    setGitName(c.git.name); setGitEmail(c.git.email);
    const sq = c.providers['shared-qwen']; if (sq) { setSqUrl(sq.baseUrl); setSqModel(c.models.default?.model ?? ''); setSqCtx(String(c.models.default?.contextTokens ?? 32000)); }
    setPubEnabled(c.publish.enabled); setPubRemote(c.publish.remote); setPubTrunk(c.publish.trunk); setPubPrefix(c.publish.tagPrefix);
  }, [c]);
  const save = useApiMutation((v: object) => api.patch('/api/config', v), [['config']]);
  const preset = useApiMutation((v: object) => api.post('/api/presets/shared-qwen', v), [['config']]);

  return (
    <Page>
      <PageHeader title="Settings" description="Everything here applies to the running factory immediately." actions={<Button variant="secondary" href="/"><ArrowLeftIcon />Runs</Button>} />
      {cfg.isPending && <Section><PageState state="loading" title="Loading settings" /></Section>}
      {cfg.isError && <Section><PageState state="error" title="Could not load settings" description={(cfg.error as Error).message}><Button variant="secondary" size="small" onClick={() => cfg.refetch()}>Try again</Button></PageState></Section>}
      {cfg.data && c && (
        <Section>
          <Stack>
            <Card>
              <CardHeader><CardTitle>Shared model (Qwen)</CardTitle><CardDescription>Point every role at one OpenAI-compatible endpoint. Saves the shared-qwen provider and sets all role models.</CardDescription></CardHeader>
              <CardContent>
                <FieldGroup>
                  <Field><FieldLabel htmlFor="sq-url">Base URL</FieldLabel><Input id="sq-url" value={sqUrl} onChange={(e) => setSqUrl(e.target.value)} placeholder="https://.../v1" /></Field>
                  <Field><FieldLabel htmlFor="sq-key">API key</FieldLabel><Input id="sq-key" type="password" autoComplete="off" value={sqKey} onChange={(e) => setSqKey(e.target.value)} placeholder={c.providers['shared-qwen']?.apiKey ? 'Saved. Type to replace.' : 'Paste the key'} /><FieldDescription>Never shown again after saving.</FieldDescription></Field>
                  <Field><FieldLabel htmlFor="sq-model">Model id</FieldLabel><Input id="sq-model" value={sqModel} onChange={(e) => setSqModel(e.target.value)} /></Field>
                  <Field><FieldLabel htmlFor="sq-ctx">Context tokens</FieldLabel><Input id="sq-ctx" type="number" value={sqCtx} onChange={(e) => setSqCtx(e.target.value)} /></Field>
                </FieldGroup>
                <Button loading={preset.isPending} disabled={!sqUrl.trim() || !sqModel.trim()} onClick={() => preset.mutate({ baseUrl: sqUrl.trim(), model: sqModel.trim(), contextTokens: Number(sqCtx) || 32000, ...(sqKey.trim() ? { apiKey: sqKey.trim() } : {}) }, { onSuccess: () => { setSqKey(''); toast.success('Shared model applied to every role'); }, onError: (e) => toast.error((e as Error).message) })}>Save</Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle>Git identity</CardTitle><CardDescription>The author name and email on every commit the factory makes.</CardDescription></CardHeader>
              <CardContent>
                <FieldGroup>
                  <Field><FieldLabel htmlFor="git-name">Name</FieldLabel><Input id="git-name" value={gitName} onChange={(e) => setGitName(e.target.value)} /></Field>
                  <Field><FieldLabel htmlFor="git-email">Email</FieldLabel><Input id="git-email" type="email" value={gitEmail} onChange={(e) => setGitEmail(e.target.value)} /></Field>
                </FieldGroup>
                <Button loading={save.isPending} disabled={!gitName.trim() || !gitEmail.trim()} onClick={() => save.mutate({ git: { name: gitName.trim(), email: gitEmail.trim() } }, { onSuccess: () => toast.success('Git identity saved'), onError: (e) => toast.error((e as Error).message) })}>Save</Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle>Reveal mode</CardTitle><CardDescription>Refuses any Claude model, provider or the Claude CLI, for every role and fallback.</CardDescription></CardHeader>
              <CardContent>
                <Field orientation="horizontal"><Checkbox aria-label="Reveal mode" checked={c.revealMode} onCheckedChange={(v) => save.mutate({ revealMode: v === true }, { onError: (e) => toast.error((e as Error).message) })} /><FieldLabel>Reveal mode: refuse any Claude model</FieldLabel></Field>
                {cfg.data.reveal.on && cfg.data.reveal.problems.length === 0 && <Badge variant="success">Reveal mode on, all roles allowed</Badge>}
                {cfg.data.reveal.on && cfg.data.reveal.problems.length > 0 && (
                  <>
                    <Badge variant="destructive">{cfg.data.reveal.problems.length} {cfg.data.reveal.problems.length === 1 ? 'role uses' : 'roles use'} a refused model</Badge>
                    <Alert variant="destructive"><AlertTitle>These will fail until switched</AlertTitle><AlertDescription>{cfg.data.reveal.problems.map((p) => `${p.role}: ${p.provider}:${p.model} (${p.reason})`).join('; ')}</AlertDescription></Alert>
                  </>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle>Providers</CardTitle><CardDescription>Add any OpenAI-compatible endpoint, even while a run is in progress.</CardDescription></CardHeader>
              <CardContent>
                <Table>
                  <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Base URL</TableHead><TableHead>Key</TableHead><TableHead /></TableRow></TableHeader>
                  <TableBody>{Object.entries(c.providers).map(([name, p]) => (
                    <TableRow key={name}><TableCell>{name}</TableCell><TableCell>{p.baseUrl}</TableCell>
                      <TableCell><Badge variant={cfg.data.keys[name] ? 'success' : 'destructive'}>{cfg.data.keys[name] ? 'key set' : `missing${p.apiKeyEnv ? ` (${p.apiKeyEnv})` : ''}`}</Badge></TableCell>
                      <TableCell><Button size="small" variant="secondary" onClick={() => setModelsFor(name)}>Models</Button></TableCell></TableRow>
                  ))}</TableBody>
                </Table>
                <Stack direction="row" gap={2}><Button variant="secondary" onClick={() => setAddOpen(true)}><PlusIcon />Add or edit provider</Button></Stack>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle>Models per role</CardTitle><CardDescription>Roles without a model use the default. A change is checked with a live call first and rejected if it fails.</CardDescription></CardHeader>
              <CardContent>
                <Table>
                  <TableHeader><TableRow><TableHead>Role</TableHead><TableHead>Provider</TableHead><TableHead>Model</TableHead><TableHead /></TableRow></TableHeader>
                  <TableBody>{cfg.data.roles.map((r) => <RoleRow key={r} role={r} providers={Object.keys(c.providers)} current={c.models[r]} />)}</TableBody>
                </Table>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle>Publish to the fork</CardTitle><CardDescription>Trunk-based: each run pushes its branch; a fully completed run fast-forwards the trunk and gets a version tag. Never force-pushes.</CardDescription></CardHeader>
              <CardContent>
                <FieldGroup>
                  <Field orientation="horizontal"><Checkbox aria-label="Enable publishing" checked={pubEnabled} onCheckedChange={(v) => setPubEnabled(v === true)} /><FieldLabel>Push to the fork and tag releases</FieldLabel></Field>
                  <Field><FieldLabel htmlFor="pr">Remote</FieldLabel><Input id="pr" value={pubRemote} onChange={(e) => setPubRemote(e.target.value)} /></Field>
                  <Field><FieldLabel htmlFor="pt">Trunk branch</FieldLabel><Input id="pt" value={pubTrunk} onChange={(e) => setPubTrunk(e.target.value)} /></Field>
                  <Field><FieldLabel htmlFor="pp">Tag prefix</FieldLabel><Input id="pp" value={pubPrefix} onChange={(e) => setPubPrefix(e.target.value)} /></Field>
                </FieldGroup>
                <Button loading={save.isPending} onClick={() => save.mutate({ publish: { enabled: pubEnabled, remote: pubRemote.trim() || 'origin', trunk: pubTrunk.trim() || 'main', tagPrefix: pubPrefix } }, { onSuccess: () => toast.success('Publish settings saved'), onError: (e) => toast.error((e as Error).message) })}>Save</Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle>Reporting and limits</CardTitle></CardHeader>
              <CardContent>
                {cfg.data.reporterUnauthorized && (
                  <Alert variant="destructive"><AlertTitle>Factory Floor rejected the token</AlertTitle><AlertDescription>Reports are not being accepted. Check the team token below.</AlertDescription></Alert>
                )}
                <FieldGroup>
                  <Field><FieldLabel htmlFor="ru">Central report URL</FieldLabel><Input id="ru" value={reporterUrl} onChange={(e) => setReporterUrl(e.target.value)} placeholder="https://..." /><FieldDescription>Empty means progress is only written to events.jsonl.</FieldDescription></Field>
                  <Field><FieldLabel htmlFor="rt">Team token</FieldLabel><Input id="rt" type="password" autoComplete="off" value={reporterToken} onChange={(e) => setReporterToken(e.target.value)} placeholder={c.reporter.token ? 'Saved. Type to replace.' : 'Paste the team token'} /><FieldDescription>Sent as a Bearer token. Never shown again after saving.</FieldDescription></Field>
                  <Field><FieldLabel htmlFor="ri">Report interval (seconds)</FieldLabel><Input id="ri" type="number" value={interval} onChange={(e) => setInterval_(e.target.value)} /></Field>
                  <Field><FieldLabel htmlFor="mr">Build retries per task</FieldLabel><Input id="mr" type="number" value={retries} onChange={(e) => setRetries(e.target.value)} /></Field>
                  <Field><FieldLabel htmlFor="me">Escalations per run</FieldLabel><Input id="me" type="number" value={escalations} onChange={(e) => setEscalations(e.target.value)} /></Field>
                  <Field>
                    <FieldLabel>Gates</FieldLabel>
                    {GATES.map((g) => (
                      <Field key={g} orientation="horizontal">
                        <Checkbox aria-label={g} checked={!disabled.includes(g)} onCheckedChange={(v) => setDisabled((d) => (v === true ? d.filter((x) => x !== g) : [...d, g]))} />
                        <FieldLabel>{g}</FieldLabel>
                      </Field>
                    ))}
                  </Field>
                </FieldGroup>
                <Button loading={save.isPending} onClick={() => save.mutate({ reporter: { url: reporterUrl.trim() || null, intervalSec: Number(interval), ...(reporterToken.trim() ? { token: reporterToken.trim() } : {}) }, limits: { maxBuildRetries: Number(retries), maxEscalationsPerRun: Number(escalations) }, gates: { disabled } }, { onSuccess: () => toast.success('Settings saved'), onError: (e) => toast.error((e as Error).message) })}>Save</Button>
              </CardContent>
            </Card>
          </Stack>
        </Section>
      )}
      <AddProviderDialog open={addOpen} onOpenChange={setAddOpen} />
      <ProviderModelsDialog provider={modelsFor} onClose={() => setModelsFor(null)} />
    </Page>
  );
}
