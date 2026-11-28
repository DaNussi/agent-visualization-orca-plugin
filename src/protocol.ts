// The panel <-> worker contract. src/worker.ts and panel/*.js both follow it.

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
  /** Short human text: the start of a shell command, a URL, a subagent's task. */
  detail?: string
  /** Started in the background: the process keeps running after the call returns. */
  bg?: boolean
  /** Where the call was seen. */
  src?: 'hook' | 'transcript'
  /** Bumped when the call starts or ends; `activity.since` returns calls above a cursor. */
  rev?: number
}

export interface SessionInfo {
  title: string
  running: boolean
}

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
  }
  interface PluginPanelEvents {
    /** Tool calls started and finished since the last batch. */
    'activity.batch': { start: Activity[]; end: ActivityEnd[] }
  }
}
