/**
 * S3-compatible object storage (Oracle Cloud Object Storage) for files the
 * apps write server-side: Tally import uploads and plans.
 *
 * Plain fetch + AWS Signature V4 from node:crypto, no SDK. Oracle's S3
 * endpoint is path-style: https://<namespace>.compat.objectstorage.<region>.oraclecloud.com/<bucket>/<key>.
 *
 * Configured from the environment (all server-only):
 *   OCI_S3_ENDPOINT          the compat endpoint above
 *   OCI_S3_REGION            e.g. af-johannesburg-1
 *   OCI_S3_ACCESS_KEY_ID     customer secret key id
 *   OCI_S3_SECRET_ACCESS_KEY customer secret key
 *   OCI_IMPORTS_BUCKET       private bucket for import files (default synapse-imports)
 *
 * When any of these is missing `importObjectStoreFromEnv()` returns null and
 * callers keep using Supabase Storage, so the code can ship before the keys do.
 */

import { createHash, createHmac } from 'node:crypto'

export type StoredObject = { key: string; size: number; lastModified: string }

export type ObjectStoreConfig = {
  endpoint: string
  region: string
  accessKeyId: string
  secretAccessKey: string
  bucket: string
}

export type ObjectStore = {
  bucket: string
  /** URL the browser can PUT the object to, valid for `expiresSeconds`. */
  presignPut: (key: string, expiresSeconds?: number) => string
  put: (key: string, body: Uint8Array, contentType?: string) => Promise<void>
  /** Null when the object does not exist. */
  get: (key: string) => Promise<Uint8Array | null>
  /** Deletes each key; a missing key counts as deleted. Returns how many failed. */
  remove: (keys: string[]) => Promise<number>
  list: (prefix: string) => Promise<StoredObject[]>
}

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const UNSIGNED = 'UNSIGNED-PAYLOAD'

function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest()
}

/** RFC 3986 encoding as SigV4 wants it; `/` kept in paths. */
export function uriEncode(value: string, keepSlash = false): string {
  let out = ''
  for (const ch of Buffer.from(value, 'utf8')) {
    const c = String.fromCharCode(ch)
    if (/[A-Za-z0-9\-._~]/.test(c) || (keepSlash && c === '/')) out += c
    else out += '%' + ch.toString(16).toUpperCase().padStart(2, '0')
  }
  return out
}

function amzDate(now: Date): { stamp: string; day: string } {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  return { stamp, day: stamp.slice(0, 8) }
}

function signingKey(secret: string, day: string, region: string): Buffer {
  return hmac(hmac(hmac(hmac('AWS4' + secret, day), region), 's3'), 'aws4_request')
}

function canonicalQuery(query: Record<string, string>): string {
  return Object.keys(query)
    .sort()
    .map((k) => `${uriEncode(k)}=${uriEncode(query[k] ?? '')}`)
    .join('&')
}

type Credentials = { accessKeyId: string; secretAccessKey: string; region: string }

/**
 * Query-string (presigned) SigV4 URL. Only `host` is signed, so the browser may
 * send any Content-Type with its PUT.
 */
export function presignUrl(
  creds: Credentials,
  method: string,
  url: URL,
  expiresSeconds: number,
  now = new Date(),
): string {
  const { stamp, day } = amzDate(now)
  const scope = `${day}/${creds.region}/s3/aws4_request`
  const query: Record<string, string> = {}
  url.searchParams.forEach((v, k) => {
    query[k] = v
  })
  Object.assign(query, {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${creds.accessKeyId}/${scope}`,
    'X-Amz-Date': stamp,
    'X-Amz-Expires': String(expiresSeconds),
    'X-Amz-SignedHeaders': 'host',
  })
  const cq = canonicalQuery(query)
  const canonical = [method, url.pathname, cq, `host:${url.host}\n`, 'host', UNSIGNED].join('\n')
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256Hex(canonical)].join('\n')
  const signature = createHmac('sha256', signingKey(creds.secretAccessKey, day, creds.region))
    .update(toSign, 'utf8')
    .digest('hex')
  return `${url.origin}${url.pathname}?${cq}&X-Amz-Signature=${signature}`
}

/** Header-signed SigV4 request headers for a server-side call. */
export function signHeaders(
  creds: Credentials,
  method: string,
  url: URL,
  headers: Record<string, string>,
  payloadHash: string,
  now = new Date(),
): Record<string, string> {
  const { stamp, day } = amzDate(now)
  const scope = `${day}/${creds.region}/s3/aws4_request`
  const all: Record<string, string> = {
    ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v.trim()])),
    host: url.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': stamp,
  }
  const names = Object.keys(all).sort()
  const query: Record<string, string> = {}
  url.searchParams.forEach((v, k) => {
    query[k] = v
  })
  const canonical = [
    method,
    url.pathname,
    canonicalQuery(query),
    names.map((n) => `${n}:${all[n]}\n`).join(''),
    names.join(';'),
    payloadHash,
  ].join('\n')
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256Hex(canonical)].join('\n')
  const signature = createHmac('sha256', signingKey(creds.secretAccessKey, day, creds.region))
    .update(toSign, 'utf8')
    .digest('hex')
  const out = { ...all }
  delete out.host
  out.authorization = `AWS4-HMAC-SHA256 Credential=${creds.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`
  return out
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** Every `<tag>…</tag>` body in `xml`, by linear scanning (no backtracking regex). */
function tagBodies(xml: string, tag: string): string[] {
  const open = `<${tag}>`
  const close = `</${tag}>`
  const out: string[] = []
  let from = 0
  for (;;) {
    const a = xml.indexOf(open, from)
    if (a < 0) return out
    const b = xml.indexOf(close, a + open.length)
    if (b < 0) return out
    out.push(xml.slice(a + open.length, b))
    from = b + close.length
  }
}

function firstTag(xml: string, tag: string): string | undefined {
  return tagBodies(xml, tag)[0]
}

/** Reads one ListObjectsV2 page. Exported for tests. */
export function parseListPage(xml: string): { objects: StoredObject[]; next: string | null } {
  const objects: StoredObject[] = []
  for (const body of tagBodies(xml, 'Contents')) {
    const key = firstTag(body, 'Key')
    if (!key) continue
    const size = Number(firstTag(body, 'Size') ?? 0)
    objects.push({
      key: decodeXml(key),
      size: Number.isFinite(size) ? size : 0,
      lastModified: firstTag(body, 'LastModified') ?? '',
    })
  }
  const truncated = firstTag(xml, 'IsTruncated') === 'true'
  const token = firstTag(xml, 'NextContinuationToken')
  return { objects, next: truncated && token ? decodeXml(token) : null }
}

function trimTrailingSlashes(value: string): string {
  let end = value.length
  while (end > 0 && value[end - 1] === '/') end -= 1
  return value.slice(0, end)
}

export function createObjectStore(config: ObjectStoreConfig, fetchImpl: typeof fetch = fetch): ObjectStore {
  const endpoint = trimTrailingSlashes(config.endpoint)
  const creds: Credentials = {
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    region: config.region,
  }
  const objectUrl = (key: string) => {
    if (!key || key.startsWith('/') || key.split('/').includes('..')) throw new Error('OBJECT_KEY_INVALID')
    return new URL(`${endpoint}/${uriEncode(config.bucket)}/${uriEncode(key, true)}`)
  }

  async function send(method: string, url: URL, body?: Uint8Array, headers: Record<string, string> = {}) {
    const hash = body ? sha256Hex(body) : EMPTY_SHA256
    const signed = signHeaders(creds, method, url, headers, hash)
    return fetchImpl(url, { method, headers: signed, body: body as BodyInit | undefined, cache: 'no-store' })
  }

  return {
    bucket: config.bucket,
    presignPut: (key, expiresSeconds = 7200) => presignUrl(creds, 'PUT', objectUrl(key), expiresSeconds),
    async put(key, body, contentType = 'application/octet-stream') {
      const res = await send('PUT', objectUrl(key), body, { 'content-type': contentType })
      if (!res.ok) throw new Error(`OBJECT_PUT_FAILED: ${res.status}`)
    },
    async get(key) {
      const res = await send('GET', objectUrl(key))
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`OBJECT_GET_FAILED: ${res.status}`)
      return new Uint8Array(await res.arrayBuffer())
    },
    async remove(keys) {
      let failed = 0
      for (let i = 0; i < keys.length; i += 10) {
        const results = await Promise.all(
          keys.slice(i, i + 10).map(async (key) => {
            const res = await send('DELETE', objectUrl(key))
            return res.ok || res.status === 404
          }),
        )
        failed += results.filter((ok) => !ok).length
      }
      return failed
    },
    async list(prefix) {
      const out: StoredObject[] = []
      let token: string | null = null
      do {
        const url = new URL(`${endpoint}/${uriEncode(config.bucket)}`)
        url.searchParams.set('list-type', '2')
        url.searchParams.set('prefix', prefix)
        if (token) url.searchParams.set('continuation-token', token)
        const res = await send('GET', url)
        if (!res.ok) throw new Error(`OBJECT_LIST_FAILED: ${res.status}`)
        const page = parseListPage(await res.text())
        out.push(...page.objects)
        token = page.next
      } while (token && out.length < 100_000)
      return out
    },
  }
}

export function importObjectStoreConfig(env: Record<string, string | undefined> = process.env): ObjectStoreConfig | null {
  const endpoint = env.OCI_S3_ENDPOINT?.trim()
  const region = env.OCI_S3_REGION?.trim()
  const accessKeyId = env.OCI_S3_ACCESS_KEY_ID?.trim()
  const secretAccessKey = env.OCI_S3_SECRET_ACCESS_KEY?.trim()
  if (!endpoint || !region || !accessKeyId || !secretAccessKey) return null
  if (!/^https:\/\//.test(endpoint)) return null
  return { endpoint, region, accessKeyId, secretAccessKey, bucket: env.OCI_IMPORTS_BUCKET?.trim() || 'synapse-imports' }
}

let cached: { store: ObjectStore | null } | null = null

/** The import-file store, or null when Oracle is not configured (Supabase Storage is used). */
export function importObjectStoreFromEnv(): ObjectStore | null {
  if (!cached) {
    const config = importObjectStoreConfig()
    cached = { store: config ? createObjectStore(config) : null }
  }
  return cached.store
}
