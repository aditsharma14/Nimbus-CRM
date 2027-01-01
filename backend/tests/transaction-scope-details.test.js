// Two things the mutation runs only caught by luck (timeouts), as plain behaviour: a deal created without a caller's
// transaction commits its row and its audit entries together, and the owner check of a member removal writes inside the
// removal's transaction. Weekly runs 52091818158 and 52096555979: dealsService.js create, ownedRecordsService.js lockNewOwner.
import mongoose from 'mongoose'
import { afterEach, describe, expect, it, vi } from 'vitest'

import Deal from '../src/models/Deal.js'
import { ActivityLog } from '../src/models/Logs.js'
import Organization from '../src/models/Organization.js'
import User from '../src/models/User.js'
import { create } from '../src/services/dealsService.js'
import { lockNewOwner } from '../src/services/ownedRecordsService.js'
import { seedOrg } from './helpers.js'

afterEach(() => vi.restoreAllMocks())

describe('dealsService.create without a session', () => {
  it('runs in one transaction: a failure after the pipeline claim leaves no deal, no entry and the pipeline revision as it was', async () => {
    const { org, users } = await seedOrg('Deal one tx')
    const actor = { id: String(users.manager._id), orgId: String(org._id), role: 'manager' }
    const before = (await Organization.findById(org._id).lean()).pipelineRev ?? 0
    // The deal row is written by the crud factory, the pipeline claim after it: a failure after the claim must undo the row.
    const real = Organization.updateOne.bind(Organization)
    vi.spyOn(Organization, 'updateOne').mockImplementation(async (...args) => {
      const out = await real(...args)
      throw new Error('boom after the pipeline claim', { cause: out })
    })
    await expect(create(actor, { title: 'Atomic deal', value: 10 })).rejects.toThrow('boom after the pipeline claim')
    expect(await Deal.countDocuments({ orgId: org._id })).toBe(0)
    expect(await ActivityLog.countDocuments({ orgId: org._id })).toBe(0)
    expect((await Organization.findById(org._id).lean()).pipelineRev ?? 0).toBe(before)
  })

  it('and with no failure commits the deal and its audit entry', async () => {
    const { org, users } = await seedOrg('Deal commits')
    const actor = { id: String(users.manager._id), orgId: String(org._id), role: 'manager' }
    const deal = await create(actor, { title: 'Committed deal', value: 10 })
    expect(await Deal.countDocuments({ _id: deal._id, orgId: org._id })).toBe(1)
    expect(await ActivityLog.countDocuments({ orgId: org._id })).toBeGreaterThan(0)
  })
})

describe('ownedRecordsService.lockNewOwner', () => {
  it('touches the new owner inside the caller transaction: rolled back, their updatedAt is as before', async () => {
    const { org, users } = await seedOrg('Lock owner')
    const before = (await User.findById(users.member._id).lean()).updatedAt
    await new Promise((r) => setTimeout(r, 15))
    const session = await mongoose.startSession()
    try {
      await expect(
        session.withTransaction(async () => {
          expect(await lockNewOwner(org._id, users.admin._id, users.member._id, session)).toBe(users.member.name)
          throw new Error('roll back')
        }),
      ).rejects.toThrow('roll back')
    } finally {
      await session.endSession()
    }
    expect((await User.findById(users.member._id).lean()).updatedAt.getTime()).toBe(before.getTime())
  })

  it('refuses the removed member themself, and someone of another organisation', async () => {
    const { org, users } = await seedOrg('Lock refuse')
    const { users: elsewhere } = await seedOrg('Lock elsewhere')
    const session = await mongoose.startSession()
    try {
      await expect(lockNewOwner(org._id, users.member._id, users.member._id, session)).rejects.toMatchObject({
        code: 'INVALID_OWNER',
      })
      await expect(lockNewOwner(org._id, users.member._id, elsewhere.owner._id, session)).rejects.toMatchObject({
        code: 'INVALID_OWNER',
      })
    } finally {
      await session.endSession()
    }
  })
})
