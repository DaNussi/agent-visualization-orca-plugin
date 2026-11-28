// The worker loads these Node built-ins lazily (see listTree); typed loosely on purpose so the
// plugin needs no @types/node.
declare module 'node:fs'
declare module 'node:path'
declare module 'node:child_process'
declare module 'node:os'
declare module 'node:http'
declare module 'node:crypto'
