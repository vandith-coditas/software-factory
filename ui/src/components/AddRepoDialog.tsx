import { useState } from 'react';
import { Button, Checkbox, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, FieldDescription, FieldError, FieldLabel, Input, Textarea } from '@coditas-ai/sunset-ui';
import { useNavigate } from 'react-router';
import { api, useApiMutation } from '../api/hooks';
import type { ProjectSummary } from '../api/types';

export function AddRepoDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [repo, setRepo] = useState('');
  const [env, setEnv] = useState('');
  const [fork, setFork] = useState(false);
  const navigate = useNavigate();
  const add = useApiMutation((v: { repo: string; env: string; fork: boolean }) => api.post<ProjectSummary>('/api/projects', { repo: v.repo, ...(v.fork ? { fork: true } : {}), ...(v.env.trim() ? { env: v.env } : {}) }), [['projects']]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add repo</DialogTitle>
          <DialogDescription>Add a repository once. Then create tickets for it and the factory builds them one at a time, each on top of the last.</DialogDescription>
        </DialogHeader>
        <Field data-invalid={add.isError || undefined}>
          <FieldLabel htmlFor="repo">Repository (local path or git URL)</FieldLabel>
          <Input id="repo" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="https://github.com/your-fork/app" />
          {add.isError && <FieldError errors={[{ message: (add.error as Error).message }]} />}
        </Field>
        <Field orientation="horizontal"><Checkbox aria-label="Fork on GitHub first" checked={fork} onCheckedChange={(v) => setFork(v === true)} /><FieldLabel>Fork it on GitHub first and work only on the fork</FieldLabel></Field>
        {fork && <FieldDescription>Uses your GitHub CLI login (gh auth login). The factory pushes to the fork's main and never to the original.</FieldDescription>}
        <Field>
          <FieldLabel htmlFor="repo-env">Environment (optional)</FieldLabel>
          <Textarea id="repo-env" value={env} onChange={(e) => setEnv(e.target.value)} placeholder={'DB_NAME=factory_test\nDB_USER=app\nDB_PASSWORD=...'} />
          <FieldDescription>Paste a .env file. It is used when the factory runs this project's tests and starts the app. Values are stored on this machine and never shown again. Use a throwaway database: generated tests write to it.</FieldDescription>
        </Field>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button loading={add.isPending} disabled={!repo.trim()} onClick={() => add.mutate({ repo: repo.trim(), env, fork }, { onSuccess: (p) => { onOpenChange(false); setRepo(''); setEnv(''); setFork(false); navigate(`/projects/${p.id}`); } })}>Add</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
