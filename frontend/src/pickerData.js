// What the pickers and the lists need to name an owner or a linked record: the org's members (one shared request) and the id
// of a value that may be a populated reference.
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'

import { api } from './api/client.js'

/** The id of a value that is a record (a populated reference), or an id already. */
export const idOf = (value) => (value && typeof value === 'object' ? String(value._id ?? '') : (value ?? ''))

/** The org's members, one request shared by every picker and list that names an owner. */
export function useMembers() {
  return useQuery({
    queryKey: ['org', 'members'],
    queryFn: async () => (await api.get('/org/members')).data.data,
    staleTime: 60_000,
  })
}

/** `{ [memberId]: name }` for showing an owner in a list. */
export function useMemberNames() {
  const { data } = useMembers()
  return useMemo(() => Object.fromEntries((data ?? []).map((m) => [String(m._id), m.name])), [data])
}

const PEOPLE = new Set(['ownerId', 'assigneeId'])
const isId = (text) => /^[a-f0-9]{24}$/i.test(text)

/**
 * The names behind the references in a save conflict, so neither side shows an id. A side may arrive as a name already (a
 * populated record). An id nobody in the org has is a removed member.
 * @param {Record<string, unknown>} mine The changed fields as sent: the company the user picked is only an id there.
 * @returns {(field: string, text: string) => string | undefined} undefined for any other field.
 */
export function useDescribeReferences(mine) {
  const names = useMemberNames()
  const companyId = typeof mine.companyId === 'string' ? mine.companyId : ''
  const { data: company, isLoading } = useQuery({
    queryKey: ['companies', 'name', companyId],
    enabled: Boolean(companyId),
    queryFn: async () => (await api.get(`/companies/${companyId}`)).data.data,
  })
  return (field, text) => {
    if (PEOPLE.has(field)) return names[text] ?? (isId(text) ? 'Unknown member' : text)
    if (field !== 'companyId') return undefined
    if (!isId(text)) return text
    if (text === company?._id) return company.name
    return isLoading ? '…' : 'Unknown company'
  }
}
