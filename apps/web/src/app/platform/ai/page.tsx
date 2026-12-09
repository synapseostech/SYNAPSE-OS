export const dynamic = "force-dynamic";

import Link from "next/link";
import { supabaseAdmin } from "@synapse/db/admin";
import { requirePlatformPage } from "@/lib/platform/auth";
import { roleHasCapability } from "@/lib/platform/rbac";
import { summariseAiUsage, type AiLogRow, type UsageGroup } from "@/lib/platform/ai-usage";
import { AI_SWITCHES, AI_SWITCH_PREFIX } from "@/lib/ai/gateway/switches";
import { configuredProviders, PROVIDERS } from "@/lib/ai/gateway/providers";
import { cxrConfigured, cxrThreshold } from "@/lib/ai/cxr/screening";
import { PlatformPageHeader } from "../_components/platform-page-header";
import { ControlButton } from "../_components/control-button";
import { formatDateTime } from "../_lib/platform-data";
import { setAiSwitch } from "./actions";
import { FacilitySwitchForm } from "./facility-switch-form";

const DAYS = 7;
const MAX_ROWS = 10_000;

type SwitchRow = { tenant_id: string | null; feature_key: string; notes: string | null; enabled_at: string | null };

const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 1000) / 10}%`);
const ms = (v: number | null) => (v === null ? "—" : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${v} ms`);

function Card({ title, children, note }: { title: string; children: React.ReactNode; note?: string }) {
  return (
    <section className="rounded-xl border border-slate-800 bg-[#111117] p-4">
      <h2 className="text-sm font-semibold text-white">{title}</h2>
      {note ? <p className="mt-1 text-xs text-slate-500">{note}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function UsageTable({ groups, label, names }: { groups: UsageGroup[]; label: string; names?: Map<string, string> }) {
  if (groups.length === 0) return <p className="text-sm text-slate-500">No calls in the last {DAYS} days.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
          <tr>
            <th className="py-1 pr-3">{label}</th>
            <th className="py-1 pr-3">Calls</th>
            <th className="py-1 pr-3">Succeeded</th>
            <th className="py-1 pr-3">p50</th>
            <th className="py-1 pr-3">p95</th>
            <th className="py-1">Failures</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800">
          {groups.map((g) => (
            <tr key={g.key}>
              <td className="py-2 pr-3 font-mono text-xs text-slate-200">{names?.get(g.key) ?? g.key}</td>
              <td className="py-2 pr-3">{g.calls.toLocaleString()}</td>
              <td className={`py-2 pr-3 ${g.successRate !== null && g.successRate < 0.9 ? "text-amber-300" : "text-emerald-300"}`}>{pct(g.successRate)}</td>
              <td className="py-2 pr-3 text-slate-400">{ms(g.p50Ms)}</td>
              <td className="py-2 pr-3 text-slate-400">{ms(g.p95Ms)}</td>
              <td className="py-2 text-xs text-slate-400">
                {Object.entries(g.failures).map(([f, n]) => `${f} ${n}`).join(" · ") || "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function PlatformAiPage() {
  const actor = await requirePlatformPage("/platform/ai");
  const canManage = roleHasCapability(actor.platformRole, "feature_flag.manage");
  const since = new Date(Date.now() - DAYS * 86_400_000).toISOString();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any;
  const [logs, switches, tenantList] = await Promise.all([
    db
      .from("ai_call_logs")
      .select("created_at, feature, provider, model, success, failure, latency_ms, tenant_id, identifiers_removed")
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(MAX_ROWS),
    db
      .from("feature_flags")
      .select("tenant_id, feature_key, notes, enabled_at")
      .like("feature_key", `${AI_SWITCH_PREFIX}%`)
      .eq("is_enabled", false)
      .order("enabled_at", { ascending: false }),
    db.from("tenants").select("id, name").order("name", { ascending: true }).limit(1000),
  ]);

  const rows = (logs.data ?? []) as AiLogRow[];
  const summary = summariseAiUsage(rows, DAYS);
  const offRows = (switches.data ?? []) as SwitchRow[];
  const tenants = ((tenantList.data ?? []) as Array<{ id: string; name: string | null }>).map((t) => ({ id: t.id, name: t.name ?? t.id }));
  const names = new Map(tenants.map((t) => [t.id, t.name]));
  const platformOff = new Map(offRows.filter((r) => r.tenant_id === null).map((r) => [r.feature_key.slice(AI_SWITCH_PREFIX.length), r]));
  const facilityOff = offRows.filter((r) => r.tenant_id !== null);
  const providers = configuredProviders();
  const maxDaily = Math.max(1, ...summary.daily.map((d) => d.calls));

  return (
    <div className="space-y-6">
      <PlatformPageHeader
        eyebrow="AI control"
        title="Every AI call, and the switches that stop them"
        description={`Read from ai_call_logs (metadata only, never prompts or answers) for the last ${DAYS} days. Switches take effect on every server within 30 seconds.`}
      />

      {logs.error ? (
        <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-100">
          ai_call_logs could not be read: {String(logs.error.message ?? "unknown error")}. Has the health AI migration been applied?
        </p>
      ) : null}

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {[
          ["Calls", summary.calls.toLocaleString() + (rows.length === MAX_ROWS ? "+" : "")],
          ["Succeeded", pct(summary.successRate)],
          ["Median latency", ms(summary.p50Ms)],
          ["Identifiers stripped", summary.identifiersRemoved.toLocaleString()],
          ["Refused by a switch", summary.switchedOff.toLocaleString()],
        ].map(([label, value]) => (
          <article key={label} className="rounded-xl border border-slate-800 bg-[#111117] p-4">
            <p className="text-xs uppercase tracking-wide text-slate-500">{label}</p>
            <p className="mt-2 text-2xl font-bold text-[#F97316]">{value}</p>
          </article>
        ))}
      </section>

      <Card title="Calls per day" note={summary.lastCallAt ? `Last call ${formatDateTime(summary.lastCallAt)}` : "No calls recorded yet."}>
        <ol className="flex h-28 items-end gap-2" aria-label="Calls per day">
          {summary.daily.map((d) => (
            <li key={d.day} className="flex flex-1 flex-col items-center gap-1" title={`${d.day}: ${d.calls} calls, ${d.failed} failed`}>
              <div className="flex w-full flex-col-reverse overflow-hidden rounded" style={{ height: `${Math.round((d.calls / maxDaily) * 88)}px` }}>
                <div className="bg-[#F97316]" style={{ height: `${d.calls ? ((d.calls - d.failed) / d.calls) * 100 : 0}%` }} />
                <div className="bg-red-500/70" style={{ height: `${d.calls ? (d.failed / d.calls) * 100 : 0}%` }} />
              </div>
              <span className="text-[10px] text-slate-500">{d.day.slice(5)}</span>
            </li>
          ))}
        </ol>
        <p className="mt-2 text-xs text-slate-500">Orange: succeeded. Red: failed.</p>
      </Card>

      <Card
        title="Platform switches"
        note="Off here means off for every facility. Turning one off asks for a reason and your authenticator code."
      >
        <ul className="divide-y divide-slate-800">
          {AI_SWITCHES.map((s) => {
            const off = platformOff.get(s.key);
            return (
              <li key={s.key} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <p className="text-sm text-slate-200">{s.label}</p>
                  <p className="text-xs text-slate-500">
                    {off ? `Off since ${formatDateTime(off.enabled_at)}${off.notes ? ` · “${off.notes}”` : ""}` : "On"}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className={`rounded px-2 py-0.5 text-xs font-semibold ${off ? "bg-red-500/15 text-red-300" : "bg-emerald-500/15 text-emerald-300"}`}>
                    {off ? "OFF" : "ON"}
                  </span>
                  {canManage ? (
                    off ? (
                      <ControlButton action={setAiSwitch} fields={{ switch: s.key, state: "on" }} label="Turn back on" tone="good" />
                    ) : (
                      <ControlButton
                        action={setAiSwitch}
                        fields={{ switch: s.key, state: "off" }}
                        label="Switch off everywhere"
                        tone="danger"
                        reasonPrompt={`Why switch off “${s.label}” for every facility?`}
                      />
                    )
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </Card>

      <Card title="Facility switches" note="Switch one feature off for one facility, for example while a complaint is investigated.">
        {facilityOff.length === 0 ? (
          <p className="text-sm text-slate-500">No facility has an AI feature switched off.</p>
        ) : (
          <ul className="divide-y divide-slate-800">
            {facilityOff.map((r) => {
              const key = r.feature_key.slice(AI_SWITCH_PREFIX.length);
              return (
                <li key={`${r.tenant_id}:${r.feature_key}`} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <Link href={`/platform/tenants/${r.tenant_id}`} className="text-sm text-slate-200 hover:text-[#F97316]">
                      {names.get(r.tenant_id!) ?? r.tenant_id}
                    </Link>
                    <p className="text-xs text-slate-500">
                      {AI_SWITCHES.find((s) => s.key === key)?.label ?? key} · off since {formatDateTime(r.enabled_at)}
                      {r.notes ? ` · “${r.notes}”` : ""}
                    </p>
                  </div>
                  {canManage ? (
                    <ControlButton action={setAiSwitch} fields={{ switch: key, state: "on", tenant_id: r.tenant_id! }} label="Turn back on" tone="good" />
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        {canManage ? (
          <div className="mt-4 border-t border-slate-800 pt-4">
            <FacilitySwitchForm action={setAiSwitch} tenants={tenants} switches={AI_SWITCHES.map((s) => ({ key: s.key, label: s.label }))} />
          </div>
        ) : null}
      </Card>

      <div className="grid gap-5 xl:grid-cols-2">
        <Card title="By feature">
          <UsageTable groups={summary.byFeature} label="Feature" />
        </Card>
        <Card title="By provider">
          <UsageTable groups={summary.byProvider} label="Provider" />
        </Card>
      </div>

      <Card title="Busiest facilities" note="Calls without a facility (public demo, patients) are not listed here.">
        <UsageTable groups={summary.byTenant} label="Facility" names={names} />
      </Card>

      <Card title="Configuration on this deployment" note="Keys are set in Vercel environment variables; this page only shows whether they are present.">
        <ul className="grid gap-2 text-sm sm:grid-cols-2">
          {(Object.keys(PROVIDERS) as Array<keyof typeof PROVIDERS>).map((id) => (
            <li key={id} className="flex justify-between rounded-lg border border-slate-800 px-3 py-2">
              <span className="font-mono text-xs text-slate-300">{id}</span>
              <span className={providers.includes(id) ? "text-emerald-300" : "text-slate-500"}>{providers.includes(id) ? "Key set" : "No key"}</span>
            </li>
          ))}
          <li className="flex justify-between rounded-lg border border-slate-800 px-3 py-2">
            <span className="font-mono text-xs text-slate-300">chest X-ray CAD</span>
            <span className={cxrConfigured() ? "text-emerald-300" : "text-slate-500"}>
              {cxrConfigured() ? `Connected · threshold ${cxrThreshold()}` : "Not connected"}
            </span>
          </li>
        </ul>
        <p className="mt-3 text-xs text-slate-500">
          Model probes and the malaria evaluation stay on <Link href="/platform/intelligence" className="text-[#F97316] hover:underline">Intelligence</Link>.
        </p>
      </Card>
    </div>
  );
}
