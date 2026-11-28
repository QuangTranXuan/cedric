import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TraceFn } from './agent/toolRouter.ts';

/**
 * One JSONL file per run (traces/<timestamp>.jsonl) with every transcript line, tool call,
 * tool result and error, so a failed session can be replayed step by step.
 * Also prints a one-line summary to the terminal.
 */
export function createTrace(dir: string, now: () => Date = () => new Date()): { trace: TraceFn; file: string } {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${now().toISOString().replace(/[:.]/g, '-')}.jsonl`);
  const trace: TraceFn = (event, data) => {
    appendFileSync(file, `${JSON.stringify({ ts: now().toISOString(), event, ...data })}\n`);
    console.log(summarize(event, data));
  };
  return { trace, file };
}

function summarize(event: string, data: Record<string, unknown>): string {
  switch (event) {
    case 'user':
      return `  you    > ${String(data.text ?? '')}`;
    case 'agent':
      return `  cedric > ${String(data.text ?? '')}`;
    case 'tool': {
      const result = data.result as { ok?: boolean; code?: string } | undefined;
      const status = result?.ok ? 'ok' : `FAIL ${result?.code ?? ''}`;
      return `  tool   : ${String(data.name)} ${String(data.args ?? '')} -> ${status} (${String(data.ms)}ms)`;
    }
    default:
      return `  ${event.padEnd(6)} : ${JSON.stringify(data).slice(0, 160)}`;
  }
}
