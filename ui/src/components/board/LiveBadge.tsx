import { Badge } from '@coditas-ai/sunset-ui';

export function LiveBadge({ state }: { state: 'live' | 'reconnecting' }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', alignSelf: 'center', height: 40 }}>
      <Badge variant={state === 'live' ? 'success' : 'warning'}>{state === 'live' ? 'live' : 'reconnecting'}</Badge>
    </span>
  );
}
