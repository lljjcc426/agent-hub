import { AsyncLocalStorage } from 'node:async_hooks'
import { appendFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'

export const roles = new AsyncLocalStorage()
const forward = globalThis.fetch
let sequence = 0
globalThis.fetch = async function measured(input, init) {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
  if (!process.env.WIRE_LOG || url.pathname !== '/v1/chat/completions') return forward(input, init)
  if (url.hostname !== '127.0.0.1') throw Error('Experiment requires a local model endpoint')
  const number = ++sequence
  const role = roles.getStore() ?? 'parent'
  const request = JSON.parse(init.body)
  const start = performance.now()
  let reply = null, status = null, error = null
  try {
    const response = await forward(input, init)
    status = response.status
    reply = await response.clone().json()
    return response
  } catch (e) {
    error = String(e)
    throw e
  } finally {
    appendFileSync(process.env.WIRE_LOG, JSON.stringify({ number, role, status, request, reply, error,
      elapsedMs: Math.round(performance.now() - start) }) + '\n')
  }
}
