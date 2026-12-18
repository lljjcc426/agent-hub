import {existsSync,statSync} from 'node:fs'
import {homedir} from 'node:os'
import {join, resolve} from 'node:path'

// Never move an installation implicitly. The terminal can create ~/.roppo/terminal
// before the first host launch, so the directory alone is not proof of a new host.
export function personalDirectory(home=homedir()) {
  const current = join(home, '.roppo')
  const previous = join(home, '.agent-hub')
  return !existsSync(join(current, 'config.json')) && existsSync(join(previous, 'config.json'))
    ? previous : current
}

// A terminal profile alone is not a host installation. Prefer a real database,
// then credentials from an installation that has not initialized its store.
export function defaultStateDirectory(base: string, currentName='.roppo', previousName='.superagent') {
  const current = resolve(base, currentName)
  const previous = resolve(base, previousName)
  if (current === previous) return current
  for (const marker of ['state.sqlite', 'access-token']) {
    // Propagate permission errors instead of treating an inaccessible store as absent.
    const has = (dir:string) => statSync(join(dir,marker), {throwIfNoEntry:false}) !== undefined
    const a=has(current), b=has(previous)
    if (a && b) throw Error(`Found ${marker} in both ${current} and ${previous}. Select one explicitly with a stateDir path or an MCP token file.`)
    if (a || b) return a ? current : previous
  }
  return !existsSync(current) && existsSync(previous) ? previous : current
}
