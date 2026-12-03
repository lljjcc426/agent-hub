import { createHash } from 'node:crypto'

export const digest = (text: Buffer | string) => createHash('sha256').update(text).digest('hex')

export async function openTokenizer(address: string) {
  const url = new URL(address)
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw Error('Use a local tokenizer')
  const local = async (path: string, body?: object) => {
    const response = await fetch(new URL(path, url), {
      ...(body && {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) throw Error('Tokenizer error ' + response.status)
    return response.json()
  }
  const [models, props] = await Promise.all([local('/v1/models'), local('/props')])
  const model = models.data[0]
  const tokenizer = {
    model: model.id,
    vocabularySize: model.meta?.n_vocab,
    build: props.build_info,
    addSpecial: false,
  }
  const count = async (content: string): Promise<number> => {
    const { tokens } = await local('/tokenize', { content, add_special: false })
    if (!Array.isArray(tokens)) throw Error('Tokenizer did not return tokens')
    return tokens.length
  }
  return { tokenizer, count }
}
