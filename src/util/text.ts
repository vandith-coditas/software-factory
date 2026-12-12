import { createHash } from 'node:crypto';

export function trimOutput(text: string, max = 4000): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.4);
  const tail = max - head;
  return `${text.slice(0, head)}\n...[trimmed ${text.length - max} chars]...\n${text.slice(text.length - tail)}`;
}
export const estimateTokens = (s: string): number => Math.ceil(s.length / 4);
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
export const sha = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 12);
export const stripAnsi = (s: string): string => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
