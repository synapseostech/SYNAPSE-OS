import { NextResponse } from 'next/server'

/**
 * Retired. This was an unauthenticated, unthrottled proxy to a paid AI model
 * that only fed optional buttons on the professional sign-up form (removed).
 * Professional verification goes through the
 * authenticated KYC review flow instead.
 */
export async function POST() {
  return NextResponse.json(
    { error: 'gone', message: 'This verification endpoint has been retired.' },
    { status: 410 },
  )
}
