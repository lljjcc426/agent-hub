/** Replace only image parts in the provider projection. Keep original tool results for
 * history and recall, including parallel calls and any accompanying text. */
const imageUnavailable = 'The model could not read this image. Tell the user it was unavailable. Do not guess its contents.'

export type ImageSupport = boolean | (() => Promise<boolean | undefined>)

function imagePart(part: any) {
  return part.type === 'input_image' || part.type === 'image_url' || part.type === 'image'
}

export function hasToolImages(messages: any[], from = 0) {
  function contains(part: any): boolean {
    return imagePart(part) || (part.type === 'tool_result' && Array.isArray(part.content) && part.content.some(contains))
  }
  for (let i = from; i < messages.length; i++) {
    const message = messages[i]
    if (message.role === 'tool' && message.images?.length) return true
    const parts = message.type === 'function_call_output' ? message.output : message.role === 'user' ? message.content : null
    if (Array.isArray(parts) && parts.some(contains)) return true
  }
  return false
}

export function omitToolImages(messages: any[], through = messages.length) {
  function parts(items: any[]): any[] {
    return items.map(item => {
      if (item.type === 'tool_result' && Array.isArray(item.content))
        return { ...item, content: parts(item.content) }
      if (imagePart(item)) {
        return { type: item.type === 'input_image' ? 'input_text' : 'text', text: imageUnavailable }
      }
      return item
    })
  }
  return messages.map((message, index) => {
    if (index >= through) return message
    if (message.type === 'function_call_output' && Array.isArray(message.output))
      return { ...message, output: parts(message.output) }
    if (message.role === 'user' && Array.isArray(message.content))
      return { ...message, content: parts(message.content) }
    if (message.role === 'tool' && message.images?.length) {
      const { images, ...text } = message
      return { ...text, content: [text.content, imageUnavailable].filter(Boolean).join('\n') }
    }
    return message
  })
}
