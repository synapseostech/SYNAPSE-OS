/**
 * URA EFRIS — Electronic Fiscal Receipting and Invoicing Solution.
 *
 * Every taxable sale by a VAT-registered pharmacy or hospital must be fiscalised:
 * the invoice is uploaded (interface T109) and URA returns a Fiscal Document
 * Number (FDN), an anti-fake verification code and QR data, which go on the
 * receipt.
 *
 * Transport: the EFRIS "system-to-system" envelope (globalInfo + data.content,
 * base64 JSON) posted to the endpoint configured for the facility. With URA's
 * Offline Mode Enabler (OME) running at the facility or on a Synapse-run host,
 * the OME signs and encrypts, so the envelope is sent in plain mode
 * (encryptCode 0). Direct online mode needs the taxpayer's RSA key pair and
 * the T104 symmetric key exchange; that is listed in docs/interop/README.md
 * and not attempted here.
 *
 * Field names follow URA's EFRIS interface design document (T109). Validate
 * against the URA sandbox (efristest.ura.go.ug) before switching to live.
 */

import type { ConnectorResult } from "../runtime/contract"
import { describeConnector, fail, gate, postJson, sandboxHash, stateHealth, type NationalConnectionConfig, type SystemDescriptor } from "./common"

export const EFRIS_DESCRIPTOR: SystemDescriptor = {
  system: "efris",
  name: "URA EFRIS e-invoicing",
  authority: "Uganda Revenue Authority",
  standard: "EFRIS system-to-system interface (T101 time, T109 invoice upload) via Offline Mode Enabler",
  direction: "outbound",
  liveTransport: "implemented",
  configFields: [
    { key: "tin", label: "Seller TIN", secret: false, required: true },
    { key: "device_no", label: "EFRIS device number", secret: false, required: true, help: "Issued when the facility registers the system with URA" },
    { key: "legal_name", label: "Legal name (as on TIN)", secret: false, required: true },
    { key: "endpoint_url", label: "EFRIS / OME endpoint", secret: false, required: true, help: "e.g. the OME URL ending /efristcs/ws/tcsapp/getInformation" },
    { key: "app_id", label: "App ID", secret: false, required: false },
  ],
  secretFields: [],
}

export type EfrisTaxCategory = "standard" | "zero" | "exempt"

const TAX: Record<EfrisTaxCategory, { code: string; rate: string; rateNum: number; name: string }> = {
  standard: { code: "01", rate: "0.18", rateNum: 0.18, name: "Standard" },
  zero: { code: "02", rate: "0", rateNum: 0, name: "Zero-rated" },
  exempt: { code: "03", rate: "-", rateNum: 0, name: "Exempt" },
}

export type EfrisSaleLine = {
  itemCode: string
  name: string
  quantity: number
  unitOfMeasure: string
  /** Tax-inclusive unit price in UGX, as charged at the till. */
  unitPriceUgx: number
  tax: EfrisTaxCategory
  goodsCategoryId: string
}

export type EfrisSale = {
  saleId: string
  issuedAt: string
  operator: string
  buyer?: { tin?: string; name?: string; phone?: string }
  payment: "cash" | "mobile_money" | "card" | "credit"
  lines: EfrisSaleLine[]
}

export type EfrisReceipt = {
  fdn: string
  verificationCode: string
  qrCode: string
  issuedAt: string
  sandbox: boolean
}

const PAYMENT_CODE: Record<EfrisSale["payment"], string> = { credit: "101", cash: "102", mobile_money: "105", card: "106" }

function money(n: number): string {
  return (Math.round(n * 100) / 100).toFixed(2)
}

function efrisTime(iso: string): string {
  // URA expects local time "yyyy-MM-dd HH:mm:ss" (Africa/Kampala, UTC+3).
  const d = new Date(new Date(iso).getTime() + 3 * 3_600_000)
  return d.toISOString().replace("T", " ").slice(0, 19)
}

export function validateSale(sale: EfrisSale): string | null {
  if (!sale.lines.length) return "a sale needs at least one line"
  for (const l of sale.lines) {
    if (!(l.quantity > 0)) return `quantity must be positive (${l.itemCode})`
    if (!(l.unitPriceUgx >= 0)) return `price must not be negative (${l.itemCode})`
    if (!l.goodsCategoryId.trim()) return `goods category (commodity code) is required for ${l.itemCode}`
  }
  if (sale.buyer?.tin && !/^\d{10}$/.test(sale.buyer.tin)) return "buyer TIN must be 10 digits"
  return null
}

/** The T109 invoice content. Pure, so it can be tested and inspected. */
export function buildT109Invoice(sale: EfrisSale, seller: { tin: string; legalName: string; deviceNo: string }) {
  const goodsDetails = sale.lines.map((l, i) => {
    const t = TAX[l.tax]
    const gross = l.quantity * l.unitPriceUgx
    const taxAmount = t.rateNum > 0 ? (gross * t.rateNum) / (1 + t.rateNum) : 0
    return {
      item: l.name.slice(0, 200),
      itemCode: l.itemCode,
      qty: String(l.quantity),
      unitOfMeasure: l.unitOfMeasure,
      unitPrice: money(l.unitPriceUgx),
      total: money(gross),
      taxRate: t.rate,
      tax: money(taxAmount),
      orderNumber: String(i),
      discountFlag: "2",
      deemedFlag: "2",
      exciseFlag: "2",
      goodsCategoryId: l.goodsCategoryId,
    }
  })
  const byTax = new Map<EfrisTaxCategory, { net: number; tax: number; gross: number }>()
  sale.lines.forEach((l, i) => {
    const g = Number(goodsDetails[i]!.total)
    const tx = Number(goodsDetails[i]!.tax)
    const cur = byTax.get(l.tax) ?? { net: 0, tax: 0, gross: 0 }
    byTax.set(l.tax, { net: cur.net + g - tx, tax: cur.tax + tx, gross: cur.gross + g })
  })
  const taxDetails = [...byTax.entries()].map(([cat, v]) => ({
    taxCategoryCode: TAX[cat].code,
    netAmount: money(v.net),
    taxRate: TAX[cat].rate,
    taxAmount: money(v.tax),
    grossAmount: money(v.gross),
    taxRateName: TAX[cat].name,
  }))
  const gross = [...byTax.values()].reduce((s, v) => s + v.gross, 0)
  const tax = [...byTax.values()].reduce((s, v) => s + v.tax, 0)
  return {
    sellerDetails: { tin: seller.tin, legalName: seller.legalName, referenceNo: sale.saleId },
    basicInformation: {
      deviceNo: seller.deviceNo,
      issuedDate: efrisTime(sale.issuedAt),
      operator: sale.operator.slice(0, 50),
      currency: "UGX",
      invoiceType: "1",
      invoiceKind: "1",
      dataSource: "103",
      invoiceIndustryCode: "101",
      isBatch: "0",
    },
    buyerDetails: {
      buyerTin: sale.buyer?.tin ?? "",
      buyerLegalName: sale.buyer?.name ?? "",
      buyerMobilePhone: sale.buyer?.phone ?? "",
      buyerType: sale.buyer?.tin ? "0" : "1",
    },
    goodsDetails,
    taxDetails,
    summary: {
      netAmount: money(gross - tax),
      taxAmount: money(tax),
      grossAmount: money(gross),
      itemCount: String(goodsDetails.length),
      modeCode: "1",
    },
    payWay: [{ paymentMode: PAYMENT_CODE[sale.payment], paymentAmount: money(gross), orderNumber: "a" }],
  }
}

export function buildEfrisEnvelope(interfaceCode: string, content: unknown, g: { tin: string; deviceNo: string; appId?: string; requestTime: string; dataExchangeId: string }) {
  return {
    data: {
      content: Buffer.from(JSON.stringify(content), "utf8").toString("base64"),
      signature: "",
      dataDescription: { codeType: "0", encryptCode: "0", zipCode: "0" },
    },
    globalInfo: {
      appId: g.appId ?? "AP04",
      version: "1.1.20191201",
      dataExchangeId: g.dataExchangeId,
      interfaceCode,
      requestCode: "TP",
      requestTime: g.requestTime,
      responseCode: "TA",
      userName: "admin",
      deviceMAC: "FFFFFFFFFFFF",
      deviceNo: g.deviceNo,
      tin: g.tin,
      brn: "",
      taxpayerID: "1",
      longitude: "32.5825",
      latitude: "0.3476",
    },
    returnStateInfo: { returnCode: "", returnMessage: "" },
  }
}

export function createEfrisAdapter(cfg: NationalConnectionConfig) {
  const now = () => cfg.now?.() ?? new Date()
  return {
    describe: () => describeConnector(EFRIS_DESCRIPTOR, cfg.tenantId),
    health: () => stateHealth(EFRIS_DESCRIPTOR, cfg),
    async fiscaliseSale(sale: EfrisSale): Promise<ConnectorResult<EfrisReceipt>> {
      const blocked = gate(EFRIS_DESCRIPTOR, cfg)
      if (blocked) return blocked
      const invalid = validateSale(sale)
      if (invalid) return fail("INVALID_SALE", invalid)
      const seller = {
        tin: String(cfg.config.tin ?? "1000000000"),
        legalName: String(cfg.config.legal_name ?? "SANDBOX SELLER"),
        deviceNo: String(cfg.config.device_no ?? "SANDBOX"),
      }
      const invoice = buildT109Invoice(sale, seller)
      if (cfg.mode === "sandbox") {
        const h = sandboxHash(sale.saleId)
        const fdn = `SBX${String(h).padStart(13, "0")}`
        return {
          ok: true,
          data: {
            fdn,
            verificationCode: String(h * 7919).padStart(20, "0").slice(-20),
            qrCode: `SANDBOX|${seller.tin}|${fdn}|${invoice.summary.grossAmount}`,
            issuedAt: now().toISOString(),
            sandbox: true,
          },
        }
      }
      const envelope = buildEfrisEnvelope("T109", invoice, {
        tin: seller.tin,
        deviceNo: seller.deviceNo,
        appId: cfg.config.app_id,
        requestTime: efrisTime(now().toISOString()),
        dataExchangeId: sale.saleId.replace(/-/g, "").slice(0, 32),
      })
      const res = await postJson(cfg, String(cfg.config.endpoint_url), envelope, {})
      if (!res.ok) return res
      const body = (res.json ?? {}) as { returnStateInfo?: { returnCode?: string; returnMessage?: string }; data?: { content?: string } }
      const code = body.returnStateInfo?.returnCode
      if (code !== "00") return fail("EFRIS_REJECTED", `EFRIS ${code ?? "?"}: ${String(body.returnStateInfo?.returnMessage ?? "").slice(0, 200)}`)
      let content: Record<string, Record<string, string>> = {}
      try {
        content = JSON.parse(Buffer.from(String(body.data?.content ?? ""), "base64").toString("utf8"))
      } catch {
        return fail("EFRIS_BAD_RESPONSE", "could not read the EFRIS response content")
      }
      const bi = content.basicInformation ?? {}
      const sm = content.summary ?? {}
      if (!bi.invoiceNo) return fail("EFRIS_BAD_RESPONSE", "EFRIS response has no invoice number")
      return { ok: true, data: { fdn: bi.invoiceNo, verificationCode: bi.antifakeCode ?? "", qrCode: sm.qrCode ?? "", issuedAt: now().toISOString(), sandbox: false } }
    },
  }
}
