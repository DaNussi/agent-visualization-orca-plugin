// tsconfig.json extends .orca/types/tsconfig.json, which Orca writes (`orca plugin types .`,
// `orca plugin dev load`) and Git ignores. Where Orca is not installed (CI), this seeds .orca/types
// from the committed snapshot in scripts/orca-types/ so `tsc` can run.
//
//   node scripts/orca-types.mjs            seed .orca/types if it is missing
//   node scripts/orca-types.mjs --update   refresh the snapshot from .orca/types (after `orca plugin types .`)
import { cpSync, existsSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const live = `${root}.orca/types`
const snapshot = `${root}scripts/orca-types`

if (process.argv.includes('--update')) {
  if (!existsSync(`${live}/tsconfig.json`)) {
    console.error('No .orca/types to copy: run `orca plugin types .` first.')
    process.exit(1)
  }
  rmSync(snapshot, { recursive: true, force: true })
  cpSync(live, snapshot, { recursive: true })
  console.log('Updated scripts/orca-types from .orca/types.')
} else if (!existsSync(`${live}/tsconfig.json`)) {
  cpSync(snapshot, live, { recursive: true })
  console.log('Seeded .orca/types from scripts/orca-types (Orca typings snapshot).')
}
