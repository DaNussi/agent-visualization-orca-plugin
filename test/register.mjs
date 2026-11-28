// Lets plain Node run the worker tests without Orca installed (CI). `orca plugin test` does the
// same job with Orca's own files; here:
//   - `orca/testing` resolves to ./orca-testing.mjs, a small stand-in for Orca's test kit;
//   - extensionless relative imports ('./extract') resolve to the `.ts` file, as Orca resolves them;
//   - `.ts` files are transpiled with TypeScript's transpileModule (no type check), since Node's
//     own type stripping rejects constructor parameter properties (src/transcripts.ts uses them).
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const SHIM = new URL('./orca-testing.mjs', import.meta.url).href
const TS_FILE = /\.(c|m)?tsx?$/

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'orca/testing') return { url: SHIM, shortCircuit: true }
    const relative = specifier.startsWith('./') || specifier.startsWith('../')
    if (relative && context.parentURL?.startsWith('file:') && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      for (const ext of ['.ts', '.tsx', '/index.ts']) {
        const url = new URL(specifier + ext, context.parentURL)
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (!url.startsWith('file:') || !TS_FILE.test(new URL(url).pathname) || url.includes('/node_modules/')) return nextLoad(url, context)
    const file = fileURLToPath(url)
    const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
      fileName: file,
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        isolatedModules: true,
        sourceMap: false,
        inlineSourceMap: true,
        inlineSources: true
      }
    })
    return { format: 'module', source: outputText, shortCircuit: true }
  }
})
