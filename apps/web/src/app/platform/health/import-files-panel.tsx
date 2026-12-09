"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export type ImportFileRow = {
  tenantId: string;
  sessionId: string;
  facility: string;
  status: string;
  files: number;
  sizeText: string;
  retention: string;
  purged: boolean;
};

export function ImportFilesPanel({ rows, totalText }: { rows: ImportFileRow[]; totalText: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function purge(row: ImportFileRow) {
    const ok = window.confirm(
      `Delete all ${row.files} working files (${row.sizeText}) of this import for ${row.facility}?\n\n` +
        "The stock and sales it imported stay. The import can no longer be rolled back or replayed. This cannot be undone.",
    );
    if (!ok) return;
    setBusy(row.sessionId);
    setMessage(null);
    try {
      const res = await fetch("/api/platform/storage/imports", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId: row.tenantId, sessionId: row.sessionId }),
      });
      const body = await res.json().catch(() => ({}));
      setMessage(res.ok ? `Deleted ${body.removed} files (${row.sizeText}).` : body.error ?? "Delete failed.");
      if (res.ok) router.refresh();
    } finally {
      setBusy(null);
    }
  }

  return (
    <details className="rounded-xl border border-slate-800 bg-[#111117]" open={rows.length > 0}>
      <summary className="cursor-pointer p-4 text-sm">
        Import files <span className="text-slate-500">· {rows.length} import{rows.length === 1 ? "" : "s"} · {totalText}</span>
      </summary>
      <p className="border-t border-slate-800 px-4 py-2 text-xs text-slate-500">
        Tally import working files. Uploaded exports go once an import completes; the plan is kept 30 days for rollback; unfinished imports go after 14 days. A nightly job does this.
      </p>
      {message ? <p className="px-4 pb-2 text-xs text-slate-300" role="status">{message}</p> : null}
      {rows.length ? (
        <table className="min-w-full border-t border-slate-800 text-sm">
          <tbody className="divide-y divide-slate-800">
            {rows.map((row) => (
              <tr key={row.sessionId}>
                <td className="px-4 py-2">
                  {row.facility}
                  <span className="block font-mono text-[11px] text-slate-500">{row.sessionId.slice(0, 8)} · {row.status}</span>
                </td>
                <td className="px-4 py-2 text-right tabular-nums">{row.sizeText}</td>
                <td className="px-4 py-2 text-right tabular-nums text-slate-500">{row.files} files</td>
                <td className="px-4 py-2 text-xs text-slate-400">{row.retention}</td>
                <td className="px-4 py-2 text-right">
                  <button
                    type="button"
                    onClick={() => purge(row)}
                    disabled={busy !== null}
                    className="rounded-lg border border-red-500/40 px-3 py-1 text-xs text-red-300 hover:bg-red-500/10 disabled:opacity-50"
                  >
                    {busy === row.sessionId ? "Deleting…" : "Delete files"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="border-t border-slate-800 px-4 py-3 text-sm text-slate-400">No import files are stored.</p>
      )}
    </details>
  );
}
