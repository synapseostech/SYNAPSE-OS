"use server"

import { revalidatePath } from "next/cache"
import { supabaseAdmin } from "@synapse/db/admin"
import { requirePlatformAccess } from "@/lib/platform/auth"
import { logPlatformEvent } from "../_lib/platform-data"
import { INCIDENT_SEVERITIES, INCIDENT_STATUSES, appendIncidentUpdate, type IncidentUpdate } from "./incident-model"

type Result = { ok: true; message: string } | { ok: false; error: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const text = (fd: FormData, key: string, max: number) => String(fd.get(key) ?? "").trim().slice(0, max)

export async function openIncident(formData: FormData): Promise<Result> {
  const actor = await requirePlatformAccess("incident.manage")
  const title = text(formData, "title", 160)
  const service = text(formData, "service", 80) || "platform"
  const severity = text(formData, "severity", 8)
  const impact = text(formData, "impact", 1000)
  if (!title) return { ok: false, error: "Give the incident a title." }
  if (!(INCIDENT_SEVERITIES as readonly string[]).includes(severity)) return { ok: false, error: "Pick a severity." }

  const now = new Date().toISOString()
  const first: IncidentUpdate = { at: now, status: "INVESTIGATING", note: impact || "Incident opened.", by: actor.email }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabaseAdmin as any)
    .from("platform_incidents")
    .insert({
      title,
      service,
      severity,
      status: "INVESTIGATING",
      impact: impact || null,
      started_at: now,
      detected_at: now,
      owner_id: actor.id,
      created_by: actor.id,
      updates: [first],
      updated_at: now,
    })
    .select("id")
    .single()
  if (error) return { ok: false, error: "Could not open the incident." }

  await logPlatformEvent({ actorId: actor.id, action: "INCIDENT_OPENED", entityType: "platform_incidents", entityId: data.id, metadata: { title, service, severity } })
  revalidatePath("/platform/incidents")
  return { ok: true, message: "Incident opened." }
}

export async function updateIncident(formData: FormData): Promise<Result> {
  const actor = await requirePlatformAccess("incident.manage")
  const id = text(formData, "id", 40)
  const status = text(formData, "status", 20)
  const note = text(formData, "note", 1000)
  const rootCause = text(formData, "root_cause", 2000)
  if (!UUID.test(id)) return { ok: false, error: "Unknown incident." }
  if (!(INCIDENT_STATUSES as readonly string[]).includes(status)) return { ok: false, error: "Pick a status." }
  if (!note) return { ok: false, error: "Write what changed." }
  if (status === "RESOLVED" && !rootCause) return { ok: false, error: "Resolving needs a root cause." }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data: current } = await db.from("platform_incidents").select("id, status, updates").eq("id", id).maybeSingle()
  if (!current) return { ok: false, error: "Incident not found." }
  if (current.status === "RESOLVED") return { ok: false, error: "This incident is already resolved." }

  const now = new Date().toISOString()
  const updates = appendIncidentUpdate(current.updates, { at: now, status, note, by: actor.email })
  const patch: Record<string, unknown> = { status, updates, updated_at: now }
  if (status === "RESOLVED") {
    patch.resolved_at = now
    patch.root_cause = rootCause
  }
  const { error } = await db.from("platform_incidents").update(patch).eq("id", id).neq("status", "RESOLVED")
  if (error) return { ok: false, error: "Could not update the incident." }

  await logPlatformEvent({
    actorId: actor.id,
    action: status === "RESOLVED" ? "INCIDENT_RESOLVED" : "INCIDENT_UPDATED",
    entityType: "platform_incidents",
    entityId: id,
    oldValue: { status: current.status },
    metadata: { status, note },
  })
  revalidatePath("/platform/incidents")
  return { ok: true, message: status === "RESOLVED" ? "Incident resolved." : "Update posted." }
}
