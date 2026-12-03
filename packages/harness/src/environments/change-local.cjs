// This module also runs inside the host's approved command sandbox.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

function changeLocalFile(root, file, revision, destination, maxBytes) {
  const parents = new Set(), locks = [], paths = destination ? [file, destination] : [file]
  let mutated = false
  const checkParents = () => {
    if (fs.realpathSync(root) !== root) throw Error('Workspace changed')
    for (const parent of parents) if (fs.realpathSync(parent) !== parent) throw Error('Workspace directory changed')
  }
  try {
    for (const p of paths) {
      const absolute = path.resolve(root, p)
      if (path.isAbsolute(p) || p.split('/').some(v => !v || v === '.' || v === '..') || !absolute.startsWith(root + path.sep))
        throw Error('Choose a relative workspace file')
      parents.add(path.dirname(absolute))
    }
    checkParents()
    const lockNames = paths.map(p => path.join(root, path.dirname(p), '.roppo-lock-' +
      crypto.createHash('sha256').update(path.basename(p).normalize('NFC').toLowerCase()).digest('hex')))
    for (const lock of [...new Set(lockNames)].sort()) {
      const fd = fs.openSync(lock, 'wx', 0o600)
      locks.push(lock)
      fs.closeSync(fd)
    }
    const source = path.join(root, file), target = destination && path.join(root, destination)
    const fd = fs.openSync(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    try {
      const before = fs.fstatSync(fd, { bigint: true })
      if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(maxBytes)) throw Error('Choose a regular editable text file')
      const bytes = fs.readFileSync(fd)
      if (bytes.includes(0)) throw Error('Choose a UTF-8 text file')
      new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      if (crypto.createHash('sha256').update(bytes).digest('hex') !== revision) throw Error('revision_conflict: Read the current file.')
      const same = stat => stat.dev === before.dev && stat.ino === before.ino
      checkParents()
      const live = fs.lstatSync(source, { bigint: true })
      if (!same(live) || live.ctimeNs !== before.ctimeNs) throw Error('revision_conflict: File changed before commit.')
      if (target) {
        // link is atomic create-if-absent. rename would silently overwrite a concurrent creation.
        try { fs.linkSync(source, target) }
        catch (e) {
          if (e.code === 'EEXIST') throw Error('destination_exists: Choose an unused path.')
          if (e.code === 'EXDEV') throw Error('cross_device: Choose a destination on the same filesystem.')
          throw e
        }
        mutated = true
        try {
          checkParents()
          if (!same(fs.lstatSync(target, { bigint: true })) || !same(fs.lstatSync(source, { bigint: true })))
            throw Error('Workspace changed during move')
          fs.unlinkSync(source)
        } catch (e) {
          // Remove only our own link, and only while the original still exists.
          checkParents()
          if (same(fs.lstatSync(source, { bigint: true })) && same(fs.lstatSync(target, { bigint: true }))) {
            fs.unlinkSync(target)
            mutated = false
          }
          throw e
        }
      } else {
        fs.unlinkSync(source)
        mutated = true
      }
      if (process.platform !== 'win32') for (const parent of parents) {
        const dir = fs.openSync(parent, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW)
        try { fs.fsyncSync(dir) } finally { fs.closeSync(dir) }
      }
      return target ? { moved: file, path: destination, revision } : { deleted: file }
    } finally { fs.closeSync(fd) }
  } catch (error) {
    if (!mutated) error.notExecuted = true
    throw error
  } finally {
    for (const lock of locks.reverse()) fs.unlinkSync(lock)
  }
}
module.exports = { changeLocalFile }
