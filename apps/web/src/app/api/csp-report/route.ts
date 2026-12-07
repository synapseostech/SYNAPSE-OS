import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

const MAX_BODY = 8 * 1024

/**
 * Receives Content-Security-Policy violation reports (report-uri) and writes one
 * compact log line each, so the report-only rollout can be reviewed in Vercel
 * logs before the policy is enforced. Never stores anything; ignores oversize
 * bodies; always 204 so browsers do not retry.
 */
export async function POST(request: Request) {
  try {
    const text = await request.text()
    if (text.length > 0 && text.length <= MAX_BODY) {
      const parsed = JSON.parse(text) as Record<string, unknown>
      const report = (parsed["csp-report"] ?? parsed) as Record<string, unknown>
      const clean = (v: unknown) => (typeof v === "string" ? v.replace(/[?#].*$/, "").slice(0, 200) : undefined)
      console.warn("[csp-report]", JSON.stringify({
        directive: clean(report["effective-directive"] ?? report["violated-directive"]),
        blocked: clean(report["blocked-uri"]),
        page: clean(report["document-uri"]),
        source: clean(report["source-file"]),
        disposition: clean(report["disposition"]),
      }))
    }
  } catch {
    /* malformed report: ignore */
  }
  return new NextResponse(null, { status: 204 })
}
