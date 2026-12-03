import { resultMetadata } from './results.js'

const protocolBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? 'null')

function endsInsideSurrogatePair(text: string, end: number) {
  return (
    end > 0 &&
    end < text.length &&
    /[\uD800-\uDBFF]/.test(text[end - 1]!) &&
    /[\uDC00-\uDFFF]/.test(text[end]!)
  )
}

/** Offsets count UTF-16 units, as in String.slice. Even a one-unit request can read a whole character. */
export function textPage(text: string, offset: number, limit: number) {
  let end = Math.min(text.length, offset + limit)
  if (endsInsideSurrogatePair(text, end)) end += end === offset + 1 ? 1 : -1
  return {
    text: text.slice(offset, end),
    characters: text.length,
    offset,
    nextOffset: end < text.length ? end : null,
  }
}

export type HostedToolResult = {
  success: boolean
  contentItems: { type: 'inputText' | 'inputImage'; text?: string; imageUrl?: string }[]
}

/** A receipt page that would itself become a receipt must advance the original cursor. */
export function fitResourcePage(result: HostedToolResult, byteLimit: number): HostedToolResult {
  if (
    !result.success ||
    result.contentItems.length !== 1 ||
    result.contentItems[0]?.type !== 'inputText' ||
    protocolBytes(result) <= byteLimit
  )
    return result
  let page
  try {
    page = JSON.parse(result.contentItems[0].text ?? '')
  } catch {
    return result
  }
  if (
    typeof page?.text !== 'string' ||
    !Number.isSafeInteger(page.offset) ||
    !Number.isSafeInteger(page.characters)
  )
    return result
  const content: string = page.text
  const whole = (end: number) => (endsInsideSurrogatePair(content, end) ? end - 1 : end)
  const portion = (count: number): HostedToolResult => ({
    success: true,
    contentItems: [
      {
        type: 'inputText',
        text: JSON.stringify({ ...page, text: content.slice(0, count), nextOffset: page.offset + count }),
      },
    ],
  })
  let low = 0,
    high = content.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (protocolBytes(portion(whole(mid))) <= byteLimit) low = mid
    else high = mid - 1
  }
  low = whole(low)
  if (!low)
    return {
      success: false,
      contentItems: [
        { type: 'inputText', text: 'This scope has too little inline tool space for a resource page.' },
      ],
    }
  return portion(low)
}

/** The host assigns a durable reference and checks its authorization whenever a page is opened. */
export async function projectHostedResult<R extends HostedToolResult>(
  result: R,
  inlineBytes: number,
  retain: (result: R) => Promise<string> | string,
  reader: string,
) {
  if (protocolBytes(result) <= inlineBytes) return result
  const resource = await retain(result)
  return {
    success: result.success,
    contentItems: [
      {
        type: 'inputText' as const,
        text: JSON.stringify({
          status: 'retained',
          resultSuccess: result.success,
          resource,
          ...resultMetadata(JSON.stringify(result)),
          notice:
            'Read the original with ' +
            reader +
            ' using resource, offset and limit. Continue from nextOffset.',
        }),
      },
    ],
  }
}
