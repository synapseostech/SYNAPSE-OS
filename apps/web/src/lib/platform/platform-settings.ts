/**
 * Platform-wide switches stored in platform_settings (service role only) and
 * set from admin.synapseos.tech → Platform switches.
 *
 *   read_only_mode        enforced by the web and pharmacy middlewares
 *                         (@synapse/auth/read-only-mode)
 *   public_applications   enforced by the public application forms
 *                         (/api/applications/*) through applicationsClosedResponse
 *
 * Reads are cached per server instance for SETTINGS_TTL_MS and fail open to
 * the defaults, so a database blip never closes the public forms.
 */
import { NextResponse } from "next/server"
import { normaliseReadOnly, type ReadOnlyState } from "@synapse/auth/read-only-mode"
import { createServiceClient } from "../supabase/server"

export const SETTINGS_TTL_MS = 30_000

export type PublicApplications = { open: boolean; message: string }

export type PlatformSettings = {
  read_only_mode: ReadOnlyState
  public_applications: PublicApplications
}

export type PlatformSettingKey = keyof PlatformSettings

export const PLATFORM_SETTING_KEYS: PlatformSettingKey[] = ["read_only_mode", "public_applications"]

export function normalisePublicApplications(value: unknown): PublicApplications {
  const v = value && typeof value === "object" ? (value as Record<string, unknown>) : {}
  return {
    open: v.open !== false,
    message: typeof v.message === "string" ? v.message.trim().slice(0, 300) : "",
  }
}

export function normaliseSettings(rows: Array<{ key: string; value: unknown }>): PlatformSettings {
  const byKey = new Map(rows.map((r) => [r.key, r.value]))
  return {
    read_only_mode: normaliseReadOnly(byKey.get("read_only_mode")),
    public_applications: normalisePublicApplications(byKey.get("public_applications")),
  }
}

let cached: { at: number; settings: PlatformSettings } | null = null

export function clearPlatformSettingsCache() {
  cached = null
}

export async function loadPlatformSettings(options: { fresh?: boolean } = {}): Promise<PlatformSettings> {
  if (!options.fresh && cached && Date.now() - cached.at < SETTINGS_TTL_MS) return cached.settings
  let rows: Array<{ key: string; value: unknown }> = []
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (createServiceClient() as any)
      .from("platform_settings")
      .select("key, value")
      .in("key", PLATFORM_SETTING_KEYS)
    if (!error) rows = data ?? []
  } catch {
    // defaults below
  }
  const settings = normaliseSettings(rows)
  cached = { at: Date.now(), settings }
  return settings
}

/** For the public application routes: a 503 when the admin has closed them, else null. */
export async function applicationsClosedResponse(): Promise<NextResponse | null> {
  const { public_applications } = await loadPlatformSettings()
  if (public_applications.open) return null
  return NextResponse.json(
    {
      code: "APPLICATIONS_CLOSED",
      error: public_applications.message || "Applications are closed for now. Please write to hello@synapseos.tech and we will get back to you.",
    },
    { status: 503 },
  )
}
