/**
 * Deterministic lab interpretation rules. These run before any AI and are the
 * authority on what is abnormal or critical: the AI explains them, it cannot
 * overrule them. Thresholds follow common adult reference practice and the
 * result's own reference range where the lab supplied one.
 */

export type LabRow = {
  test: string
  code?: string | null
  value: string
  numeric?: number | null
  unit?: string | null
  referenceRange?: string | null
  flag?: string | null
  critical?: boolean | null
}

export type RuleFinding = {
  id: string
  severity: "critical" | "significant" | "info"
  text: string
  followUp?: string
}

export type Patient = { ageYears?: number | null; sex?: "male" | "female" | null }

type Analyte =
  | "hb" | "mcv" | "wbc" | "neut" | "lymph" | "eos" | "plt"
  | "alt" | "ast" | "alp" | "ggt" | "tbil"
  | "creat" | "urea" | "na" | "k" | "glucose" | "crp" | "malaria"

const MATCHERS: Array<[Analyte, RegExp]> = [
  ["hb", /^(hb|hgb|haemoglobin|hemoglobin)\b/i],
  ["mcv", /\bmcv\b|mean (corpuscular|cell) volume/i],
  ["wbc", /^(wbc|tlc|white (blood )?cell|total (white|leu[ck]ocyte))/i],
  ["neut", /^(neut|neutrophil|gran)/i],
  ["lymph", /^lymph/i],
  ["eos", /^eos/i],
  ["plt", /^(plt|platelet)/i],
  ["alt", /\b(alt|sgpt|alanine)\b/i],
  ["ast", /\b(ast|sgot|aspartate)\b/i],
  ["alp", /\b(alp|alkaline phosphatase)\b/i],
  ["ggt", /\b(ggt|gamma)/i],
  ["tbil", /(total )?bilirubin|^t\.?bil/i],
  ["creat", /creat/i],
  ["urea", /\b(urea|bun)\b/i],
  ["na", /^(na\b|sodium)/i],
  ["k", /^(k\b|potassium)/i],
  ["glucose", /glucose|\b(rbs|fbs)\b/i],
  ["crp", /\bcrp\b|c-?reactive/i],
  ["malaria", /malaria|\bmps?\b|\bb\/s\b|\brdt\b|plasmodium/i],
]

function analyteOf(row: LabRow): Analyte | null {
  for (const key of [row.code ?? "", row.test]) {
    for (const [analyte, re] of MATCHERS) if (key && re.test(key.trim())) return analyte
  }
  return null
}

function numberOf(row: LabRow): number | null {
  if (typeof row.numeric === "number" && Number.isFinite(row.numeric)) return row.numeric
  const m = String(row.value ?? "").replace(/,/g, "").match(/-?\d+(\.\d+)?/)
  return m ? Number(m[0]) : null
}

/** "4.0-11.0", "4.0 – 11.0", "<40", "> 3.5". */
export function parseRange(range: string | null | undefined): { low: number | null; high: number | null } {
  const text = (range ?? "").replace(/,/g, "").trim()
  const between = text.match(/(-?\d+(?:\.\d+)?)\s*[-–—to]+\s*(-?\d+(?:\.\d+)?)/i)
  if (between) return { low: Number(between[1]), high: Number(between[2]) }
  const upper = text.match(/^[<≤]\s*=?\s*(\d+(?:\.\d+)?)/)
  if (upper) return { low: null, high: Number(upper[1]) }
  const lower = text.match(/^[>≥]\s*=?\s*(\d+(?:\.\d+)?)/)
  if (lower) return { low: Number(lower[1]), high: null }
  return { low: null, high: null }
}

// "+", "2+", "+++" end in a non-word character, so they are matched without \b.
const isPositive = (v: string) =>
  (/\b(pos|positive|seen|detected|reactive)\b/i.test(v) || /(^|\s|\d)\+{1,4}(\s|$)/.test(v)) &&
  !/\b(no|not|neg|negative|non-reactive)\b/i.test(v)

/** Creatinine in µmol/L whatever the reported unit. */
function creatUmol(n: number, unit?: string | null): number {
  return /mg\/dl/i.test(unit ?? "") || n < 20 ? n * 88.4 : n
}

/** Glucose in mmol/L whatever the reported unit. */
function glucoseMmol(n: number, unit?: string | null): number {
  return /mg\/dl/i.test(unit ?? "") || n > 40 ? n / 18 : n
}

export function interpretLabRules(rows: LabRow[], patient: Patient = {}): RuleFinding[] {
  const out: RuleFinding[] = []
  const by = new Map<Analyte, { n: number | null; row: LabRow; range: ReturnType<typeof parseRange> }>()
  for (const row of rows) {
    const a = analyteOf(row)
    if (a && !by.has(a)) by.set(a, { n: numberOf(row), row, range: parseRange(row.referenceRange) })
  }
  const n = (a: Analyte) => by.get(a)?.n ?? null
  const uln = (a: Analyte, fallback: number) => by.get(a)?.range.high ?? fallback

  // Anything the lab itself marked critical stays critical.
  for (const row of rows) {
    if (row.critical || /^(c|crit|critical|hh|ll|panic)$/i.test(row.flag ?? "")) {
      out.push({ id: `critical:${row.test}`, severity: "critical", text: `${row.test} ${row.value}${row.unit ? ` ${row.unit}` : ""} is flagged critical by the lab.`, followUp: "Phone the result to the requesting clinician now and record the call." })
    }
  }

  // Hb in g/L (e.g. 120) is converted to g/dL.
  const hbRaw = n("hb")
  const hb = hbRaw !== null && (hbRaw > 25 || /g\/l\b/i.test(by.get("hb")?.row.unit ?? "")) ? hbRaw / 10 : hbRaw
  if (hb !== null) {
    const low = patient.sex === "male" ? 13 : patient.sex === "female" ? 12 : 12
    if (hb < 7) out.push({ id: "anaemia-severe", severity: "critical", text: `Severe anaemia (Hb ${hb} g/dL).`, followUp: "Assess for transfusion and the cause (malaria, bleeding, sickle cell)." })
    else if (hb < low) {
      const mcv = n("mcv")
      const type = mcv === null ? "" : mcv < 80 ? " microcytic (consider iron deficiency, thalassaemia)" : mcv > 100 ? " macrocytic (consider B12/folate deficiency, alcohol, some ARVs)" : " normocytic (consider chronic disease, haemolysis, acute blood loss)"
      out.push({ id: "anaemia", severity: hb < 10 ? "significant" : "info", text: `Anaemia (Hb ${hb} g/dL),${type || " type not classifiable without MCV"}.` })
    }
  }

  const wbc = n("wbc")
  if (wbc !== null) {
    if (wbc > 30) out.push({ id: "leukocytosis-marked", severity: "critical", text: `Marked leukocytosis (WBC ${wbc} ×10⁹/L).`, followUp: "Review a blood film; consider severe sepsis or leukaemia." })
    else if (wbc > uln("wbc", 11)) {
      const neut = n("neut")
      out.push({ id: "leukocytosis", severity: "significant", text: `Leukocytosis (WBC ${wbc} ×10⁹/L)${neut !== null && neut > 7.5 ? " with neutrophilia, suggesting bacterial infection or inflammation" : ""}.` })
    } else if (wbc < 2) out.push({ id: "leukopenia-severe", severity: "critical", text: `Severe leukopenia (WBC ${wbc} ×10⁹/L).`, followUp: "Check the neutrophil count; isolate and treat fever promptly." })
    else if (wbc < (by.get("wbc")?.range.low ?? 4)) out.push({ id: "leukopenia", severity: "significant", text: `Leukopenia (WBC ${wbc} ×10⁹/L); consider viral infection, HIV, drugs or marrow suppression.` })
  }

  const eos = n("eos")
  const eosPercent = /%/.test(by.get("eos")?.row.unit ?? "")
  if (eos !== null && (eosPercent ? eos > 6 : eos > 0.5 && eos < 20)) out.push({ id: "eosinophilia", severity: "info", text: `Eosinophilia (${eos}); consider helminths, schistosomiasis or allergy.` })

  const plt = n("plt")
  if (plt !== null) {
    if (plt < 20) out.push({ id: "thrombocytopenia-severe", severity: "critical", text: `Severe thrombocytopenia (platelets ${plt} ×10⁹/L).`, followUp: "Bleeding risk: assess urgently; consider severe malaria, sepsis, viral haemorrhagic fever." })
    else if (plt < 150) out.push({ id: "thrombocytopenia", severity: plt < 50 ? "significant" : "info", text: `Thrombocytopenia (platelets ${plt} ×10⁹/L); common in malaria, also sepsis, HIV, drugs.` })
  }
  if (hb !== null && wbc !== null && plt !== null && hb < 10 && wbc < 4 && plt < 150) {
    out.push({ id: "pancytopenia", severity: "significant", text: "Pancytopenia (low Hb, WBC and platelets).", followUp: "Consider HIV, marrow infiltration, hypersplenism, visceral leishmaniasis; review a blood film." })
  }

  const alt = n("alt")
  const ast = n("ast")
  const alp = n("alp")
  const transaminase = Math.max(alt ?? 0, ast ?? 0)
  if (transaminase > 0) {
    const ratio = transaminase / uln(alt !== null ? "alt" : "ast", 40)
    if (ratio >= 10) out.push({ id: "hepatitis-severe", severity: "critical", text: `Very high transaminases (${Math.round(ratio)}× upper limit): acute hepatocellular injury.`, followUp: "Consider viral hepatitis, drug-induced liver injury (e.g. TB drugs, nevirapine), ischaemia; check INR and bilirubin." })
    else if (ratio >= 3) out.push({ id: "hepatocellular", severity: "significant", text: `Transaminases ${ratio.toFixed(1)}× upper limit: hepatocellular pattern.`, followUp: "Review hepatotoxic medicines; check hepatitis B/C serology." })
  }
  if (alp !== null && alp > 2 * uln("alp", 120) && (transaminase === 0 || transaminase / uln("alt", 40) < 3)) {
    out.push({ id: "cholestatic", severity: "significant", text: "Raised ALP with modest transaminases: cholestatic pattern.", followUp: "Consider biliary obstruction, infiltration, drugs; ultrasound abdomen." })
  }
  const tbil = n("tbil")
  if (tbil !== null) {
    const umol = /mg\/dl/i.test(by.get("tbil")?.row.unit ?? "") ? tbil * 17.1 : tbil
    if (umol > 50) out.push({ id: "jaundice", severity: umol > 300 ? "critical" : "significant", text: `Raised bilirubin (${Math.round(umol)} µmol/L), clinical jaundice likely.` })
  }

  const creat = n("creat")
  if (creat !== null) {
    const umol = creatUmol(creat, by.get("creat")?.row.unit)
    if (umol > 350) out.push({ id: "kidney-severe", severity: "critical", text: `Creatinine ${Math.round(umol)} µmol/L: severe kidney impairment.`, followUp: "Assess for AKI (volume, sepsis, nephrotoxins), potassium and urine output; renally adjust doses." })
    else if (umol > uln("creat", patient.sex === "female" ? 97 : 110)) out.push({ id: "kidney", severity: "significant", text: `Raised creatinine (${Math.round(umol)} µmol/L).`, followUp: "Compare with a previous value to tell acute from chronic; review nephrotoxic drugs (e.g. TDF)." })
  }

  const k = n("k")
  if (k !== null) {
    if (k >= 6.5) out.push({ id: "hyperkalaemia-severe", severity: "critical", text: `Potassium ${k} mmol/L: dangerous hyperkalaemia.`, followUp: "ECG now; exclude a haemolysed sample." })
    else if (k > 5.5) out.push({ id: "hyperkalaemia", severity: "significant", text: `Hyperkalaemia (K ${k} mmol/L). Exclude a haemolysed sample.` })
    else if (k < 2.5) out.push({ id: "hypokalaemia-severe", severity: "critical", text: `Potassium ${k} mmol/L: severe hypokalaemia.`, followUp: "Risk of arrhythmia; replace and monitor." })
    else if (k < 3.5) out.push({ id: "hypokalaemia", severity: "significant", text: `Hypokalaemia (K ${k} mmol/L); consider diarrhoea, vomiting, diuretics.` })
  }

  const na = n("na")
  if (na !== null) {
    if (na < 120 || na > 160) out.push({ id: "sodium-severe", severity: "critical", text: `Sodium ${na} mmol/L: severe dysnatraemia.`, followUp: "Correct slowly; check neurological state." })
    else if (na < 135) out.push({ id: "hyponatraemia", severity: "info", text: `Hyponatraemia (Na ${na} mmol/L).` })
    else if (na > 145) out.push({ id: "hypernatraemia", severity: "info", text: `Hypernatraemia (Na ${na} mmol/L); consider dehydration.` })
  }

  const glucose = n("glucose")
  if (glucose !== null) {
    const mmol = glucoseMmol(glucose, by.get("glucose")?.row.unit)
    if (mmol < 2.5) out.push({ id: "hypoglycaemia", severity: "critical", text: `Glucose ${mmol.toFixed(1)} mmol/L: hypoglycaemia.`, followUp: "Give glucose now; in malaria, consider quinine or severe disease." })
    else if (mmol > 20) out.push({ id: "hyperglycaemia-severe", severity: "critical", text: `Glucose ${mmol.toFixed(1)} mmol/L: severe hyperglycaemia.`, followUp: "Assess for DKA/HHS: ketones, hydration, potassium." })
    else if (mmol >= 11.1) out.push({ id: "hyperglycaemia", severity: "significant", text: `Glucose ${mmol.toFixed(1)} mmol/L: in the diabetic range on a random sample.` })
  }

  const crp = n("crp")
  if (crp !== null && crp > 100) out.push({ id: "crp-high", severity: "significant", text: `CRP ${crp} mg/L: marked inflammation; bacterial infection likely.` })

  const malaria = by.get("malaria")
  if (malaria && isPositive(malaria.row.value)) {
    const severe = (hb !== null && hb < 7) || (glucose !== null && glucoseMmol(glucose, by.get("glucose")?.row.unit) < 2.2) || (creat !== null && creatUmol(creat, by.get("creat")?.row.unit) > 265)
    out.push({
      id: "malaria",
      severity: severe ? "critical" : "significant",
      text: `Malaria positive${severe ? " with laboratory features of severe malaria" : ""}.`,
      followUp: severe ? "Treat as severe malaria: IV artesunate per Uganda Clinical Guidelines." : "Treat per Uganda Clinical Guidelines; check for danger signs.",
    })
  }

  // Most severe first, no duplicate ids.
  const rank = { critical: 0, significant: 1, info: 2 } as const
  const seen = new Set<string>()
  return out.filter((f) => (seen.has(f.id) ? false : (seen.add(f.id), true))).sort((a, b) => rank[a.severity] - rank[b.severity])
}
