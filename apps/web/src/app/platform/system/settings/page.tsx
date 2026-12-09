export const dynamic = "force-dynamic";

import Link from "next/link";
import { supabaseAdmin } from "@synapse/db/admin";
import { requirePlatformPage } from "../../../../lib/platform/auth";
import { loadPlatformSettings } from "../../../../lib/platform/platform-settings";
import { PlatformPageHeader } from "../../_components/platform-page-header";
import { ControlButton } from "../../_components/control-button";
import { formatDateTime } from "../../_lib/platform-data";
import { setPublicApplications, setReadOnlyMode } from "./actions";

function Switch({
  title,
  description,
  on,
  onLabel,
  offLabel,
  detail,
  children,
}: {
  title: string;
  description: string;
  on: boolean;
  onLabel: string;
  offLabel: string;
  detail?: string | null;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-slate-800 bg-[#111117] p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h2 className="text-base font-semibold text-white">{title}</h2>
          <p className="mt-1 text-sm text-slate-400">{description}</p>
          {detail ? <p className="mt-2 text-xs text-slate-500">{detail}</p> : null}
        </div>
        <span className={`rounded px-2 py-1 text-xs font-semibold ${on ? "bg-red-500/15 text-red-200" : "bg-emerald-500/15 text-emerald-300"}`}>
          {on ? onLabel : offLabel}
        </span>
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}

export default async function SystemSettingsPage() {
  await requirePlatformPage("/platform/system/settings");
  const settings = await loadPlatformSettings({ fresh: true });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: rows } = await (supabaseAdmin as any).from("platform_settings").select("key, updated_at, updated_by");
  const meta = new Map(((rows ?? []) as Array<{ key: string; updated_at: string | null }>).map((r) => [r.key, r.updated_at]));
  const readOnly = settings.read_only_mode;
  const apps = settings.public_applications;
  const changed = (key: string) => (meta.get(key) ? `Last changed ${formatDateTime(meta.get(key))}.` : null);

  return (
    <div className="space-y-6">
      <PlatformPageHeader
        eyebrow="Platform switches"
        title="Switches that affect every facility"
        description="Each change is recorded in the audit log. AI features have their own switches on AI control."
      />

      <Switch
        title="Read-only mode"
        description="Facilities can still open and read records, but every save, payment entry and result is refused with your message. Use it during a database migration or while you contain an incident. Sign-in, this console, payment webhooks and scheduled jobs keep working."
        on={readOnly.enabled}
        onLabel="READ-ONLY"
        offLabel="Writable"
        detail={[readOnly.enabled && readOnly.message ? `Message: “${readOnly.message}”` : null, changed("read_only_mode")].filter(Boolean).join(" ")}
      >
        {readOnly.enabled ? (
          <ControlButton action={setReadOnlyMode} fields={{ enabled: "false" }} label="Turn read-only mode off" tone="good" confirmText="Let facilities save again?" />
        ) : (
          <ControlButton
            action={setReadOnlyMode}
            fields={{ enabled: "true" }}
            label="Turn read-only mode on"
            tone="danger"
            confirmText="Every facility will be unable to save anything until you turn this off. Continue?"
            reasonPrompt="Message facilities will see (for example: Upgrading the database, back by 10:30):"
          />
        )}
      </Switch>

      <Switch
        title="Public applications"
        description="The pilot, professional and hospital-interest forms on synapseos.tech. Close them when you cannot take on new facilities; visitors see your message instead."
        on={!apps.open}
        onLabel="CLOSED"
        offLabel="Open"
        detail={[!apps.open && apps.message ? `Message: “${apps.message}”` : null, changed("public_applications")].filter(Boolean).join(" ")}
      >
        {apps.open ? (
          <ControlButton
            action={setPublicApplications}
            fields={{ open: "false" }}
            label="Close applications"
            tone="danger"
            reasonPrompt="Message visitors will see:"
          />
        ) : (
          <ControlButton action={setPublicApplications} fields={{ open: "true" }} label="Open applications" tone="good" />
        )}
      </Switch>

      <p className="text-xs text-slate-500">
        Keys and integrations are listed on <Link href="/platform/settings" className="text-[#F97316] hover:underline">Settings</Link>. AI is switched on <Link href="/platform/ai" className="text-[#F97316] hover:underline">AI control</Link>.
      </p>
    </div>
  );
}
