import { POINT_TARGETS, SCROLL_DIRECTIONS } from '../crm/espoDriver.ts';
import { STAGES } from '../crm/stages.ts';

/** Tools exposed to Claude (Messages API format). Descriptions are part of the prompt. */
export const TOOL_SCHEMAS = [
  {
    name: 'find_opportunity',
    description:
      'Search opportunities (deals) by part of the deal name or the account/company name. Returns up to 6 matches with stage and account. Use before opening a deal; never guess IDs.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Words from the deal name or the account name, e.g. "bulk order 24" or "Stop & Shop".' },
      },
      required: ['query'],
    },
  },
  {
    name: 'open_opportunity',
    description: 'Open a deal on screen by its id (from find_opportunity). Returns what the detail view shows, including the current stage.',
    input_schema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'select_stage',
    description:
      'On the open deal, open the Stage editor and pick a stage in the dropdown. Does NOT save. Accepts a stage name or "next"/"previous". Call again to change the pick.',
    input_schema: {
      type: 'object',
      properties: {
        stage: { type: 'string', description: `One of ${STAGES.join(', ')}, or "next" / "previous".` },
      },
      required: ['stage'],
    },
  },
  {
    name: 'save_stage',
    description:
      'Save the stage currently picked in the dropdown and verify it was stored. Only call after the user clearly confirmed the deal and the stage in their latest turn.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'cancel_stage_edit',
    description: 'Discard the unsaved stage pick and close the editor.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'show_on_pipeline_board',
    description: 'Switch to the Opportunities Kanban board and highlight a deal card so the user sees which stage column it is in.',
    input_schema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Deal id; omit to use the deal last opened.' } },
    },
  },
  {
    name: 'get_screen_state',
    description: 'Read what is on screen right now (page, open deal, its stage, whether an unsaved stage pick is pending). Use when unsure; do not guess.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'point_to',
    description: 'Highlight a part of the screen while you explain it, so the user learns where things are. No clicks.',
    input_schema: {
      type: 'object',
      properties: {
        target: { type: 'string', enum: Object.keys(POINT_TARGETS) },
        caption: { type: 'string', description: 'Two to five words shown next to the highlight.' },
      },
      required: ['target', 'caption'],
    },
  },
  {
    name: 'go_to',
    description:
      'Move the screen. back = the previous CRM screen; open_deal = the detail page (summary) of the deal last opened; pipeline_board = all deals by stage; home = the dashboard. Leaving a deal discards an unsaved stage pick. Returns what the new screen shows.',
    input_schema: {
      type: 'object',
      properties: { place: { type: 'string', enum: ['back', 'open_deal', 'pipeline_board', 'home'] } },
      required: ['place'],
    },
  },
  {
    name: 'scroll',
    description: 'Scroll the current screen so the user sees more. Returns whether the page is now at the top, middle or bottom.',
    input_schema: {
      type: 'object',
      properties: { direction: { type: 'string', enum: [...SCROLL_DIRECTIONS] } },
      required: ['direction'],
    },
  },
] as const;

export type ToolName = (typeof TOOL_SCHEMAS)[number]['name'];

export const TOOL_NAMES: ReadonlySet<string> = new Set(TOOL_SCHEMAS.map((t) => t.name));
