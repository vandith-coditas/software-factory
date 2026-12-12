import { describe, it, expect } from 'vitest';
import { schemaInstruction } from '../src/llm/aiBackend';
import { SpecSchema } from '../src/schemas';

describe('schemaInstruction', () => {
  it('names JSON and spells out the schema so the model cannot invent shapes', () => {
    const s = schemaInstruction('Base system prompt.', SpecSchema);
    expect(s).toContain('Base system prompt.');
    expect(s).toMatch(/JSON/);
    expect(s).toContain('acceptanceCriteria');
    expect(s).toMatch(/"type":\s*"string"/); // criteria are strings, not objects
  });
});
