// @ts-check
// The agent's read tools: they run as the user, through the same scoped queries as the routes, and number what they return.
import * as activities from './activitiesService.js'
import { clip, day, need, resolve } from './agentToolSupport.js'
import { board } from './dealBoardService.js'
import * as deals from './dealsService.js'
import * as insights from './insightsService.js'
import { crud as leads } from './leadsService.js'
import { listMembers } from './orgAdminService.js'
import { stageGroups } from './stageTotalsService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {import('./agentToolSupport.js').RecordType} RecordType */

/**
 * @param {AuthUser} actor
 * @param {import('./agentToolSupport.js').RefTable} refs
 * @param {{ query: string, types?: RecordType[] }} args
 * @returns {Promise<{ ref: number, type: RecordType, title: string }[]>}
 */
export async function searchRecords(actor, refs, args) {
  need(actor, 'read')
  const found = await insights.search(String(actor.orgId), args.query, 5)
  const wanted = args.types ?? ['lead', 'deal', 'contact', 'company']
  /** @type {{ ref: number, type: RecordType, title: string }[]} */
  const out = []
  /** @type {[RecordType, { _id: unknown, name?: string | null, title?: string | null }[]][]} */
  const groups = [
    ['lead', found.leads],
    ['deal', found.deals],
    ['contact', found.contacts],
    ['company', found.companies],
  ]
  for (const [type, rows] of groups) {
    if (!wanted.includes(type)) continue
    for (const row of rows) {
      const title = clip(row.name ?? row.title)
      out.push({ ref: refs.add(type, row._id, title), type, title })
    }
  }
  return out
}

/**
 * @param {AuthUser} actor
 * @param {import('./agentToolSupport.js').RefTable} refs
 * @param {{ ref: number }} args
 * @returns {Promise<Record<string, unknown> | Record<string, unknown>[]>}
 */
export async function getLead(actor, refs, args) {
  need(actor, 'read')
  const row = resolve(refs, args.ref, ['lead'])
  const lead = await leads.getById(actor, row.id)
  return {
    ref: args.ref,
    type: 'lead',
    title: clip(lead.name),
    status: lead.status,
    score: lead.score ?? null,
    source: lead.source ? clip(lead.source, 60) : null,
    createdAt: day(lead.createdAt),
  }
}

/**
 * @param {AuthUser} actor
 * @param {import('./agentToolSupport.js').RefTable} refs
 * @param {{ ref: number }} args
 * @returns {Promise<Record<string, unknown> | Record<string, unknown>[]>}
 */
export async function getDeal(actor, refs, args) {
  need(actor, 'read')
  const row = resolve(refs, args.ref, ['deal'])
  const deal = await deals.getById(actor, row.id)
  return {
    ref: args.ref,
    type: 'deal',
    title: clip(deal.title),
    stage: deal.stageKey,
    status: deal.status,
    value: deal.value,
    currency: deal.currency,
    createdAt: day(deal.createdAt),
  }
}

/**
 * @param {AuthUser} actor
 * @param {import('./agentToolSupport.js').RefTable} refs
 * @param {{ ref: number }} args
 * @returns {Promise<Record<string, unknown> | Record<string, unknown>[]>}
 */
export async function listActivities(actor, refs, args) {
  need(actor, 'read')
  const row = resolve(refs, args.ref, ['lead', 'deal', 'contact', 'company'])
  const { items } = await activities.list(actor, { page: 1, limit: 10, entityType: row.type, entityId: row.id })
  return items.map((a) => ({
    type: a.type,
    title: clip(a.title),
    status: a.status,
    due: day(a.dueDate ?? a.startAt),
  }))
}

/**
 * @param {AuthUser} actor
 * @returns {Promise<Record<string, unknown>>}
 */
export async function pipelineSummary(actor) {
  need(actor, 'read')
  const [{ stages }, groups] = await Promise.all([deals.pipelineOf(actor.orgId), stageGroups(actor.orgId)])
  return {
    stages: stages.map((s) => {
      const mine = groups.filter((g) => g._id.stageKey === s.key)
      return {
        key: s.key,
        name: clip(s.label, 60),
        count: mine.reduce((n, g) => n + g.count, 0),
        value: mine.map((g) => ({ currency: g._id.currency, total: g.value })),
      }
    }),
  }
}

export const LIST_DEALS_MAX = 20

/**
 * The member a person means by a name: "me", a full name, or the start of it ("Priya" for "Priya Shah"). Names never go
 * back to the model.
 * @param {AuthUser} actor
 * @param {string} wanted
 * @returns {Promise<{ id: string } | { found: false, reason: string }>}
 */
async function ownerNamed(actor, wanted) {
  const said = wanted.trim().toLowerCase()
  if (['me', 'my', 'mine', 'myself'].includes(said)) return { id: String(actor.id) }
  const members = await listMembers(String(actor.orgId))
  const full = members.filter((m) => m.name.toLowerCase() === said)
  const matches = full.length ? full : members.filter((m) => m.name.toLowerCase().startsWith(`${said} `))
  if (matches.length === 1) return { id: String(matches[0]?._id) }
  const name = clip(wanted, 60)
  return {
    found: false,
    reason: matches.length
      ? `More than one member is called "${name}". Ask for the full name.`
      : `No member of your organization is called "${name}".`,
  }
}

/**
 * The deals of one stage, highest value first, through the deals list service the Pipeline page uses. The list has no
 * total of its own, so a cut-short one takes the count from the board service (the column headings' numbers).
 * @param {AuthUser} actor
 * @param {import('./agentToolSupport.js').RefTable} refs
 * @param {{ stage: string, owner?: string }} args
 * @returns {Promise<Record<string, unknown>>}
 */
export async function listDeals(actor, refs, args) {
  need(actor, 'read')
  const { stages } = await deals.pipelineOf(actor.orgId)
  const wanted = args.stage.trim().toLowerCase()
  const stage =
    stages.find((s) => s.key.toLowerCase() === wanted) ?? stages.find((s) => s.label.toLowerCase() === wanted)
  if (!stage)
    return {
      found: false,
      reason: `There is no stage called "${clip(args.stage, 60)}".`,
      stages: [...stages].sort((a, b) => a.order - b.order).map((s) => clip(s.label, 60)),
    }
  const owner = args.owner ? await ownerNamed(actor, args.owner) : undefined
  if (owner && !('id' in owner)) return owner
  const ownerId = owner?.id
  const { items, meta } = await deals.list(actor, {
    limit: LIST_DEALS_MAX,
    sort: '-value',
    stageKey: stage.key,
    ...(ownerId ? { ownerId } : {}),
  })
  let total = items.length
  if (meta.hasMore) {
    const columns = await board(actor, { ownerId })
    total = columns.stages.find((s) => s.key === stage.key)?.count ?? total
  }
  return {
    stage: clip(stage.label, 60),
    total,
    shown: items.length,
    truncated: meta.hasMore,
    ...(meta.hasMore ? { note: `Only the ${items.length} highest-value deals of ${total} are listed.` } : {}),
    deals: items.map((d) => {
      const title = clip(d.title)
      return { ref: refs.add('deal', d._id, title), title, value: d.value, currency: d.currency, status: d.status }
    }),
  }
}
