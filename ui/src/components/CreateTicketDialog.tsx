import { useEffect, useState } from 'react';
import { Button, Checkbox, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, FieldError, FieldLabel, Input, Textarea, toast } from '@coditas-ai/sunset-ui';
import { api, useApiMutation } from '../api/hooks';

interface Props { projectId: string; canAmend: boolean; defaultAmend?: boolean; open: boolean; onOpenChange: (o: boolean) => void }

export function CreateTicketDialog({ projectId, canAmend, defaultAmend = false, open, onOpenChange }: Props) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [amend, setAmend] = useState(defaultAmend && canAmend);
  useEffect(() => { if (open) setAmend(defaultAmend && canAmend); }, [open, defaultAmend, canAmend]);
  const create = useApiMutation(
    (v: { title: string; description: string; amend: boolean }) => api.post(`/api/projects/${projectId}/tickets`, v),
    [['project', projectId], ['project-board', projectId], ['projects'], ['workspace']],
  );
  const send = () => create.mutate({ title: title.trim(), description, amend: amend && canAmend }, {
    onSuccess: () => { toast.success(amend && canAmend ? 'Amendment sent to the running ticket' : 'Ticket created'); setTitle(''); setDescription(''); onOpenChange(false); },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create ticket</DialogTitle>
          <DialogDescription>The factory picks it up when the project is free and builds it on top of the previous ticket.</DialogDescription>
        </DialogHeader>
        <Field data-invalid={create.isError || undefined}>
          <FieldLabel htmlFor="tkt-title">Title</FieldLabel>
          <Input id="tkt-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a description field to files" />
        </Field>
        <Field>
          <FieldLabel htmlFor="tkt-desc">Details (optional)</FieldLabel>
          <Textarea id="tkt-desc" value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        {canAmend && (
          <Field orientation="horizontal">
            <Checkbox aria-label="Add to the running ticket" checked={amend} onCheckedChange={(v) => setAmend(v === true)} />
            <FieldLabel>Add to the running ticket (changes its plan instead of waiting in line)</FieldLabel>
          </Field>
        )}
        {create.isError && <FieldError errors={[{ message: (create.error as Error).message }]} />}
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button loading={create.isPending} disabled={title.trim().length < 3} onClick={send}>Create</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
