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
/** @typedef {{ _id: unknown, title: string, value: number, currency: string, status: string }} ListedDeal */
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
 * One stage's rows and count. In one currency the biggest come first. A stage holding several is never ranked across
 * them (500,000 INR is not more than 9,000 USD): the newest are taken instead, grouped by currency.
 * @param {AuthUser} actor
 * @param {string} stageKey
 * @param {string | undefined} ownerId
 * @returns {Promise<{ items: ListedDeal[], total: number, truncated: boolean, currencies: string[] }>}
 */
async function stageRows(actor, stageKey, ownerId) {
  const query = { limit: LIST_DEALS_MAX, stageKey, ...(ownerId ? { ownerId } : {}) }
  let { items, meta } = await deals.list(actor, { ...query, sort: '-value' })
  let total = items.length
  let currencies = items.map((d) => d.currency)
  if (meta.hasMore) {
    // The list has no total of its own: the board service has the column's count and its sum per currency.
    const column = (await board(actor, { ownerId })).stages.find((s) => s.key === stageKey)
    total = column?.count ?? total
    currencies = column?.totals.map((t) => t.currency) ?? currencies
  }
  currencies = [...new Set(currencies)].sort()
  if (currencies.length > 1) {
    if (meta.hasMore) ({ items } = await deals.list(actor, { ...query, sort: '-createdAt' }))
    items = [...items].sort((a, b) => a.currency.localeCompare(b.currency) || b.value - a.value)
  }
  return { items, total, truncated: meta.hasMore, currencies }
}

/**
 * The deals of one stage, through the deals list service the Pipeline page uses.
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
  const { items, total, truncated, currencies } = await stageRows(actor, stage.key, owner?.id)
  const mixed = currencies.length > 1
  const notes = [
    mixed &&
      `These deals are in ${currencies.join(' and ')}. Amounts in different currencies are not compared or added.`,
    truncated && `Only the ${items.length} ${mixed ? 'newest' : 'highest-value'} deals of ${total} are listed.`,
  ].filter(Boolean)
  return {
    stage: clip(stage.label, 60),
    total,
    shown: items.length,
    truncated,
    ...(mixed ? { mixedCurrencies: currencies } : {}),
    ...(notes.length ? { note: notes.join(' ') } : {}),
    deals: items.map((d) => {
      const title = clip(d.title)
      return { ref: refs.add('deal', d._id, title), title, value: d.value, currency: d.currency, status: d.status }
    }),
  }
}
