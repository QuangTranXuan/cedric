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
  async goBack() {
    this.calls.push('back');
    return { screen: 'opportunity_board' };
  }
  async goTo(place: 'pipeline_board' | 'home') {
    this.calls.push(`goTo:${place}`);
    this.view = null;
    return { screen: place };
  }
  async scroll(direction: string) {
    this.calls.push(`scroll:${direction}`);
    return { position: direction === 'top' ? ('top' as const) : ('middle' as const), moved: true };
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

  it('drops the pick when the save throws, so a stale pick is never retried', async () => {
    await openAndPick('proposal');
    router.noteUserTurn();
    crm.saveStage = async () => {
      throw new Error('SAVE_TIMEOUT');
    };
    expect(await router.run('save_stage', '{}')).toMatchObject({ ok: false, code: 'BROWSER_ERROR' });
    expect(await router.run('save_stage', '{}')).toMatchObject({ ok: false, code: 'NOTHING_PICKED' });
  });

  it('discards an unsaved pick when showing the board', async () => {
    await openAndPick('proposal');
    await router.run('show_on_pipeline_board', '{}');
    router.noteUserTurn();
    expect(crm.calls).toContain('cancel');
    expect(await router.run('save_stage', '{}')).toMatchObject({ ok: false, code: 'NOTHING_PICKED' });
  });

  it('reports the stage before the pick as current, not saved', async () => {
    const r = await openAndPick('proposal');
    expect(r).toMatchObject({ ok: true, current_stage: 'Qualification', picked_stage: 'Proposal', saved: false });
    expect(r).not.toHaveProperty('saved_stage');
  });

  it.each([
    ['open_opportunity', '{"id":"d1\\"] , .x"}'],
    ['show_on_pipeline_board', '{"id":"a b"}'],
  ])('rejects a malformed deal id in %s', async (tool, args) => {
    expect(await router.run(tool, args)).toMatchObject({ ok: false, code: 'BAD_ID' });
    expect(crm.calls).toEqual([]);
  });

  describe('screen navigation', () => {
    it.each(['home', 'pipeline_board'])('goes to %s and drops an unsaved pick on the way', async (place) => {
      await openAndPick('proposal');
      const r = await router.run('go_to', JSON.stringify({ place }));
      router.noteUserTurn();
      expect(r).toMatchObject({ ok: true, screen: place });
      expect(crm.calls).toEqual(expect.arrayContaining(['cancel', `goTo:${place}`]));
      expect(await router.run('save_stage', '{}')).toMatchObject({ ok: false, code: 'NOTHING_PICKED' });
    });

    it('goes back to the previous screen', async () => {
      await router.run('open_opportunity', '{"id":"d1"}');
      const r = await router.run('go_to', '{"place":"back"}');
      expect(r).toMatchObject({ ok: true, screen: 'opportunity_board' });
      expect(crm.calls).toContain('back');
    });

    it('returns to the open deal from another screen', async () => {
      await router.run('open_opportunity', '{"id":"d1"}');
      await router.run('go_to', '{"place":"home"}');
      const r = await router.run('go_to', '{"place":"open_deal"}');
      expect(r).toMatchObject({ ok: true, deal: 'Bulk Order #24', current_stage: 'Qualification' });
      expect(crm.calls.at(-1)).toBe('open:d1');
    });

    it('says so when the open deal is already on screen, keeping its pick', async () => {
      await openAndPick('proposal');
      const r = await router.run('go_to', '{"place":"open_deal"}');
      router.noteUserTurn();
      expect(r).toMatchObject({ ok: true, already_here: true, deal: 'Bulk Order #24' });
      expect(crm.calls).toContain('scroll:top');
      expect(crm.calls).not.toContain('cancel');
      expect(await router.run('save_stage', '{}')).toMatchObject({ ok: true, verified: true });
    });

    it('refuses open_deal before any deal was opened', async () => {
      expect(await router.run('go_to', '{"place":"open_deal"}')).toMatchObject({ ok: false, code: 'NO_DEAL' });
    });

    it('rejects an unknown place', async () => {
      expect(await router.run('go_to', '{"place":"settings"}')).toMatchObject({ ok: false, code: 'UNKNOWN_PLACE' });
      expect(crm.calls).toEqual([]);
    });

    it('scrolls the current screen', async () => {
      expect(await router.run('scroll', '{"direction":"down"}')).toMatchObject({ ok: true, position: 'middle' });
      expect(crm.calls).toEqual(['scroll:down']);
    });

    it('rejects an unknown scroll direction', async () => {
      expect(await router.run('scroll', '{"direction":"sideways"}')).toMatchObject({ ok: false, code: 'UNKNOWN_DIRECTION' });
    });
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
