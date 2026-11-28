import type { Browser, BrowserContext } from 'playwright';
import { RING_SCRIPT } from './ring.ts';

/** Size of the CRM view streamed to the visitor. */
export const VIEWPORT = { width: 1280, height: 800 } as const;

/**
 * Browser context for driving EspoCRM in one visitor session:
 * - bypassCSP: the demo's CSP would block the injected highlight ring.
 * - __name shim: tsx/esbuild wraps named functions with __name(); functions we
 *   send to page.evaluate need it to exist in the page too.
 */
export async function createCrmContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext({
    bypassCSP: true,
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
  });
  await context.addInitScript({
    content: 'globalThis.__name = globalThis.__name || ((fn) => fn);',
  });
  await context.addInitScript({ content: RING_SCRIPT });
  return context;
}
