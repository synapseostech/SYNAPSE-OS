import { NextRequest, NextResponse } from "next/server";
import { parseClinicalDemoResponse } from "../../../../lib/ai/clinical-json";
import { configuredProviders, publicAiError, runAi } from "../../../../lib/ai/gateway";
import { checkRateLimit, rateLimiters } from "../../../../lib/rate-limit";

export const runtime = "nodejs";
export const maxDuration = 30;

type DemoBody = {
  chiefComplaint: string;
  age?: number;
  sex?: string;
  vitals?: Record<string, number>;
  requestFollowUp?: boolean;
  duration?: string;
  pregnancy?: string;
  pastHistory?: string;
  allergies?: string;
  medications?: string;
  riskNotes?: string;
};

function optionalLine(label: string, value: string | undefined): string {
  const trimmed = value?.trim();
  return trimmed ? `${label}: ${trimmed}` : `${label}: not provided`;
}

const CLINICAL_PROMPT = (
  chiefComplaint: string,
  age: number | undefined,
  sex: string | undefined,
  vitalsText: string,
  withFollowUp: boolean,
  extras: {
    duration?: string;
    pregnancy?: string;
    pastHistory?: string;
    allergies?: string;
    medications?: string;
    riskNotes?: string;
  }
) =>
  `You are a clinical decision support AI for hospitals in Uganda and East Africa.

Patient: ${age ?? "?"} year old ${sex ?? "unknown"}
Chief Complaint: "${chiefComplaint}"
${optionalLine("Duration", extras.duration)}
${optionalLine("Pregnancy status", extras.pregnancy)}
${optionalLine("Past medical history", extras.pastHistory)}
${optionalLine("Allergies", extras.allergies)}
${optionalLine("Current medications", extras.medications)}
${optionalLine("Other risk notes (travel, contacts, chronic illness)", extras.riskNotes)}
Vitals: ${vitalsText}

Return ONLY valid JSON. No markdown. No preamble.
{
  "differentials": [
    {
      "condition": "string",
      "icd11_code": "string or null",
      "confidence": "high|medium|low",
      "rationale": "one sentence",
      "key_features": "brief distinguishing features"
    }
  ],
  "suggested_workup": ["test name"],
  "red_flags": ["flag"],
  "clinical_note": "one sentence summary",
  "ucg_reference": "string or null"${withFollowUp ? ',\n  "follow_up_questions": ["targeted question that would most reduce diagnostic uncertainty"]' : ""}
}

${withFollowUp ? "Include exactly 3 follow_up_questions that would most sharpen the differential (travel, sick contacts, pregnancy, meds, etc.). " : ""}Use all provided history when ranking differentials. Prioritise East African endemic diseases. Prefer tests available at district hospital level. Max 5 differentials.`;

const SYSTEM_PROMPT =
  "You are a clinical decision-support assistant. Reply with a single JSON object only. Never wrap it in markdown. Never include chain-of-thought.";

// Whole request budget, leaving margin under the 30 s function limit.
const TOTAL_REQUEST_BUDGET_MS = 25_000;

export async function POST(req: NextRequest) {
  const requestStart = Date.now();
  const ip = req.headers.get("x-forwarded-for") ?? "unknown";
  const { success } = await checkRateLimit(rateLimiters.demoAi, ip);
  if (!success) {
    return NextResponse.json(
      { error: "Demo rate limit exceeded. Try again in an hour." },
      { status: 429 }
    );
  }

  const body = (await req.json()) as DemoBody;
  const {
    chiefComplaint,
    age,
    sex,
    vitals,
    requestFollowUp,
    duration,
    pregnancy,
    pastHistory,
    allergies,
    medications,
    riskNotes,
  } = body;

  if (!chiefComplaint) {
    return NextResponse.json({ error: "chiefComplaint is required" }, { status: 400 });
  }

  const vitalsText = vitals
    ? `Temp: ${vitals.temperature_c ?? "?"}°C, HR: ${vitals.heart_rate ?? "?"}, BP: ${vitals.bp_systolic ?? "?"}/${vitals.bp_diastolic ?? "?"}, SpO2: ${vitals.spo2 ?? "?"}%`
    : "not recorded";

  const prompt = CLINICAL_PROMPT(
    chiefComplaint,
    age,
    sex,
    vitalsText,
    Boolean(requestFollowUp),
    { duration, pregnancy, pastHistory, allergies, medications, riskNotes }
  );

  // One gateway call: Groq, then OpenRouter, Gemini, DeepSeek, NVIDIA, each
  // provider's models in turn, inside one time budget, logged to ai_call_logs.
  if (configuredProviders().length === 0) {
    return NextResponse.json(
      { error: "Clinical demo is not configured. Set an AI provider key on the server." },
      { status: 503 }
    );
  }

  const elapsed = Date.now() - requestStart;
  const result = await runAi({
    feature: "demo",
    json: true,
    timeoutMs: Math.max(1_000, TOTAL_REQUEST_BUDGET_MS - elapsed),
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: prompt },
    ],
  });

  if (result.ok) {
    try {
      return NextResponse.json({
        ...parseClinicalDemoResponse(result.content),
        ai_provider: result.provider,
        ai_model: result.model,
      });
    } catch (error) {
      console.warn("[demo/differential] reply was not usable JSON", error instanceof Error ? error.message : error);
      return NextResponse.json({ error: "The AI reply could not be read. Please try again." }, { status: 503 });
    }
  }

  console.error("[demo/differential] all providers failed", result.attempts);
  return NextResponse.json({ error: publicAiError(result.failure) }, { status: 503 });
}

