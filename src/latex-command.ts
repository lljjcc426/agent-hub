import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { directSandboxCommand } from './direct-sandbox.ts'

export interface LatexJob {
  entry: string
  accountCache: string
}

export function latexCommand(spec: Parameters<typeof directSandboxCommand>[0] & {
  latex: LatexJob
  commandSandbox: boolean
  network: boolean
}) {
  const script = fileURLToPath(new URL('../bin/latex/build.mjs', import.meta.url))
  if (!spec.commandSandbox) return {command:process.execPath, args:[script]}

  const runtimeModule = fileURLToPath(new URL('../bin/latex/runtime.mjs', import.meta.url))
  const install = fileURLToPath(new URL('../dist/tectonic/', import.meta.url))
  if (spec.network) mkdirSync(spec.latex.accountCache, {recursive:true, mode:0o700})
  // Only trusted launcher paths enter the sandbox shell. The document name travels in the environment.
  const quote = (value:string) => "'" + value.replaceAll("'", "'\\''") + "'"
  return directSandboxCommand({
    ...spec, localFileAccess:false, attachments:[script, runtimeModule, install],
    latexResources:{cache:spec.latex.accountCache, network:spec.network},
    command:'exec ' + quote(process.execPath) + ' ' + quote(script),
  })
}
