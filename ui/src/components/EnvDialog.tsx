import { useState } from 'react';
import { Button, Checkbox, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, FieldDescription, FieldError, FieldLabel, Textarea, toast } from '@coditas-ai/sunset-ui';
import { api, useApiMutation } from '../api/hooks';

export function EnvDialog({ projectId, open, onOpenChange }: { projectId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [text, setText] = useState('');
  const [replace, setReplace] = useState(false);
  const save = useApiMutation(
    (v: { text: string; replace: boolean }) => api.put<{ keys: string[] }>(`/api/projects/${projectId}/env`, v),
    [['project', projectId], ['project-board', projectId], ['projects']],
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Environment</DialogTitle>
          <DialogDescription>Paste a .env file. Existing values are never shown; pasted names are added or overwritten.</DialogDescription>
        </DialogHeader>
        <Field data-invalid={save.isError || undefined}>
          <FieldLabel htmlFor="env-text">.env</FieldLabel>
          <Textarea id="env-text" value={text} onChange={(e) => setText(e.target.value)} placeholder={'DB_NAME=factory_test\nDB_PASSWORD=...'} />
          <FieldDescription>Stored unencrypted on this machine, used for this project's tests and app start. Use a throwaway database.</FieldDescription>
          {save.isError && <FieldError errors={[{ message: (save.error as Error).message }]} />}
        </Field>
        <Field orientation="horizontal">
          <Checkbox aria-label="Replace all existing variables" checked={replace} onCheckedChange={(v) => setReplace(v === true)} />
          <FieldLabel>Replace all existing variables with these</FieldLabel>
        </Field>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button loading={save.isPending} disabled={!text.trim()} onClick={() => save.mutate({ text, replace }, { onSuccess: (r) => { toast.success(`Environment saved (${r.keys.length} variables)`); setText(''); setReplace(false); onOpenChange(false); } })}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
