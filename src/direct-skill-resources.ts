import { lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { skillText } from './capability-data.ts'
import type { SelectedChatSkill } from './chat-skills.ts'
import { withinWorkspace } from './chat-workbench-files.ts'
import { listInput, listPage, readInput, readPage } from './direct-files.ts'

// Pin the directory and manifest that were selected, even if a package manager
// later swaps the bundle at the same path. Changes elsewhere do not affect it.
function identity(root: string) {
  try {
    const file = join(root, 'SKILL.md')
    const directory = lstatSync(root, {bigint: true})
    const manifest = lstatSync(file, {bigint: true})
    if (directory.isDirectory() && manifest.isFile() && manifest.nlink === 1n && realpathSync(file) === file)
      return [directory.dev, directory.ino, manifest.dev, manifest.ino, manifest.ctimeNs].join(':')
  } catch {
    // Removed and unreachable bundles no longer grant access.
  }
}

/** A role gets its own file-backed bundles. A prompt, attachment or tool argument
 * cannot nominate a directory. Inline skills have no filesystem grant. */
export class DirectSkillResources {
  private readonly bundles = new Map<string, {root: string; identity: string}>()

  constructor(skills: readonly SelectedChatSkill[], stateDir: string) {
    if (!skills.some(skill => skill.file)) return
    const state = realpathSync(stateDir)
    for (const {id, file, instructions} of skills) {
      if (!file || !isAbsolute(file) || basename(file) !== 'SKILL.md') continue
      const root = dirname(file)
      if (root === homedir() || root === dirname(root) || root === state || withinWorkspace(root, state)) continue
      // Onboarding can place the user's project inside state/workspace.
      if (withinWorkspace(state, root) && !withinWorkspace(join(state, 'workspace'), root)) continue
      const key = identity(root)
      if (key && skillText(file) === instructions) this.bundles.set(id, {root, identity: key})
    }
  }

  get available() { return this.bundles.size > 0 }

  commandRoots() {
    const roots = new Set<string>()
    for (const bundle of this.bundles.values())
      if (identity(bundle.root) === bundle.identity) roots.add(bundle.root)
    return [...roots]
  }

  instructions(skill: SelectedChatSkill) {
    const root = this.bundles.get(skill.id)?.root
    if (!root) return skill.instructions
    return [
      'Resource directory for skill ' + JSON.stringify(skill.name) + ' is ' + JSON.stringify(root) + '.',
      'Resolve its relative links and scripts there. If available, use direct_list and direct_read with absolute paths. ' +
      'When workspace_shell is available, run scripts by absolute path from the workspace and keep outputs there. Use the project environment for dependencies. ' +
      'Inspect images with view_image when available. Only report steps actually completed.',
      skill.instructions,
    ].join('\n')
  }

  resolve(path: string) {
    if (!isAbsolute(path)) return
    for (const {root, identity: expected} of this.bundles.values()) {
      if (path !== root && !withinWorkspace(root, path)) continue
      if (identity(root) !== expected) throw Error('The selected skill directory changed. Reload the skill.')
      return {root, path: relative(root, path)}
    }
  }

  // Reuse workspace validation (including link checks), pagination and budgets
  // without granting a confined assistant general absolute-file access.
  async read(name: string, args: unknown, signal: AbortSignal) {
    if (!this.available) return
    if (name === 'direct_read') {
      const input = readInput.parse(args)
      const target = this.resolve(input.path)
      if (!target) return
      const page = await readPage(target.root, {...input, path: target.path}, signal)
      return {...page, path: input.path}
    }
    if (name === 'direct_list') {
      const input = listInput.parse(args)
      const target = this.resolve(input.directory)
      if (!target) return
      const page = await listPage(target.root, {...input, directory: target.path}, signal)
      return {...page, files: page.files.map(path => join(target.root, path))}
    }
  }
}
