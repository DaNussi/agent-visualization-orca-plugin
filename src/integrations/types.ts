// What an integration is: it recognises tool calls that touch something outside the file tree
// (a cluster, a database, a cloud) and names what they touched. Integrations run in the worker
// only; the panel gets their IntegrationInfo, which is plain data.
import type { IntegrationInfo, Touch } from '../protocol'

export interface ToolCall {
  tool: string
  input: unknown
  /** The full shell command, when the call ran one. */
  command?: string
  /** Absolute folder the call ran in ('/'-separated), or '' when unknown. */
  cwd: string
}

export interface Found {
  resources: Touch[]
  /** Files it read or wrote along the way (manifests, values files): absolute, or relative to cwd. */
  files: Touch[]
}

/** The little an integration may do outside itself: read local files. Nothing runs commands. */
export interface Env {
  /** A text file's contents, or null when it can't be read (missing, too big, not a file). */
  readText(path: string): Promise<string | null>
  /** Entries of a folder, folders ending in '/', or null when it isn't one. */
  list(dir: string): Promise<string[] | null>
  home: string
  env: Record<string, string | undefined>
}

export interface Integration {
  info: IntegrationInfo
  /** Cheap: is this call worth a closer look? */
  matches(call: ToolCall): boolean
  extract(call: ToolCall, env: Env): Promise<Found>
}
