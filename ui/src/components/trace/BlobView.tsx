import { PageState, Spinner } from '@coditas-ai/sunset-ui';
import { useBlob } from '../../api/hooks';

const pre = { margin: 0, whiteSpace: 'pre-wrap', overflowX: 'auto', maxHeight: 360, fontFamily: 'var(--sunset-font-geist-mono), monospace', fontSize: 12 } as const;

/** The full text behind a trace item (prompt, diff, tool output). Fetched only when this renders, so closed items cost nothing. */
export function BlobView({ runId, sha }: { runId: string; sha: string }) {
  const q = useBlob(runId, sha);
  if (q.isPending) return <Spinner />;
  if (q.isError) return <PageState state="error" title="Could not load this content" description={(q.error as Error).message} />;
  return <pre style={pre}>{q.data}</pre>;
}
