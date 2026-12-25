// Cross-host diagram viewing routes diagram.json reads through ArtifactReadProxy instead of the
// local host, and ProxiedArtifactPreview renders diagram artifacts read-only.

import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DIAGRAM_FILE } from '@shared/diagram/format'
import { ProxiedArtifactPreview } from '@renderer/features/artifacts/proxied-artifact-preview'
import type { ArtifactReadProxy } from '@renderer/features/artifacts/proxy'
import { useDiagram } from '@renderer/features/artifacts/use-diagram'

const SAMPLE_DIAGRAM = JSON.stringify({
  title: 'Flow',
  pages: [
    {
      id: 'p1',
      name: 'Overview',
      nodes: [{ id: 'n1', shape: 'step', text: 'Start' }],
      edges: [],
    },
    {
      id: 'p2',
      name: 'Details',
      nodes: [{ id: 'n2', shape: 'step', text: 'Finish' }],
      edges: [],
    },
  ],
})

const encoder = new TextEncoder()

function DiagramProbe({
  id,
  version,
  proxy,
}: {
  id: string
  version: number
  proxy: ArtifactReadProxy
}) {
  const diagram = useDiagram(id, version, proxy)
  if (!diagram) return <span data-probe="empty" />
  return <span data-probe="loaded">{diagram.diagram.pages.map((p) => p.name).join(',')}</span>
}

const localCalls: Array<{ method: string; params: unknown }> = []
const remoteCalls: Array<{ hostId: string; method: string; params: unknown }> = []

beforeEach(() => {
  localCalls.length = 0
  remoteCalls.length = 0
  const api = window.kettu as unknown as Record<string, unknown>
  api.agents = {
    request: vi.fn(async (method: string, params: unknown) => {
      localCalls.push({ method, params })
      if (method === 'artifacts.file') {
        return { bytes: encoder.encode(SAMPLE_DIAGRAM).buffer, mime: 'application/json' }
      }
      return new Promise(() => {})
    }),
  }
  api.hosts = {
    request: vi.fn(async (hostId: string, method: string, params: unknown) => {
      remoteCalls.push({ hostId, method, params })
      if (method === 'artifacts.file') {
        return { bytes: encoder.encode(SAMPLE_DIAGRAM).buffer, mime: 'application/json' }
      }
      return new Promise(() => {})
    }),
  }
})

afterEach(() => {
  cleanup()
})

describe('cross-host proxied diagram viewing', () => {
  it('routes useDiagram through the proxy home host with target hostId and sessionId', async () => {
    const proxy: ArtifactReadProxy = {
      viaHostId: 'home-host',
      hostId: 'peer-host',
      sessionId: 'bot-sess-1',
    }
    const { container } = render(<DiagramProbe id="art-diag-1" version={2} proxy={proxy} />)

    await waitFor(() => {
      expect(container.querySelector('[data-probe="loaded"]')?.textContent).toBe('Overview,Details')
    })

    expect(localCalls).toEqual([])
    expect(remoteCalls).toHaveLength(1)
    expect(remoteCalls[0]).toMatchObject({
      hostId: 'home-host',
      method: 'artifacts.file',
      params: {
        id: 'art-diag-1',
        version: 2,
        path: DIAGRAM_FILE,
        hostId: 'peer-host',
        sessionId: 'bot-sess-1',
      },
    })
  })

  it('renders a proxied diagram in ProxiedArtifactPreview and switches pages', async () => {
    const proxy: ArtifactReadProxy = {
      viaHostId: 'home-host',
      hostId: 'peer-host',
    }
    const { container, getByRole } = render(
      <ProxiedArtifactPreview
        id="art-diag-2"
        shown={{
          version: 1,
          title: 'Flow',
          type: 'diagram',
          files: 1,
          canvas: null,
          doc: null,
          html: '',
          paths: new Set([DIAGRAM_FILE]),
          sums: null,
          loadFrom: new Map(),
        }}
        title="Flow"
        proxy={proxy}
        file={null}
      />,
    )

    await waitFor(() => {
      const svg = container.querySelector('svg.kdg-picture')
      expect(svg).not.toBeNull()
      expect(svg?.getAttribute('aria-label')).toBe('Overview')
      expect(svg?.textContent).toContain('Start')
    })

    fireEvent.click(getByRole('button', { name: 'Details' }))
    await waitFor(() => {
      const svg = container.querySelector('svg.kdg-picture')
      expect(svg?.getAttribute('aria-label')).toBe('Details')
      expect(svg?.textContent).toContain('Finish')
    })
  })
})
