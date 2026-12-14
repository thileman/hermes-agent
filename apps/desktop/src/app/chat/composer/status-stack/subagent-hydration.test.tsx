import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import * as gateway from '@/store/gateway'
import { _resetSessionOwnerHintsForTests, setSessionOwnerHint } from '@/store/session'
import { $subagentsBySession, pruneFinishedSessionSubagents, upsertSubagent } from '@/store/subagents'

import { ComposerStatusStack } from './index'

vi.stubGlobal(
  'ResizeObserver',
  class {
    disconnect() {}
    observe() {}
    unobserve() {}
  }
)
Element.prototype.animate = vi.fn(() => ({ cancel() {} }) as Animation)
afterEach(() => {
  cleanup()
  $subagentsBySession.set({})
  _resetSessionOwnerHintsForTests()
  vi.restoreAllMocks()
})

it('hydrates the empty owner composer and exposes an extended owner-routed transcript without leaking on session change', async () => {
  const text = '  Full transcript\tline with preserved whitespace  \n\n'.repeat(100)

  const request = vi.spyOn(gateway, 'requestGatewayForAgent').mockImplementation(async (_c, _p, method) => {
    if (method === 'subagent.list') {
      return {
        subagents: [
          { subagent_id: 'worker', goal: 'Recovered work', started_at: 1000, status: 'running', last_tool: 'read_file' }
        ],
        delegations: []
      } as never
    }

    if (method === 'subagent.tail') {
      return { subagent_id: 'worker', available: true, text, truncated: true } as never
    }

    return {} as never
  })

  setSessionOwnerHint('parent', { connectionId: 'remote-owner', profile: 'research' })

  const view = render(
    <MemoryRouter initialEntries={['/settings']}>
      <ComposerStatusStack queue={null} sessionId="parent" />
    </MemoryRouter>
  )

  fireEvent.click(await screen.findByRole('button', { name: /1 Subagent/ }))
  await screen.findByText('Recovered work')
  expect(screen.getByText('Read File')).toBeTruthy()
  expect(request).toHaveBeenCalledWith('remote-owner', 'research', 'subagent.list', { session_id: 'parent' })
  expect($subagentsBySession.get().parent[0].startedAt).toBe(1000000)
  fireEvent.click(screen.getByRole('button', { name: /Recovered work/ }))
  await waitFor(() => expect(document.querySelector('[data-slot="subagent-transcript"]')?.textContent).toContain(text))
  expect(request).toHaveBeenCalledWith('remote-owner', 'research', 'subagent.tail', {
    session_id: 'parent',
    subagent_id: 'worker'
  })
  view.rerender(
    <MemoryRouter initialEntries={['/settings']}>
      <ComposerStatusStack queue={null} sessionId="other" />
    </MemoryRouter>
  )
  expect(document.querySelector('[data-slot="subagent-transcript"]')).toBeNull()
})

it('fills missing workers even when a progress event arrives during the read', async () => {
  let resolve!: (value: unknown) => void
  vi.spyOn(gateway, 'requestGatewayForAgent').mockImplementation(async (_c, _p, method) => {
    if (method === 'subagent.list') {
      return (await new Promise<unknown>(r => {
        resolve = r
      })) as never
    }
    return {} as never
  })
  const rows = Array.from({ length: 10 }, (_, i) => ({
    subagent_id: `worker-${i}`,
    goal: `Worker ${i}`,
    status: 'running',
    tool_count: 1
  }))
  setSessionOwnerHint('parent', { connectionId: 'remote-owner', profile: 'research' })
  for (const row of rows.slice(0, 3)) {
    upsertSubagent('parent', row)
  }
  render(
    <MemoryRouter initialEntries={['/settings']}>
      <ComposerStatusStack queue={null} sessionId="parent" />
    </MemoryRouter>
  )
  await waitFor(() => expect(resolve).toBeTypeOf('function'))
  act(() => upsertSubagent('parent', { ...rows[0], tool_count: 8 }, false, 'subagent.progress'))
  await act(async () => resolve({ subagents: rows, delegations: [] }))
  expect($subagentsBySession.get().parent).toHaveLength(10)
  expect($subagentsBySession.get().parent[0].toolCount).toBe(8)
  expect(await screen.findByRole('button', { name: /10 Subagents/ })).toBeTruthy()
})

it('shows all 15 workers when four retired IDs return under fresh delegations', async () => {
  const rows = Array.from({ length: 15 }, (_, i) => ({
    subagent_id: `worker-${i}`,
    delegation_id: `next-${i}`,
    goal: `Worker ${i}`,
    status: 'running'
  }))
  setSessionOwnerHint('parent', { connectionId: 'remote-owner', profile: 'research' })
  for (const row of rows.slice(0, 11)) {
    upsertSubagent('parent', row)
  }
  for (const row of rows.slice(11)) {
    upsertSubagent('parent', { ...row, delegation_id: 'old', status: 'completed' })
  }
  pruneFinishedSessionSubagents('parent')
  expect($subagentsBySession.get().parent).toHaveLength(11)
  vi.spyOn(gateway, 'requestGatewayForAgent').mockImplementation(
    async (_c, _p, method) => (method === 'subagent.list' ? { subagents: rows, delegations: [] } : {}) as never
  )
  render(
    <MemoryRouter initialEntries={['/settings']}>
      <ComposerStatusStack queue={null} sessionId="parent" />
    </MemoryRouter>
  )
  expect(await screen.findByRole('button', { name: /15 Subagents/ })).toBeTruthy()
})

it('does not resurrect a child completed while the roster snapshot was in flight', async () => {
  let resolve!: (value: unknown) => void
  vi.spyOn(gateway, 'requestGatewayForAgent').mockImplementation(async (_c, _p, method) => {
    if (method === 'subagent.list') {
      return (await new Promise<unknown>(r => {
        resolve = r
      })) as never
    }

    return {} as never
  })
  setSessionOwnerHint('parent', { connectionId: 'remote-owner', profile: 'research' })
  upsertSubagent('parent', { subagent_id: 'worker', goal: 'Finishing work' })
  render(
    <MemoryRouter initialEntries={['/settings']}>
      <ComposerStatusStack queue={null} sessionId="parent" />
    </MemoryRouter>
  )
  await waitFor(() => expect(resolve).toBeTypeOf('function'))
  act(() => upsertSubagent('parent', { subagent_id: 'worker', status: 'completed' }, false, 'subagent.complete'))
  await act(async () =>
    resolve({ subagents: [{ subagent_id: 'worker', goal: 'Finishing work', status: 'running' }], delegations: [] })
  )
  expect(screen.queryByText('Finishing work')).toBeNull()
  expect($subagentsBySession.get().parent[0].status).toBe('completed')
})
