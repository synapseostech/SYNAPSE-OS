import { runAi, type AiCallContext } from '@/lib/ai/gateway'
import type { MatchedInteraction } from './interaction-pack'

/**
 * Narrate pack hits for counselling — NEVER invent new interactions or clearance.
 * Returns null when Gemini is unavailable (caller should fail closed on explainer only).
 */
export async function explainPackHits(hits: MatchedInteraction[], context?: AiCallContext): Promise<string | null> {
  if (hits.length === 0) return null

  const payload = hits.map((h) => ({
    drugs: h.drugs,
    severity: h.severity,
    description: h.description,
    recommendation: h.recommendation,
    knowledgeVersion: h.knowledgeVersion,
  }))

  const prompt = `You are a pharmacy counselling assistant for East Africa.
You MUST ONLY rephrase the provided curated interaction hits for a pharmacist to say to a patient/colleague.
Rules:
- Do NOT add new drug pairs or severities not in the input
- Do NOT say the combination is safe or cleared
- Do NOT invent doses
- Keep under 120 words
- Plain language, practical counselling tone
- End with: "This is an explanation of curated pack hits — pharmacist verification still required."

Hits JSON:
${JSON.stringify(payload)}`

  // Through the AI gateway (provider fallback, call log). No patient data is sent.
  const result = await runAi({ feature: 'drug_explain', context, messages: [{ role: 'user', content: prompt }] })
  if (!result.ok) {
    if (result.failure !== 'not_configured') console.error('[pharmacy/explain-pack]', result.failure)
    return null
  }
  return result.content.trim() || null
}
