import { useState } from 'react';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, FieldError, FieldLabel, Textarea, toast } from '@coditas-ai/sunset-ui';
import { api, useApiMutation } from '../api/hooks';
import type { Escalation } from '../api/types';

export function EscalationDialog({ runId, escalation, onClose }: { runId: string; escalation: Escalation | null; onClose: () => void }) {
  const [answer, setAnswer] = useState('');
  const send = useApiMutation((a: string) => api.post(`/api/escalations/${escalation!.id}/answer`, { runId, answer: a }), [['run', runId]]);
  return (
    <Dialog open={escalation !== null} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Answer escalation</DialogTitle>
          <DialogDescription>{escalation?.reason}</DialogDescription>
        </DialogHeader>
        <Field data-invalid={send.isError || undefined}>
          <FieldLabel htmlFor="ans">Guidance for task {escalation?.taskId}</FieldLabel>
          <Textarea id="ans" value={answer} onChange={(e) => setAnswer(e.target.value)} />
          {send.isError && <FieldError errors={[{ message: (send.error as Error).message }]} />}
        </Field>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={send.isPending} disabled={!answer.trim()} onClick={() => send.mutate(answer, { onSuccess: () => { toast.success('Answer recorded. Resume the run to retry the task.'); setAnswer(''); onClose(); } })}>Send</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
