import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { posix as path } from 'node:path'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'

// Compare exact Git paths even on case-insensitive developer filesystems.
const files = new Set(execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean))
const directories = new Set(['.'])
const anchors = new Map()
const links = []
const parser = unified().use(remarkParse).use(remarkGfm)
const label = node => node.value ?? node.alt ?? node.children?.map(label).join('') ?? ''
for (const file of files) {
  for (let dir = path.dirname(file); dir !== '.'; dir = path.dirname(dir)) directories.add(dir)
  if (!/\.md$/i.test(file)) continue
  const ids = new Set()
  anchors.set(file, ids)
  function visit(node) {
    if (node.type === 'heading') {
      const base = label(node).trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '').replaceAll(' ', '-')
      let id = base
      for (let i = 1; ids.has(id); i++) id = base + '-' + i
      ids.add(id)
    }
    const record = url => links.push({ file, line: node.position.start.line, url })
    if (node.url) record(node.url)
    if (node.type === 'html') {
      for (const [, key, raw] of node.value.matchAll(/\s(href|src|srcset|id|name)=["']([^"']+)["']/gi)) {
        if (key === 'id' || key === 'name') ids.add(raw)
        else if (key === 'srcset') raw.split(',').forEach(item => record(item.trim().split(/\s/)[0]))
        else record(raw)
      }
    }
    node.children?.forEach(visit)
  }
  visit(parser.parse(readFileSync(file, 'utf8')))
}
let checked = 0
for (const { file, line, url } of links) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) continue
  const [location, anchor] = url.split('#')
  const source = decodeURIComponent(location.split('?')[0])
  const target = source ? path.join(source.startsWith('/') ? '.' : path.dirname(file), source).replace(/\/$/, '') : file
  checked++
  if ((!files.has(target) && !directories.has(target)) ||
      (anchor && anchors.has(target) && !anchors.get(target).has(decodeURIComponent(anchor)))) {
    console.error(file + ':' + line + ' unresolved local link ' + url)
    process.exitCode = 1
  }
}
console.log('Checked %d local links in %d Markdown files.', checked, anchors.size)
