# Facility OS pathways audit — December 2026

Scope: the general facility OS in `apps/web` (hospital / clinic tenants). For each pathway this
records what works end to end, what is UI-only or reads tables that do not exist, and what is
missing. Every page was traced to the API routes it calls and the tables those routes (or the page
itself) read. Table existence was checked read-only against production on 2026-12-10.

Legend: **E2E** = page → tenant-scoped API (capability gate) → real tables/RPC, writes and reads.
**Broken** = page reads a table that does not exist, so it always shows an empty list or an error.
**Stub** = page renders a heading and "Coming soon". **Missing** = no page, route or table.

## 1. Summary

| Area | E2E | Broken | Stub | Notes |
| --- | --- | --- | --- | --- |
| `/hospital/admin/**` | 11 of 12 pages | 0 | 0 | `reports` renders the HMIS 105 component (E2E). |
| `/admin/**` (ops dashboard) | 3 | 7 | 5 | Older client-side pages that query Supabase from the browser. |
| `/os/[slug]/**` | 14 of 16 | 0 | 0 | Cashier, admissions, queue, orders, HIV, mental health, community are E2E. |
| `/dept/**` | 1 (`opd/queue` redirects to the OPD queue) | 0 | 26 | Every other department page is a "Coming soon" stub. |

The two admin areas overlap. `apps/web/src/app/admin/layout.tsx` mixes links into both
(`/hospital/admin/staff`, `/admin/finance`, …). `/hospital/admin/**` is the current, server-gated
surface (`requireHospitalAdminContext` / `requireHospitalCapability`, service-role reads always
filtered by `tenant_id`). `/admin/**` is the legacy surface: client components that call
`createClient()` in the browser and filter by `profiles.hospital_id`, relying on RLS alone.

## 2. Finance (owner's first priority)

### What works end to end

| Step | Where | Tables / RPC |
| --- | --- | --- |
| Price list | `/hospital/admin/services` → `GET/POST /api/hospital/admin/services`, `PATCH [id]` | `service_catalog` (`price numeric`, `service_type`) |
| Charges from clinical events | `packages/db/src/clinical-charge.ts` `appendClinicalCharge` / `materializeEncounterCharges` | `billing_invoices`, `billing_line_items` |
| — consultation | OPD sign / close (`/api/opd/encounters/[id]/sign`, `close`) | source `encounters` |
| — lab | `/api/opd/lab-orders`, `lib/lab/billing.ts`; cancel voids the charge | source `lab_orders` |
| — pharmacy | `/api/hospital/pharmacy/dispense` | source `pharmacy_dispense` |
| — emergency triage | `/api/emergency/triage` | source `encounters` |
| — imaging | PR #60 (open) charges imaging via `appendClinicalChargeBestEffort` | source `imaging_studies` |
| Invoice + cashier queue | `/os/[slug]/billing` → `CashierPanel` → `GET /api/hospital/billing/invoices`, `GET [id]` | `billing_invoices` keyset-paged |
| Payment (cash, mobile money ref, card) | `POST /api/hospital/billing/encounter/[id]/pay` → RPC `hospital_record_payment` | `billing_payments`, `hospital_receipt_counters` (daily `RCP-YYYYMMDD-NNNN`), idempotency key, completes the billing task |
| Insurance cover → draft claim | `POST /api/hospital/billing/invoices/[id]/cover` → RPC `hospital_apply_invoice_cover` | `insurance_policies`, `insurance_providers`, `insurance_claims` |
| Finance dashboard | `/hospital/admin/finance` → `GET /api/hospital/reports/finance` → `lib/hospital-reports/finance.ts` | billed, collected by method, patient-balance and insurer ageing, denials, top services |

### UI-only / broken

| Page | Problem |
| --- | --- |
| `/admin/finance/invoices` | Reads table `invoices`, which does not exist. Always empty. |
| `/admin/finance/payments` | Reads table `payments`, which does not exist. Always empty. |
| `/admin/insurance/claims` | Reads `insurance_claims` from the browser (table exists); read-only list, no submit / adjudicate actions. |
| `/admin/insurance/appeals` | Lists from the browser, posts to `/api/insurance/appeal`. Works only where RLS lets the browser read claims. |
| `/admin/finance` | Link hub only. |

### Missing (the money path is not yet complete)

1. **Admission bed-days are never charged.** `hospital_admit_patient` / `hospital_discharge_patient`
   create no line; `materializeEncounterCharges` does not look at `hospital_admissions`.
2. **Postings are mutable.** `billing_payments` is granted `UPDATE` to `authenticated` and carries
   `is_deleted`; there is no reversal record, so a payment can be edited or soft-deleted without
   trace. `billing_line_items` is voided by flag. Amounts are `numeric(12,2)` floats-in-disguise.
3. **No refunds, waivers, discounts or write-offs**, and no approval step (maker/checker).
4. **No deposits** (admission deposit / patient credit) or applying a deposit to an invoice.
5. **No cashier shift / daily close-out.** Payments have `received_by` but no session, no opening
   float, no declared-vs-expected reconciliation, no variance sign-off.
6. **No revenue by department or by payer**: line items have no department/category, so the
   dashboard can only show "top services".
7. **No export** (CSV) of invoices, payments or the close-out for the accountant.
8. **No audit log entries** for finance actions (`audit_log` is written by other hospital routes via
   `lib/hospital-shared/audit.ts`, not by billing).

## 3. HR, payroll, attendance, schedules

| Page | Status | Detail |
| --- | --- | --- |
| `/hospital/admin/staff`, `staff/invite` | E2E | `/api/hospital/admin/staff`, invitations. |
| `/admin/staff`, `admin/staff/invite` | E2E (legacy) | Browser read of `profiles`; invite posts to the hospital API. |
| `/admin/hr/payroll` | Partial | `GET /api/hospital/admin/payroll` + `PATCH [id]` set `staff_compensation.base_salary_ugx`. No payroll run, no PAYE/NSSF/LST deductions, no payslips, no approval, no posting. |
| `/admin/hr/attendance` | **Broken** | Reads `attendance_records` (does not exist). Real table `staff_attendance` exists with no API. |
| `/admin/hr/schedules` | **Broken** | Reads `staff_shifts` (does not exist). No roster table at all. |
| Leave | Missing UI | Table `staff_leave_requests` exists, no API or page. |

## 4. Stores, supply and procurement

| Page | Status | Detail |
| --- | --- | --- |
| `/admin/supply` | Partial | Browser read of `inventory_items`. No receive / issue / adjust. |
| `/admin/supply/orders` | **Stub** | Tables `purchase_orders`, `suppliers` exist, no API. |
| Pharmacy stores | E2E (pharmacy app) | `pharmacy_*` stock, purchases, transfers, stock-take are complete in `apps/pharmacy` and the mobile API; the hospital has no requisition from wards/departments to the main store. |

## 5. Departments, beds and wards

| Page | Status | Detail |
| --- | --- | --- |
| `/hospital/admin/departments`, `beds`, `wards` | E2E | `departments`, `hospital_beds`, `wards`, `bed_assignments`. |
| `/admin/departments` | E2E (legacy) | Browser read/write of `departments`. |
| `/admin/beds` | **Broken** | Reads table `beds` (does not exist; real table is `hospital_beds`). |
| `/admin/audit` | **Broken** | Reads `audit_logs` (does not exist; real table is `audit_log`, served E2E at `/hospital/admin/audit`). |
| `/admin` (ops dashboard) | Partial | Counts from `departments`, `hospital_beds`, `hospitals`, `insurance_claims`. |
| `/admin/lab`, `admin/settings/{branding,domain,guidelines}`, `admin/account` | Stub | Lab admin lives at `/lab/*` (E2E). |

## 6. `/os/[slug]/**` (clinical workspace)

| Page | Status | Route(s) |
| --- | --- | --- |
| `billing` | E2E | see §2 |
| `admissions` | E2E | `/api/ipd/admissions`, `[id]/discharge` → `hospital_admit_patient` / `hospital_discharge_patient` |
| `clinical/queue` | E2E | `/api/opd/queue` |
| `clinical/orders` | E2E | encounter orders, lab, prescriptions |
| `clinical/dispense` | E2E | `/api/hospital/pharmacy/dispense` |
| `clinical/nursing`, `clinical/tasks` | E2E | `/api/nurse/ward`, `/api/hospital/tasks` (`department_tasks`) |
| `encounters/new` | E2E | `/api/opd/triage`, lab orders, prescriptions, AI diagnose |
| `patients`, `patients/[id]` | E2E | `/api/patients/register`, server reads |
| `hiv`, `mental-health`, `community` | E2E | `/api/programmes/*` (#72) |
| `dashboard` | E2E (thin) | census counts only |
| `migrate` | E2E | `/api/import/*` |

## 7. `/dept/**`

All 26 pages except `opd/queue` are 8-line "Coming soon" stubs:
A&E (`triage`, `resus`), maternity (`anc`, `labour`, `postnatal`), paediatrics (`queue`, `growth`,
`immunisation`), ICU (`dashboard`, `flowsheet`, `scoring`), theatre (`schedule`, `checklist`),
oncology (`chemo`, `staging`), dialysis (`sessions`), HIV (`dashboard`, `enrolments`, `art`, `vl`),
mental (`assessments`, `risk`), community (`chw`, `map`), cardiology (`ecg`, `scores`),
carepath (`plans`).

Real working equivalents already exist for some of them elsewhere and the stub should redirect:

| Stub | Working surface |
| --- | --- |
| `dept/ae/triage` | `/emergency/triage` (E2E: `/api/emergency/{triage,queue,bays,assign-bay}`) |
| `dept/hiv/*` | `/os/[slug]/hiv` (`/api/programmes/hiv/*`) |
| `dept/mental/*` | `/os/[slug]/mental-health` |
| `dept/community/*` | `/os/[slug]/community` |
| `dept/carepath/plans` | `/api/clinical/pathways/care-plans` (no page) |

Tables exist with no API or page: `maternity_records`, `partograph_records`,
`pediatric_growth_records`, `immunization_schedule`, `surgery_schedules`. No tables at all for ICU
flowsheets, dialysis sessions, chemotherapy regimens or ECG records. `/radiology/*` and `/nurse/mar`
are stubs too (radiology is in PR #60).

## 8. Ranked gaps and plan

Ranked by money/safety impact and by how many facilities hit them daily.

1. **Finance completeness** (§2 Missing 1–8). Every facility, every visit. → PRs F1 and F2.
2. **Broken legacy `/admin` pages** (invoices, payments, beds, audit, attendance, schedules) — staff
   see empty screens. Fixed by pointing them at the real APIs as each area is built (finance pages
   in F1; beds/audit redirect to `/hospital/admin`).
3. **Prison health units** (new facility type, owner ask). → design doc, then build.
4. **HR: attendance, duty roster, leave, payroll run** (PAYE, NSSF 5%/10%, LST) with payslips.
5. **Stores: ward/department requisitions, receiving against purchase orders, issue, stock levels**
   for non-pharmacy consumables.
6. **Department worklists**: redirect stubs that already have a working surface; then maternity
   (ANC/labour/postnatal, partograph) and paediatrics (growth, immunisation) on the existing tables;
   then theatre schedule + WHO checklist. ICU, dialysis, oncology, cardiology need new tables and
   come last.

PR order: audit (this) → F1 finance ledger (immutable postings, reversals, refunds/waivers with
approval, deposits, cashier close-out) → F2 finance charge capture and reports (bed-days, revenue by
department/payer, debtors, CSV export) → prison design doc → prison build → HR → stores → department
worklists.
