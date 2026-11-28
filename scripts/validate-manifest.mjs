// Checks orca-plugin.json: valid JSON, the fields Orca needs, and that the files it points at exist.
// With --tag <tag> (or on a tag build in GitHub Actions) it also checks the tag is v<version>.
//
//   node scripts/validate-manifest.mjs [--tag v1.2.3]
import { existsSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = fileURLToPath(new URL('..', import.meta.url))
const MANIFEST = 'orca-plugin.json'
// semver.org's regex: MAJOR.MINOR.PATCH with optional pre-release and build metadata.
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/

const errors = []
const fail = (message) => errors.push(message)
const isString = (v) => typeof v === 'string' && v.trim() !== ''

function fileExists(field, rel) {
  if (!isString(rel)) return fail(`${field} must be a non-empty string`)
  if (path.isAbsolute(rel) || rel.split(/[/\\]/).includes('..')) return fail(`${field} must be a path inside the plugin: ${rel}`)
  const abs = path.join(root, rel)
  if (!existsSync(abs) || !statSync(abs).isFile()) fail(`${field} points at a missing file: ${rel}`)
}

let manifest
try {
  manifest = JSON.parse(readFileSync(path.join(root, MANIFEST), 'utf8'))
} catch (error) {
  console.error(`${MANIFEST}: ${error.message}`)
  process.exit(1)
}

if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) {
  fail('the manifest must be a JSON object')
} else {
  if (!Number.isInteger(manifest.manifestVersion)) fail('manifestVersion must be an integer')
  if (!isString(manifest.id) || !/^[a-z0-9][a-z0-9.-]*$/.test(manifest.id)) fail('id must be lowercase letters, digits, dots or dashes')
  if (!isString(manifest.name)) fail('name must be a non-empty string')
  if (!isString(manifest.version) || !SEMVER.test(manifest.version)) fail(`version must be semver (got ${JSON.stringify(manifest.version)})`)
  if (!isString(manifest.engines?.orca)) fail('engines.orca must name the Orca versions supported, e.g. ">=1.4.0"')
  if (manifest.main !== undefined) fileExists('main', manifest.main)

  const panels = manifest.contributes?.panels ?? []
  if (!Array.isArray(panels)) fail('contributes.panels must be an array')
  else
    panels.forEach((p, i) => {
      if (!isString(p?.id)) fail(`contributes.panels[${i}].id must be a non-empty string`)
      fileExists(`contributes.panels[${i}].entry`, p?.entry)
    })
  if (manifest.main === undefined && panels.length === 0) fail('the plugin needs a main (worker) or at least one panel')

  if (!Array.isArray(manifest.capabilities)) fail('capabilities must be an array')
  else
    manifest.capabilities.forEach((c, i) => {
      if (!isString(c?.kind)) fail(`capabilities[${i}].kind must be a non-empty string`)
    })
}

// Release builds: the tag must match the version.
const argTag = process.argv.indexOf('--tag')
const tag = argTag !== -1 ? process.argv[argTag + 1] : process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : undefined
if (argTag !== -1 && !isString(tag)) fail('--tag needs a tag name, e.g. --tag v1.2.3')
else if (tag !== undefined && manifest?.version !== undefined && tag !== `v${manifest.version}`) {
  fail(`tag ${tag} does not match ${MANIFEST} version ${manifest.version} (expected v${manifest.version})`)
}

if (errors.length) {
  for (const e of errors) console.error(`${MANIFEST}: ${e}`)
  process.exit(1)
}
console.log(`${MANIFEST}: ${manifest.id}@${manifest.version} is valid${tag ? ` and matches tag ${tag}` : ''}.`)
