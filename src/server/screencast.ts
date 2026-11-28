import type { Page } from 'playwright';
import { VIEWPORT } from '../browser/context.ts';

const JPEG_QUALITY = 60;

/**
 * Streams the page as JPEG frames over CDP. Chromium only sends a new frame after the previous
 * one is acknowledged, so a slow consumer slows the stream instead of piling up memory.
 * Returns a stop function.
 */
export async function startScreencast(page: Page, onFrame: (jpeg: Buffer) => void): Promise<() => Promise<void>> {
  const cdp = await page.context().newCDPSession(page);
  cdp.on('Page.screencastFrame', (ev) => {
    onFrame(Buffer.from(ev.data, 'base64'));
    // Ack failure only means the page is closing; nothing to recover.
    cdp.send('Page.screencastFrameAck', { sessionId: ev.sessionId }).catch(() => undefined);
  });
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: JPEG_QUALITY,
    maxWidth: VIEWPORT.width,
    maxHeight: VIEWPORT.height,
  });
  return async () => {
    await cdp.send('Page.stopScreencast').catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  };
}
