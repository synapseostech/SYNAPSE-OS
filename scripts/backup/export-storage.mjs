#!/usr/bin/env node
/**
 * Copies every object in every Supabase Storage bucket to a local folder,
 * mirroring bucket/path. Used by the nightly backup (backup-oracle.yml).
 *
 *   SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/backup/export-storage.mjs <out-dir>
 *
 * Plain fetch against the Storage REST API, no dependencies. Prints a
 * manifest line per bucket and exits non-zero if any object fails, so a
 * partial copy is never mistaken for a backup.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'

const base = (process.env.SUPABASE_URL ?? '').replace(/\/+$/, '')
const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
const outDir = resolve(process.argv[2] ?? '')
if (!base || !key || !process.argv[2]) {
  console.error('usage: SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node export-storage.mjs <out-dir>')
  process.exit(2)
}
const headers = { Authorization: `Bearer ${key}`, apikey: key }

async function json(path, init = {}) {
  const res = await fetch(`${base}/storage/v1${path}`, { ...init, headers: { ...headers, 'Content-Type': 'application/json', ...(init.headers ?? {}) } })
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} -> ${res.status}`)
  return res.json()
}

async function listAll(bucket, prefix) {
  const files = []
  for (let offset = 0; ; offset += 1000) {
    const page = await json(`/object/list/${encodeURIComponent(bucket)}`, {
      method: 'POST',
      body: JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }),
    })
    for (const entry of page) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.id == null) files.push(...(await listAll(bucket, path)))
      else files.push({ path, size: Number(entry.metadata?.size ?? 0), contentType: entry.metadata?.mimetype ?? null })
    }
    if (page.length < 1000) return files
  }
}

function safeTarget(bucket, path) {
  const target = resolve(outDir, bucket, path)
  if (!target.startsWith(outDir + sep)) throw new Error(`refusing path outside output: ${bucket}/${path}`)
  return target
}

const buckets = await json('/bucket')
let failed = 0
let total = 0
// One line per object with its content type, so a restore can upload into
// buckets that only accept some types (scripts/backup/import-storage.mjs).
const index = []
for (const { id: bucket } of buckets) {
  const files = await listAll(bucket, '')
  let bytes = 0
  for (const file of files) {
    const encoded = file.path.split('/').map(encodeURIComponent).join('/')
    const res = await fetch(`${base}/storage/v1/object/${encodeURIComponent(bucket)}/${encoded}`, { headers })
    if (!res.ok) {
      failed += 1
      console.error(`failed: ${bucket}/${file.path} (${res.status})`)
      continue
    }
    const body = Buffer.from(await res.arrayBuffer())
    const target = safeTarget(bucket, file.path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, body)
    bytes += body.length
    index.push(JSON.stringify({ bucket, path: file.path, contentType: file.contentType ?? res.headers.get('content-type') }))
  }
  total += files.length
  console.log(`bucket ${bucket}: ${files.length} objects, ${bytes} bytes`)
}
await writeFile(join(outDir, 'INDEX.jsonl'), index.length ? index.join('\n') + '\n' : '')
await writeFile(join(outDir, 'MANIFEST.txt'), `buckets=${buckets.length}\nobjects=${total}\nfailed=${failed}\nexported_at=${new Date().toISOString()}\n`)
if (failed) {
  console.error(`${failed} object(s) failed`)
  process.exit(1)
}
