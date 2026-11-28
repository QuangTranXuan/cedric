import type { Browser, BrowserContext } from 'playwright';
import { Agent } from '../agent/agentLoop.ts';
import type { ModelClient } from '../agent/agentLoop.ts';
import { GREETING, SYSTEM_PROMPT } from '../agent/instructions.ts';
import { ToolRouter } from '../agent/toolRouter.ts';
import type { TraceFn } from '../agent/toolRouter.ts';
import { TOOL_SCHEMAS } from '../agent/toolSchemas.ts';
import { createCrmContext } from '../browser/context.ts';
import { EspoDriver } from '../crm/espoDriver.ts';
import type { ClientMessage, ServerMessage } from './protocol.ts';
import { startScreencast } from './screencast.ts';

/** How the session talks back to its page. */
export interface SessionOutput {
  send(msg: ServerMessage): void;
  frame(jpeg: Buffer): void;
  /** The browser context closed on its own (crash or browser disconnect). */
  lost(): void;
}

/**
 * One visitor: a private browser context logged in to the CRM, streamed to the page, and an
 * agent that acts in it. Created by open(), ended by close().
 */
export class Session {
  private closed = false;

  private constructor(
    private readonly context: BrowserContext,
    private readonly stopScreencast: () => Promise<void>,
    private readonly agent: Agent,
    private readonly trace: TraceFn,
  ) {}

  static async open(
    browser: Browser,
    deps: { crmUrl: string; model: ModelClient; trace: TraceFn },
    out: SessionOutput,
  ): Promise<Session> {
    const context = await createCrmContext(browser);
    try {
      const page = await context.newPage();
      const stopScreencast = await startScreencast(page, out.frame);
      const crm = new EspoDriver(page, deps.crmUrl);
      await crm.login();
      await crm.goToHash('#Opportunity');

      const router = new ToolRouter(crm, deps.trace);
      const agent = new Agent(
        deps.model,
        router,
        {
          say: (text) => out.send({ type: 'say', text }),
          action: (ev) => out.send({ type: 'action', ...ev }),
          status: (status) => out.send({ type: 'state', status }),
          error: (message) => out.send({ type: 'error', message }),
        },
        { system: SYSTEM_PROMPT, toolSchemas: TOOL_SCHEMAS, trace: deps.trace },
      );
      const session = new Session(context, stopScreencast, agent, deps.trace);
      context.on('close', () => {
        if (session.closed) return;
        deps.trace('error', { where: 'browser', message: 'browser context closed unexpectedly' });
        out.lost();
      });
      out.send({ type: 'ready' });
      out.send({ type: 'say', text: GREETING });
      deps.trace('agent', { text: GREETING });
      return session;
    } catch (err) {
      await context.close().catch(() => undefined);
      throw err;
    }
  }

  handle(msg: Exclude<ClientMessage, { type: 'start' | 'stop' }>): void {
    if (this.closed) return;
    if (msg.type === 'user') void this.agent.handleUser(msg.text);
    else void this.agent.interrupt();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.trace('stop', {});
    await this.agent.interrupt();
    await this.stopScreencast();
    await this.context.close().catch(() => undefined);
  }
}
