// A decoded chunk can end in the middle of a line. Keep at most one chunk plus
// the query's overlap in memory, even when a generated file has no newlines.
export async function* textParts(chunks: AsyncIterable<string> | Iterable<string>) {
  let line = 1
  for await (const chunk of chunks) {
    let start = 0
    while (start < chunk.length) {
      const newline = chunk.indexOf('\n', start)
      if (newline === -1) {
        yield { line, text: chunk.slice(start), newline: false }
        break
      }
      yield { line, text: chunk.slice(start, newline), newline: true }
      line++
      start = newline + 1
    }
  }
}

export async function linePage(
  chunks: AsyncIterable<string> | Iterable<string>,
  size: number,
  startLine: number,
  lineCount: number,
  byteLimit: number
) {
  let offset = 0,
    text = '',
    remaining = byteLimit
  for await (const part of textParts(chunks)) {
    const str = part.text + (part.newline ? '\n' : '')
    const length = Buffer.byteLength(str)
    if (part.line < startLine) {
      offset += length
      continue
    }
    if (length > remaining) {
      const slice = Buffer.from(str).subarray(0, remaining)
      const prefix = new TextDecoder('utf-8', { ignoreBOM: true }).decode(slice, { stream: true })
      return {
        text: text + prefix,
        startLine,
        nextLine: null,
        nextOffset: offset + Buffer.byteLength(prefix),
        truncatedLine: true
      }
    }
    text += str
    remaining -= length
    offset += length
    if (part.newline && (part.line - startLine + 1 === lineCount || remaining === 0))
      return {
        text,
        startLine,
        nextLine: offset < size ? part.line + 1 : null,
        nextOffset: offset < size ? offset : null
      }
  }
  return { text, startLine, nextLine: null, nextOffset: null }
}

export async function searchText(
  chunks: AsyncIterable<string> | Iterable<string>,
  query: string,
  skipLines: number,
  count: number,
  options?: { match(line: string): number; radius: number }
) {
  if (options) return searchLines(chunks, skipLines, count, options.match, options.radius)
  const matches: { line: number; text: string }[] = []
  let tail = '',
    snippet: string | undefined,
    wanted = 0,
    lastLine = 0,
    nextLine = 0
  const finish = (line: number) => {
    if (snippet !== undefined) matches.push({ line, text: snippet })
    tail = ''
    snippet = undefined
  }
  for await (const part of textParts(chunks)) {
    lastLine = part.line
    if (part.line <= skipLines) continue
    if (matches.length === count) {
      nextLine ||= part.line - 1
      continue // Validate the remaining bytes before publishing matches from this file.
    }
    if (snippet !== undefined) {
      snippet += part.text.slice(0, wanted - snippet.length)
    } else {
      const window = tail + part.text
      const at = window.indexOf(query)
      if (at >= 0) {
        const left = Math.max(0, at - 90)
        wanted = at - left + Math.max(180, query.length)
        snippet = window.slice(left, left + wanted)
      } else {
        tail = window.slice(-(90 + query.length - 1))
      }
    }
    if (part.newline) finish(part.line)
  }
  if (snippet !== undefined) finish(lastLine)
  return { matches, nextLine }
}


async function searchLines(chunks: AsyncIterable<string> | Iterable<string>, skip: number, count: number,
  match: (line: string) => number, radius: number) {
  type Hit = { line: number; text: string; before?: string[]; after?: string[] }
  const matches: Hit[] = [], previous: string[] = []
  let line = '', last = 0, nextLine = 0
  const finish = (n: number) => {
    const clipped = Array.from(line.slice(0, 320)).slice(0, 160).join('')
    if (radius) {
      for (let i = matches.length - 1; i >= 0 && n - matches[i]!.line <= radius; i--) matches[i]!.after!.push(clipped)
    }
    if (n > skip && !nextLine) {
      const at = match(line)
      if (at >= 0) {
        if (matches.length === count) nextLine = n - 1
        else {
          const start = Math.max(0, at - 60)
          matches.push({ line: n, text: Array.from(line.slice(start, start + 350)).slice(0, 200).join(''),
            ...(radius ? { before: [...previous], after: [] } : {}) })
        }
      }
    }
    if (radius) { previous.push(clipped); if (previous.length > radius) previous.shift() }
    line = ''
  }
  for await (const part of textParts(chunks)) {
    last = part.line
    line += part.text
    if (line.length > 1024 * 1024) throw Error('Regex and context search require lines no longer than 1 MiB')
    if (part.newline) finish(last)
  }
  if (line) finish(last)
  return { matches, nextLine }
}
