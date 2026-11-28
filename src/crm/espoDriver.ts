import type { Page } from 'playwright';
import type { Stage } from './stages.ts';

/** Summary of an opportunity as returned by the EspoCRM REST API. */
export interface OpportunitySummary {
  id: string;
  name: string;
  stage: string;
  accountName: string | null;
  amount: number | null;
}

/** What is visible on an opportunity's detail view. */
export interface RecordView {
  id: string;
  name: string;
  stage: string;
  amount: string;
  accountName: string;
  probability: string;
  editing: boolean;
  selectedStage: string | null;
}

/** Named UI regions the agent can point at while explaining. */
export const POINT_TARGETS = {
  stage_field: '.cell[data-name="stage"]',
  stage_edit_pencil: '.cell[data-name="stage"] .inline-edit-link',
  stage_dropdown: '.cell[data-name="stage"] .selectize-control',
  save_check: '.cell[data-name="stage"] .inline-save-link',
  cancel_edit: '.cell[data-name="stage"] .inline-cancel-link',
  record_header: '.page-header',
  edit_button: '.detail-button-container button[data-action="edit"]',
  search_bar: '.search-container input[data-name="textFilter"]',
  opportunities_tab: '#navbar a.nav-link[href="#Opportunity"]',
  kanban_board: '.list-kanban, .kanban-head',
  global_search: '#global-search-input, .global-search-input',
} as const;

export type PointTarget = keyof typeof POINT_TARGETS;

const STAGE_CELL = POINT_TARGETS.stage_field;
const VIEW_TIMEOUT_MS = 15_000;
/** The public demo sometimes serves its ~1 MB of scripts very slowly; give the first load room. */
const LOGIN_TIMEOUT_MS = 90_000;
/** Pause after a highlight so the viewer sees where the agent is about to act. */
const SHOW_BEFORE_ACT_MS = 700;
const SAVE_VERIFY_TIMEOUT_MS = 8_000;
const SAVE_VERIFY_POLL_MS = 400;

export class CrmError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'CrmError';
  }
}

/**
 * Drives EspoCRM in a real page. Reads go through the in-page REST API
 * (same session cookie as the UI), actions go through the visible UI so the
 * user can watch them, and every write is verified against the API afterwards.
 *
 * Navigation uses hash changes only: EspoCRM is a single-page app, and a full
 * reload would drop the injected highlight ring and cost a slow asset reload.
 */
export class EspoDriver {
  constructor(
    private readonly page: Page,
    private readonly baseUrl: string,
  ) {}

  /** Log in to the public demo (passwordless "Login" button). Call once per browser context. */
  async login(): Promise<void> {
    await this.page.goto(this.baseUrl, { waitUntil: 'domcontentloaded', timeout: LOGIN_TIMEOUT_MS });
    const loginButton = this.page.getByRole('button', { name: 'Login' });
    const navbar = this.page.locator('#navbar .navbar');
    await Promise.race([
      loginButton.waitFor({ timeout: LOGIN_TIMEOUT_MS }),
      navbar.waitFor({ timeout: LOGIN_TIMEOUT_MS }),
    ]);
    if (await loginButton.isVisible()) {
      await loginButton.click();
    }
    await navbar.waitFor({ timeout: LOGIN_TIMEOUT_MS });
  }

  async goToHash(hash: string): Promise<void> {
    await this.page.evaluate((h) => {
      window.location.hash = h;
    }, hash);
  }

  /** Search opportunities by deal name or account name (substring, case-insensitive). */
  async searchOpportunities(query: string, limit = 6): Promise<OpportunitySummary[]> {
    const q = query.trim();
    if (!q) return [];
    return this.page.evaluate(
      async ({ q, limit }) => {
        const select = 'name,stage,accountName,amount';
        const get = async (url: string) => {
          const res = await fetch(url, { headers: { Accept: 'application/json' } });
          if (!res.ok) throw new Error(`EspoCRM API ${res.status} for ${url}`);
          return (await res.json()) as { list: Array<Record<string, unknown>> };
        };
        const enc = encodeURIComponent;
        const byName = await get(
          `api/v1/Opportunity?maxSize=${limit}&select=${select}&orderBy=modifiedAt&order=desc` +
            `&where[0][type]=contains&where[0][attribute]=name&where[0][value]=${enc(q)}`,
        );
        const accounts = await get(
          `api/v1/Account?maxSize=5&select=name&where[0][type]=contains&where[0][attribute]=name&where[0][value]=${enc(q)}`,
        );
        let byAccount: Array<Record<string, unknown>> = [];
        if (accounts.list.length > 0) {
          const ids = accounts.list.map((a, i) => `&where[0][value][${i}]=${enc(String(a.id))}`).join('');
          byAccount = (
            await get(
              `api/v1/Opportunity?maxSize=${limit}&select=${select}&orderBy=modifiedAt&order=desc` +
                `&where[0][type]=in&where[0][attribute]=accountId${ids}`,
            )
          ).list;
        }
        const seen = new Set<string>();
        return [...byName.list, ...byAccount]
          .filter((o) => !seen.has(String(o.id)) && seen.add(String(o.id)))
          .slice(0, limit)
          .map((o) => ({
            id: String(o.id),
            name: String(o.name ?? ''),
            stage: String(o.stage ?? ''),
            accountName: (o.accountName as string | null) ?? null,
            amount: (o.amount as number | null) ?? null,
          }));
      },
      { q, limit },
    );
  }

  /** Fetch the stored record straight from the API (source of truth for verification). */
  async fetchOpportunity(id: string): Promise<OpportunitySummary & { probability: number | null }> {
    return this.page.evaluate(async (id) => {
      const res = await fetch(`api/v1/Opportunity/${encodeURIComponent(id)}`, {
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`EspoCRM API ${res.status} reading opportunity`);
      const o = (await res.json()) as Record<string, unknown>;
      return {
        id: String(o.id),
        name: String(o.name ?? ''),
        stage: String(o.stage ?? ''),
        accountName: (o.accountName as string | null) ?? null,
        amount: (o.amount as number | null) ?? null,
        probability: (o.probability as number | null) ?? null,
      };
    }, id);
  }

  async openOpportunity(id: string): Promise<RecordView> {
    await this.goToHash(`#Opportunity/view/${id}`);
    await this.page.waitForFunction(
      ({ id, cell }) =>
        window.location.hash === `#Opportunity/view/${id}` &&
        !!document.querySelector(`${cell} .field`) &&
        !!document.querySelector('.page-header'),
      { id, cell: STAGE_CELL },
      { timeout: VIEW_TIMEOUT_MS },
    );
    // Let Espo finish rendering the record before reading it.
    await this.page.waitForTimeout(300);
    await this.highlight(STAGE_CELL, 'Stage');
    return this.readRecordView();
  }

  /** Read the opportunity currently on screen. Throws if no opportunity detail view is open. */
  async readRecordView(): Promise<RecordView> {
    const view = await this.page.evaluate((cell) => {
      const m = window.location.hash.match(/^#Opportunity\/view\/([^/?]+)/);
      if (!m) return null;
      const text = (sel: string) =>
        (document.querySelector(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim();
      const selectize = document.querySelector(`${cell} .selectize-input .item`);
      return {
        id: m[1] as string,
        name: text('.page-header .breadcrumb-item:last-child') || document.title,
        stage: text(`${cell} .field .label`) || text(`${cell} .field`),
        amount: text('.cell[data-name="amount"] .field'),
        accountName: text('.cell[data-name="account"] .field'),
        probability: text('.cell[data-name="probability"] .field'),
        editing: !!document.querySelector(`${cell} .inline-save-link`),
        selectedStage: selectize ? selectize.getAttribute('data-value') : null,
      };
    }, STAGE_CELL);
    if (!view) throw new CrmError('No opportunity is open on screen.', 'NO_RECORD_OPEN');
    return view;
  }

  /** Open the inline stage editor and pick a stage. Does NOT save. */
  async selectStage(stage: Stage): Promise<RecordView> {
    await this.readRecordView();
    const cell = this.page.locator(STAGE_CELL);
    if (!(await this.page.locator(POINT_TARGETS.save_check).isVisible())) {
      await cell.hover();
      await this.highlight(POINT_TARGETS.stage_edit_pencil, 'Click the pencil to edit');
      await this.page.locator(POINT_TARGETS.stage_edit_pencil).click();
      await this.page.locator(`${STAGE_CELL} .selectize-control`).waitFor({ timeout: VIEW_TIMEOUT_MS });
    }
    const dropdown = await this.openStageDropdown();
    const option = dropdown.locator(`.option[data-value="${stage}"]`);
    if ((await option.count()) === 0) {
      throw new CrmError(`Stage "${stage}" is not offered in the dropdown.`, 'STAGE_NOT_OFFERED');
    }
    await this.highlight(`${STAGE_CELL} .selectize-dropdown .option[data-value="${stage}"]`, stage);
    await option.click();
    const view = await this.readRecordView();
    if (view.selectedStage !== stage) {
      throw new CrmError(
        `Tried to select ${stage} but the dropdown shows ${view.selectedStage ?? 'nothing'}.`,
        'SELECT_MISMATCH',
      );
    }
    await this.highlight(POINT_TARGETS.save_check, 'Not saved yet');
    return view;
  }

  /**
   * Make sure the stage dropdown list is open. Espo opens it on its own right
   * after the pencil click (with a short animation), and a click while it is
   * open closes it again, so wait first and only then nudge it.
   */
  private async openStageDropdown() {
    const dropdown = this.page.locator(`${STAGE_CELL} .selectize-dropdown`);
    const isOpen = () =>
      dropdown
        .waitFor({ state: 'visible', timeout: 1_200 })
        .then(() => true)
        .catch(() => false);
    if (await isOpen()) return dropdown;
    await this.page.locator(`${STAGE_CELL} .selectize-input`).click();
    if (await isOpen()) return dropdown;
    await this.page.locator(`${STAGE_CELL} .selectize-input input`).focus();
    await this.page.keyboard.press('ArrowDown');
    if (await isOpen()) return dropdown;
    throw new CrmError('The stage dropdown did not open.', 'DROPDOWN_CLOSED');
  }

  /** Click the inline save check, then verify the stored stage through the API. */
  async saveStage(expected: Stage): Promise<{ verified: boolean; stored: string; shown: string; probability: number | null }> {
    const view = await this.readRecordView();
    if (!view.editing) throw new CrmError('The stage editor is not open; nothing to save.', 'NOT_EDITING');
    if (view.selectedStage !== expected) {
      throw new CrmError(
        `The dropdown shows ${view.selectedStage ?? 'nothing'}, not ${expected}. Not saving.`,
        'SELECT_MISMATCH',
      );
    }
    await this.highlight(POINT_TARGETS.save_check, 'Saving');
    await this.page.locator(POINT_TARGETS.save_check).click();
    await this.page
      .locator(POINT_TARGETS.save_check)
      .waitFor({ state: 'detached', timeout: VIEW_TIMEOUT_MS })
      .catch(() => {
        throw new CrmError('EspoCRM did not close the editor after Save; the save may have failed.', 'SAVE_TIMEOUT');
      });
    // Espo closes the editor and shows the new value optimistically, before the
    // PUT completes. Only the server copy counts as saved.
    const stored = await this.waitForStoredStage(view.id, expected);
    const shown = (await this.readRecordView()).stage;
    await this.highlight(STAGE_CELL, stored.stage === expected ? `Saved: ${stored.stage}` : 'Save did not stick');
    return {
      verified: stored.stage === expected && shown === expected,
      stored: stored.stage,
      shown,
      probability: stored.probability,
    };
  }

  private async waitForStoredStage(id: string, expected: Stage) {
    const deadline = Date.now() + SAVE_VERIFY_TIMEOUT_MS;
    let stored = await this.fetchOpportunity(id);
    while (stored.stage !== expected && Date.now() < deadline) {
      await this.page.waitForTimeout(SAVE_VERIFY_POLL_MS);
      stored = await this.fetchOpportunity(id);
    }
    return stored;
  }

  async cancelEdit(): Promise<RecordView> {
    const view = await this.readRecordView();
    if (view.editing) {
      await this.page.locator(POINT_TARGETS.cancel_edit).click();
      await this.page.locator(POINT_TARGETS.save_check).waitFor({ state: 'detached', timeout: 5_000 });
    }
    return this.readRecordView();
  }

  /** Show the Kanban board and highlight one deal's card. Returns the column it sits in. */
  async showOnBoard(id: string): Promise<{ column: string | null }> {
    await this.goToHash('#Opportunity');
    await this.page.locator('.kanban-head').waitFor({ timeout: VIEW_TIMEOUT_MS });
    const card = this.page.locator(`.item[data-id="${id}"]`).first();
    try {
      await card.waitFor({ timeout: 5_000 });
    } catch {
      await this.highlight('.kanban-head', 'Pipeline board');
      return { column: null };
    }
    await card.scrollIntoViewIfNeeded();
    const column = await card.evaluate((el) => el.closest('td.group-column')?.getAttribute('data-name') ?? null);
    await this.highlight(`.item[data-id="${id}"]`, column ? `Now in ${column}` : 'Here');
    return { column };
  }

  async describeScreen(): Promise<Record<string, unknown>> {
    const hash = await this.page.evaluate(() => window.location.hash);
    const base = { hash, title: await this.page.title() };
    if (hash.startsWith('#Opportunity/view/')) {
      return { ...base, screen: 'opportunity_detail', record: await this.readRecordView() };
    }
    if (hash === '#Opportunity' || hash.startsWith('#Opportunity/kanban') || hash.startsWith('#Opportunity/list')) {
      const columns = await this.page.evaluate(() =>
        [...document.querySelectorAll('td.group-column')].map((td) => ({
          stage: td.getAttribute('data-name'),
          deals: td.querySelectorAll('.item').length,
        })),
      );
      return { ...base, screen: 'opportunity_board', columns };
    }
    return { ...base, screen: 'other' };
  }

  async point(target: PointTarget, caption: string): Promise<boolean> {
    const selector = POINT_TARGETS[target];
    const visible = await this.page
      .locator(selector)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) return false;
    await this.highlight(selector, caption, false);
    return true;
  }

  /** Draw the in-page highlight ring; optionally pause so the viewer can see it before the action. */
  async highlight(selector: string, caption: string, pause = true): Promise<void> {
    await this.page
      .evaluate(
        ({ selector, caption }) => {
          const ui = (window as unknown as { __cedricUI?: { highlight(s: string, c: string): void } }).__cedricUI;
          ui?.highlight(selector, caption);
        },
        { selector, caption },
      )
      .catch(() => undefined); // Visual aid only; never fail an action because of it.
    if (pause) await this.page.waitForTimeout(SHOW_BEFORE_ACT_MS);
  }
}

