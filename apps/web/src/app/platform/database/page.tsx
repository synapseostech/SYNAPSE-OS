export const dynamic = "force-dynamic"

import { supabaseAdmin } from "@synapse/db/admin"
import { requirePlatformPage } from "../../../lib/platform/auth"
import { PlatformPageHeader } from "../_components/platform-page-header"
import { checkDatabaseLatency, formatDateTime } from "../_lib/platform-data"

/** Supabase free plan database size limit. */
const FREE_PLAN_BYTES = 500 * 1024 * 1024

type DbFacts = {
  checked_at: string
  latest_migration: { version: string; name: string | null } | null
  applied_migrations: number | null
  database_bytes: number
  public_tables: number
  tables_without_rls: string[]
  rls_tables_without_policies: string[]
  policies: number
  largest_tables: Array<{ name: string; bytes: number; rows_estimate: number }>
  extensions_in_public: string[]
}

function bytes(n: number) {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`
  if (n >= 1024) return `${(n / 1024).toFixed(0)} kB`
  return `${n} B`
}

function Tile({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "bad" | "warn" | "good" }) {
  const color = tone === "bad" ? "text-red-300" : tone === "warn" ? "text-amber-300" : tone === "good" ? "text-emerald-300" : "text-primary-color"
  return (
    <article className="rounded-xl border border-subtle bg-surface p-4">
      <p className="text-xs uppercase text-muted-color">{label}</p>
      <p className={`mt-2 text-lg font-semibold ${color}`}>{value}</p>
      {note ? <p className="mt-1 text-xs text-muted-color">{note}</p> : null}
    </article>
  )
}

export default async function DatabaseControlPage() {
  await requirePlatformPage("/platform/database")
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [db, factsResult] = await Promise.all([checkDatabaseLatency(), (supabaseAdmin as any).rpc("platform_db_facts")])
  const facts = (factsResult?.error ? null : factsResult?.data) as DbFacts | null
  const usedShare = facts ? facts.database_bytes / FREE_PLAN_BYTES : null

  return (
    <div className="space-y-6">
      <PlatformPageHeader
        eyebrow="Database control center"
        title="Live facts from the production database"
        description="Read through platform_db_facts(), a read-only function only the server can call. There is no SQL console in the browser: schema changes go through reviewed migrations."
      />

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <Tile label="Connectivity" value={db.ok ? "Connected" : "NOT CONNECTED"} note={`${db.latencyMs} ms probe`} tone={db.ok ? "good" : "bad"} />
        <Tile
          label="Newest applied migration"
          value={facts?.latest_migration?.version ?? "Unknown"}
          note={facts?.latest_migration?.name ?? (facts ? "Migration history not readable" : undefined)}
        />
        <Tile label="Applied migrations" value={facts?.applied_migrations?.toLocaleString() ?? "—"} />
        <Tile
          label="Database size"
          value={facts ? bytes(facts.database_bytes) : "—"}
          note={usedShare !== null ? `${Math.round(usedShare * 100)}% of the 500 MB free-plan limit` : undefined}
          tone={usedShare === null ? undefined : usedShare > 0.85 ? "bad" : usedShare > 0.65 ? "warn" : "good"}
        />
      </div>

      {!facts ? (
        <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-100">
          platform_db_facts() did not answer{factsResult?.error?.message ? `: ${String(factsResult.error.message)}` : ""}. It arrives with migration 20261206100000_admin_control_plane.
        </p>
      ) : (
        <>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <Tile label="Tables in public" value={facts.public_tables.toLocaleString()} />
            <Tile label="RLS policies" value={facts.policies.toLocaleString()} />
            <Tile
              label="Tables without RLS"
              value={String(facts.tables_without_rls.length)}
              note={facts.tables_without_rls.length ? "Reachable by anyone they are granted to, with no row filter." : "Every public table has row level security."}
              tone={facts.tables_without_rls.length ? "bad" : "good"}
            />
            <Tile
              label="Extensions in public"
              value={String(facts.extensions_in_public.length)}
              note={facts.extensions_in_public.join(", ") || "None"}
              tone={facts.extensions_in_public.length ? "warn" : "good"}
            />
          </div>

          {facts.tables_without_rls.length ? (
            <section className="rounded-xl border border-red-500/40 bg-red-500/5 p-4">
              <h2 className="text-sm font-semibold text-red-200">Tables without row level security</h2>
              <p className="mt-2 font-mono text-xs text-red-100">{facts.tables_without_rls.join(", ")}</p>
            </section>
          ) : null}

          <section className="rounded-xl border border-subtle bg-surface p-4">
            <h2 className="text-sm font-semibold text-primary-color">Largest tables</h2>
            <table className="mt-3 min-w-full text-sm">
              <thead className="text-left text-xs uppercase text-muted-color">
                <tr><th className="py-1 pr-3">Table</th><th className="py-1 pr-3">Size with indexes</th><th className="py-1">Rows (estimate)</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {facts.largest_tables.map((t) => (
                  <tr key={t.name}>
                    <td className="py-2 pr-3 font-mono text-xs">{t.name}</td>
                    <td className="py-2 pr-3">{bytes(t.bytes)}</td>
                    <td className="py-2">{t.rows_estimate.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="rounded-xl border border-subtle bg-surface p-4">
            <h2 className="text-sm font-semibold text-primary-color">Service-role-only tables ({facts.rls_tables_without_policies.length})</h2>
            <p className="mt-1 text-xs text-muted-color">
              RLS is on and no policy exists, so only the server (service role) can read or write them. That is intended for internal tables; check any that signed-in staff should see.
            </p>
            <p className="mt-2 font-mono text-xs text-muted-color">{facts.rls_tables_without_policies.join(", ") || "None"}</p>
          </section>

          <p className="text-xs text-muted-color">Checked {formatDateTime(facts.checked_at)}.</p>
        </>
      )}
    </div>
  )
}
