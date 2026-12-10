# Synapse interoperability with Ugandan health systems

Status: December 2026. Owner priority 2, after security and speed.

Goal: a facility on Synapse keeps working with the systems it already reports
to and exchanges with: UgandaEMR/OpenMRS, DHIS2 eHMIS, CPHL, NIRA, insurers and
URA EFRIS. Analysers (HL7 v2/ASTM) are covered too.

This document covers what existed before this change, the target for each system,
what this change builds, how it is secured and tested, and **what the owner must
obtain from each authority** (section 6).

---

## 1. What existed (audit, 2026-12-01)

| Area | Where | State before this change |
|---|---|---|
| Canonical model + adapter ladder | `packages/interop/src/canonical.ts`, `adapter.ts`, `adapters/sdk.ts` | Types and an "official API → FHIR → HL7 → middleware → DB last" preference rule. OpenMRS/UgandaEMR/HL7 PID/ASTM `R` parsers handled the patient id only. |
| Connector runtime | `packages/interop/src/runtime/*` | Outbox relay, retry/backoff, circuit breaker, connector config resolution. Tested, but not wired to any national system. |
| FHIR mappers | `packages/interop/src/fhir/r4.ts` | 11 mappers. Every resource carried a `metaTenant` field, which is **not an R4 element**, so the output was not valid FHIR. Only `resourceType`/`id` were checked. |
| FHIR HTTP | `apps/web/src/app/fhir/*` | Read/search for Observation, Specimen and DiagnosticReport, **staff session only**: any signed-in user with a tenant, no partner authentication, no scopes, no rate limit, no audit. Patient/Encounter returned 501. No writes. |
| `api/fhir*`, `api/integrations` | `apps/web/src/app/api/integrations/[provider]/callback` | Only the wearables OAuth callback, which is unrelated to clinical interop. It stores the raw OAuth `code` in `medical_devices.metadata`, which should be fixed separately (§8). |
| DHIS2 | `packages/interop/src/adapters/dhis2.ts`, `packages/db/src/dhis2-export.ts`, `api/cron/dhis2-export`, migration `20260831190000` | Queue, attempt log and nightly cron. Simulation by default. **HTTP 200 counted as success even when DHIS2 ignored values with conflicts.** Credentials were platform-wide env vars only. ICD-11→data-element mapping table, but no age/sex category-option-combo mapping, so the HMIS 105 cells could not be sent as they are filed. RLS policies read `request.jwt.claims.tenant_id`, which this app never sets (they deny everything; the server uses the service role). |
| HMIS 105 (#57) | `packages/interop/src/dhis2/hmis105.ts`, `api/hospital/reports/hmis105` | Correct monthly report from ICD-11 diagnoses, CSV download. Not connected to DHIS2. |
| Tables | `interop_connections`, `interop_messages` (`20260817120000`), `synapse_adapters` (`20260827231454`) | Schema only. No code reads or writes `interop_connections`/`interop_messages`; `synapse_adapters` is a status board. |
| Duplicate matching | `find_duplicate_patients` (SQL RPC), `apps/web/src/lib/hospital-dept/patient-duplicates.ts` | Registration uses the TypeScript `findDuplicatePatients` (same NIN or phone, or same name with no conflicting date of birth). The SQL RPC is not called by the app. |
| Rate limiting | `apps/web/src/lib/rate-limit.ts` | Upstash Redis; **fails open** when Redis is not configured. |
| Analysers | `apps/lab-edge` | HL7 v2 and ASTM E1394 bridge with its own credentials. Works; out of scope here except as listed in §3.7. |
| CPHL, NIRA, insurers, EFRIS | — | Nothing. A claim scrubber (`insurance/scrubber.ts`) existed, unused. |

---

## 2. Architecture

```
 UgandaEMR / OpenMRS / insurer engine                       Synapse (Vercel dub1, Supabase eu-west-1)
 ───────────────────────────────────                        ────────────────────────────────────────
   POST /fhir/auth/token  (client_credentials) ─────────▶  token: HS256, 15 min, tenant + scopes
   GET  /fhir/{Patient|Encounter|…}?…  Bearer …  ───────▶  auth → rate limit → SMART scope → tenant-scoped read
   POST /fhir/{Patient|Encounter}                ───────▶  R4 validate → duplicate match → create / review
                                                           every call → interop_exchange_log (no PHI)

 Facility admin  /hospital/admin/integrations  ─────────▶  interop_partner_clients (secret hashed)
                                                           interop_tenant_connections (secrets AES-256-GCM)
                                                           dhis2_hmis_mappings

 Synapse ─────────▶ DHIS2 /api/dataValueSets (HMIS 105, dry run + import summary)
         ─────────▶ CPHL / NIRA          (adapters: sandbox now, live when the authority issues the spec)
         ─────────▶ insurer FHIR base    (CoverageEligibilityRequest, Claim)
         ─────────▶ URA EFRIS / OME      (T109 invoice upload)
```

Each external system is an adapter in `packages/interop/src/national/*`, built on
the existing runtime `Connector` contract (`describe` + `health`) with a typed
API on top. Every adapter has three modes:

- **disabled**: nothing leaves Synapse.
- **sandbox**: deterministic mock answers, marked `sandbox: true`. Safe for training and tests.
- **live**: real transport. The adapter refuses with `NEEDS_CREDENTIALS` until every
  required setting and secret is present. Where the authority has not issued an
  interface specification it refuses with `LIVE_SPEC_PENDING`. Synapse does not
  invent undocumented production APIs.

---

## 3. Target per system

### 3.1 FHIR R4: UgandaEMR / OpenMRS (server and client)

| | |
|---|---|
| Standard | HL7 FHIR R4 (4.0.1), JSON. SMART Backend Services style `system/` scopes (v1 `.read/.write`, v2 `.rs/.cu`). |
| Direction | **Server**: partners read Synapse and import into it. **Client**: Synapse pulling from UgandaEMR is a follow-up (§8). |
| Auth | `POST /fhir/auth/token` with `client_credentials` (`client_secret_basic` or `_post`), or HTTP Basic `client_id:secret` on each request. Staff may read their own facility with their session (clinical roles only). |
| Synapse sends | Patient, Practitioner, Organization, Encounter, Condition, Observation, DiagnosticReport, MedicationRequest, Specimen. Searchset bundles with `next` paging. |
| Synapse receives | Patient and Encounter (create). Bundles/transactions are not accepted yet. |
| Terminology | Diagnoses: **ICD-11 MMS** (`http://id.who.int/icd/release/11/mms`, stem code and release from #57). Lab: **LOINC**, units **UCUM** where the unit is a UCUM code. Drugs: **ATC** when the order carries one, plus the local product id under `https://synapseos.tech/fhir/CodeSystem/product/{tenant}`. Interpretation: v3 ObservationInterpretation. |
| Identifiers | MRN (`…/sid/mrn`, assigner = the facility Organization), Synapse ID, and NIN (`…/sid/ug-nin`) **only when the partner client is granted it**. |
| Still missing | MoH-published NamingSystems for NIN and facility codes (we use Synapse URIs and will alias them); Synapse as a FHIR *client* of UgandaEMR; `$everything`; Bundle transactions; asymmetric `private_key_jwt` client auth. |

Base URL for partners: **`https://synapseos.tech/fhir`**. The facility comes from
the credential, so use the platform host, not a facility subdomain, because
facility hosts send unauthenticated requests to the login page.

### 3.2 DHIS2 / eHMIS

| | |
|---|---|
| Standard | DHIS2 Web API `POST /api/dataValueSets` (aggregate), `importStrategy=CREATE_AND_UPDATE`, `dryRun=true` for validation. |
| Direction | Outbound. |
| Auth | Per-facility: personal access token (preferred, DHIS2 ≥ 2.37) or username + password, stored encrypted. The old platform env vars still drive the nightly cron. |
| Synapse sends | HMIS 105 OPD diagnoses: line × age band × sex → data element + category option combo, from `dhis2_hmis_mappings` (facility mapping wins over the global default). Unmapped cells are reported and never guessed. |
| Synapse receives | The import summary: status, counts and conflicts. **Values ignored with conflicts are now a failure**, even on HTTP 200. |
| Still missing | The national HMIS 105 data element and category option combo uids (§6.5); HMIS 033b weekly (IDSR) and the other HMIS forms; tracker programmes (HIV/TB case-based reporting), which UgandaEMR already sends for ART sites and should not be duplicated. |

### 3.3 CPHL: viral load, EID, sample referral and results

| | |
|---|---|
| Standard | CPHL's results / sample-referral API. The spec is issued with access, so live is `spec_pending`. Results are filed as FHIR Observations with LOINC (VL `25836-8`, EID DNA PCR `44871-2`, the CIEL mappings UgandaEMR uses; to be confirmed against CPHL's list). |
| Direction | Both: referral out, results in. |
| Auth | Per-facility API token plus the facility HMIS code as registered with CPHL. |
| Synapse sends | Form number, ART/EID number (never the name), sex, date of birth, sample type, collection time, regimen. |
| Synapse receives | Result, suppression (VL < 1000 copies/mL suppressed, per the Uganda consolidated guidelines), rejection reason, test date. |
| Still missing | The live transport, after access is granted; the background job that polls results and files them against the lab order. |

### 3.4 NIRA: national ID verification

| | |
|---|---|
| Standard | NIRA third-party verification, usually through NITA-U **UGhub**. Spec issued with the agreement, so live is `spec_pending`. |
| Direction | Outbound, yes/no answers. |
| Auth | Institution code + client id/secret (or certificate) per the agreement. |
| Synapse sends | NIN, card number (optional), surname, given names, date of birth, and the staff id that asked. |
| Synapse receives | Match / partial / no match / NIN not found, per field. **Synapse stores the answer only**, not NIRA's copy of the person. |
| Still missing | The live transport; a "Verify with NIRA" button at registration. |

### 3.5 Insurers and UHI (NHIS)

| | |
|---|---|
| Standard | FHIR R4 financial resources: CoverageEligibilityRequest/Response, Claim (`use = preauthorization | claim`), ClaimResponse. Implemented live for insurers that expose FHIR. |
| Direction | Both. |
| Auth | Per insurer: bearer API token, provider number, insurer code. |
| Synapse sends | Member number, ICD-11 diagnoses, lines in UGX. Every claim goes through the claim scrubber first, and one that fails is never sent. |
| Synapse receives | Eligibility (in force, plan), pre-auth code, outcome, approved amount. |
| Still missing | Most Ugandan insurers use portals or Smart Applications rather than FHIR. Each needs a mapping layer agreed with that insurer. The NHIS scheme has no published API yet. Claims are not yet created from hospital billing. |

### 3.6 URA EFRIS: fiscal e-invoicing

| | |
|---|---|
| Standard | EFRIS system-to-system interface. **T109** invoice upload, envelope `globalInfo` + base64 `data.content`, sent through URA's **Offline Mode Enabler (OME)**, which signs and encrypts. |
| Direction | Outbound. |
| Auth | Seller TIN + EFRIS device number registered for Synapse; the OME holds the keys. Direct online mode would need the taxpayer RSA key pair and the T104 key exchange; that is not built. |
| Synapse sends | Seller, buyer (B2C by default; B2B with a buyer TIN), goods lines with commodity codes, tax per line (standard 18% extracted from tax-inclusive prices, zero-rated, exempt), payment mode. |
| Synapse receives | FDN (fiscal document number), anti-fake verification code and QR data for the receipt. |
| Still missing | Calling it from the pharmacy POS and hospital billing; mapping products to URA commodity codes; credit notes (T110); where the OME runs (§6.6). |

### 3.7 HL7 v2 / ASTM analysers

`apps/lab-edge` already speaks HL7 v2 ORU^R01 and ASTM E1394 at the bench,
behind its own per-device credential (`LAB_BRIDGE_HASH_SECRET`). The target is
unchanged: analysers never face the internet; lab-edge maps instrument codes to
LOINC and posts to Synapse. Results then leave Synapse over FHIR (§3.1), so a
facility's UgandaEMR sees analyser results without a second interface. Missing:
a per-analyser LOINC map editor in the lab admin UI.

---

## 4. What this change builds

**Interop package** (`packages/interop/src`)
- `fhir/validate.ts`: an R4 structural validator (elements, cardinality, primitive formats, required bindings, choice types, JSON rules) for the 9 served resources plus ServiceRequest, MedicationDispense, Bundle and OperationOutcome.
- `fhir/resources.ts`: row → R4 mappers with the terminology above. All output passes the validator in tests.
- `fhir/search.ts`: strict search parsing. An unknown or modified parameter is a 400, never a silent unfiltered result. Also `_count`/`_offset` paging and date prefixes.
- `fhir/import.ts`: Patient/Encounter import parsing and the match decision. Link on an earlier import or the same NIN (with no date-of-birth conflict), create when there are no candidates, otherwise **review: nothing is written**.
- `fhir/scopes.ts`: SMART scopes, v1 and v2, partner grant rules (write only on Patient/Encounter).
- `dhis2/hmis105-datavalues.ts`, `dhis2/import-summary.ts`, and the adapter now honours the summary and supports dry runs.
- `national/{nira,cphl,insurer,efris}.ts`: typed adapters with sandbox and needs-credentials states.
- `r4.ts`: `metaTenant` removed; the CapabilityStatement advertises exactly what is served, with SMART security.

**Web** (`apps/web`)
- `/fhir/[resource]` GET search and POST create; `/fhir/[resource]/[id]` GET read; `/fhir/auth/token`; `/fhir/.well-known/smart-configuration`; `/fhir/metadata`.
- `/hospital/admin/integrations` page and `/api/hospital/admin/integrations/*`: issue and revoke partner credentials (secret shown once), configure, save and test each connection, HMIS 105 mappings, dry-run and send to DHIS2, the duplicate-review queue, and the exchange log.

**Database**: migration `20261202120000_interop_partner_gateway.sql` (prepared, **not applied**):
`interop_partner_clients`, `interop_tenant_connections`, `interop_exchange_log` (append-only trigger), `interop_import_records`, `dhis2_hmis_mappings`.

---

## 5. Security

- **Authentication on every external endpoint**:
  - Partner secrets are 256-bit and stored as SHA-256 only, compared in constant time.
  - Bearer tokens are HS256 with a 15-minute life. The client row is re-checked on every request, so revoking a client also kills tokens already issued.
  - `alg` is pinned to HS256.
  - Session access to FHIR is limited to clinical roles and is read-only.
- **Tenant isolation**: the tenant comes from the credential, never from the request. Every query filters on it. Another facility's record answers 404, the same as a missing one. Duplicate matching only looks within the facility.
- **Rate limiting**:
  - Per client, set per client and 300/min by default.
  - Token endpoint: 30/min per IP.
  - Connection tests: 20/min per facility. DHIS2 pushes: 10/min per facility.
  - Upstash Redis when configured. Otherwise a per-instance window, so it does **not** fail open like the general limiter.
- **Audit**: `interop_exchange_log` records:
  - who: the partner client or staff member;
  - what: system, operation, resource type, Synapse record UUIDs and counts;
  - when, outcome, HTTP status, error code, request id;
  - a salted IP hash, and the duration.
  It never stores names, NINs, values or query strings. It is append-only (trigger). Admin changes also go to `audit_log`, with setting names but never secret values.
- **No PHI in logs**: the console only ever gets error codes. Error responses never echo patient data.
- **Secrets**: only in env vars (`INTEROP_SECRETS_KEY`, `INTEROP_TOKEN_SECRET`, `INTEROP_LOG_SALT`) or in `interop_tenant_connections.secret_ciphertext`, which is AES-256-GCM. Secrets are decrypted only in memory for the call that needs them. The `authenticated` role cannot select the secret columns (column grants). Live URLs must be https.
- **RLS** on all five new tables:
  - Enabled and forced.
  - `authenticated` may only SELECT, and only rows of their own facility when they are `admin`/`hospital_admin` (via `(select auth.uid())`), or as a platform admin.
  - No client writes.
  - Every foreign key is indexed.

---

## 6. Credentials and agreements the owner must obtain

Ask each authority in writing. Synapse acts as a **health information system vendor** on behalf of
facilities, so most agreements are tripartite (authority, facility, Synapse).

### 6.1 Ministry of Health: Division of Health Information (DHI) and the Digital Health/ICT unit
1. **Recognition of Synapse as an HMIS-compliant EMR** under the Uganda Health Information and Digital Health Strategic Plan, and inclusion in the MoH EMR compliance assessment, if MoH runs one for your target facility levels.
2. **Health Information Exchange (HIE)/Uganda Health Information Exchange onboarding**: the national interoperability layer, its FHIR profiles and NamingSystems for **NIN**, **facility (MFL) codes** and **client registry** identifiers. Ask whether facilities must exchange through the HIE rather than point-to-point with UgandaEMR.
3. **The national Master Facility List (MFL)/DHIS2 org unit uids** for each onboarded facility.
4. A **data-sharing agreement** template for facility ↔ Synapse ↔ MoH, under the Data Protection and Privacy Act 2019.

### 6.2 MoH DHIS2 (eHMIS, hmis.health.go.ug)
1. **One integration user per facility** (or a district-scoped API user if MoH prefers), with authority `F_DATAVALUE_ADD` on the HMIS 105 data set only, plus a **personal access token** (DHIS2 ≥ 2.37), not a shared password.
2. **Access to the DHIS2 training/test instance** for dry runs.
3. The **HMIS 105 (OPD monthly) data set uid**, its **data element uids** per diagnosis line and the **category combo**/**category option combo uids** for the age bands (0–28 days, 29 days–4 years, 5–59 years, 60+) × sex. These go straight into `dhis2_hmis_mappings`.
4. Confirmation of the **current HMIS 105 version** (MoH revises the tool) and the reporting deadline and period-lock rules.
5. Later: HMIS 033b (weekly IDSR) data set and element uids.

### 6.3 CPHL / UNHLS (Central Public Health Laboratories, Butabika)
1. **API access to the VL and EID results system** for Synapse-hosted facilities (UgandaEMR has this integration; ask for the same terms), with the **API specification**, a **test environment** and per-facility **API tokens**.
2. **Sample referral / hub integration** spec: form numbering, barcode format and how the hub rider's manifest links to it.
3. CPHL's **test and result code list**, to confirm the LOINC mapping (`25836-8`, `44871-2`) and rejection reason codes.
4. Each facility's **CPHL facility code** and hub assignment.

### 6.4 NIRA (via NITA-U UGhub)
1. A **third-party verification agreement** for a health-service use case: verify NIN + card number + names + date of birth, with yes/no answers only, no data return.
2. **UGhub onboarding** with NITA-U: API specification, test environment, institution code, client id/secret or certificate, the IP allow-list (give Vercel's egress or a static egress), and the per-query fee schedule.
3. A **DPIA** acknowledgement under the Data Protection and Privacy Act 2019 (register with the PDPO, the Personal Data Protection Office, at NITA-U).

### 6.5 Insurers (Jubilee, AAR/CIC, Prudential, Sanlam, UAP Old Mutual, ICEA, Liberty…) and the NHIS authority
For each insurer:
1. **A provider contract** for each facility, and the facility's **provider number**.
2. An **API for eligibility, pre-authorisation and claims**. Ask first for **FHIR R4** (CoverageEligibilityRequest, Claim, ClaimResponse). Otherwise ask for their API spec (or that of Smart Applications/their TPA) and a sandbox.
3. **API credentials**: a token or client credentials, and an IP allow-list if they use one.
4. Their **benefit codes, tariff list and diagnosis coding** (do they accept ICD-11, or still ICD-10?) and claim attachment rules.
For **NHIS** (the National Health Insurance Scheme, once operational): accreditation criteria for facilities and systems, and the claims interface specification.

### 6.6 URA (EFRIS)
For each VAT-registered facility or pharmacy:
1. **EFRIS system-to-system registration** of Synapse as the facility's invoicing system. URA then issues the **device number** for that TIN.
2. **Sandbox access** (efristest) for each TIN during onboarding, plus the **interface design document** version URA currently enforces (T101, T103, T104, T109, T110 and T119 at least).
3. A decision on **Offline Mode Enabler hosting**: at the facility (works offline, but needs a PC), or on a Synapse-run server per TIN. URA must approve the hosting arrangement.
4. **Commodity (goods category) codes** for the facility's stock: URA's list mapped to the product catalogue. Confirm which medicines and medical supplies are **VAT-exempt** versus standard-rated.
5. For direct online mode (no OME): the taxpayer **RSA key pair/certificate** registration process.

### 6.7 What to set on Vercel (server env, all environments)

Run `bash scripts/interop/set-interop-secrets.sh` to generate `INTEROP_SECRETS_KEY`, `INTEROP_TOKEN_SECRET` and `INTEROP_LOG_SALT` and set them, with `FHIR_BASE_URL=https://www.synapseos.tech/fhir`, on synapse-os (Production and Preview). It never prints them, keeps a copy in `~/.config/synapse/interop.env`, and leaves existing secrets alone. Use the `www` host: the bare domain redirects, and some FHIR clients do not follow redirects.

| Variable | How |
|---|---|
| `INTEROP_SECRETS_KEY` | `openssl rand -hex 32`. Losing it makes stored connection secrets unreadable, so keep a copy in the password manager. |
| `INTEROP_TOKEN_SECRET` | `openssl rand -base64 48` |
| `INTEROP_LOG_SALT` | optional, `openssl rand -hex 16` |
| `FHIR_BASE_URL` | `https://synapseos.tech/fhir` |
| `UPSTASH_REDIS_REST_URL/TOKEN` | Recommended, for limits shared across instances (Upstash free tier). |

---

## 7. Tests

| Suite | What it proves |
|---|---|
| `packages/interop/src/fhir/validate.test.ts`, `resources.test.ts` | Every mapped resource passes the R4 schema check. Unknown elements, bad codes, cardinality and choice types are caught. Terminology is right. The NIN is absent unless granted. |
| `fhir/search-import.test.ts` | Strict search, paging and date ranges. Import parsing and link/create/review decisions. |
| `national/national.test.ts` | Adapter contracts with mocks: states, NIN format, CPHL referral/results, the insurer scrubber gate (a failing claim never calls out), EFRIS T109 tax maths and live response parsing. |
| `dhis2/hmis105-datavalues.test.ts` | HMIS 105 → data values, unmapped reporting, the import summary, and a live push that treats conflicts as failure and sends a dry run. |
| `apps/web/src/app/fhir/fhir.route.test.ts` | Route auth (none/Basic/Bearer/tampered/revoked/unknown scheme), scopes, rate limit, **tenant isolation on two seeded facilities**, staff roles, import idempotency and review, and audit rows without PHI. |
| `apps/web/src/app/api/hospital/admin/integrations/integrations.route.test.ts` | Admin gating, secret shown once and hashed at rest, encrypted connection secrets, no cross-facility revoke, connection tests, mappings, and the DHIS2 push using this facility's mappings only. |
| `apps/web/src/lib/interop/interop-lib.test.ts` | AES-GCM tamper detection, token expiry/`alg:none`, exchange rows without PHI, and a rate limiter that does not fail open. |
| `scripts/db-tests/interop-gateway.isolated.sh` | The migration on a disposable PostgreSQL 16: applied twice, admin of A sees only A, nurses and anonymous see nothing, clients cannot write, secret columns not selectable, log append-only. |

Run: `npm run test:fhir` (part of `npm run verify`).

---

## 8. Follow-ups (not in this change)
1. Synapse as a FHIR **client**: pull a patient's UgandaEMR history at registration (with consent).
2. CPHL results poller and NIRA "Verify" button, once access and specs arrive.
3. EFRIS calls from the pharmacy POS and hospital billing, and the commodity code mapping UI. Pharmacy runs as a separate app (`apps/pharmacy`) and needs its own settings entry.
4. Insurer claims from hospital billing; a per-insurer non-FHIR mapping layer.
5. HMIS 033b weekly IDSR; move the nightly DHIS2 cron to per-facility connections.
6. Replace the legacy `dhis2_*` jwt-claim policies with the policy pattern used here; drop the unused `interop_connections`/`interop_messages`.
7. The wearables OAuth callback stores the raw `code`; exchange it and drop it.
8. `private_key_jwt` (asymmetric) client authentication, for partners who prefer it.
