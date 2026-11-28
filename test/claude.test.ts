import { describe, expect, it } from 'vitest';
import { buildRequest } from '../src/agent/claude.ts';
import type { ModelRequest } from '../src/agent/agentLoop.ts';

const req: ModelRequest = {
  system: 'You are Cedric.',
  tools: [{ name: 'scroll', description: 'Scroll.', input_schema: { type: 'object', properties: {} } }],
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'scroll', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{"ok":true}' }] },
  ],
};

describe('buildRequest', () => {
  it('caches the system prompt (and the tools before it)', () => {
    const body = buildRequest(req, 'claude-haiku-5-5');
    expect(body.system).toEqual([{ type: 'text', text: 'You are Cedric.', cache_control: { type: 'ephemeral' } }]);
  });

  it('caches the conversation up to the newest block', () => {
    const body = buildRequest(req, 'claude-haiku-5-5');
    expect(body.messages.at(-1)?.content).toEqual([
      { type: 'tool_result', tool_use_id: 't1', content: '{"ok":true}', cache_control: { type: 'ephemeral' } },
    ]);
    expect(body.messages[0]?.content).toEqual([{ type: 'text', text: 'hi' }]);
  });

  it('does not change the caller request', () => {
    buildRequest(req, 'claude-haiku-5-5');
    expect(req.messages.at(-1)?.content[0]).not.toHaveProperty('cache_control');
  });
});
