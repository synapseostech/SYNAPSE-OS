import { NextRequest, NextResponse } from 'next/server'
import { sweepImportStorage } from '../../../../lib/platform/import-storage.server'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

/**
 * Nightly removal of Tally import working files (see lib/platform/import-retention.ts).
 * Auth: Authorization: Bearer $CRON_SECRET, like the other crons. Fails closed.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret) return NextResponse.json({ error: 'CRON_SECRET not configured' }, { status: 503 })
  const auth = req.headers.get('authorization')
  const alt = req.headers.get('x-cron-secret')
  if (auth !== `Bearer ${secret}` && alt !== secret) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const result = await sweepImportStorage()
  console.info('[import-retention]', JSON.stringify({ ok: result.ok, sessions: result.entries.length, freedBytes: result.freedBytes }))
  return NextResponse.json(result, { status: result.ok ? 200 : 500 })
}
