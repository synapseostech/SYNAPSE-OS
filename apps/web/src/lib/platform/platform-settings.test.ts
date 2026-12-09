import { describe, expect, it, vi } from "vitest"

vi.mock("../supabase/server", () => ({ createServiceClient: vi.fn() }))

import { normalisePublicApplications, normaliseSettings } from "./platform-settings"

describe("platform settings", () => {
  it("defaults to writable and open when nothing is stored", () => {
    expect(normaliseSettings([])).toEqual({
      read_only_mode: { enabled: false, message: "" },
      public_applications: { open: true, message: "" },
    })
  })

  it("reads stored switches and only closes applications on an explicit false", () => {
    const s = normaliseSettings([
      { key: "read_only_mode", value: { enabled: true, message: " Upgrading the database " } },
      { key: "public_applications", value: { open: false, message: "Full for December" } },
    ])
    expect(s.read_only_mode).toEqual({ enabled: true, message: "Upgrading the database" })
    expect(s.public_applications).toEqual({ open: false, message: "Full for December" })
    expect(normalisePublicApplications({ open: "no" }).open).toBe(true)
    expect(normalisePublicApplications(null).open).toBe(true)
  })
})
