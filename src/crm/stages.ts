/** Opportunity stages in EspoCRM's default pipeline order. */
export const STAGES = [
  'Prospecting',
  'Qualification',
  'Proposal',
  'Negotiation',
  'Closed Won',
  'Closed Lost',
] as const;

export type Stage = (typeof STAGES)[number];

export type StageResolution =
  | { kind: 'ok'; stage: Stage }
  | { kind: 'ambiguous'; options: Stage[]; reason: string }
  | { kind: 'unknown'; reason: string };

const SYNONYMS: Record<string, Stage> = {
  prospect: 'Prospecting',
  prospecting: 'Prospecting',
  prospects: 'Prospecting',
  qualification: 'Qualification',
  qualify: 'Qualification',
  qualified: 'Qualification',
  qualifying: 'Qualification',
  proposal: 'Proposal',
  proposals: 'Proposal',
  proposalsent: 'Proposal',
  quote: 'Proposal',
  negotiation: 'Negotiation',
  negotiations: 'Negotiation',
  negotiating: 'Negotiation',
  negotiate: 'Negotiation',
  closedwon: 'Closed Won',
  won: 'Closed Won',
  win: 'Closed Won',
  closedlost: 'Closed Lost',
  lost: 'Closed Lost',
  lose: 'Closed Lost',
};

const OPEN_STAGES: readonly Stage[] = STAGES.slice(0, 4);

function squash(input: string): string {
  return input.toLowerCase().replace(/[^a-z]/g, '');
}

export function isStage(value: string): value is Stage {
  return (STAGES as readonly string[]).includes(value);
}

/**
 * Resolve what the user said ("negotiating", "won", "next stage") to a stage.
 * `current` enables relative moves. Never guesses between Closed Won / Lost.
 */
export function resolveStage(input: string, current?: string): StageResolution {
  const key = squash(input).replace(/^(the|stage)+|stage$/g, '');
  if (!key) return { kind: 'unknown', reason: 'No stage given.' };

  const direct = SYNONYMS[key];
  if (direct) return { kind: 'ok', stage: direct };

  if (key === 'closed' || key === 'close') {
    return {
      kind: 'ambiguous',
      options: ['Closed Won', 'Closed Lost'],
      reason: '"Closed" could mean Closed Won or Closed Lost.',
    };
  }

  if (key === 'next' || key === 'previous' || key === 'back') {
    return resolveRelative(key === 'next' ? 1 : -1, current);
  }

  return {
    kind: 'unknown',
    reason: `"${input}" is not a stage. Stages are: ${STAGES.join(', ')}.`,
  };
}

function resolveRelative(step: 1 | -1, current?: string): StageResolution {
  if (!current || !isStage(current)) {
    return { kind: 'unknown', reason: 'Current stage unknown; open the opportunity first.' };
  }
  const idx = OPEN_STAGES.indexOf(current);
  if (idx === -1) {
    return {
      kind: 'unknown',
      reason: `The deal is already ${current}; there is no ${step === 1 ? 'next' : 'previous'} stage in the pipeline.`,
    };
  }
  const target = idx + step;
  if (target < 0) {
    return { kind: 'unknown', reason: 'Prospecting is the first stage; there is no previous stage.' };
  }
  if (target >= OPEN_STAGES.length) {
    return {
      kind: 'ambiguous',
      options: ['Closed Won', 'Closed Lost'],
      reason: 'After Negotiation the deal is closed: Closed Won or Closed Lost.',
    };
  }
  return { kind: 'ok', stage: OPEN_STAGES[target] as Stage };
}
