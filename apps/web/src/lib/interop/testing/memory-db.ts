/**
 * In-memory Supabase double for interop tests: applies filters to seeded rows,
 * so tenant isolation is tested on behaviour (what comes back), not on which
 * builder methods were called. Not shipped (imported by tests only).
 */

type Row = Record<string, unknown>
type Pred = (r: Row) => boolean

function get(row: Row, path: string): unknown {
  const parts = path.split('.')
  let cur: unknown = row
  for (const p of parts) {
    if (Array.isArray(cur)) cur = cur[0]
    cur = (cur as Row | null | undefined)?.[p]
  }
  return cur
}

function likeToRe(pattern: string): RegExp {
  let re = ''
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!
    if (c === '\\' && i + 1 < pattern.length) re += pattern[++i]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    else if (c === '%') re += '.*'
    else if (c === '_') re += '.'
    else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${re}$`, 'i')
}

let seq = 0
export function uuid(): string {
  seq++
  return `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`
}

export function memoryDb(seed: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = Object.fromEntries(Object.entries(seed).map(([k, v]) => [k, v.map((r) => ({ ...r }))]))
  const writes: Array<{ table: string; op: string; payload: unknown }> = []

  function from(table: string) {
    const preds: Pred[] = []
    let op: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select'
    let payload: Row | Row[] | null = null
    let onConflict: string[] = []
    let range: [number, number] | null = null
    let selectAfterWrite = false
    const rows = () => (tables[table] ??= [])

    const q: Record<string, unknown> = {}
    const chain = (fn: (...a: never[]) => void) => (...a: never[]) => { fn(...a); return q }
    q.select = chain(() => { if (op !== 'select') selectAfterWrite = true })
    q.eq = chain((k: string, v: unknown) => preds.push((r) => get(r, k) === v))
    q.neq = chain((k: string, v: unknown) => preds.push((r) => get(r, k) !== v))
    q.in = chain((k: string, v: unknown[]) => preds.push((r) => v.includes(get(r, k))))
    q.is = chain((k: string, v: unknown) => preds.push((r) => (get(r, k) ?? null) === v))
    q.not = chain((k: string, opName: string, v: unknown) => preds.push((r) => (opName === 'is' ? (get(r, k) ?? null) !== v : get(r, k) !== v)))
    q.gte = chain((k: string, v: string) => preds.push((r) => String(get(r, k) ?? '') >= v))
    q.gt = chain((k: string, v: string) => preds.push((r) => String(get(r, k) ?? '') > v))
    q.lte = chain((k: string, v: string) => preds.push((r) => String(get(r, k) ?? '') <= v))
    q.lt = chain((k: string, v: string) => preds.push((r) => String(get(r, k) ?? '') < v))
    q.ilike = chain((k: string, v: string) => preds.push((r) => likeToRe(v).test(String(get(r, k) ?? ''))))
    q.or = chain((expr: string) => {
      const alts = expr.split(',').map((part) => {
        const [col, o, ...rest] = part.split('.')
        const val = rest.join('.')
        return (r: Row) => (o === 'is' && val === 'null' ? (get(r, col!) ?? null) === null : o === 'eq' ? String(get(r, col!)) === val : false)
      })
      preds.push((r) => alts.some((a) => a(r)))
    })
    q.order = chain(() => {})
    q.limit = chain(() => {})
    q.range = chain((a: number, b: number) => { range = [a, b] })
    q.insert = chain((p: Row | Row[]) => { op = 'insert'; payload = p })
    q.update = chain((p: Row) => { op = 'update'; payload = p })
    q.upsert = chain((p: Row, o?: { onConflict?: string }) => { op = 'upsert'; payload = p; onConflict = (o?.onConflict ?? 'id').split(',') })
    q.delete = chain(() => { op = 'delete' })

    function run(): { data: unknown; error: unknown } {
      if (op === 'select') {
        let out = rows().filter((r) => preds.every((p) => p(r)))
        if (range) out = out.slice(range[0], range[1] + 1)
        return { data: out.map((r) => ({ ...r })), error: null }
      }
      writes.push({ table, op, payload })
      if (op === 'insert') {
        const list = (Array.isArray(payload) ? payload : [payload!]).map((p) => ({ id: uuid(), created_at: new Date().toISOString(), ...p }))
        rows().push(...list)
        return { data: selectAfterWrite ? list.map((r) => ({ ...r })) : null, error: null }
      }
      if (op === 'upsert') {
        const p = payload as Row
        const hit = rows().find((r) => onConflict.every((c) => r[c] === p[c]))
        const row = hit ? Object.assign(hit, p) : { id: uuid(), created_at: new Date().toISOString(), ...p }
        if (!hit) rows().push(row)
        return { data: [{ ...row }], error: null }
      }
      const hits = rows().filter((r) => preds.every((p) => p(r)))
      if (op === 'update') hits.forEach((r) => Object.assign(r, payload))
      if (op === 'delete') tables[table] = rows().filter((r) => !hits.includes(r))
      return { data: hits.map((r) => ({ ...r })), error: null }
    }
    q.maybeSingle = async () => {
      const r = run()
      const list = r.data as Row[] | null
      return { data: list?.[0] ?? null, error: r.error }
    }
    q.single = async () => {
      const r = run()
      const list = r.data as Row[] | null
      return list?.[0] ? { data: list[0], error: null } : { data: null, error: { message: 'no rows', code: 'PGRST116' } }
    }
    q.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad)
    return q
  }

  return { db: { from }, tables, writes }
}
