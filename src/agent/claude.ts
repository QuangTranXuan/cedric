import Anthropic from '@anthropic-ai/sdk';
import type { MessageParam, Tool } from '@anthropic-ai/sdk/resources/messages';
import type { ModelClient, TextPart, ToolUsePart } from './agentLoop.ts';

/** Spoken replies are short; this only bounds a runaway answer. */
const MAX_TOKENS = 1024;
const REQUEST_TIMEOUT_MS = 60_000;

/** ModelClient backed by the Anthropic Messages API (or a compatible proxy at baseUrl). */
export function createClaudeClient(opts: { apiKey: string; baseUrl: string; model: string }): ModelClient {
  const client = new Anthropic({ apiKey: opts.apiKey, baseURL: opts.baseUrl, maxRetries: 1, timeout: REQUEST_TIMEOUT_MS });
  return {
    async respond(req, onText, signal) {
      const stream = client.messages.stream(
        {
          model: opts.model,
          max_tokens: MAX_TOKENS,
          system: req.system,
          // Our Turn/Part shapes are a subset of the SDK's message params.
          messages: req.messages as unknown as MessageParam[],
          tools: req.tools as unknown as Tool[],
        },
        { signal },
      );
      stream.on('text', (delta) => onText(delta));
      const message = await stream.finalMessage();
      const content = message.content.flatMap((block): Array<TextPart | ToolUsePart> => {
        if (block.type === 'text') return [{ type: 'text', text: block.text }];
        if (block.type === 'tool_use') {
          return [{ type: 'tool_use', id: block.id, name: block.name, input: (block.input ?? {}) as Record<string, unknown> }];
        }
        return [];
      });
      return { content, stopReason: message.stop_reason };
    },
  };
}
