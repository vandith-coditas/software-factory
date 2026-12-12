import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '../src/config/service';
import { forbiddenReason, assertAllowed, revealProblems, RevealModeError } from '../src/llm/guard';

const m = (o: any = {}) => ({ provider: 'shared-qwen', model: 'Qwen/Qwen3-Coder-480B', baseUrl: 'https://llm.example.org/v1', kind: 'openai' as const, ...o });

describe('forbiddenReason', () => {
  it('allows Qwen on an OpenAI-compatible endpoint', () => { expect(forbiddenReason(m())).toBeUndefined(); });
  it.each([
    ['claude-cli kind', m({ kind: 'claude-cli', baseUrl: 'claude-cli://local' })],
    ['claude-cli url', m({ baseUrl: 'claude-cli://local', kind: 'openai' })],
    ['provider claude', m({ provider: 'claude' })],
    ['provider anthropic', m({ provider: 'Anthropic' })],
    ['anthropic host', m({ baseUrl: 'https://api.anthropic.com/v1' })],
    ['model claude', m({ model: 'claude-sonnet-4' })],
    ['model opus', m({ model: 'OPUS-x' })],
    ['model via router', m({ model: 'anthropic/claude-3-haiku' })],
    ['model haiku', m({ model: 'haiku' })],
    ['model sonnet', m({ model: 'sonnet' })],
  ])('refuses %s', (_n, x) => { expect(forbiddenReason(x)).toBeTruthy(); });
  it('assertAllowed throws a RevealModeError that names the model and how to switch, never a key', () => {
    try { assertAllowed(m({ model: 'claude-x', apiKey: 'sk-secret-1' } as any)); throw new Error('no throw'); }
    catch (e) {
      expect(e).toBeInstanceOf(RevealModeError);
      expect((e as Error).message).toContain('shared-qwen:claude-x');
      expect((e as Error).message).toMatch(/Settings/);
      expect((e as Error).message).not.toContain('sk-secret-1');
    }
  });
});

describe('revealProblems', () => {
  it('lists every role and fallback entry that points at a forbidden model', () => {
    const c = new ConfigService({ dir: mkdtempSync(join(tmpdir(), 'g-')), env: {} });
    c.patch({
      providers: { cli: { baseUrl: 'claude-cli://local', kind: 'claude-cli' }, q: { baseUrl: 'https://q.example.org/v1' } },
      models: { default: { provider: 'q', model: 'qwen3-coder' }, tester: { provider: 'cli', model: 'sonnet' } },
      fallback: [{ provider: 'cli', model: 'opus' }],
    });
    const p = revealProblems(c);
    expect(p.map((x) => x.role).sort()).toEqual(['fallback', 'tester']);
  });
});
