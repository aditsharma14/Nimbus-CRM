// The demo finds people as the real API does (backend/tests/search.test.js): word beginnings, all words, exact first.
import { beforeEach, describe, expect, it } from 'vitest'

import { server } from '../../tests/server.js'
import { api, setAccessToken } from '../api/client.js'
import { createDemoApi } from './handlers.js'
import { DEMO_ACCOUNTS } from './seed.js'

beforeEach(async () => {
  server.use(...createDemoApi().handlers)
  const login = await api.post('/auth/login', { email: DEMO_ACCOUNTS.manager.email, password: 'x' })
  setAccessToken(login.data.data.accessToken)
})

const names = async (path, params) => (await api.get(path, { params })).data.data.map((r) => r.name)

describe('demo search', () => {
  it.each(['/leads', '/contacts'])('%s: parts of words in either order, and every word has to match', async (path) => {
    await api.post(path, { name: 'Zoya Qureshi' })
    for (const q of ['zoy', 'qur zo']) expect(await names(path, { q })).toEqual(['Zoya Qureshi'])
    expect(await names(path, { q: 'oya' })).toEqual([])
    expect(await names(path, { q: 'zoya nobody' })).toEqual([])
  })

  it.each(['/leads', '/contacts'])('%s: the exact name leads newer partial matches, once', async (path) => {
    await api.post(path, { name: 'Zoya Qureshi' })
    for (let i = 0; i < 4; i += 1) await api.post(path, { name: `Zoya Qureshian ${i}` })
    const first = await api.get(path, { params: { q: 'zoya qureshi', limit: 3 } })
    expect(first.data.data[0].name).toBe('Zoya Qureshi')
    const second = await api.get(path, {
      params: {
        q: 'zoya qureshi',
        limit: 3,
        ...(path === '/leads' ? { cursor: first.data.meta.nextCursor } : { page: 2 }),
      },
    })
    const ids = [...first.data.data, ...second.data.data].map((r) => r._id)
    expect(new Set(ids).size).toBe(5)
    const palette = await api.get('/search', { params: { q: 'zoya qureshi' } })
    expect(palette.data.data[path.slice(1)][0].name).toBe('Zoya Qureshi')
  })
})
