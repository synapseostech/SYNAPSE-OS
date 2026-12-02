export * from "./common"
export * from "./nira"
export * from "./cphl"
export * from "./insurer"
export * from "./efris"

import type { NationalSystem, SystemDescriptor } from "./common"
import { NIRA_DESCRIPTOR } from "./nira"
import { CPHL_DESCRIPTOR } from "./cphl"
import { INSURER_DESCRIPTOR } from "./insurer"
import { EFRIS_DESCRIPTOR } from "./efris"

export const NATIONAL_DESCRIPTORS: Record<NationalSystem, SystemDescriptor> = {
  nira: NIRA_DESCRIPTOR,
  cphl: CPHL_DESCRIPTOR,
  insurer: INSURER_DESCRIPTOR,
  efris: EFRIS_DESCRIPTOR,
}

export function isNationalSystem(v: string): v is NationalSystem {
  return v in NATIONAL_DESCRIPTORS
}
