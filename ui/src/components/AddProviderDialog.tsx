import { useState } from 'react';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, FieldDescription, FieldError, FieldGroup, FieldLabel, Input, toast } from '@coditas-ai/sunset-ui';
import { api, useApiMutation } from '../api/hooks';

export function AddProviderDialog({ open, onOpenChange, initialName }: { open: boolean; onOpenChange: (o: boolean) => void; initialName?: string }) {
  const [name, setName] = useState(initialName ?? '');
  const [baseUrl, setBaseUrl] = useState('');
  const [keyEnv, setKeyEnv] = useState('');
  const [key, setKey] = useState('');
  const save = useApiMutation((v: object) => api.put(`/api/providers/${name}`, v), [['config']]);
  const submit = () => save.mutate({ baseUrl, apiKeyEnv: keyEnv || undefined, apiKey: key || undefined }, { onSuccess: () => { toast.success(`Provider ${name} saved`); setKey(''); onOpenChange(false); } });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add or edit a provider</DialogTitle>
          <DialogDescription>Any OpenAI-compatible endpoint. Keys are write-only: they are never shown again.</DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <Field><FieldLabel htmlFor="pn">Name</FieldLabel><Input id="pn" value={name} onChange={(e) => setName(e.target.value)} placeholder="organisers" /></Field>
          <Field><FieldLabel htmlFor="pu">Base URL</FieldLabel><Input id="pu" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://host/v1" /></Field>
          <Field><FieldLabel htmlFor="pe">API key environment variable (optional)</FieldLabel><Input id="pe" value={keyEnv} onChange={(e) => setKeyEnv(e.target.value)} placeholder="ORG_API_KEY" /></Field>
          <Field data-invalid={save.isError || undefined}>
            <FieldLabel htmlFor="pk">API key (optional)</FieldLabel>
            <Input id="pk" type="password" value={key} onChange={(e) => setKey(e.target.value)} />
            <FieldDescription>Stored in factory.local.json on this machine. Leave empty to keep the current key.</FieldDescription>
            {save.isError && <FieldError errors={[{ message: (save.error as Error).message }]} />}
          </Field>
        </FieldGroup>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button loading={save.isPending} disabled={!name.trim() || !baseUrl.trim()} onClick={submit}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
