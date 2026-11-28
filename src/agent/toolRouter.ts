import {
  CrmError,
  PLACES,
  POINT_TARGETS,
  SCROLL_DIRECTIONS,
  type OpportunitySummary,
  type Place,
  type PointTarget,
  type RecordView,
  type ScrollDirection,
  type ScrollOutcome,
} from '../crm/espoDriver.ts';
import { resolveStage, type Stage } from '../crm/stages.ts';
import { TOOL_NAMES } from './toolSchemas.ts';

/** The browser operations the router needs. EspoDriver implements it; tests use a fake. */
export interface CrmPort {
  searchOpportunities(query: string): Promise<OpportunitySummary[]>;
  openOpportunity(id: string): Promise<RecordView>;
  readRecordView(): Promise<RecordView>;
  selectStage(stage: Stage): Promise<RecordView>;
  saveStage(expected: Stage): Promise<{ verified: boolean; stored: string; shown: string; probability: number | null }>;
  cancelEdit(): Promise<RecordView>;
  showOnBoard(id: string): Promise<{ column: string | null }>;
  describeScreen(): Promise<Record<string, unknown>>;
  point(target: PointTarget, caption: string): Promise<boolean>;
  goBack(): Promise<Record<string, unknown>>;
  goTo(place: Place): Promise<Record<string, unknown>>;
  scroll(direction: ScrollDirection): Promise<ScrollOutcome>;
}

export type ToolResult = { ok: true; [key: string]: unknown } | { ok: false; error: string; code: string; hint?: string };

interface PendingChange {
  id: string;
  name: string;
  from: string;
  to: Stage;
  /** User-turn counter value when the pick was made. */
  pickedAtTurn: number;
}

export type TraceFn = (event: string, data: Record<string, unknown>) => void;

/**
 * Executes model tool calls one at a time against the CRM and keeps the
 * small amount of state the agent must not be trusted to remember:
 * which deal is open and what unsaved change is pending.
 */
export class ToolRouter {
  private queue: Promise<unknown> = Promise.resolve();
  private userTurns = 0;
  private openDeal: { id: string; name: string } | null = null;
  private pending: PendingChange | null = null;

  constructor(
    private readonly crm: CrmPort,
    private readonly trace: TraceFn = () => undefined,
  ) {}

  /** Called when the user finishes a spoken turn (audio committed), before the model responds. */
  noteUserTurn(): void {
    this.userTurns += 1;
  }

  /** Run a tool call. Calls are serialized so two actions never race on the page. */
  run(name: string, rawArgs: string): Promise<ToolResult> {
    const next = this.queue.then(() => this.execute(name, rawArgs));
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async execute(name: string, rawArgs: string): Promise<ToolResult> {
    const started = Date.now();
    let result: ToolResult;
    try {
      if (!TOOL_NAMES.has(name)) throw new CrmError(`Unknown tool ${name}`, 'UNKNOWN_TOOL');
      const args = parseArgs(rawArgs);
      result = await this.dispatch(name, args);
    } catch (err) {
      result = toFailure(err);
    }
    this.trace('tool', { name, args: rawArgs, ms: Date.now() - started, result });
    return result;
  }

  private async dispatch(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    switch (name) {
      case 'find_opportunity':
        return this.find(requireString(args, 'query'));
      case 'open_opportunity':
        return this.open(requireString(args, 'id'));
      case 'select_stage':
        return this.select(requireString(args, 'stage'));
      case 'save_stage':
        return this.save();
      case 'cancel_stage_edit':
        return this.cancel();
      case 'show_on_pipeline_board':
        return this.showBoard(optionalString(args, 'id'));
      case 'get_screen_state':
        return { ok: true, ...(await this.crm.describeScreen()), unsaved_pick: this.pendingSummary() };
      case 'point_to':
        return this.pointTo(requireString(args, 'target'), optionalString(args, 'caption') ?? '');
      case 'go_to':
        return this.goTo(requireString(args, 'place'));
      case 'scroll':
        return this.scroll(requireString(args, 'direction'));
      default:
        throw new CrmError(`Unknown tool ${name}`, 'UNKNOWN_TOOL');
    }
  }

  private async find(query: string): Promise<ToolResult> {
    const matches = await this.crm.searchOpportunities(query);
    if (matches.length === 0) {
      return { ok: true, matches: [], note: `No deal matches "${query}". Ask the user for another part of the name or the company.` };
    }
    const exact = matches.filter((m) => m.name.toLowerCase() === query.trim().toLowerCase());
    return {
      ok: true,
      matches,
      note:
        exact.length === 1
          ? 'One exact name match.'
          : matches.length === 1
            ? 'One match.'
            : 'Several matches: ask which one (use names and companies, not ids) unless the user already made it unambiguous.',
    };
  }

  private async open(id: string): Promise<ToolResult> {
    if (!isRecordId(id)) return badId(id);
    if (this.pending && this.pending.id !== id) {
      // Leaving a deal with an unsaved pick: discard it so nothing is saved on the wrong record.
      await this.safeCancel();
    }
    const view = await this.crm.openOpportunity(id);
    this.openDeal = { id: view.id, name: view.name };
    this.pending = null;
    return { ok: true, deal: view.name, account: view.accountName, current_stage: view.stage, amount: view.amount };
  }

  private async select(spoken: string): Promise<ToolResult> {
    const view = await this.crm.readRecordView();
    const resolved = resolveStage(spoken, view.stage);
    if (resolved.kind === 'ambiguous') {
      return { ok: false, code: 'AMBIGUOUS_STAGE', error: resolved.reason, hint: `Ask: ${resolved.options.join(' or ')}?` };
    }
    if (resolved.kind === 'unknown') {
      return { ok: false, code: 'UNKNOWN_STAGE', error: resolved.reason };
    }
    if (resolved.stage === view.stage && !view.editing) {
      return { ok: true, already: true, deal: view.name, current_stage: view.stage, note: 'Already in that stage; nothing to change.' };
    }
    const after = await this.crm.selectStage(resolved.stage);
    this.openDeal = { id: after.id, name: after.name };
    this.pending = { id: after.id, name: after.name, from: view.stage, to: resolved.stage, pickedAtTurn: this.userTurns };
    return {
      ok: true,
      deal: after.name,
      current_stage: view.stage,
      picked_stage: resolved.stage,
      saved: false,
      note: 'Picked in the dropdown, NOT saved. Ask the user to confirm deal and stage before save_stage.',
    };
  }

  private async save(): Promise<ToolResult> {
    const pending = this.pending;
    if (!pending) {
      return { ok: false, code: 'NOTHING_PICKED', error: 'No stage is picked. Use select_stage first.' };
    }
    if (this.userTurns <= pending.pickedAtTurn) {
      return {
        ok: false,
        code: 'NEEDS_CONFIRMATION',
        error: 'The user has not spoken since the stage was picked.',
        hint: `Ask: save ${pending.name} as ${pending.to}? Then wait for their answer.`,
      };
    }
    // The pick is used up either way: a failed save leaves the editor in an unknown state, and
    // retrying a stale pick could store it after the visitor has moved on.
    this.pending = null;
    const outcome = await this.crm.saveStage(pending.to);
    if (!outcome.verified) {
      return {
        ok: false,
        code: 'NOT_VERIFIED',
        error: `After saving, the record shows "${outcome.shown}" and the server has "${outcome.stored}", expected "${pending.to}".`,
        hint: 'Tell the user the change did not stick. Do not claim success.',
      };
    }
    return {
      ok: true,
      verified: true,
      deal: pending.name,
      from: pending.from,
      to: outcome.stored,
      probability_percent: outcome.probability,
      note: 'Verified on the server and on screen.',
    };
  }

  private async cancel(): Promise<ToolResult> {
    const view = await this.crm.cancelEdit();
    this.pending = null;
    return { ok: true, deal: view.name, current_stage: view.stage, note: 'Unsaved pick discarded.' };
  }

  private async showBoard(id?: string): Promise<ToolResult> {
    const target = id ?? this.openDeal?.id;
    if (!target) return { ok: false, code: 'NO_DEAL', error: 'No deal given or opened yet.' };
    if (!isRecordId(target)) return badId(target);
    if (this.pending) await this.safeCancel();
    const { column } = await this.crm.showOnBoard(target);
    return column
      ? { ok: true, column, note: 'Card highlighted on the board.' }
      : { ok: true, column: null, note: 'Board shown, but the card is not loaded in view (board shows the newest deals per column).' };
  }

  private async pointTo(target: string, caption: string): Promise<ToolResult> {
    if (!(target in POINT_TARGETS)) {
      return { ok: false, code: 'UNKNOWN_TARGET', error: `Unknown target ${target}.` };
    }
    const shown = await this.crm.point(target as PointTarget, caption);
    return shown ? { ok: true } : { ok: false, code: 'NOT_VISIBLE', error: `${target} is not visible on this screen.` };
  }

  private async goTo(place: string): Promise<ToolResult> {
    if (place === 'open_deal') return this.returnToDeal();
    if (place !== 'back' && !(place in PLACES)) {
      return { ok: false, code: 'UNKNOWN_PLACE', error: `Unknown place ${place}.` };
    }
    // Leaving the screen with an unsaved pick: discard it, as when opening another deal.
    if (this.pending) await this.safeCancel();
    const screen = place === 'back' ? await this.crm.goBack() : await this.crm.goTo(place as Place);
    return { ok: true, ...screen };
  }

  private async returnToDeal(): Promise<ToolResult> {
    const deal = this.openDeal;
    if (!deal) return { ok: false, code: 'NO_DEAL', error: 'No deal has been opened yet.' };
    const view = await this.crm.readRecordView().catch(() => null);
    if (view?.id === deal.id) {
      await this.crm.scroll('top');
      return {
        ok: true,
        already_here: true,
        deal: view.name,
        current_stage: view.stage,
        unsaved_pick: this.pendingSummary(),
        note: 'This deal is already on screen (scrolled to the top). Say so and ask where they want to go.',
      };
    }
    return this.open(deal.id);
  }

  private async scroll(direction: string): Promise<ToolResult> {
    if (!(SCROLL_DIRECTIONS as readonly string[]).includes(direction)) {
      return { ok: false, code: 'UNKNOWN_DIRECTION', error: `Unknown scroll direction ${direction}.` };
    }
    const { position, moved } = await this.crm.scroll(direction as ScrollDirection);
    return { ok: true, position, ...(moved ? {} : { note: `Already at the ${position}; nothing more to scroll.` }) };
  }

  private async safeCancel(): Promise<void> {
    try {
      await this.crm.cancelEdit();
    } catch (err) {
      this.trace('cancel_failed', { error: String(err) });
    }
    this.pending = null;
  }

  private pendingSummary(): Record<string, unknown> | null {
    return this.pending ? { deal: this.pending.name, from: this.pending.from, to: this.pending.to } : null;
  }
}

/** EspoCRM record ids are alphanumeric; anything else is a model mistake (and unsafe in a selector). */
function isRecordId(id: string): boolean {
  return /^[A-Za-z0-9]{1,64}$/.test(id);
}

function badId(id: string): ToolResult {
  return { ok: false, code: 'BAD_ID', error: `"${id.slice(0, 40)}" is not a deal id. Use an id from find_opportunity.` };
}

function parseArgs(raw: string): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new CrmError('Tool arguments must be a JSON object.', 'BAD_ARGS');
  }
  return parsed as Record<string, unknown>;
}

function requireString(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== 'string' || !v.trim()) throw new CrmError(`Missing "${key}".`, 'BAD_ARGS');
  return v.trim();
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function toFailure(err: unknown): ToolResult {
  if (err instanceof CrmError) return { ok: false, code: err.code, error: err.message };
  if (err instanceof SyntaxError) return { ok: false, code: 'BAD_ARGS', error: 'Arguments were not valid JSON.' };
  const message = err instanceof Error ? err.message.split('\n')[0] ?? 'Unknown error' : String(err);
  return { ok: false, code: 'BROWSER_ERROR', error: message, hint: 'Call get_screen_state to see where things stand.' };
}
