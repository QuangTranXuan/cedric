import Anthropic from '@anthropic-ai/sdk';
import type { ContentBlockParam, MessageCreateParamsBase, MessageParam, Tool } from '@anthropic-ai/sdk/resources/messages';
import type { ModelClient, ModelRequest, Part, TextPart, ToolSchema, ToolUsePart, Turn } from './agentLoop.ts';

/** Spoken replies are short; this only bounds a runaway answer. */
const MAX_TOKENS = 1024;
const REQUEST_TIMEOUT_MS = 60_000;

/** ModelClient backed by the Anthropic Messages API (or a compatible proxy at baseUrl). */
export function createClaudeClient(opts: { apiKey: string; baseUrl: string; model: string }): ModelClient {
  const client = new Anthropic({ apiKey: opts.apiKey, baseURL: opts.baseUrl, maxRetries: 1, timeout: REQUEST_TIMEOUT_MS });
  return {
    async respond(req, onText, signal) {
      const stream = client.messages.stream(buildRequest(req, opts.model), { signal });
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

const CACHE = { type: 'ephemeral' } as const;

/**
 * Request body with two prompt-cache breakpoints, so each turn only processes what is new:
 * the system prompt (which also covers the tools, sent before it) and the newest message block
 * (which covers the conversation so far). The caller's request is not changed.
 */
export function buildRequest(req: ModelRequest, model: string): MessageCreateParamsBase {
  const lastIndex = req.messages.length - 1;
  const messages = req.messages.map((turn, i) => toMessageParam(turn, i === lastIndex));
  return {
    model,
    max_tokens: MAX_TOKENS,
    system: [{ type: 'text', text: req.system, cache_control: CACHE }],
    messages,
    tools: req.tools.map(toTool),
  };
}

function toMessageParam(turn: Turn, cacheTail = false): MessageParam {
  const content = turn.content.map(toBlock);
  const tail = content.at(-1);
  if (cacheTail && tail) content[content.length - 1] = { ...tail, cache_control: CACHE } as ContentBlockParam;
  return { role: turn.role, content };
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
