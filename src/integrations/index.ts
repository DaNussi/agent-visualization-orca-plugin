// The integrations the worker asks about every tool call, and how their answers are merged.
import type { IntegrationInfo, Op, Touch } from '../protocol'
import { STRENGTH } from '../extract'
import { kubernetes } from './kubernetes/kubernetes'
import { orca } from './orca/orca'
import type { Env, Found, Integration, ToolCall } from './types'

export type { Env, Found, Integration, ToolCall } from './types'

export const INTEGRATIONS: Integration[] = [kubernetes, orca]

export function integrationInfo(): IntegrationInfo[] {
  return INTEGRATIONS.map((i) => i.info)
}

/** One entry per key, keeping the strongest way it was touched. */
function merge(touches: Touch[]): Touch[] {
  const byKey = new Map<string, Op>()
  for (const t of touches) if (STRENGTH[t.op] >= STRENGTH[byKey.get(t.key) ?? 'other']) byKey.set(t.key, t.op)
  return [...byKey].map(([key, op]) => ({ key, op }))
}

/**
 * Ask every integration that recognises the call. One that fails is skipped (and reported
 * through `onError`), so a strange command never loses the call itself.
 */
export async function findResources(call: ToolCall, env: Env, onError?: (id: string, error: unknown) => void): Promise<Found> {
  const resources: Touch[] = []
  const files: Touch[] = []
  for (const integration of INTEGRATIONS) {
    if (!integration.matches(call)) continue
    try {
      const found = await integration.extract(call, env)
      resources.push(...found.resources)
      files.push(...found.files)
    } catch (error) {
      onError?.(integration.info.scheme, error)
    }
  }
  return { resources: merge(resources).slice(0, 40), files: merge(files).slice(0, 40) }
}
