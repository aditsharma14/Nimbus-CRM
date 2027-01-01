// The save-conflict table names people and companies on both sides, never by id, on every form that has them.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { describe, expect, it } from 'vitest'

import { makeMember, makeUser } from '../../tests/factories.js'
import { renderWithProviders } from '../../tests/render.jsx'
import { API, fail, ok, page, server } from '../../tests/server.js'
import CompaniesPage from './companies/CompaniesPage.jsx'
import ContactsPage from './contacts/ContactsPage.jsx'
import PipelinePage from './deals/PipelinePage.jsx'
import LeadsPage from './leads/LeadsPage.jsx'

const OWNER = makeUser('owner')
const MIA = makeMember('member', { name: 'Mia Member' })
const ADMIN = makeMember('admin')
const COMPANIES = [
  { _id: '60b000000000000000000001', name: 'Acme' },
  { _id: '60b000000000000000000002', name: 'Globex' },
  { _id: '60b000000000000000000003', name: 'Initech' },
]
const [ACME, GLOBEX] = COMPANIES
const BASE = { _id: 'r1', ownerId: OWNER.id, updatedAt: '2026-10-01T00:00:00.000Z' }

const PAGES = [
  { noun: 'lead', Page: LeadsPage, path: 'leads', record: { name: 'Big one', status: 'new', companyId: ACME } },
  {
    noun: 'deal',
    Page: PipelinePage,
    path: 'deals',
    record: { title: 'Big one', value: 1, currency: 'USD', stageKey: 'new', contactIds: [], companyId: ACME },
  },
  { noun: 'contact', Page: ContactsPage, path: 'contacts', record: { name: 'Big one', companyId: ACME } },
  { noun: 'company', Page: CompaniesPage, path: 'companies', record: { name: 'Big one' } },
]

/** Saves the record with a new owner (and company); someone else got there first with `theirs`. */
async function conflictOn({ noun, Page, path, record }, theirs) {
  const mine = { ...BASE, ...record }
  server.use(
    http.get(`${API}/org/members`, () => ok([makeMember('owner'), MIA, ADMIN])),
    http.get(`${API}/notes`, () => page([])),
    http.get(`${API}/org/pipeline-stages`, () => ok([{ key: 'new', label: 'New', order: 0 }])),
    http.get(`${API}/companies`, () => page(path === 'companies' ? [mine] : COMPANIES)),
    // Before the company-name read: on the Companies page both match, and the record itself must win.
    http.get(`${API}/${path}/:id`, () => ok({ ...mine, ...theirs, updatedAt: '2026-10-02T00:00:00.000Z' })),
    http.get(`${API}/companies/:id`, ({ params }) => ok(COMPANIES.find((c) => c._id === params.id) ?? mine)),
    http.get(`${API}/${path}`, () => page([mine])),
    http.patch(`${API}/${path}/:id`, () => fail(409, 'STALE_SAVE', 'Someone else saved this first.')),
  )
  const user = userEvent.setup()
  renderWithProviders(<Page />, { session: OWNER })
  await user.click(await screen.findByRole('cell', { name: 'Big one' }))
  const dialog = within(await screen.findByRole('dialog', { name: `Edit ${noun}` }))
  const choose = async (label, name) => {
    await user.click(dialog.getByRole('combobox', { name: label }))
    await user.click(await screen.findByRole('option', { name }))
  }
  await choose('Owner', 'Mia Member')
  if (record.companyId) await choose('Company', 'Initech')
  await user.click(dialog.getByRole('button', { name: 'Save' }))
  return async (label, expected) => {
    const row = await dialog.findByRole('row', { name: new RegExp(`^${label}`) })
    await waitFor(() =>
      expect(
        within(row)
          .getAllByRole('cell')
          .map((c) => c.textContent),
      ).toEqual([label, ...expected]),
    )
  }
}

describe.each(PAGES)('a save conflict on a $noun', (form) => {
  const company = form.record.companyId ? { companyId: GLOBEX } : {}

  it('names the owner on both sides', async () => {
    const row = await conflictOn(form, { ownerId: ADMIN._id, ...company })
    await row('Owner', ['Mia Member', 'The admin'])
  })

  it('says "Unknown member" for an owner who has left', async () => {
    const row = await conflictOn(form, { ownerId: '60a0000000000000000000ff', ...company })
    await row('Owner', ['Mia Member', 'Unknown member'])
  })
})

describe.each(PAGES.filter((form) => form.record.companyId))('a save conflict on a $noun', (form) => {
  it('names the company on both sides', async () => {
    const row = await conflictOn(form, { ownerId: ADMIN._id, companyId: GLOBEX })
    await row('Company', ['Initech', 'Globex'])
  })
})
