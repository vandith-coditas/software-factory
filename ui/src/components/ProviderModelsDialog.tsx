import { useQuery } from '@tanstack/react-query';
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, PageState, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, toast } from '@coditas-ai/sunset-ui';
import { api, useApiMutation } from '../api/hooks';

export function ProviderModelsDialog({ provider, onClose }: { provider: string | null; onClose: () => void }) {
  const q = useQuery({ queryKey: ['models', provider], enabled: provider !== null, queryFn: () => api.get<{ models: string[] }>(`/api/providers/${provider}/models`) });
  const use = useApiMutation((model: string) => api.put('/api/models/default', { provider, model }), [['config']]);
  return (
    <Dialog open={provider !== null} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Models on {provider}</DialogTitle>
          <DialogDescription>Choosing one runs a live check first and sets it as the default model for every role that has no mapping of its own.</DialogDescription>
        </DialogHeader>
        {q.isPending && <PageState state="loading" title="Loading models" />}
        {q.isError && <PageState state="error" title="Could not list models" description={(q.error as Error).message} />}
        {q.data && (
          <Table>
            <TableHeader><TableRow><TableHead>Model</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>{q.data.models.map((m) => (
              <TableRow key={m}><TableCell>{m}</TableCell>
                <TableCell><Button size="small" variant="secondary" loading={use.isPending && use.variables === m} onClick={() => use.mutate(m, { onSuccess: () => toast.success(`Default is now ${m}`), onError: (e) => toast.error((e as Error).message) })}>Use as default</Button></TableCell></TableRow>
            ))}</TableBody>
          </Table>
        )}
      </DialogContent>
    </Dialog>
  );
}
