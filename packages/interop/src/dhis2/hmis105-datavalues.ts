/**
 * HMIS 105 report → DHIS2 aggregate data values, through facility-managed
 * mappings. MoH eHMIS identifies each HMIS 105 diagnosis line by a data
 * element uid and each age/sex cell by a category option combo uid; those uids
 * come from the national instance (hmis.health.go.ug metadata), so Synapse
 * stores them as mappings rather than hard-coding them.
 *
 * A cell with no mapping is reported back as unmapped and never guessed.
 */

import type { Hmis105Report, AgeBand } from "./hmis105"
import type { Dhis2DataValue } from "./types"

export type Hmis105Mapping = {
  categoryKey: string
  /** Age band key, or "*" when DHIS2 only takes the total for this line. */
  ageBand: AgeBand | "*"
  /** "M" | "F", or "*" for both sexes together. */
  sex: "M" | "F" | "*"
  dataElement: string
  categoryOptionCombo?: string | null
  attributeOptionCombo?: string | null
}

export type Hmis105DataValuesResult = {
  values: Dhis2DataValue[]
  unmapped: Array<{ categoryKey: string; ageBand: string; sex: string; count: number }>
  mappedCases: number
}

const UID_RE = /^[A-Za-z][A-Za-z0-9]{10}$/

export function isDhis2Uid(v: string): boolean {
  return UID_RE.test(v)
}

export function hmis105ToDataValues(
  report: Hmis105Report,
  orgUnit: string,
  mappings: Hmis105Mapping[],
): Hmis105DataValuesResult {
  const values: Dhis2DataValue[] = []
  const unmapped: Hmis105DataValuesResult["unmapped"] = []
  let mappedCases = 0
  const byKey = new Map<string, Hmis105Mapping[]>()
  for (const m of mappings) (byKey.get(m.categoryKey) ?? byKey.set(m.categoryKey, []).get(m.categoryKey)!).push(m)

  for (const row of report.rows) {
    if (row.total === 0) continue
    const maps = byKey.get(row.key) ?? []
    const total = maps.find((m) => m.ageBand === "*" && m.sex === "*")
    if (total) {
      values.push(dv(total, orgUnit, report.period, row.total))
      mappedCases += row.total
      continue
    }
    for (const [band, cell] of Object.entries(row.bands) as Array<[AgeBand, { M: number; F: number; U: number }]>) {
      for (const sex of ["M", "F"] as const) {
        const count = cell[sex]
        if (!count) continue
        const m = maps.find((x) => x.ageBand === band && x.sex === sex)
        if (m) {
          values.push(dv(m, orgUnit, report.period, count))
          mappedCases += count
        } else {
          unmapped.push({ categoryKey: row.key, ageBand: band, sex, count })
        }
      }
      if (cell.U) unmapped.push({ categoryKey: row.key, ageBand: band, sex: "U", count: cell.U })
    }
  }
  // DHIS2 rejects duplicate (dataElement, coc, aoc) tuples in one payload: sum them.
  const merged = new Map<string, Dhis2DataValue>()
  for (const v of values) {
    const k = `${v.dataElement}|${v.categoryOptionCombo ?? ""}|${v.attributeOptionCombo ?? ""}`
    const prior = merged.get(k)
    if (prior) prior.value = String(Number(prior.value) + Number(v.value))
    else merged.set(k, { ...v })
  }
  return { values: [...merged.values()], unmapped, mappedCases }
}

function dv(m: Hmis105Mapping, orgUnit: string, period: string, count: number): Dhis2DataValue {
  const v: Dhis2DataValue = { dataElement: m.dataElement, orgUnit, period, value: String(count) }
  if (m.categoryOptionCombo) v.categoryOptionCombo = m.categoryOptionCombo
  if (m.attributeOptionCombo) v.attributeOptionCombo = m.attributeOptionCombo
  return v
}
