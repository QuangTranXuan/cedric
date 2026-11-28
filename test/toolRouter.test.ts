import { beforeEach, describe, expect, it } from 'vitest';
import type { CrmPort } from '../src/agent/toolRouter.ts';
import { ToolRouter } from '../src/agent/toolRouter.ts';
import type { OpportunitySummary, RecordView } from '../src/crm/espoDriver.ts';
import type { Stage } from '../src/crm/stages.ts';

class FakeCrm implements CrmPort {
  calls: string[] = [];
  saveSticks = true;
  deals: OpportunitySummary[] = [
    { id: 'd1', name: 'Bulk Order #24', stage: 'Qualification', accountName: 'National Lumber', amount: 13490 },
    { id: 'd2', name: 'Bulk Order #456', stage: 'Negotiation', accountName: 'MoneyIntro', amount: 10000 },
  ];
  private view: RecordView | null = null;

  async searchOpportunities(q: string) {
    return this.deals.filter((d) => d.name.toLowerCase().includes(q.toLowerCase()));
  }
  async openOpportunity(id: string) {
    this.calls.push(`open:${id}`);
    const d = this.deals.find((x) => x.id === id)!;
    this.view = { id, name: d.name, stage: d.stage, amount: '', accountName: d.accountName ?? '', probability: '', editing: false, selectedStage: null };
    return this.view;
  }
  async readRecordView() {
    if (!this.view) throw new Error('nothing open');
    return this.view;
  }
  async selectStage(stage: Stage) {
    this.calls.push(`select:${stage}`);
    this.view = { ...this.view!, editing: true, selectedStage: stage };
    return this.view;
  }
  async saveStage(expected: Stage) {
    this.calls.push(`save:${expected}`);
    const stored = this.saveSticks ? expected : this.view!.stage;
    this.view = { ...this.view!, stage: stored, editing: false, selectedStage: null };
    return { verified: this.saveSticks, stored, shown: stored, probability: 50 };
  }
  async cancelEdit() {
    this.calls.push('cancel');
    this.view = { ...this.view!, editing: false, selectedStage: null };
    return this.view;
  }
  async showOnBoard() {
    return { column: this.view?.stage ?? null };
  }
  async describeScreen() {
    return { screen: 'opportunity_detail' };
  }
  async point() {
    return true;
  }
}

describe('ToolRouter', () => {
  let crm: FakeCrm;
  let router: ToolRouter;

  beforeEach(() => {
    crm = new FakeCrm();
    router = new ToolRouter(crm);
  });

  async function openAndPick(stage: string) {
    await router.run('open_opportunity', JSON.stringify({ id: 'd1' }));
    return router.run('select_stage', JSON.stringify({ stage }));
  }

  it('asks for disambiguation when several deals match', async () => {
    const r = await router.run('find_opportunity', '{"query":"bulk order"}');
    expect(r).toMatchObject({ ok: true, note: expect.stringMatching(/Several matches/) });
    expect(r).toHaveProperty('matches.length', 2);
  });

  it('refuses to save before the user has spoken since the pick', async () => {
    await openAndPick('proposal');
    const r = await router.run('save_stage', '{}');
    expect(r).toMatchObject({ ok: false, code: 'NEEDS_CONFIRMATION' });
    expect(crm.calls).not.toContain('save:Proposal');
  });

  it('saves after the user confirms and reports the verified stage', async () => {
    await openAndPick('proposal');
    router.noteUserTurn();
    const r = await router.run('save_stage', '{}');
    expect(r).toMatchObject({ ok: true, verified: true, from: 'Qualification', to: 'Proposal' });
  });

  it('saves the corrected stage when the user changes their mind before saving', async () => {
    await openAndPick('proposal');
    router.noteUserTurn(); // "actually, make it negotiation"
    await router.run('select_stage', '{"stage":"negotiation"}');
    router.noteUserTurn(); // "yes"
    await router.run('save_stage', '{}');
    expect(crm.calls).toContain('save:Negotiation');
    expect(crm.calls).not.toContain('save:Proposal');
  });

  it('never reports success when the save does not stick', async () => {
    crm.saveSticks = false;
    await openAndPick('proposal');
    router.noteUserTurn();
    const r = await router.run('save_stage', '{}');
    expect(r).toMatchObject({ ok: false, code: 'NOT_VERIFIED' });
  });

  it('discards an unsaved pick when switching to another deal', async () => {
    await openAndPick('proposal');
    await router.run('open_opportunity', '{"id":"d2"}');
    router.noteUserTurn();
    const r = await router.run('save_stage', '{}');
    expect(crm.calls).toContain('cancel');
    expect(r).toMatchObject({ ok: false, code: 'NOTHING_PICKED' });
  });

  it('resolves "next" relative to the current stage', async () => {
    const r = await openAndPick('next stage');
    expect(r).toMatchObject({ ok: true, picked_stage: 'Proposal', saved: false });
  });

  it('asks won or lost for a bare "closed"', async () => {
    const r = await openAndPick('closed');
    expect(r).toMatchObject({ ok: false, code: 'AMBIGUOUS_STAGE' });
  });

  it('reports bad JSON and unknown tools without throwing', async () => {
    expect(await router.run('find_opportunity', '{nope')).toMatchObject({ ok: false, code: 'BAD_ARGS' });
    expect(await router.run('delete_everything', '{}')).toMatchObject({ ok: false, code: 'UNKNOWN_TOOL' });
  });

  it('serializes concurrent calls', async () => {
    const order: string[] = [];
    const slow = new FakeCrm();
    slow.openOpportunity = async (id: string) => {
      await new Promise((r) => setTimeout(r, 20));
      order.push(`open:${id}`);
      return FakeCrm.prototype.openOpportunity.call(slow, id);
    };
    const r = new ToolRouter(slow);
    await Promise.all([r.run('open_opportunity', '{"id":"d1"}'), r.run('get_screen_state', '{}').then(() => order.push('state'))]);
    expect(order).toEqual(['open:d1', 'state']);
  });
});
