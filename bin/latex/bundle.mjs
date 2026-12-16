import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { cached, download, DownloadError, publish, sha256, verifiedDownload } from './download.mjs'

// Tectonic 0.17.0, default bundle v33. Pin the resolved archive to prevent
// mixing ranges across relay updates. Keep its full index for later extra packages.
const archive = 'https://data1b.fullyjustified.net/tlextras-2022.0r0.tar'
const bundle = '6ffe055852f8faf66c0acbe1a7fb27f87b869a90bad1204f3bf4d9683f597c7c'
const mapping = 'https,58,,47,,47,relay.fullyjustified.net,47,default_bundle_v33.tar'

export function planRanges(index, manifest, available) {
  const wanted = new Map()
  for (const line of manifest.trim().split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})  ([a-zA-Z0-9][a-zA-Z0-9_.-]*)$/.exec(line)
    if (!match || wanted.has(match[2])) throw Error('Invalid Tectonic seed manifest')
    wanted.set(match[2], match[1])
  }
  const ranges = []
  for (const line of index.split('\n')) {
    const [name, offset, length] = line.split(' ')
    const digest = wanted.get(name)
    if (!digest) continue
    wanted.delete(name)
    if (available(name, digest)) continue
    const start = Number(offset), end = start + Number(length)
    if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(end) || end <= start)
      throw Error('Invalid Tectonic index entry: ' + name)
    // Coalesce adjacent members of the 2.9 GB tar without fetching unrelated packages.
    const last = ranges.at(-1)
    if (!last || start < last.end || start - last.end > 256 * 1024 || end - last.start > 8 * 1024 * 1024)
      ranges.push({start, end, files:[]})
    const range = ranges.at(-1)
    range.end = end
    range.files.push({name, digest, start, end})
  }
  if (wanted.size) throw Error('Missing Tectonic index entry: ' + wanted.keys().next().value)
  return ranges
}

export async function fetchRanges(ranges, read, save) {
  let failure
  const pending = new Set(ranges)
  const queue = pending.values()
  async function worker(iterator, serial) {
    try {
      while (!failure) {
        const {value: range, done} = iterator.next()
        if (done) return
        const body = await read(range, serial)
        if (body.length !== range.end - range.start) throw Error('Unexpected Tectonic range length')
        for (const file of range.files) {
          const data = body.subarray(file.start - range.start, file.end - range.start)
          if (sha256(data) !== file.digest) throw Error('Tectonic checksum mismatch: ' + file.name)
          save(file.name, data)
        }
        pending.delete(range)
      }
    } catch (error) {
      // A concurrent transport failure must not mask a bad digest or disk error.
      if (!failure || failure instanceof DownloadError) failure = error
    }
  }
  // Drain active writers before the staging directory can be removed.
  await Promise.all(Array.from({length:4}, () => worker(queue, false)))
  if (failure instanceof DownloadError) {
    // After curl exhausts its retries, give a flaky connection one serial
    // recovery pass. Never reschedule verified ranges or retry bad content.
    failure = undefined
    await worker(pending.values(), true)
  }
  if (failure) throw failure
}

export async function prepareBundle(stage, cache, destination) {
  const compressed = await verifiedDownload(archive + '.index.gz', stage, cache, bundle + '.index.gz',
    '979a52178eb353c803dde1f66efe43ff7ae2ab908000323d4fef29e98e382ebd', 4 * 1024 * 1024)
  const index = gunzipSync(compressed, {maxOutputLength:8 * 1024 * 1024})
  const files = join(cache, bundle)
  const data = join(destination, 'bundles', 'data')
  const hashes = join(destination, 'bundles', 'hashes')
  const target = join(data, bundle)
  for (const dir of [files, target, hashes]) mkdirSync(dir, {recursive:true})
  const manifest = readFileSync(new URL('seed.sha256', import.meta.url), 'utf8')
  const ranges = planRanges(index.toString(), manifest, (name, digest) => {
    const hit = cached(join(files, name), digest)
    if (!hit) return false
    writeFileSync(join(target, name), hit)
    return true
  })
  await fetchRanges(ranges, ({start,end}, serial) => download(archive, stage, {serial, range:start+'-'+(end-1), limit:end-start}),
    (name, bytes) => {
      publish(join(files, name), bytes)
      writeFileSync(join(target, name), bytes)
    })
  writeFileSync(join(data, bundle + '.index'), index)
  writeFileSync(join(hashes, mapping), bundle + '\n')
  // A local directory bundle needs an identity to generate the same format
  // filename as the default online bundle, without contacting its relay.
  writeFileSync(join(target, 'SHA256SUM'), bundle)
  return target
}
