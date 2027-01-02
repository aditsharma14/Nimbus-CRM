// The agent's tool list is shared with the AI service: both are checked against contracts/agent-tools.json.
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { toolArgs } from '../src/schemas/agent.js'
import { TOOL_NAMES } from '../src/services/agentToolsService.js'

const contract = JSON.parse(readFileSync(new URL('../../contracts/agent-tools.json', import.meta.url), 'utf8'))

describe('the agent tool contract', () => {
  it('names the tools Express can run', () => {
    expect([...TOOL_NAMES].sort()).toEqual(Object.keys(contract).sort())
    expect(Object.keys(toolArgs).sort()).toEqual(Object.keys(contract).sort())
  })

  it('names each tool’s arguments, "?" for the ones that may be left out', () => {
    for (const [tool, args] of Object.entries(contract)) {
      const shape = Object.entries(toolArgs[tool].shape).map(([name, field]) =>
        field.safeParse(undefined).success ? `${name}?` : name,
      )
      expect(shape.sort(), tool).toEqual([...args].sort())
    }
  })
})
