import { describe, expect, it } from 'vitest';
import { Agent, INTERRUPTED_MARK, MODEL_ERROR_MESSAGE, STEP_LIMIT_MESSAGE } from '../src/agent/agentLoop.ts';
import type { AgentEvents, ModelClient, ModelReply, ModelRequest, ToolRunner } from '../src/agent/agentLoop.ts';
import { SentenceSplitter } from '../src/agent/sentences.ts';
import type { ToolResult } from '../src/agent/toolRouter.ts';

type Step = (req: ModelRequest, onText: (d: string) => void, signal: AbortSignal) => Promise<ModelReply>;

/** Model that plays scripted steps in order and records each request it saw. */
class ScriptedModel implements ModelClient {
  seen: ModelRequest[] = [];
  constructor(private readonly steps: Step[]) {}
  respond(req: ModelRequest, onText: (d: string) => void, signal: AbortSignal): Promise<ModelReply> {
    this.seen.push(structuredClone({ ...req, messages: [...req.messages] }));
    const step = this.steps.shift();
    if (!step) throw new Error('no more scripted steps');
    return step(req, onText, signal);
  }
}

const say = (text: string): Step => async (_r, onText) => {
  onText(text);
  return { content: [{ type: 'text', text }], stopReason: 'end_turn' };
};

const callTools = (...calls: Array<[string, Record<string, unknown>]>): Step => async () => ({
  content: calls.map(([name, input], i) => ({ type: 'tool_use' as const, id: `t${i}`, name, input })),
  stopReason: 'tool_use',
});

/** Streams the first part, then waits until aborted (like a slow model the user talks over). */
const speakThenHang = (first: string): Step => (_r, onText, signal) => {
  onText(first);
  return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
};

class FakeTools implements ToolRunner {
  ran: string[] = [];
  userTurns = 0;
  gate: Promise<void> | null = null;
  async run(name: string, rawArgs: string): Promise<ToolResult> {
    this.ran.push(`${name} ${rawArgs}`);
    if (this.gate) await this.gate;
    return { ok: true, deal: 'Bulk Order #56' };
  }
  noteUserTurn() {
    this.userTurns++;
  }
}

function recorder() {
  const log = { said: [] as string[], actions: [] as string[], errors: [] as string[] };
  const events: AgentEvents = {
    say: (t) => log.said.push(t),
    action: (a) => log.actions.push(`${a.status}:${a.label}`),
    status: () => {},
    error: (m) => log.errors.push(m),
  };
  return { log, events };
}

function makeAgent(steps: Step[], tools = new FakeTools()) {
  const model = new ScriptedModel(steps);
  const { log, events } = recorder();
  const agent = new Agent(model, tools, events, { system: 'sys', toolSchemas: [] });
  return { agent, model, tools, log };
}

describe('SentenceSplitter', () => {
  it('emits sentences as soon as they end and keeps the rest', () => {
    const s = new SentenceSplitter();
    expect(s.push('Found Bulk Order #56. It is in Prop')).toEqual(['Found Bulk Order #56.']);
    expect(s.push('osal! Move it? ')).toEqual(['It is in Proposal!', 'Move it?']);
    expect(s.flush()).toBeNull();
  });

  it('does not split decimals and flushes the tail', () => {
    const s = new SentenceSplitter();
    expect(s.push('Amount is 12.5 thousand')).toEqual([]);
    expect(s.flush()).toBe('Amount is 12.5 thousand');
  });
});

describe('Agent', () => {
  it('answers plain text and records both turns', async () => {
    const { agent, log } = makeAgent([say('Hello. Which deal?')]);
    await agent.handleUser('hi');
    expect(log.said).toEqual(['Hello.', 'Which deal?']);
    expect(agent.transcript.map((t) => t.role)).toEqual(['user', 'assistant']);
  });

  it('runs tool calls, feeds results back, then speaks', async () => {
    const { agent, model, tools, log } = makeAgent([
      callTools(['find_opportunity', { query: 'bulk order 56' }]),
      say('I found Bulk Order #56.'),
    ]);
    await agent.handleUser('find bulk order fifty six');
    expect(tools.ran).toEqual(['find_opportunity {"query":"bulk order 56"}']);
    expect(log.actions).toEqual(['running:Search “bulk order 56”', 'ok:Search “bulk order 56”']);
    const second = model.seen[1]!.messages;
    expect(second.at(-1)?.role).toBe('user');
    expect(second.at(-1)?.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 't0' });
    expect(log.said).toEqual(['I found Bulk Order #56.']);
  });

  it('notes every user turn so save confirmation is tied to the latest utterance', async () => {
    const { agent, tools } = makeAgent([say('Ok.'), say('Ok.')]);
    await agent.handleUser('one');
    await agent.handleUser('two');
    expect(tools.userTurns).toBe(2);
  });

  it('interrupt during the stream keeps only what was spoken, marked', async () => {
    const { agent, model, log } = makeAgent([speakThenHang('Moving it to Negotiation. Then I '), say('Sure, Closed Won.')]);
    const first = agent.handleUser('move bulk order 56');
    await Promise.resolve();
    await agent.handleUser('no wait, closed won');
    await first;
    expect(log.said).toEqual(['Moving it to Negotiation.', 'Sure, Closed Won.']);
    const msgs = model.seen[1]!.messages;
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(msgs[1]!.content[0]).toEqual({ type: 'text', text: `Moving it to Negotiation. ${INTERRUPTED_MARK}` });
  });

  it('interrupt during tools lets the running tool finish and skips the rest', async () => {
    const tools = new FakeTools();
    let release!: () => void;
    tools.gate = new Promise((r) => (release = r));
    const { agent, model, log } = makeAgent(
      [callTools(['select_stage', { stage: 'Negotiation' }], ['save_stage', {}]), say('Stopped. Nothing saved.')],
      tools,
    );
    const first = agent.handleUser('move it to negotiation and save');
    await new Promise((r) => setTimeout(r, 0));
    const second = agent.handleUser('stop');
    release();
    await Promise.all([first, second]);

    expect(tools.ran).toEqual(['select_stage {"stage":"Negotiation"}']);
    expect(log.actions).toContain('skipped:Save stage');
    const msgs = model.seen[1]!.messages;
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    const results = msgs[2]!.content;
    expect(results).toHaveLength(3);
    expect(results[1]).toMatchObject({ type: 'tool_result', tool_use_id: 't1' });
    expect(JSON.stringify(results[1])).toContain('INTERRUPTED');
    expect(results[2]).toEqual({ type: 'text', text: 'stop' });
  });

  it('reports model failures without crashing', async () => {
    const { agent, log } = makeAgent([async () => Promise.reject(new Error('proxy down'))]);
    await agent.handleUser('hi');
    expect(log.errors).toEqual([MODEL_ERROR_MESSAGE]);
    expect(log.errors[0]).not.toContain('proxy down'); // internals stay in the trace
    expect(agent.busy).toBe(false);
  });

  it('tells the visitor when a turn hits the step limit instead of going quiet', async () => {
    const steps = Array.from({ length: 12 }, () => callTools(['get_screen_state', {}]));
    const { agent, model, log } = makeAgent(steps);
    await agent.handleUser('show me the deal');
    expect(model.seen).toHaveLength(12);
    expect(log.errors).toEqual([STEP_LIMIT_MESSAGE]);
    expect(agent.busy).toBe(false);
  });

  it('ignores empty utterances', async () => {
    const { agent, model } = makeAgent([]);
    await agent.handleUser('   ');
    expect(model.seen).toHaveLength(0);
  });
});
