import { describeCall, summarizeResult } from './describe.ts';
import { SentenceSplitter } from './sentences.ts';
import type { ToolResult, TraceFn } from './toolRouter.ts';

export type TextPart = { type: 'text'; text: string };
export type ToolUsePart = { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };
export type ToolResultPart = { type: 'tool_result'; tool_use_id: string; content: string };
export type Part = TextPart | ToolUsePart | ToolResultPart;
export interface Turn {
  role: 'user' | 'assistant';
  content: Part[];
}

/** A tool definition in Messages API format. */
export interface ToolSchema {
  name: string;
  description: string;
  input_schema: { type: 'object'; properties?: Record<string, unknown>; required?: readonly string[] };
}

export interface ModelRequest {
  system: string;
  messages: readonly Turn[];
  tools: readonly ToolSchema[];
}

export interface ModelReply {
  content: Array<TextPart | ToolUsePart>;
  stopReason: string | null;
}

/** The LLM. Streams text through onText; must reject promptly when the signal aborts. */
export interface ModelClient {
  respond(req: ModelRequest, onText: (delta: string) => void, signal: AbortSignal): Promise<ModelReply>;
}

/** What the agent needs from the CRM side. ToolRouter implements it. */
export interface ToolRunner {
  run(name: string, rawArgs: string): Promise<ToolResult>;
  noteUserTurn(): void;
}

export type AgentStatus = 'thinking' | 'acting' | 'idle';
export type ActionStatus = 'running' | 'ok' | 'fail' | 'skipped';

export interface AgentEvents {
  /** One sentence to speak and caption. */
  say(text: string): void;
  action(ev: { id: string; label: string; status: ActionStatus; detail: string }): void;
  status(status: AgentStatus): void;
  error(message: string): void;
}

/** Safety net against a model that keeps calling tools without ever answering. */
const MAX_STEPS_PER_TURN = 12;
/** Shown to the visitor; the real cause goes to the trace only (it may contain proxy internals). */
export const MODEL_ERROR_MESSAGE = 'Sorry, I could not answer just now. Please say that again.';
export const STEP_LIMIT_MESSAGE = 'Sorry, that took too many steps and I stopped. Please tell me again what you want to do.';
export const INTERRUPTED_MARK = '[interrupted]';
const INTERRUPTED_RESULT = JSON.stringify({
  ok: false,
  code: 'INTERRUPTED',
  error: 'Not run: the user started speaking before this action began.',
});

/**
 * Conversation loop for one visitor: user text in, spoken sentences and CRM actions out.
 *
 * Interruption: a new user turn (or interrupt()) aborts the model stream. A tool that is already
 * running finishes; tools not yet started are answered with INTERRUPTED and not run. The history
 * keeps only what was actually produced, so it is always a valid conversation.
 */
export class Agent {
  private readonly history: Turn[] = [];
  private current: { controller: AbortController; done: Promise<void> } | null = null;

  constructor(
    private readonly model: ModelClient,
    private readonly tools: ToolRunner,
    private readonly events: AgentEvents,
    private readonly options: { system: string; toolSchemas: readonly ToolSchema[]; trace?: TraceFn },
  ) {}

  /** Read-only view for tests and tracing. */
  get transcript(): readonly Turn[] {
    return this.history;
  }

  get busy(): boolean {
    return this.current !== null;
  }

  /** A final user utterance. Cuts off whatever the agent was doing, then answers it. */
  async handleUser(text: string): Promise<void> {
    const clean = text.trim();
    if (!clean) return;
    await this.interrupt();
    this.tools.noteUserTurn();
    this.appendUser([{ type: 'text', text: clean }]);
    this.trace('user', { text: clean });

    const controller = new AbortController();
    const done = this.runTurn(controller.signal)
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.trace('error', { where: 'agent', message });
        this.events.error(MODEL_ERROR_MESSAGE);
      })
      .finally(() => {
        if (this.current?.controller === controller) this.current = null;
        this.events.status('idle');
      });
    this.current = { controller, done };
    return done;
  }

  /** Stop talking and stop starting new actions. Resolves once the turn has wound down. */
  async interrupt(): Promise<void> {
    const running = this.current;
    if (!running) return;
    if (!running.controller.signal.aborted) {
      running.controller.abort();
      this.trace('interrupted', {});
    }
    await running.done;
  }

  private async runTurn(signal: AbortSignal): Promise<void> {
    for (let step = 0; step < MAX_STEPS_PER_TURN; step++) {
      if (signal.aborted) return;
      this.events.status('thinking');

      const splitter = new SentenceSplitter();
      const spoken: string[] = [];
      const speak = (sentence: string) => {
        spoken.push(sentence);
        this.events.say(sentence);
      };

      let reply: ModelReply;
      try {
        reply = await this.model.respond(
          { system: this.options.system, messages: this.history, tools: this.options.toolSchemas },
          (delta) => {
            if (!signal.aborted) splitter.push(delta).forEach(speak);
          },
          signal,
        );
      } catch (err) {
        if (signal.aborted) return this.recordCut(spoken);
        throw err;
      }
      if (signal.aborted) return this.recordCut(spoken);
      const rest = splitter.flush();
      if (rest) speak(rest);

      const content = reply.content.filter((p) => p.type === 'tool_use' || p.text.trim() !== '');
      if (content.length > 0) this.history.push({ role: 'assistant', content });
      if (spoken.length) this.trace('agent', { text: spoken.join(' ') });

      const calls = content.filter((p): p is ToolUsePart => p.type === 'tool_use');
      if (calls.length === 0) return;
      this.appendUser(await this.runTools(calls, signal));
      if (signal.aborted) return;
    }
    this.trace('error', { where: 'agent', message: 'step limit reached' });
    this.events.error(STEP_LIMIT_MESSAGE);
  }

  private async runTools(calls: ToolUsePart[], signal: AbortSignal): Promise<ToolResultPart[]> {
    const results: ToolResultPart[] = [];
    for (const call of calls) {
      const label = describeCall(call.name, call.input);
      if (signal.aborted) {
        this.events.action({ id: call.id, label, status: 'skipped', detail: 'you interrupted' });
        results.push({ type: 'tool_result', tool_use_id: call.id, content: INTERRUPTED_RESULT });
        continue;
      }
      this.events.status('acting');
      this.events.action({ id: call.id, label, status: 'running', detail: '' });
      const result = await this.tools.run(call.name, JSON.stringify(call.input ?? {}));
      const { ok, summary } = summarizeResult(result);
      this.events.action({ id: call.id, label, status: ok ? 'ok' : 'fail', detail: summary });
      results.push({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(result) });
    }
    return results;
  }

  /** Keep what was said before the cut, marked, so the model knows the user did not hear the rest. */
  private recordCut(spoken: string[]): void {
    if (spoken.length === 0) return;
    const text = `${spoken.join(' ')} ${INTERRUPTED_MARK}`;
    this.history.push({ role: 'assistant', content: [{ type: 'text', text }] });
    this.trace('agent', { text });
  }

  /** User content goes into the last message if it is already a user turn (keeps roles alternating). */
  private appendUser(parts: Part[]): void {
    const last = this.history.at(-1);
    if (last?.role === 'user') last.content.push(...parts);
    else this.history.push({ role: 'user', content: parts });
  }

  private trace(event: string, data: Record<string, unknown>): void {
    this.options.trace?.(event, data);
  }
}
