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
    const downstream = new AbortController()
    res.once('close', () => { if (!res.writableEnded) downstream.abort(Error('Host closed the model request')) })
    try {
      const parts = []
      for await (const chunk of req) parts.push(chunk)
      const body = Buffer.concat(parts)
      const request = JSON.parse(body)
      row.role = request.messages[0].content.includes('You are a temporary assistant.') ? 'assistant' : 'main'
      const response = await fetch(new URL(req.url, upstream), { method:'POST', body,
        headers:{ 'content-type':'application/json' }, signal:AbortSignal.any([downstream.signal,AbortSignal.timeout(150000)]) })
      row.status = response.status
      const type = response.headers.get('content-type') ?? 'application/json'
      res.writeHead(response.status, { 'content-type':type })
      const received = []
      for await (const chunk of response.body) {
        received.push(chunk)
        if (!res.write(chunk)) await once(res, 'drain', {signal:downstream.signal})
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
  const deadline = performance.now()+30000
  let slots
  for (;;) {
    const response = await fetch(new URL('/slots', upstream), {signal:AbortSignal.timeout(5000)})
    if (!response.ok) throw Error('Expected enabled llama.cpp slots')
    slots = await response.json()
    if (!slots.length) throw Error('Expected configured inference slots')
    if (slots.every(s => s.is_processing === false)) break
    if (performance.now() >= deadline) throw Error('Benchmark slots must be idle')
    await new Promise(resolve=>setTimeout(resolve,250))
  }
  for (const slot of slots) {
    const reset = await fetch(new URL('/slots/'+slot.id+'?action=erase', upstream), {method:'POST'})
    if (!reset.ok) throw Error('Could not clear slot '+slot.id)
    await reset.text()
  }
  return slots.length
}
