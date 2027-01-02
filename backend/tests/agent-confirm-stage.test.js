// The stage on a confirm card is shown by name, and a stage renamed, removed or re-purposed before the confirm refuses
// the move: what is written is only ever what the card said.
import { beforeEach, describe, expect, it } from 'vitest'

import AgentAction from '../src/models/AgentAction.js'
import Deal from '../src/models/Deal.js'
import Organization from '../src/models/Organization.js'
import { confirm } from '../src/services/agentConfirmService.js'
import { proposalDetails } from '../src/services/agentProposalView.js'
import { RefTable, runTool } from '../src/services/agentToolsService.js'
import { seedOrg } from './helpers.js'

let ctx, actor, deal
const STAGES = [
  { key: 'stg_1', label: 'Enquiry', order: 0, closes: null },
  { key: 'stg_2', label: 'Site Visit Booked', order: 1, closes: null },
  { key: 'won', label: 'Won', order: 2, closes: 'won' },
  { key: 'lost', label: 'Lost', order: 3, closes: 'lost' },
]
const setStages = (stages) => Organization.updateOne({ _id: ctx.org._id }, { pipelineStages: stages })

async function propose(stage = 'site visit booked') {
  const refs = new RefTable()
  refs.add('deal', deal._id, deal.title)
  const proposed = []
  const out = await runTool(
    actor,
    { refs, ttlMs: 60_000, proposed },
    { name: 'move_deal_stage', args: { ref: 1, stage } },
  )
  expect(out.ok).toBe(true)
  return AgentAction.findById(proposed[0]).lean()
}

beforeEach(async () => {
  ctx = await seedOrg('ConfirmStage')
  actor = { id: String(ctx.users.owner._id), orgId: String(ctx.org._id), role: 'owner' }
  await setStages(STAGES)
  deal = await Deal.create({
    orgId: ctx.org._id,
    ownerId: ctx.users.owner._id,
    title: 'Rollout',
    value: 10,
    currency: 'INR',
    stageKey: 'stg_1',
  })
})

describe('the stage on a confirm card', () => {
  it('is the display name, for a custom stage too, and confirming moves the deal there', async () => {
    const action = await propose()
    expect(proposalDetails(action)).toEqual([{ label: 'Stage', value: 'Site Visit Booked' }])
    const done = await confirm(actor, String(action._id))
    expect(done).toMatchObject({ state: 'done', details: [{ label: 'Stage', value: 'Site Visit Booked' }] })
    expect((await Deal.findById(deal._id)).stageKey).toBe('stg_2')
  })

  it.each([
    [
      'renamed',
      STAGES.map((s) => (s.key === 'stg_2' ? { ...s, label: 'Demo Booked' } : s)),
      'The stage "Site Visit Booked" is now called "Demo Booked", so the deal was not moved. Ask again.',
    ],
    [
      'removed',
      STAGES.filter((s) => s.key !== 'stg_2'),
      'The stage "Site Visit Booked" was removed from the pipeline, so the deal was not moved. Ask again.',
    ],
    [
      'made a closing stage',
      STAGES.map((s) => (s.key === 'stg_2' ? { ...s, closes: 'lost' } : s)),
      'What the stage "Site Visit Booked" does to a deal has changed, so the deal was not moved. Ask again.',
    ],
  ])('a stage %s before the confirm: nothing moves and the reason is given', async (_name, stages, message) => {
    const action = await propose()
    await setStages(stages)
    await expect(confirm(actor, String(action._id))).rejects.toMatchObject({
      status: 409,
      code: 'STAGE_CHANGED',
      message,
    })
    expect((await Deal.findById(deal._id)).stageKey).toBe('stg_1')
    expect(await AgentAction.findById(action._id).lean()).toMatchObject({
      state: 'failed',
      error: { code: 'STAGE_CHANGED' },
    })
  })

  it('a proposal stored before names were kept still shows its key and can be confirmed', async () => {
    const action = await propose()
    await AgentAction.updateOne({ _id: action._id }, { $unset: { 'args.stageLabel': '', 'args.stageCloses': '' } })
    expect(proposalDetails(await AgentAction.findById(action._id).lean())).toEqual([{ label: 'Stage', value: 'stg_2' }])
    expect(await confirm(actor, String(action._id))).toMatchObject({ state: 'done' })
  })
})
