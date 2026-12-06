"use server";

import { revalidatePath } from "next/cache";
import { supabaseAdmin } from "@synapse/db/admin";
import { requirePlatformAccess } from "@/lib/platform/auth";
import { stepUpResult } from "@/lib/platform/step-up";
import { aiSwitchFlag, clearAiSwitchCache, isAiSwitchKey } from "@/lib/ai/gateway/switches";
import { logPlatformEvent } from "../_lib/platform-data";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Result = { ok: true; message: string } | { ok: false; error: string; code?: string };

/**
 * Turn an AI switch off or back on, platform-wide or for one facility.
 * "On" deletes the off-row (AI is on by default); "off" stores
 * feature_flags(ai.<switch>, is_enabled=false). Platform-wide changes need a
 * fresh authenticator code. Every change is in the audit log.
 */
export async function setAiSwitch(formData: FormData): Promise<Result> {
  const actor = await requirePlatformAccess("feature_flag.manage");
  const key = String(formData.get("switch") ?? "");
  const tenantId = String(formData.get("tenant_id") ?? "").trim() || null;
  const state = String(formData.get("state") ?? "");
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 500);

  if (!isAiSwitchKey(key)) return { ok: false, error: "Unknown AI switch." };
  if (state !== "on" && state !== "off") return { ok: false, error: "State must be on or off." };
  if (tenantId && !UUID.test(tenantId)) return { ok: false, error: "Pick a facility." };
  if (state === "off" && !reason) return { ok: false, error: "Give a reason for switching AI off." };
  if (!tenantId) {
    const stepUp = await stepUpResult(actor);
    if (stepUp) return stepUp;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any;
  if (tenantId) {
    const { data: tenant } = await db.from("tenants").select("id").eq("id", tenantId).maybeSingle();
    if (!tenant) return { ok: false, error: "Facility not found." };
  }

  const flag = aiSwitchFlag(key);
  let del = db.from("feature_flags").delete().eq("feature_key", flag);
  del = tenantId ? del.eq("tenant_id", tenantId) : del.is("tenant_id", null);
  const { error: delError } = await del;
  if (delError) return { ok: false, error: "Could not update the switch." };

  if (state === "off") {
    const { error } = await db.from("feature_flags").insert({
      tenant_id: tenantId,
      feature_key: flag,
      is_enabled: false,
      enabled_by: actor.id,
      enabled_at: new Date().toISOString(),
      notes: reason,
    });
    if (error) return { ok: false, error: "Could not update the switch." };
  }

  clearAiSwitchCache();
  await logPlatformEvent({
    actorId: actor.id,
    action: state === "off" ? "AI_SWITCH_OFF" : "AI_SWITCH_ON",
    entityType: "feature_flags",
    entityId: tenantId ?? flag,
    tenantId,
    metadata: { switch: key, scope: tenantId ? "facility" : "platform", reason: reason || null },
  });
  revalidatePath("/platform/ai");
  if (tenantId) revalidatePath(`/platform/tenants/${tenantId}`);
  return {
    ok: true,
    message: `${state === "off" ? "Switched off" : "Switched back on"}. Every server picks this up within 30 seconds.`,
  };
}
