import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TraceFn } from './agent/toolRouter.ts';

/**
 * One JSONL file per run (traces/<timestamp>.jsonl) with every transcript line, tool call,
 * tool result and error, so a failed session can be replayed step by step.
 * Also prints a one-line summary to the terminal. In production the terminal line omits what was
 * said (hosted logs are kept by the platform); the JSONL file keeps the full text.
 */
export function createTrace(
  dir: string,
  now: () => Date = () => new Date(),
  logText = process.env.NODE_ENV !== 'production',
): { trace: TraceFn; file: string } {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${now().toISOString().replace(/[:.]/g, '-')}.jsonl`);
  const trace: TraceFn = (event, data) => {
    appendFileSync(file, `${JSON.stringify({ ts: now().toISOString(), event, ...data })}\n`);
    console.log(summarize(event, data, logText));
  };
  return { trace, file };
}

export function summarize(event: string, data: Record<string, unknown>, logText: boolean): string {
  const said = () => {
    const text = String(data.text ?? '');
    return logText ? text : `(${text.length} chars)`;
  };
  switch (event) {
    case 'user':
      return `  you    > ${said()}`;
    case 'agent':
      return `  cedric > ${said()}`;
    case 'tool': {
      const result = data.result as { ok?: boolean; code?: string } | undefined;
      const status = result?.ok ? 'ok' : `FAIL ${result?.code ?? ''}`;
      return `  tool   : ${String(data.name)} ${String(data.args ?? '')} -> ${status} (${String(data.ms)}ms)`;
    }
    default:
      return `  ${event.padEnd(6)} : ${JSON.stringify(data).slice(0, 160)}`;
  }
}
