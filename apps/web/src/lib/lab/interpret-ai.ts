/**
 * Lab interpretation: deterministic rules first, then an AI explanation
 * through the gateway. The AI sees the results, the rule findings, age and
 * sex, never the patient's name. It may explain and suggest; it cannot clear
 * a critical value, verify or release a result.
 */
import { parseJsonReply, runAi, type AiCallContext, type AiLogger } from "../ai/gateway"
import { interpretLabRules, type LabRow, type Patient, type RuleFinding } from "./interpretation-rules"

export const LAB_PROMPT_VERSION = "lab.interpret.v1"

export type PreviousValue = { test: string; value: string; unit?: string | null; at: string }

export type LabInterpretation = {
  summary: string
  pattern: string
  possibleRelevance: string
  suggestedFollowUp: string[]
  caveats: string[]
}

const SYSTEM = `You are a clinical laboratory decision-support assistant for hospitals in Uganda.
You receive one patient's results, earlier values for comparison, and findings from deterministic rules.
The rule findings are authoritative: never contradict them, never call a critical value normal or safe.
Explain what the pattern may mean for the clinician in plain clinical English. Do not diagnose; say "may be consistent with".
Consider pre-analytical problems (haemolysis, delayed processing, wrong tube) when values are implausible.
Return one JSON object: {"summary": string (2-3 sentences), "pattern": string (short name), "possibleRelevance": string,
"suggestedFollowUp": string[] (max 4, concrete tests or actions), "caveats": string[] (max 3)}.`

function line(row: LabRow) {
  return `- ${row.test}: ${row.value}${row.unit ? ` ${row.unit}` : ""}${row.referenceRange ? ` (ref ${row.referenceRange})` : ""}${row.critical ? " [CRITICAL]" : row.flag ? ` [${row.flag}]` : ""}`
}

export function normaliseInterpretation(value: unknown): LabInterpretation | null {
  if (!value || typeof value !== "object") return null
  const v = value as Record<string, unknown>
  const str = (x: unknown) => (typeof x === "string" ? x.trim().slice(0, 1200) : "")
  const list = (x: unknown, max: number) => (Array.isArray(x) ? x.map(str).filter(Boolean).slice(0, max) : [])
  const summary = str(v.summary)
  if (!summary) return null
  return {
    summary,
    pattern: str(v.pattern),
    possibleRelevance: str(v.possibleRelevance ?? v.possible_relevance),
    suggestedFollowUp: list(v.suggestedFollowUp ?? v.suggested_follow_up, 4),
    caveats: list(v.caveats, 3),
  }
}

export async function interpretLabResults(input: {
  rows: LabRow[]
  patient?: Patient
  previous?: PreviousValue[]
  known?: Array<string | null | undefined>
  context?: AiCallContext
  env?: NodeJS.Dict<string>
  fetchImpl?: typeof fetch
  logger?: AiLogger
}): Promise<{
  findings: RuleFinding[]
  ai: LabInterpretation | null
  provider: string | null
  model: string | null
  aiFailure: string | null
}> {
  const findings = interpretLabRules(input.rows, input.patient)
  const who = `${input.patient?.ageYears ?? "unknown"} years, ${input.patient?.sex ?? "sex not recorded"}`
  const previous = (input.previous ?? []).slice(0, 20).map((p) => `- ${p.test}: ${p.value}${p.unit ? ` ${p.unit}` : ""} (${p.at.slice(0, 10)})`)
  const result = await runAi({
    feature: "lab_interpretation",
    json: true,
    known: input.known,
    context: input.context,
    env: input.env,
    fetchImpl: input.fetchImpl,
    logger: input.logger,
    messages: [
      { role: "system", content: SYSTEM },
      {
        role: "user",
        content: [
          `Patient: ${who}`,
          "Results:",
          ...input.rows.slice(0, 40).map(line),
          previous.length ? "Earlier verified values:" : "No earlier values on record.",
          ...previous,
          findings.length ? "Rule findings (authoritative):" : "Rule findings: none.",
          ...findings.map((f) => `- [${f.severity}] ${f.text}`),
        ].join("\n"),
      },
    ],
  })
  if (!result.ok) return { findings, ai: null, provider: null, model: null, aiFailure: result.failure }
  const ai = normaliseInterpretation(parseJsonReply(result.content))
  return { findings, ai, provider: result.provider, model: result.model, aiFailure: ai ? null : "invalid_response" }
}
