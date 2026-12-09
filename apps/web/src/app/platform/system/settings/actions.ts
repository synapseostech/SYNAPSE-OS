"use server";

import { revalidatePath } from "next/cache";
import { supabaseAdmin } from "@synapse/db/admin";
import { clearReadOnlyCache } from "@synapse/auth/read-only-mode";
import { requirePlatformAccess } from "@/lib/platform/auth";
import { stepUpResult } from "@/lib/platform/step-up";
import { clearPlatformSettingsCache, loadPlatformSettings } from "@/lib/platform/platform-settings";
import { logPlatformEvent } from "../../_lib/platform-data";

type Result = { ok: true; message: string } | { ok: false; error: string; code?: string };

async function save(actorId: string, key: string, value: Record<string, unknown>) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabaseAdmin as any)
    .from("platform_settings")
    .upsert({ key, value, updated_by: actorId, updated_at: new Date().toISOString() }, { onConflict: "key" });
  clearPlatformSettingsCache();
  clearReadOnlyCache();
  return error;
}

/** Read-only mode freezes writes on every facility: authenticator code and reason required. */
export async function setReadOnlyMode(formData: FormData): Promise<Result> {
  const actor = await requirePlatformAccess("feature_flag.manage");
  const enabled = String(formData.get("enabled") ?? "") === "true";
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 300);
  if (enabled && !reason) return { ok: false, error: "Write the message facilities will see." };
  const stepUp = await stepUpResult(actor);
  if (stepUp) return stepUp;

  const before = (await loadPlatformSettings({ fresh: true })).read_only_mode;
  const error = await save(actor.id, "read_only_mode", { enabled, message: enabled ? reason : "" });
  if (error) return { ok: false, error: "Could not save the switch." };
  await logPlatformEvent({
    actorId: actor.id,
    action: enabled ? "READ_ONLY_MODE_ON" : "READ_ONLY_MODE_OFF",
    entityType: "platform_settings",
    entityId: "read_only_mode",
    oldValue: before,
    metadata: { enabled, message: enabled ? reason : "" },
  });
  revalidatePath("/platform/system/settings");
  return {
    ok: true,
    message: enabled
      ? "Read-only mode is on. Every server applies it within 15 seconds."
      : "Read-only mode is off. Writes resume within 15 seconds.",
  };
}

export async function setPublicApplications(formData: FormData): Promise<Result> {
  const actor = await requirePlatformAccess("feature_flag.manage");
  const open = String(formData.get("open") ?? "") === "true";
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 300);

  const before = (await loadPlatformSettings({ fresh: true })).public_applications;
  const error = await save(actor.id, "public_applications", { open, message: open ? "" : reason });
  if (error) return { ok: false, error: "Could not save the switch." };
  await logPlatformEvent({
    actorId: actor.id,
    action: open ? "PUBLIC_APPLICATIONS_OPENED" : "PUBLIC_APPLICATIONS_CLOSED",
    entityType: "platform_settings",
    entityId: "public_applications",
    oldValue: before,
    metadata: { open, message: open ? "" : reason },
  });
  revalidatePath("/platform/system/settings");
  return { ok: true, message: open ? "Applications are open." : "Applications are closed." };
}
