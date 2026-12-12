/** Reasoning models (gpt-oss on Groq) reject their own reasoning echoed back as `reasoning_content` on the next step. */
export function stripReasoning(messages: any[]): any[] {
  const out: any[] = [];
  for (const x of messages) {
    if (x.role === 'assistant' && Array.isArray(x.content)) {
      const content = x.content.filter((p: any) => p.type !== 'reasoning');
      if (content.length === 0) continue; // never send an empty assistant message
      out.push({ ...x, content });
    } else out.push(x);
  }
  return out;
}

export const estimateTokens = (s: string): number => Math.ceil(s.length / 4);

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…[trimmed]` : s);

/** Keep the first message and the last `keep` tool exchanges whole; shrink older tool results and large tool-call arguments. */
export function pruneMessages(messages: any[], keep: number): any[] {
  const toolIdx = messages.flatMap((x, i) => (x.role === 'tool' ? [i] : []));
  if (toolIdx.length <= keep) return messages;
  const cutoff = toolIdx[toolIdx.length - Math.max(keep, 1)];
  return messages.map((x, i) => {
    if (i === 0 || i >= cutoff || !Array.isArray(x.content)) return x;
    if (x.role === 'tool') {
      return { ...x, content: x.content.map((p: any) => {
        if (p.type !== 'tool-result') return p;
        const raw = typeof p.output?.value === 'string' ? p.output.value : JSON.stringify(p.output?.value ?? p.output ?? '');
        return { ...p, output: { type: 'text', value: `[earlier result trimmed] ${clip(raw.split('\n')[0], 120)}` } };
      }) };
    }
    if (x.role === 'assistant') {
      return { ...x, content: x.content.map((p: any) => {
        if (p.type !== 'tool-call' || !p.input || typeof p.input !== 'object') return p;
        return { ...p, input: Object.fromEntries(Object.entries(p.input).map(([k, v]) => [k, typeof v === 'string' ? clip(v, 200) : v])) };
      }) };
    }
    return x;
  });
}
