// The panel <-> worker contract. src/worker.ts and panel/*.js both follow it.
import type { JsonValue } from 'orca'

/** What a tool call did to the files it names. */
export type Op = 'read' | 'edit' | 'write' | 'delete' | 'search' | 'exec' | 'other'

/** One tool call an agent made. */
export interface Activity {
  /** callId when the agent gives one, else generated. */
  id: string
  /** ms epoch when the call started. */
  t: number
  /** ms epoch when it finished; absent while it runs. */
  end?: number
  /** Agent kind, e.g. "claude", "codex". */
  agent: string
  terminalId?: string
  /** Agent session id (from transcripts): names the agent when there is no terminal. */
  sessionId?: string
  /** Subagent id when the call came from a subagent's transcript. */
  subagent?: string
  workspaceId: string | null
  /** Workspace folder the files sit in ('/'-separated), or '' when unknown. */
  root: string
  /** Workspace display name, or '' when unknown. */
  ws: string
  tool: string
  op: Op
  /** Paths relative to `root` ('/'-separated); absolute when outside every workspace. */
  files: string[]
  /** Per file, how it is touched, when files differ (a command that reads one and writes another). */
  ops?: Op[]
  /**
   * Things outside the file tree the call touched, such as Kubernetes objects, found by the
   * integrations in src/integrations. Keys look like `k8s:minikube/prod/Deployment/api`.
   */
  resources?: Touch[]
  /** Short human text: the start of a shell command, a URL, a subagent's task. */
  detail?: string
  /** Started in the background: the process keeps running after the call returns. */
  bg?: boolean
  /** Where the call was seen. */
  src?: 'hook' | 'transcript'
  /** Bumped when the call starts or ends; `activity.since` returns calls above a cursor. */
  rev?: number
}

/** One thing a call touched, and how. */
export interface Touch {
  /** `scheme:root/…/name`: the part before the first '/' is the island it is drawn on. */
  key: string
  op: Op
}

/** How the panel draws one integration's resources. Data only: no integration code reaches the panel. */
export interface IntegrationInfo {
  /** Key prefix, e.g. 'k8s'. */
  scheme: string
  label: string
  /** One character shown before island names. */
  icon: string
  color: string
  /** What each level of a key is called, root first, e.g. ['cluster', 'namespace', 'kind', 'name']. */
  levels: string[]
  /** Colours for the kinds worth telling apart (the level just above the name). */
  kinds?: Record<string, string>
}

export interface SessionInfo {
  title: string
  running: boolean
  /** The workspace Orca's Agent Session History ties the session to, when it knows one. */
  workspaceId?: string
}

/** How `agent.open` showed an agent: its terminal, only its workspace, or not at all. */
export type OpenResult = { shown: 'terminal' | 'workspace' | 'none'; reason?: string }

export interface ActivityEnd {
  id: string
  t: number
}

export interface WorkspaceInfo {
  id: string
  name: string
  path: string
}

declare module 'orca' {
  interface PluginRequests {
    'activity.history': {
      /** The newest calls; keep `limit` small (answers are capped at 1 MiB), page with activity.since. */
      input: { limit?: number }
      output: { events: Activity[]; now: number; rev: number; sessions: Record<string, SessionInfo> }
    }
    /** Calls started or finished since cursor `rev`, plus titles of recently active sessions. */
    'activity.since': {
      input: { rev: number }
      output: { events: Activity[]; now: number; rev: number; more: boolean; sessions: Record<string, SessionInfo> }
    }
    'activity.clear': { output: { ok: true } }
    'tree.get': { input: { root: string }; output: { files: string[]; truncated: boolean; error?: string } }
    'workspaces.get': { output: { workspaces: WorkspaceInfo[] } }
    /** The plugin's options (see contributes.settings), for the pop-out window. */
    'settings.read': { output: { values: Record<string, JsonValue> } }
    'settings.write': { input: { key: string; value: boolean | number | string }; output: { ok: true } }
    /** How to draw the resources each integration reports. */
    'integrations.list': { output: { integrations: IntegrationInfo[] } }
    /**
     * Bring an agent's conversation to the front: focus its terminal (looked up by session when
     * only the session is known), or else show the workspace it works in.
     */
    'agent.open': { input: { terminalId?: string; sessionId?: string; workspaceId?: string }; output: OpenResult }
    /** The address of the panel served to a browser window of its own (see popout.ts). */
    'window.popout': { input: Record<string, never>; output: { url: string } }
  }
  interface PluginPanelEvents {
    /** Tool calls started and finished since the last batch. */
    'activity.batch': { start: Activity[]; end: ActivityEnd[] }
  }
}
