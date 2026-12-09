#!/usr/bin/env node
/**
 * Uploads a folder written by export-storage.mjs back into Supabase Storage,
 * overwriting what is there. Used when restoring a backup onto the Oracle
 * server (infra/oracle/restore.sh): the database restore brings back the
 * buckets and object rows, this brings back the bytes.
 *
 *   SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/backup/import-storage.mjs <dir>
 *
 * Content types come from <dir>/INDEX.jsonl when present (backups from
 * 2026-12-10 on), else from the file extension. Exits non-zero if any upload
 * fails.
 */
import { readFile, readdir } from 'node:fs/promises'
import { extname, join, relative, resolve, sep } from 'node:path'

const base = (process.env.SUPABASE_URL ?? '').replace(/\/+$/, '')
const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
const dir = resolve(process.argv[2] ?? '')
if (!base || !key || !process.argv[2]) {
  console.error('usage: SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node import-storage.mjs <dir>')
  process.exit(2)
}
const headers = { Authorization: `Bearer ${key}`, apikey: key }

const byExtension = {
  '.xml': 'text/xml', '.json': 'application/json', '.gz': 'application/gzip', '.csv': 'text/csv',
  '.txt': 'text/plain', '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.zip': 'application/zip',
}
const types = new Map()
try {
  for (const line of (await readFile(join(dir, 'INDEX.jsonl'), 'utf8')).split('\n')) {
    if (!line) continue
    const { bucket, path, contentType } = JSON.parse(line)
    if (contentType) types.set(`${bucket}/${path}`, contentType)
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}

async function* walk(folder) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const full = join(folder, entry.name)
    if (entry.isDirectory()) yield* walk(full)
    else yield full
  }
}

let ok = 0
let failed = 0
for (const bucketEntry of await readdir(dir, { withFileTypes: true })) {
  if (!bucketEntry.isDirectory()) continue
  const bucket = bucketEntry.name
  for await (const file of walk(join(dir, bucket))) {
    const path = relative(join(dir, bucket), file).split(sep).join('/')
    const type = types.get(`${bucket}/${path}`) ?? byExtension[extname(path).toLowerCase()] ?? 'application/octet-stream'
    const encoded = path.split('/').map(encodeURIComponent).join('/')
    const res = await fetch(`${base}/storage/v1/object/${encodeURIComponent(bucket)}/${encoded}`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': type, 'x-upsert': 'true' },
      body: await readFile(file),
    })
    if (res.ok) ok += 1
    else {
      failed += 1
      console.error(`failed: ${bucket}/${path} (${res.status}) ${(await res.text()).slice(0, 200)}`)
    }
  }
}
console.log(`uploaded=${ok} failed=${failed}`)
if (failed) process.exit(1)
