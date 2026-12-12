import { Avatar, AvatarFallback, Badge, Button, Card, CardContent, CardHeader, CardTitle, Progress, Stack } from '@coditas-ai/sunset-ui';
import type { TaskCard } from '../../api/types';
import { AGENT_LABEL, agentInitials, fmtTokens, isActive, phaseText, plural, phaseVariant, taskLabel, truncate } from '../../lib/boardDerive';

const muted = { color: 'var(--sunset-muted-foreground)', fontSize: 13, fontFamily: 'var(--sunset-font-inter), sans-serif' } as const;

export function TaskCardView({ card, onOpen }: { card: TaskCard; onOpen: (id: string) => void }) {
  const tone = card.column === 'blocked' ? 'destructive' : card.column === 'done' ? 'success' : isActive(card) ? 'info' : undefined;
  const showAttempt = isActive(card) && card.maxAttempts > 0;
  return (
    <Card size="sm" tone={tone}>
      <CardHeader><CardTitle>{taskLabel(card.id)}: {truncate(card.title, 60)}</CardTitle></CardHeader>
      <CardContent collapse={false}>
        <Stack>
          {card.phase !== 'queued' && (
            <Stack direction="row" align="center" gap={2}>
              <Avatar size="sm"><AvatarFallback>{agentInitials(card.agent)}</AvatarFallback></Avatar>
              <span>{AGENT_LABEL[card.agent]}</span>
            </Stack>
          )}
          <div><Badge variant={phaseVariant(card)}>{phaseText(card)}</Badge></div>
          {showAttempt && <Progress value={Math.min(100, (Math.max(card.attempt, 1) / card.maxAttempts) * 100)} tone={card.phase === 'fixing' ? 'warning' : 'info'} aria-label="Attempt progress" />}
          <div style={muted}>
            {fmtTokens(card.tokens.input + card.tokens.output)} tokens · {plural(card.tokens.calls, 'call')}
            {card.tests ? ` · tests ${card.tests.passed} passed, ${card.tests.failed} failed` : ''}
            {card.commit ? ` · commit ${card.commit.slice(0, 8)}` : ''}
          </div>
          {card.lastEvent && isActive(card) && <div style={muted}>{truncate(card.lastEvent.text, 60)}</div>}
          <div><Button variant="ghost" size="small" onClick={() => onOpen(card.id)}>Open</Button></div>
        </Stack>
      </CardContent>
    </Card>
  );
}
