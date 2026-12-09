"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useStepUp } from "./step-up";

export type ControlResult = { ok: boolean; error?: string; code?: string; message?: string };

/**
 * One button for a console server action: optional confirmation, optional
 * required reason, and the authenticator step-up when the server asks for it.
 * The server action decides permissions; this only collects input.
 */
export function ControlButton({
  action,
  fields,
  label,
  confirmText,
  reasonPrompt,
  tone = "default",
  done,
}: {
  action: (formData: FormData) => Promise<ControlResult>;
  fields: Record<string, string>;
  label: string;
  confirmText?: string;
  /** When set, a reason is asked for and required. */
  reasonPrompt?: string;
  tone?: "default" | "danger" | "good";
  done?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const { withStepUp, dialog } = useStepUp();

  function run() {
    if (confirmText && !window.confirm(confirmText)) return;
    let reason = "";
    if (reasonPrompt) {
      reason = window.prompt(reasonPrompt)?.trim() ?? "";
      if (!reason) return;
    }
    setNote(null);
    startTransition(async () => {
      const result = await withStepUp(() => {
        const fd = new FormData();
        for (const [k, v] of Object.entries(fields)) fd.set(k, v);
        if (reason) fd.set("reason", reason);
        return action(fd);
      });
      if (result.ok) {
        setNote({ ok: true, text: result.message ?? done ?? "Done." });
        router.refresh();
      } else {
        setNote({ ok: false, text: result.error ?? "That did not work." });
      }
    });
  }

  const toneClass =
    tone === "danger"
      ? "border-red-500/40 text-red-200 hover:bg-red-500/10"
      : tone === "good"
        ? "border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/10"
        : "border-slate-700 text-slate-200 hover:bg-slate-800";

  return (
    <span className="inline-flex flex-col gap-1">
      <button type="button" onClick={run} disabled={pending} className={`rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50 ${toneClass}`}>
        {pending ? "Working…" : label}
      </button>
      {note ? <span role="status" className={`text-xs ${note.ok ? "text-emerald-300" : "text-red-300"}`}>{note.text}</span> : null}
      {dialog}
    </span>
  );
}
