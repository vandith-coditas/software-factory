import { trimOutput } from '../util/text';
import type { ChatMessage, ToolDef, Usage } from './types';

export function extractJson(text: string): any | undefined {
  const start = text.indexOf('{');
  if (start < 0) return undefined;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) { try { return JSON.parse(text.slice(start, i + 1)); } catch { return undefined; } }
  }
  return undefined;
}

function protocol(tools: ToolDef[]): string {
  const list = tools.map((t) => `- ${t.name}: ${t.description}`).join('\n');
  return `\n\nYou can use tools. Reply with EXACTLY ONE JSON object and nothing else:\n` +
    `{"action":"tool","name":"<tool name>","args":{...}}   to call a tool, or\n` +
    `{"action":"final","text":"<short summary>"}   when the task is finished.\nTools:\n${list}`;
}

export async function runTextAgent(
  complete: (system: string, messages: ChatMessage[]) => Promise<{ text: string; usage: Usage }>,
  req: { system: string; prompt: string; tools: ToolDef[]; maxSteps: number },
): Promise<{ text: string; usage: Usage; steps: number }> {
  const system = req.system + protocol(req.tools);
  const messages: ChatMessage[] = [{ role: 'user', content: req.prompt }];
  const usage: Usage = { inputTokens: 0, outputTokens: 0 };
  let last = '';
  for (let step = 1; step <= req.maxSteps; step++) {
    const r = await complete(system, messages);
    usage.inputTokens += r.usage.inputTokens; usage.outputTokens += r.usage.outputTokens;
    last = r.text;
    messages.push({ role: 'assistant', content: r.text });
    const j = extractJson(r.text);
    if (!j || typeof j !== 'object') { messages.push({ role: 'user', content: 'Reply with a single JSON object as specified.' }); continue; }
    if (j.action === 'final') return { text: String(j.text ?? ''), usage, steps: step };
    if (j.action === 'tool') {
      const tool = req.tools.find((t) => t.name === j.name);
      if (!tool) { messages.push({ role: 'user', content: `Unknown tool "${j.name}". Available: ${req.tools.map((t) => t.name).join(', ')}` }); continue; }
      const parsed = tool.schema.safeParse(j.args ?? {});
      if (!parsed.success) { messages.push({ role: 'user', content: `TOOL_RESULT ${tool.name}: invalid arguments: ${parsed.error.message}` }); continue; }
      let out: string;
      try { out = await tool.execute(parsed.data); } catch (e) { out = `error: ${(e as Error).message}`; }
      messages.push({ role: 'user', content: `TOOL_RESULT ${tool.name}:\n${trimOutput(out, 4000)}` });
      continue;
    }
    messages.push({ role: 'user', content: 'Unknown action. Use "tool" or "final".' });
  }
  return { text: last, usage, steps: req.maxSteps };
}
