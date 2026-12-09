/**
 * Copies the Tally import files from Supabase Storage (bucket pharmacy-imports)
 * to Oracle Object Storage (bucket synapse-imports), checks every copy, and,
 * with DELETE_FROM_SUPABASE=true, removes the Supabase originals.
 *
 * Run by .github/workflows/move-imports-to-oracle.yml:
 *   node --experimental-strip-types scripts/backup/move-imports-to-oracle.ts
 *
 * Before copying it round-trips a test object through the same client the
 * apps use (signed PUT/GET/LIST/DELETE and a browser-style presigned PUT), so
 * a key or signing problem stops the run before anything is touched.
 * Prints counts and sizes only; never keys or file contents.
 */
import { createObjectStore, importObjectStoreConfig } from '../../packages/db/src/object-store.ts'

const SOURCE_BUCKET = 'pharmacy-imports'
const base = (process.env.SUPABASE_URL ?? '').replace(/\/+$/, '')
const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
const deleteOriginals = process.env.DELETE_FROM_SUPABASE === 'true'
const config = importObjectStoreConfig()
if (!base || !key || !config) {
  console.error('missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY / OCI_S3_* settings')
  process.exit(2)
}
const store = createObjectStore(config)
const headers = { Authorization: `Bearer ${key}`, apikey: key }

// 1. Prove the client works against Oracle.
{
  const probe = `_check/${Date.now()}.txt`
  const body = new TextEncoder().encode('synapse storage check')
  await store.put(probe, body, 'text/plain')
  const back = await store.get(probe)
  if (!back || new TextDecoder().decode(back) !== 'synapse storage check') throw new Error('check: read-back mismatch')
  const listed = await store.list('_check/')
  if (!listed.some((o) => o.key === probe)) throw new Error('check: object not listed')
  const browserKey = `${probe}.browser`
  const put = await fetch(store.presignPut(browserKey, 300), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/xml' },
    body: '<ok/>',
  })
  if (!put.ok) throw new Error(`check: presigned PUT -> ${put.status}`)
  if ((await store.remove([probe, browserKey])) !== 0) throw new Error('check: delete failed')
  if (await store.get(probe)) throw new Error('check: object still there after delete')
  console.log('oracle check: put, get, list, presigned put and delete all work')
}

// 2. List the Supabase bucket.
type Entry = { path: string; size: number; mimetype: string }
async function listAll(prefix: string): Promise<Entry[]> {
  const files: Entry[] = []
  for (let offset = 0; ; offset += 1000) {
    const res = await fetch(`${base}/storage/v1/object/list/${SOURCE_BUCKET}`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }),
    })
    if (res.status === 400 || res.status === 404) return files // bucket missing: nothing to move
    if (!res.ok) throw new Error(`list ${prefix || '/'} -> ${res.status}`)
    const page = (await res.json()) as Array<{ name: string; id: string | null; metadata?: { size?: number; mimetype?: string } }>
    for (const entry of page) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.id == null) files.push(...(await listAll(path)))
      else files.push({ path, size: Number(entry.metadata?.size ?? 0), mimetype: entry.metadata?.mimetype ?? 'application/octet-stream' })
    }
    if (page.length < 1000) return files
  }
}

const files = await listAll('')
const total = files.reduce((n, f) => n + f.size, 0)
console.log(`supabase ${SOURCE_BUCKET}: ${files.length} files, ${(total / 1e6).toFixed(1)} MB`)

// 3. Copy what Oracle does not already hold at the same size.
const existing = new Map((await store.list('')).map((o) => [o.key, o.size]))
let copied = 0
let failed = 0
for (const file of files) {
  if (existing.get(file.path) === file.size) continue
  const encoded = file.path.split('/').map(encodeURIComponent).join('/')
  const res = await fetch(`${base}/storage/v1/object/${SOURCE_BUCKET}/${encoded}`, { headers })
  if (!res.ok) {
    failed += 1
    console.error(`download failed (${res.status}) for file #${files.indexOf(file) + 1}`)
    continue
  }
  const bytes = new Uint8Array(await res.arrayBuffer())
  try {
    await store.put(file.path, bytes, file.mimetype)
    copied += 1
  } catch (error) {
    failed += 1
    console.error(`upload failed for file #${files.indexOf(file) + 1}: ${error instanceof Error ? error.message : 'error'}`)
  }
}
console.log(`copied ${copied}, already there ${files.length - copied - failed}, failed ${failed}`)

// 4. Verify every file is in Oracle at the right size.
const after = new Map((await store.list('')).map((o) => [o.key, o.size]))
const missing = files.filter((f) => after.get(f.path) !== f.size)
if (missing.length || failed) {
  console.error(`${missing.length} file(s) not verified in Oracle; Supabase left untouched`)
  process.exit(1)
}
console.log(`verified: all ${files.length} files are in Oracle bucket ${config.bucket}`)

// 5. Optionally free the Supabase space.
if (!deleteOriginals) {
  console.log('Supabase originals kept (run again with "delete from Supabase" ticked to free the space)')
} else {
  let removed = 0
  for (let i = 0; i < files.length; i += 100) {
    const batch = files.slice(i, i + 100).map((f) => f.path)
    const res = await fetch(`${base}/storage/v1/object/${SOURCE_BUCKET}`, {
      method: 'DELETE',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefixes: batch }),
    })
    if (!res.ok) {
      console.error(`delete batch failed -> ${res.status}`)
      process.exit(1)
    }
    removed += batch.length
  }
  console.log(`removed ${removed} files (${(total / 1e6).toFixed(1)} MB) from Supabase`)
}
