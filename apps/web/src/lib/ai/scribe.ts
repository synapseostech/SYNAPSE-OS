/**
 * Ambient scribe: turn a consultation transcript into a draft write-up for
 * the OPD consultation screen. The clinician reviews every field; nothing is
 * saved to the encounter until they apply it, and it is signed as usual.
 */
import { parseJsonReply, runAi, type AiCallContext, type AiResult, type AiLogger } from "./gateway"

export const SCRIBE_FIELDS = [
  "hpi",
  "ros",
  "pmh",
  "medications",
  "allergies",
  "familySocial",
  "examination",
  "assessment",
  "plan",
] as const

export type ScribeField = (typeof SCRIBE_FIELDS)[number]
export type ScribeDraft = Partial<Record<ScribeField, string>>

export const SCRIBE_PROMPT_VERSION = "scribe.opd.v1"

export const SCRIBE_SYSTEM_PROMPT = `You are a clinical scribe for outpatient consultations in Uganda.
You receive a transcript of a conversation between a clinician and a patient (it may mix English, Luganda, Swahili or other languages; write the note in English).
Write ONLY what was said. Never invent findings, vital signs, doses, results or diagnoses. If something was not discussed, leave that field as an empty string.
Return one JSON object with exactly these string fields:
"hpi" (history of presenting complaint: onset, duration, character, associated symptoms),
"ros" (pertinent positives and negatives),
"pmh" (past medical and surgical history, HIV status, pregnancies if mentioned),
"medications" (current medicines including herbal),
"allergies",
"familySocial",
"examination" (only findings the clinician stated aloud),
"assessment" (only the clinician's own stated impression; do not add your own),
"plan" (investigations, treatment and follow-up the clinician stated).
Write concise clinical English. Identifiers have been replaced by tokens such as [PERSON]; keep the tokens out of the note.`

/** Keep only known fields, as trimmed strings, capped to the write-up limits. */
export function normaliseScribeDraft(value: unknown): ScribeDraft {
  const draft: ScribeDraft = {}
  if (!value || typeof value !== "object") return draft
  for (const field of SCRIBE_FIELDS) {
    const raw = (value as Record<string, unknown>)[field]
    const text = Array.isArray(raw) ? raw.filter((x) => typeof x === "string").join("\n") : typeof raw === "string" ? raw : ""
    const clean = text.replace(/\[(PERSON|SYNAPSE_ID|NATIONAL_ID|PHONE|EMAIL)\]/g, "").trim().slice(0, 8000)
    if (clean && !/^(n\/?a|none|not (discussed|mentioned|stated))\.?$/i.test(clean)) draft[field] = clean
  }
  return draft
}

export async function draftWriteupFromTranscript(input: {
  transcript: string
  chiefComplaint?: string | null
  known?: Array<string | null | undefined>
  context?: AiCallContext
  env?: NodeJS.Dict<string>
  fetchImpl?: typeof fetch
  logger?: AiLogger
}): Promise<{ result: AiResult; draft: ScribeDraft | null }> {
  const result = await runAi({
    feature: "scribe_soap",
    json: true,
    known: input.known,
    context: input.context,
    env: input.env,
    fetchImpl: input.fetchImpl,
    logger: input.logger,
    messages: [
      { role: "system", content: SCRIBE_SYSTEM_PROMPT },
      {
        role: "user",
        content: `${input.chiefComplaint ? `Chief complaint recorded at triage: ${input.chiefComplaint}\n\n` : ""}Transcript:\n${input.transcript.slice(0, 24_000)}`,
      },
    ],
    mockContent: JSON.stringify({ hpi: "Mock scribe draft (development only).", plan: "" }),
  })
  if (!result.ok) return { result, draft: null }
  const parsed = parseJsonReply(result.content)
  return { result, draft: parsed ? normaliseScribeDraft(parsed) : null }
}
