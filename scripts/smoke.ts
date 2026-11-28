/**
 * Live check of the browser half without voice: log in, find a deal, pick a
 * stage, save, verify through the API, then restore the original stage.
 * Usage: npm run smoke [-- --headed]
 */
import { chromium } from 'playwright';
import { createCrmContext } from '../src/browser/context.ts';
import { EspoDriver } from '../src/crm/espoDriver.ts';
import { STAGES, type Stage } from '../src/crm/stages.ts';

const CRM_URL = process.env.CRM_URL ?? 'https://demo.us.espocrm.com/';
const headed = process.argv.includes('--headed');

async function main(): Promise<void> {
  const browser = await chromium.launch({ headless: !headed });
  const context = await createCrmContext(browser);
  const page = await context.newPage();
  const crm = new EspoDriver(page, CRM_URL);
  const step = (msg: string) => console.log(`- ${msg}`);
  try {
    await crm.login();
    step('logged in');
    const ring = await page.evaluate(() => typeof (window as unknown as { __cedricUI?: unknown }).__cedricUI === 'object');
    if (!ring) throw new Error('highlight ring script not injected');
    step('highlight ring ready');

    const matches = await crm.searchOpportunities('bulk order');
    step(`search "bulk order": ${matches.map((m) => `${m.name} [${m.stage}]`).join(', ')}`);
    const byAccount = await crm.searchOpportunities('stop & shop');
    step(`search "stop & shop": ${byAccount.map((m) => m.name).join(', ')}`);

    const deal = matches.find((m) => !m.stage.startsWith('Closed')) ?? matches[0];
    if (!deal) throw new Error('No deal found to test with');
    const view = await crm.openOpportunity(deal.id);
    step(`opened ${view.name}: stage=${view.stage} account=${view.accountName}`);

    const original = view.stage as Stage;
    const target = STAGES.find((s) => s !== original && !s.startsWith('Closed')) as Stage;
    const picked = await crm.selectStage(target);
    step(`picked ${picked.selectedStage} (editing=${picked.editing})`);
    await page.screenshot({ path: 'traces/smoke-picked.png' });

    const correction = STAGES.find((s) => s !== original && s !== target && !s.startsWith('Closed')) as Stage;
    await crm.selectStage(correction);
    step(`corrected pick to ${correction}`);

    const saved = await crm.saveStage(correction);
    step(`saved: ${JSON.stringify(saved)}`);
    if (!saved.verified) throw new Error('save not verified');

    const board = await crm.showOnBoard(deal.id);
    step(`board column: ${board.column}`);
    step(`screen: ${JSON.stringify(await crm.describeScreen()).slice(0, 200)}`);

    await crm.openOpportunity(deal.id);
    await crm.selectStage(original);
    const restored = await crm.saveStage(original);
    step(`restored to ${restored.stored} (verified=${restored.verified})`);
    console.log('SMOKE OK');
  } finally {
    await page.screenshot({ path: 'traces/smoke-last.png' }).catch(() => undefined);
    await browser.close();
  }
}

main().catch((err) => {
  console.error('SMOKE FAILED:', err);
  process.exitCode = 1;
});
