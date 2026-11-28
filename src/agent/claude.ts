import Anthropic from '@anthropic-ai/sdk';
import type { ContentBlockParam, MessageParam, Tool } from '@anthropic-ai/sdk/resources/messages';
import type { ModelClient, Part, TextPart, ToolSchema, ToolUsePart, Turn } from './agentLoop.ts';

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
          messages: req.messages.map(toMessageParam),
          tools: req.tools.map(toTool),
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

function toMessageParam(turn: Turn): MessageParam {
  return { role: turn.role, content: turn.content.map(toBlock) };
}

function toBlock(part: Part): ContentBlockParam {
  switch (part.type) {
    case 'text':
      return { type: 'text', text: part.text };
    case 'tool_use':
      return { type: 'tool_use', id: part.id, name: part.name, input: part.input };
    case 'tool_result':
      return { type: 'tool_result', tool_use_id: part.tool_use_id, content: part.content };
  }
}

function toTool(schema: ToolSchema): Tool {
  const { required, ...rest } = schema.input_schema;
  return { name: schema.name, description: schema.description, input_schema: required ? { ...rest, required: [...required] } : rest };
}
