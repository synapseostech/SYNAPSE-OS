import { describe, expect, it } from "vitest"
import { appendIncidentUpdate, incidentDuration } from "./incident-model"

describe("incident timeline", () => {
  it("appends to a valid timeline, drops junk and caps the length", () => {
    const u = (n: number) => ({ at: `2026-12-06T0${n}:00:00Z`, status: "INVESTIGATING", note: `n${n}`, by: null })
    expect(appendIncidentUpdate(null, u(1))).toEqual([u(1)])
    expect(appendIncidentUpdate([u(1), "junk", { no: 1 }], u(2))).toEqual([u(1), u(2)])
    expect(appendIncidentUpdate([u(1), u(2), u(3)], u(4), 2)).toEqual([u(3), u(4)])
  })

  it("reports how long an incident has run", () => {
    const now = new Date("2026-12-06T12:00:00Z")
    expect(incidentDuration("2026-12-06T11:15:00Z", null, now)).toBe("45 min")
    expect(incidentDuration("2026-12-06T09:30:00Z", "2026-12-06T11:00:00Z", now)).toBe("1 h 30 min")
    expect(incidentDuration("2026-12-01T12:00:00Z", null, now)).toBe("5 days")
    expect(incidentDuration(null, null, now)).toBe("—")
  })
})
