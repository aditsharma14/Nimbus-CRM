// Every question the chat page suggests is answered by the demo from its own records, with the words and the sources.
import { beforeEach, describe, expect, it } from 'vitest'

import { server } from '../../tests/server.js'
import { streamChat } from '../api/chatStream.js'
import { api, setAccessToken } from '../api/client.js'
import { suggestedQuestions } from '../features/chat/suggestions.js'
import { createDemoApi } from './handlers.js'
import { DEMO_ACCOUNTS } from './seed.js'

let stages
let deal
let me

beforeEach(async () => {
  server.use(...createDemoApi({ chatDelayMs: 0 }).handlers)
  const res = await api.post('/auth/login', { email: DEMO_ACCOUNTS.manager.email, password: 'x' })
  setAccessToken(res.data.data.accessToken)
  me = res.data.data.user
  stages = (await api.get('/org/pipeline-stages')).data.data
  deal = (await api.get('/deals', { params: { status: 'open', sort: '-value', limit: 1 } })).data.data[0]
})

async function ask(message) {
  const out = { text: '', citations: [], steps: [] }
  for await (const { event, data } of streamChat({ message })) {
    if (event === 'token') out.text += data.text
    if (event === 'citations') out.citations = data.citations
    if (event === 'step' && data.status !== 'running') out.steps.push(data.name)
    if (event === 'done') out.answered = data.answered
  }
  return out
}

describe('the suggested questions, in the demo', () => {
  it('asks about the negotiation stage and the biggest open deal', () => {
    expect(suggestedQuestions({ stages, dealTitle: deal.title })).toEqual([
      'Give me a pipeline summary',
      'Which deals are in negotiation?',
      `Tell me about the deal ${deal.title}`,
      `What are the activities on ${deal.title}?`,
    ])
  })

  it('answers each one', async () => {
    const [summary, stage, about, activities] = await Promise.all(
      suggestedQuestions({ stages, dealTitle: deal.title }).map(ask),
    )
    for (const a of [summary, stage, about, activities]) expect(a.answered).toBe(true)
    expect(summary.text).toMatch(/Negotiation: \d+ deals?/)
    expect(summary.steps).toEqual(['pipeline_summary'])
    const open = (await api.get('/deals', { params: { stageKey: 'negotiation', limit: 100 } })).data.data
    expect(stage.citations.map((c) => c.recordId).sort()).toEqual(open.map((d) => d._id).sort())
    expect(stage.text).toContain(`${open.length} deals are in Negotiation`)
    expect(stage.steps).toEqual(['list_deals'])
    expect(about.citations[0].recordId).toBe(deal._id)
    expect(about.text).toContain(deal.title)
    expect(activities.text).toMatch(/activit(y|ies) on/)
    expect(activities.citations[0].recordId).toBe(deal._id)
  })

  it("lists one owner's deals, and gives the stage names for a stage that does not exist", async () => {
    const mine = (
      await api.get('/deals', { params: { stageKey: 'negotiation', ownerId: me._id ?? me.id, limit: 100 } })
    ).data
    const listed = await ask('Show my deals in Negotiation')
    expect(listed.citations.map((c) => c.recordId).sort()).toEqual(mine.data.map((d) => d._id).sort())
    const unknown = await ask('Which deals are in Discovery?')
    expect(unknown.text).toContain('There is no stage called "Discovery". The stages are: ')
    expect(unknown.text).toContain(stages.find((s) => s.key === 'negotiation').label)
    expect(unknown.citations).toEqual([])
  })

  it('a stage with two currencies is grouped by currency, says so, and names each amount in its own', async () => {
    const made = await api.post('/deals', {
      title: 'Dollar deal',
      value: 9000,
      currency: 'USD',
      stageKey: 'negotiation',
    })
    expect(made.status).toBe(201)
    const listed = await ask('Which deals are in negotiation?')
    expect(listed.text).toContain('These deals are in INR and USD. Amounts in different currencies are not compared')
    expect(listed.text).toContain('$9,000')
    expect(listed.citations.at(-1).title).toBe('Deal Dollar deal')
  })

  it('a deal found by name says its stage by name, never "undefined"', async () => {
    expect((await ask('What about Deccan Pharma?')).text).not.toContain('undefined')
  })
})
