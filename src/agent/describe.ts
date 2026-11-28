import type { ToolResult } from './toolRouter.ts';

const PLACE_LABELS: Record<string, string> = {
  back: 'Go back',
  open_deal: 'Back to the deal',
  pipeline_board: 'Go to all deals',
  home: 'Go home',
};

/** Short label for the action log, e.g. "Pick stage Negotiation". */
export function describeCall(name: string, args: Record<string, unknown>): string {
  switch (name) {
    case 'find_opportunity':
      return `Search “${String(args.query ?? '')}”`;
    case 'open_opportunity':
      return 'Open deal';
    case 'select_stage':
      return `Pick stage ${String(args.stage ?? '')}`;
    case 'save_stage':
      return 'Save stage';
    case 'cancel_stage_edit':
      return 'Discard unsaved pick';
    case 'show_on_pipeline_board':
      return 'Show pipeline board';
    case 'get_screen_state':
      return 'Read the screen';
    case 'point_to':
      return `Point: ${String(args.caption ?? args.target ?? '')}`;
    case 'go_to':
      return PLACE_LABELS[String(args.place)] ?? 'Go to';
    case 'scroll':
      return `Scroll ${String(args.direction ?? '')}`;
    default:
      return name;
  }
}

/** One-line outcome for the action log. */
export function summarizeResult(r: ToolResult | Record<string, unknown>): { ok: boolean; summary: string } {
  if (r.ok !== true) return { ok: false, summary: String(r.code ?? 'failed') };
  if (Array.isArray(r.matches)) return { ok: true, summary: `${r.matches.length} found` };
  if (r.verified === true) return { ok: true, summary: `saved as ${String(r.to)}` };
  if (r.picked_stage) return { ok: true, summary: 'not saved yet' };
  if (r.already_here === true) return { ok: true, summary: 'already here' };
  if (r.deal) return { ok: true, summary: String(r.deal) };
  if (typeof r.position === 'string') return { ok: true, summary: `at ${r.position}` };
  if (typeof r.screen === 'string') return { ok: true, summary: r.screen.replace(/_/g, ' ') };
  if (r.column) return { ok: true, summary: `in ${String(r.column)}` };
  return { ok: true, summary: '' };
}
