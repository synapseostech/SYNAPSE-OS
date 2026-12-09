"use client";

import { useState } from "react";
import { ControlButton, type ControlResult } from "../_components/control-button";

export function FacilitySwitchForm({
  action,
  tenants,
  switches,
  fixedTenantId,
}: {
  action: (formData: FormData) => Promise<ControlResult>;
  tenants: Array<{ id: string; name: string }>;
  switches: Array<{ key: string; label: string }>;
  /** On a facility's own page the facility is fixed. */
  fixedTenantId?: string;
}) {
  const [tenantId, setTenantId] = useState(fixedTenantId ?? "");
  const [key, setKey] = useState(switches[0]?.key ?? "all");

  return (
    <div className="flex flex-wrap items-end gap-3">
      {fixedTenantId ? null : (
        <label className="text-xs text-slate-400">
          Facility
          <select
            value={tenantId}
            onChange={(e) => setTenantId(e.target.value)}
            className="mt-1 block w-64 rounded-lg border border-slate-700 bg-[#07070A] px-3 py-2 text-sm text-slate-200"
          >
            <option value="">Choose a facility…</option>
            {tenants.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="text-xs text-slate-400">
        Feature
        <select
          value={key}
          onChange={(e) => setKey(e.target.value)}
          className="mt-1 block w-72 rounded-lg border border-slate-700 bg-[#07070A] px-3 py-2 text-sm text-slate-200"
        >
          {switches.map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      {tenantId ? (
        <ControlButton
          key={`${tenantId}:${key}`}
          action={action}
          fields={{ switch: key, state: "off", tenant_id: tenantId }}
          label="Switch off for this facility"
          tone="danger"
          reasonPrompt="Why switch this AI feature off for the facility?"
        />
      ) : (
        <span className="pb-2 text-xs text-slate-500">Choose a facility first.</span>
      )}
    </div>
  );
}
