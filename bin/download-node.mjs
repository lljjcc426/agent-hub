import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { promisify } from 'node:util'
import { createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'

const transient = new Set([
  'ECONNRESET', 'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
])

// Node fetch and system curl can use different proxy and TLS stacks.
// Use the same URL, reject redirects and leave the SHA-256 gate in place.
async function systemDownload(url, path, limit) {
  const { stdout } = await promisify(execFile)('curl', ['-q', '--proto', '=https', '--http1.1',
    '--fail', '--silent', '--show-error', '--connect-timeout', '15', '--max-time', '180',
    '--retry', '2', '--retry-all-errors', '--retry-max-time', '90', '--max-filesize', String(limit),
    '--output', path, '--write-out', '%{http_code}', url], {timeout: 280_000})
  if (stdout !== '200') throw new Error('Could not download ' + url + ' (HTTP ' + stdout + ')')
  if ((await stat(path)).size > limit) throw new Error('Node.js archive exceeds the size limit')
}

// Each retry truncates the unpublished archive. Leave digest verification and
// atomic publication to the caller; neither is a retryable transport step.
export async function downloadNode(url, path, limit) {
  for (let attempt = 0; ; attempt++) {
    const signal = AbortSignal.timeout(180_000)
    try {
      const response = await fetch(url, { signal, redirect: 'error' })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw Object.assign(new Error('Could not download ' + url + ' (HTTP ' + response.status + ')'), {status:response.status})
      }
      await pipeline(response.body, async function* (chunks) {
        let size = 0
        for await (const chunk of chunks) {
          size += chunk.length
          if (size > limit) throw new Error('Node.js archive exceeds the size limit')
          yield chunk
        }
      }, createWriteStream(path, { mode: 0o600 }), { signal })
      return
    } catch (error) {
      const interrupted = signal.aborted || transient.has(error.cause?.code ?? error.code)
      if (interrupted && attempt >= 2) return systemDownload(url, path, limit)
      if (attempt >= 2 || (!interrupted && ![408, 429, 500, 502, 503, 504].includes(error.status))) throw error
      await delay(1000 * 2 ** attempt)
    }
  }
}
