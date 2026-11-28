/**
 * Server entry: serves the Cedric page and runs one headless CRM browser context per visitor.
 * Open http://localhost:7860 (or the Space URL), press Start and talk.
 */
import { chromium } from 'playwright';
import type { Browser } from 'playwright';
import { createClaudeClient } from './agent/claude.ts';
import { ConfigError, loadConfig } from './config.ts';
import { createApp } from './server/app.ts';

async function main(): Promise<void> {
  const config = loadConfig();
  const model = createClaudeClient({ apiKey: config.anthropicApiKey, baseUrl: config.anthropicBaseUrl, model: config.model });

  let browser: Promise<Browser> | null = null;
  const getBrowser = async (): Promise<Browser> => {
    if (!browser) {
      browser = chromium.launch({ headless: true });
      browser.then((b) => b.on('disconnected', () => (browser = null))).catch(() => (browser = null));
    }
    return browser;
  };

  const { server, closeAll } = createApp({ config, model, browser: getBrowser });
  server.listen(config.port, () => {
    console.log(`Cedric is listening on http://localhost:${config.port} (model ${config.model}, CRM ${config.crmUrl})`);
  });

  const shutdown = async () => {
    await closeAll();
    if (browser) await (await browser).close().catch(() => undefined);
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error(err instanceof ConfigError ? `Config: ${err.message}` : err);
  process.exit(1);
});
