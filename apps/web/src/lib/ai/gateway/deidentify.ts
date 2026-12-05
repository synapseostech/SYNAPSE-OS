/**
 * Strip direct identifiers from text before it leaves for a third-party model.
 *
 * Free-tier providers may keep prompts, so nothing that names a person goes
 * out: no names we know, Synapse IDs, national IDs, phone numbers, emails or
 * calendar dates. Clinical content (symptoms, durations like "3 days", vitals,
 * lab values, ages) is kept, because that is what the model needs.
 *
 * This is a safety net, not a guarantee: callers should still send the least
 * context that answers the question.
 */

export type Deidentified = { text: string; replaced: number }

const PATTERNS: Array<{ re: RegExp; token: string }> = [
  { re: /\bSYN-UG-[A-Z0-9]{4,10}\b/gi, token: "[SYNAPSE_ID]" },
  // Uganda National ID (NIN): CM/CF + 12 alphanumerics.
  { re: /\bC[MF][A-Z0-9]{12}\b/gi, token: "[NATIONAL_ID]" },
  { re: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, token: "[EMAIL]" },
  // +256 7xx xxx xxx, 07xx xxx xxx, and other 9+ digit phone-like runs.
  { re: /(?:\+?256[\s-]?|\b0)7\d{2}[\s-]?\d{3}[\s-]?\d{3}\b/g, token: "[PHONE]" },
  { re: /\+\d{1,3}[\s-]?\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}\b/g, token: "[PHONE]" },
  // Calendar dates: 2026-12-05, 05/12/2026, 5-12-26, 5 Dec 2026, December 5, 2026.
  { re: /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?)?\b/g, token: "[DATE]" },
  { re: /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/g, token: "[DATE]" },
  {
    re: /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?,?\s+\d{4}\b/gi,
    token: "[DATE]",
  },
  {
    re: /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}\b/gi,
    token: "[DATE]",
  },
]

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/**
 * @param known Identifiers the caller knows belong to people in this record
 *   (patient name, next of kin, clinician name, medical record number). Each
 *   name is also matched word by word, so "Amina Nakato" removes a lone
 *   "Nakato" too. Words shorter than 3 letters are ignored to avoid eating
 *   ordinary text.
 */
export function deidentify(input: string, known: Array<string | null | undefined> = []): Deidentified {
  let text = input
  let replaced = 0
  const swap = (re: RegExp, token: string) => {
    text = text.replace(re, () => {
      replaced += 1
      return token
    })
  }

  // Structured identifiers first, so a name inside an email address does not
  // break the email apart before it can be matched whole.
  for (const { re, token } of PATTERNS) swap(re, token)

  const terms = new Set<string>()
  for (const raw of known) {
    const value = raw?.trim()
    if (!value) continue
    terms.add(value)
    for (const word of value.split(/\s+/)) if (word.length >= 3) terms.add(word)
  }
  // Longest first so "Amina Nakato" goes before "Amina".
  for (const term of [...terms].sort((a, b) => b.length - a.length)) {
    swap(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(term)}(?![\\p{L}\\p{N}])`, "giu"), "[PERSON]")
  }
  return { text, replaced }
}
