import { createServer } from 'node:http'
import { once } from 'node:events'

// Pass both SSE and JSON through unchanged. Count at the provider boundary so
// a failed request or a retry cannot disappear with an incomplete host ledger.
export async function startMeter(upstream) {
  if (upstream.protocol !== 'http:' || upstream.hostname !== '127.0.0.1') throw Error('Use a dedicated loopback server')
  const entries = []
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return }
    const row = { number: entries.length + 1 }
    entries.push(row)
    const start = performance.now()
    try {
      const parts = []
      for await (const chunk of req) parts.push(chunk)
      const body = Buffer.concat(parts)
      const request = JSON.parse(body)
      row.role = request.messages[0].content.includes('You are a temporary assistant.') ? 'assistant' : 'main'
      const response = await fetch(new URL(req.url, upstream), { method:'POST', body,
        headers:{ 'content-type':'application/json' }, signal:AbortSignal.timeout(150000) })
      row.status = response.status
      const type = response.headers.get('content-type') ?? 'application/json'
      res.writeHead(response.status, { 'content-type':type })
      const received = []
      for await (const chunk of response.body) {
        received.push(chunk)
        if (!res.write(chunk)) await once(res, 'drain')
      }
      const raw = Buffer.concat(received).toString()
      if (!response.ok) row.error = raw.slice(0, 350)
      else {
        const payloads = type.includes('event-stream')
          ? raw.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim())
              .filter(line => line && line !== '[DONE]').map(line => JSON.parse(line))
          : [JSON.parse(raw)]
        for (const p of payloads) {
          if (p.usage) row.usage = p.usage
          if (p.timings) row.timings = p.timings
          if (p.choices?.[0]?.finish_reason) row.finish = p.choices[0].finish_reason
        }
      }
    } catch (e) {
      row.error = String(e.message ?? e)
      if (!res.headersSent) res.writeHead(502)
    } finally { row.elapsedMs = Math.round(performance.now()-start); res.end() }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { baseUrl:'http://127.0.0.1:'+server.address().port+'/v1', entries,
    close:() => new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve())) }
}

export async function clearSlots(upstream) {
  const response = await fetch(new URL('/slots', upstream))
  if (!response.ok) throw Error('Expected enabled llama.cpp slots')
  const slots = await response.json()
  if (!slots.length || slots.some(s => s.is_processing !== false)) throw Error('Benchmark slots must be idle')
  for (const slot of slots) {
    const reset = await fetch(new URL('/slots/'+slot.id+'?action=erase', upstream), {method:'POST'})
    if (!reset.ok) throw Error('Could not clear slot '+slot.id)
    await reset.text()
  }
  return slots.length
}
