import Link from "next/link"
import { headers } from "next/headers"
import { redirect } from "next/navigation"
import { supabaseAdmin } from "@/lib/supabase/admin"
import { cleanHost } from "@/lib/managed-host"
import { SynapseMark } from "@/components/brand/synapse-mark"

/**
 * What "/" shows on a pharmacy's own domain. Middleware rewrites that request
 * here so the public landing page can stay static.
 */
export const dynamic = "force-dynamic"

function CustomDomainPortal({
  name,
  loginTenant,
}: {
  name: string
  loginTenant: string
}) {
  return (
    <main className="min-h-screen bg-[#07070A] px-4 py-10 text-white">
      <section className="mx-auto flex min-h-[calc(100vh-5rem)] max-w-2xl flex-col justify-center">
        <div className="mb-8 flex items-center gap-3">
          <SynapseMark className="h-12 w-12" />
          <div>
            <p className="type-overline text-[#E8B84B]">
              Synapse Pharm
            </p>
            <h1 className="font-display text-heading-1 tracking-tight">{name}</h1>
          </div>
        </div>
        <div className="rounded-2xl border border-[#2A2A36] bg-[#111117] p-6 shadow-xl">
          <p className="type-overline text-zinc-500">Custom domain</p>
          <h2 className="mt-3 font-display text-heading-2 tracking-tight">Your pharmacy portal is connected</h2>
          <p className="mt-3 text-lead text-zinc-400">
            Sign in to manage dispensing, inventory, staff access, and receipts.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link
              href={`/login?tenant=${encodeURIComponent(loginTenant)}`}
              className="rounded-lg bg-[#F97316] px-5 py-2.5 text-sm font-semibold text-white hover:bg-orange-600"
            >
              Sign in
            </Link>
          </div>
        </div>
      </section>
    </main>
  )
}

export default async function DomainPortalPage() {
  const host = cleanHost((await headers()).get("host"))

  const { data: tenant } = await supabaseAdmin
    .from("tenants")
    .select("name, slug")
    .eq("facility_type", "pharmacy")
    .eq("is_active", true)
    .eq("custom_domain", host)
    .maybeSingle()

  if (!tenant) redirect("/login")
  return <CustomDomainPortal name={tenant.name} loginTenant={tenant.slug ?? host} />
}
