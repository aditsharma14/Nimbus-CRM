// The demo's fake brief must equal the AI service's FakeProvider output. Both are held to the same fixture
// (contracts/lead-brief-fake.json, made from the Python side; AI/tests/test_fake_parity.py checks that side).
import { describe, expect, it } from 'vitest'

import fixture from '../../../contracts/lead-brief-fake.json'
import { fakeBrief } from './leadBrief.js'

describe('the demo fake brief matches FakeProvider', () => {
  it.each(fixture.map((entry, i) => [i, entry]))('fixture %i', (_, { bundle, brief }) => {
    expect(fakeBrief(bundle)).toEqual(brief)
  })
})

describe('the latest update is something that happened', () => {
  const lead = { name: 'Ritu', status: 'new', source: 'Website' }
  const task = { id: 't', type: 'task', title: 'Qualify', text: '', date: '2026-11-20T10:00:00.000Z', status: 'open' }
  const note = { id: 'n', kind: 'note', text: 'Asked for a quote.', date: '2026-11-01T10:00:00.000Z' }

  it('a future task is the next step, not the latest update', () => {
    const brief = fakeBrief({ today: '2026-11-05', lead, history: [task, note] })
    expect(brief.summary).toContain('There is 1 recorded update; the latest, on 2026-11-01, is: Asked for a quote.')
    expect(brief.nextAction.action).toBe('Complete the open task: Qualify')
  })

  it('with only planned work, nothing has happened yet', () => {
    expect(fakeBrief({ today: '2026-11-05', lead, history: [task] }).summary).toContain('Nothing has happened yet.')
  })
})
