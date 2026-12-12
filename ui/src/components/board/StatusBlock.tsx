import { Card, CardContent, CardHeader, CardTitle } from '@coditas-ai/sunset-ui';
import { ClipboardTextIcon } from '@phosphor-icons/react';

/** The factory's own status report (the format the judges read), generated from run data. */
export function StatusBlock({ text, loading }: { text: string | undefined; loading: boolean }) {
  return (
    <Card>
      <CardHeader><CardTitle icon={<ClipboardTextIcon weight="duotone" />}>Status report</CardTitle></CardHeader>
      <CardContent collapse={false}>
        <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontFamily: 'var(--sunset-font-geist-mono), monospace', fontSize: 13 }}>{text ?? (loading ? 'Loading' : 'No report yet')}</pre>
      </CardContent>
    </Card>
  );
}
