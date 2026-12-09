import { describe, expect, it } from "vitest"

import type { TallyCutoverPlan } from "@synapse/db/tally-normalise"
import {
  loadStagePlan,
  readTallyPlanSummary,
  readTallyPlaybackChunk,
  readTallyReplayTarget,
  writeTallyPlan,
} from "./plan"
import { decodeTallyJsonBytes, type TallyStorageClient } from "./storage"

const TENANT = "11111111-1111-1111-1111-111111111111"
const SESSION = "22222222-2222-2222-2222-222222222222"

/** An in-memory bucket: `objects` holds the decoded JSON text; `raw` the stored bytes. */
function memoryStorage() {
  const objects = new Map<string, string>()
  const raw = new Map<string, Uint8Array>()
  const client: TallyStorageClient = {
    storage: {
      getBucket: async () => ({ data: {}, error: null }),
      createBucket: async () => ({ data: {}, error: null }),
      from: (bucket) => ({
        createSignedUploadUrl: async () => ({ data: null, error: { message: "unused" } }),
        download: async (path) => {
          const bytes = raw.get(`${bucket}/${path}`)
          return bytes === undefined
            ? { data: null, error: { message: "not found" } }
            : { data: new Blob([bytes], { type: "application/json" }), error: null }
        },
        upload: async (path, body) => {
          const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body instanceof Uint8Array ? body : new Uint8Array(body)
          raw.set(`${bucket}/${path}`, bytes)
          objects.set(`${bucket}/${path}`, decodeTallyJsonBytes(bytes))
          return { data: {}, error: null }
        },
        remove: async () => ({ data: {}, error: null }),
      }),
    },
  }
  return { client, objects, raw }
}

function truncatedPlan(): TallyCutoverPlan {
  return {
    company: "Test Pharmacy",
    companyKey: "test-pharmacy",
    currency: "UGX",
    conversionDate: "2026-01-01",
    mode: "opening",
    accounts: [],
    parties: [],
    stockItems: [],
    stock: {
      openingValue: 0,
      closingValue: 0,
      itemsWithOpeningValue: 0,
      itemsWithClosingValue: 0,
      itemCount: 0,
    },
    opening: { date: "2026-01-01", currency: "UGX", lines: [], totalDebit: 0, totalCredit: 0, difference: 0 },
    vouchers: [],
    sales: [],
    purchases: [],
    exceptions: [
      {
        code: "SOURCE_TRUNCATED",
        severity: "blocking",
        message: "The import stopped after 250,000 records.",
        detail: "reason=RECORD_LIMIT; recordsProcessed=250000; limit=250000",
      },
    ],
    counts: {
      ledgers: 0,
      groups: 0,
      stockItems: 0,
      vouchers: 0,
      postedVouchers: 0,
      skippedVouchers: 0,
      sales: 0,
      purchases: 0,
      openingLines: 0,
    },
    warnings: [],
  }
}

describe("tally plan persistence", () => {
  it("keeps the blocking truncation exception across a write and a reload", async () => {
    const { client, objects } = memoryStorage()

    await writeTallyPlan(client, TENANT, SESSION, truncatedPlan(), "xml")

    // The exception is in the stored document itself, not only in memory.
    const stored = [...objects.values()].find((text) => text.includes("SOURCE_TRUNCATED"))
    expect(stored).toBeDefined()

    const summary = await readTallyPlanSummary(client, TENANT, SESSION)
    expect(summary?.exceptions).toEqual([
      {
        code: "SOURCE_TRUNCATED",
        severity: "blocking",
        message: "The import stopped after 250,000 records.",
        detail: "reason=RECORD_LIMIT; recordsProcessed=250000; limit=250000",
      },
    ])
  })

  it("serves the persisted exceptions through the stage a resumed apply loads", async () => {
    const { client } = memoryStorage()

    await writeTallyPlan(client, TENANT, SESSION, truncatedPlan(), "xml")
    const loaded = await loadStagePlan(client, TENANT, SESSION, "journals", 0)

    expect(loaded.summary.exceptions).toContainEqual(
      expect.objectContaining({ code: "SOURCE_TRUNCATED", severity: "blocking" }),
    )
    // The persisted summary is the carrier: the reconstructed plan never holds
    // exceptions, so a gate that reads plan.exceptions would see nothing.
    expect(loaded.plan.exceptions).toEqual([])
  })

  it("hands the journals stage the replay cost each sale line moved at", async () => {
    const { client } = memoryStorage()

    await writeTallyPlan(client, TENANT, SESSION, { ...truncatedPlan(), mode: "replay" }, "xml")
    const target = await readTallyReplayTarget(client, TENANT, SESSION)
    expect(target).not.toBeNull()

    // The sale mirror writes the cost the replay derived, and that figure
    // lives only in the saved target, so the stage that posts sale lines has
    // to be given it.
    const loaded = await loadStagePlan(client, TENANT, SESSION, "journals", 0)
    expect(loaded.replay?.preparedAt).toBe(target?.preparedAt)
    expect(loaded.replay?.costs).toEqual(target?.costs)
  })

  it("chunks a closing cut-over's sales even though it posts no vouchers", async () => {
    const { client } = memoryStorage()
    const plan = {
      ...truncatedPlan(),
      mode: "closing" as const,
      vouchers: [],
      sales: [
        {
          sourceId: "test-pharmacy:sale-guid",
          date: "2026-01-15",
          transactionNumber: "TALLY-S-001",
          paymentMethod: "CASH",
          total: 200,
          tax: 0,
          discount: 0,
          items: [
            { stockItemName: "Test Item A", quantity: 2, unitPrice: 100, lineTotal: 200 },
          ],
        },
      ],
      counts: { ...truncatedPlan().counts, sales: 1, vouchers: 1 },
    }

    const summary = await writeTallyPlan(client, TENANT, SESSION, plan, "xml")
    const loaded = await loadStagePlan(client, TENANT, SESSION, "journals", 0)

    expect(summary.chunkCount).toBe(1)
    expect(loaded.chunk?.vouchers).toEqual([])
    expect(loaded.chunk?.sales.map((sale) => sale.sourceId)).toEqual(["test-pharmacy:sale-guid"])
  })
})

describe("tally replay plan persistence", () => {
  function replayPlan(): TallyCutoverPlan {
    const base = truncatedPlan()
    return {
      ...base,
      mode: "replay",
      cutoffDate: "2026-12-31",
      ordering: "date-then-export-order",
      stockItems: [
        {
          sourceName: "Test Item A",
          sku: "TEST-A",
          name: "Test Item A",
          unit: "Strip",
          closingQuantity: 29,
          closingValue: 2900,
          batches: [],
        },
      ],
      stock: {
        openingValue: null,
        closingValue: 2900,
        itemsWithOpeningValue: 0,
        itemsWithClosingValue: 1,
        itemCount: 1,
      },
      movements: [
        {
          movementId: "purchase",
          sourceId: "purchase",
          kind: "purchase",
          movementKind: "purchase_in",
          date: "2026-01-10",
          sourceOrder: 0,
          lineIndex: 0,
          batchIndex: 0,
          stockItemName: "Test Item A",
          quantityDelta: 20,
          batchNumber: "B-002",
          expiryDate: "2027-03-31",
          rate: 100,
          amount: 2000,
          allocation: "explicit",
        },
        {
          movementId: "physical",
          sourceId: "physical",
          kind: "stock_journal",
          movementKind: "physical_adjust",
          date: "2026-01-25",
          sourceOrder: 1,
          lineIndex: 0,
          batchIndex: 0,
          stockItemName: "Test Item A",
          quantityDelta: 29,
          batchNumber: "B-001",
          expiryDate: "2027-02-28",
          rate: 100,
          amount: 2900,
          allocation: "explicit",
        },
      ],
    }
  }

  it("stores the movements and the closing target a replay apply reads", async () => {
    const { client, objects } = memoryStorage()

    const summary = await writeTallyPlan(client, TENANT, SESSION, replayPlan(), "xml")

    expect(summary.replay).toMatchObject({
      cutoffDate: "2026-12-31",
      ordering: "date-then-export-order",
      movementCount: 2,
      movementChunkCount: 1,
    })
    expect([...objects.keys()].some((path) => path.endsWith("plan-movement-chunk-000.json"))).toBe(
      true,
    )
    expect([...objects.keys()].some((path) => path.endsWith("plan-replay-target.json"))).toBe(true)

    const history = await loadStagePlan(client, TENANT, SESSION, "stock-history", 0)
    expect(history.plan.movements?.map((entry) => entry.movementId)).toEqual([
      "purchase",
      "physical",
    ])

    const closing = await loadStagePlan(client, TENANT, SESSION, "replay-closing", 0)
    expect(closing.replay?.cutoffDate).toBe("2026-12-31")
    expect(
      closing.replay?.simulated.items.find((item) => item.stockItemName === "Test Item A")
        ?.quantity,
    ).toBe(29)
  })

  it("keeps each row's vouchers in the replay target, not in the summary every checkpoint saves", async () => {
    const { client } = memoryStorage()

    const summary = await writeTallyPlan(client, TENANT, SESSION, replayPlan(), "xml")
    const target = await readTallyReplayTarget(client, TENANT, SESSION)

    const summaryRows = summary.replay?.reconciliation ?? []
    expect(summaryRows.length).toBeGreaterThan(0)
    expect(summaryRows.length).toBe(target?.reconciliation.length)
    expect(summaryRows.some((row) => "sourceIds" in row)).toBe(false)
    expect(target?.reconciliation.some((row) => row.sourceIds.length > 0)).toBe(true)
  })

  it("carries the negative-stock statement to the closing target and the stage plans", async () => {
    const short = (statement?: "allowed"): TallyCutoverPlan => {
      const base = replayPlan()
      return {
        ...base,
        ...(statement ? { negativeStock: statement } : {}),
        stockItems: base.stockItems.map((item) => ({ ...item, closingQuantity: -5, closingValue: undefined })),
        movements: [
          {
            movementId: "sale",
            sourceId: "sale",
            kind: "sales",
            movementKind: "sale_out",
            date: "2026-01-10",
            sourceOrder: 0,
            lineIndex: 0,
            batchIndex: 0,
            stockItemName: "Test Item A",
            quantityDelta: -5,
            rate: 100,
            amount: 500,
            allocation: "fefo",
          },
        ],
      }
    }
    const severities = async (statement?: "allowed") => {
      const { client } = memoryStorage()
      const summary = await writeTallyPlan(client, TENANT, SESSION, short(statement), "xml")
      const target = await readTallyReplayTarget(client, TENANT, SESSION)
      const history = await loadStagePlan(client, TENANT, SESSION, "stock-history", 0)
      return {
        summary: summary.negativeStock,
        stage: history.plan.negativeStock,
        negatives: target?.findings
          .filter((entry) => entry.code === "REPLAY_NEGATIVE_STOCK")
          .map((entry) => entry.severity),
      }
    }

    expect(await severities()).toEqual({ summary: undefined, stage: undefined, negatives: ["blocking"] })
    expect(await severities("allowed")).toEqual({
      summary: "allowed",
      stage: "allowed",
      negatives: ["warning"],
    })
  })

  it("adds no replay block to an opening plan", async () => {
    const { client } = memoryStorage()

    const summary = await writeTallyPlan(client, TENANT, SESSION, truncatedPlan(), "xml")

    expect(summary.replay).toBeUndefined()
  })
})

describe("tally opening stock adjustments", () => {
  function openingWithCounts(): TallyCutoverPlan {
    return {
      ...truncatedPlan(),
      counts: { ...truncatedPlan().counts, adjustedVouchers: 2, vouchers: 2 },
      movements: [
        {
          movementId: "count-late",
          sourceId: "count-late",
          kind: "stock_journal",
          movementKind: "physical_adjust",
          date: "2026-02-20",
          sourceOrder: 1,
          lineIndex: 0,
          batchIndex: 0,
          stockItemName: "Test Item A",
          quantityDelta: 4,
          rate: 100,
          amount: 400,
        },
        {
          movementId: "count-early",
          sourceId: "count-early",
          kind: "stock_journal",
          movementKind: "physical_adjust",
          date: "2026-02-10",
          sourceOrder: 0,
          lineIndex: 0,
          batchIndex: 0,
          stockItemName: "Test Item A",
          quantityDelta: 11,
          rate: 100,
          amount: 1100,
        },
      ],
    }
  }

  it("persists the adjustments and the chunk count a resumed apply walks", async () => {
    const { client, objects } = memoryStorage()

    const summary = await writeTallyPlan(client, TENANT, SESSION, openingWithCounts(), "xml")

    expect(summary.stockAdjustments).toEqual({
      voucherCount: 2,
      movementCount: 2,
      movementChunkCount: 1,
    })
    // Opening applies dated counts; it never builds a replay target.
    expect(summary.replay).toBeUndefined()
    expect([...objects.keys()].some((path) => path.endsWith("plan-replay-target.json"))).toBe(false)
    expect([...objects.keys()].some((path) => path.endsWith("plan-movement-chunk-000.json"))).toBe(
      true,
    )

    // Oldest first, because the newest count is the one that must stand.
    const history = await loadStagePlan(client, TENANT, SESSION, "stock-history", 0)
    expect(history.plan.movements?.map((entry) => entry.movementId)).toEqual([
      "count-early",
      "count-late",
    ])
    expect(history.replay).toBeUndefined()
  })

  it("adds no adjustment block when the export carries no stock-only vouchers", async () => {
    const { client } = memoryStorage()

    const summary = await writeTallyPlan(client, TENANT, SESSION, truncatedPlan(), "xml")

    expect(summary.stockAdjustments).toBeUndefined()
  })
})

describe("tally playback persistence", () => {
  function playbackPlan(): TallyCutoverPlan {
    return {
      ...truncatedPlan(),
      vouchers: [
        {
          sourceId: "guid-2:SAL-0002",
          sourceType: "Voucher",
          kind: "sales",
          date: "2026-01-15",
          number: "SAL-0002",
          description: "A later sale",
          currency: "UGX",
          lines: [{ accountCode: "CASH", accountName: "Cash", debit: 400, credit: 0 }],
        },
        {
          sourceId: "guid-1:SAL-0001",
          sourceType: "Voucher",
          kind: "sales",
          date: "2026-01-05",
          number: "SAL-0001",
          description: "An earlier sale",
          currency: "UGX",
          lines: [{ accountCode: "CASH", accountName: "Cash", debit: 200, credit: 0 }],
        },
      ],
      sales: [
        {
          sourceId: "guid-1:SAL-0001",
          date: "2026-01-05",
          transactionNumber: "SAL-0001",
          paymentMethod: "CASH",
          total: 200,
          tax: 0,
          discount: 0,
          items: [{ stockItemName: "Test Item A", quantity: 2, unitPrice: 100, lineTotal: 200 }],
        },
      ],
      counts: { ...truncatedPlan().counts, vouchers: 2, sales: 1 },
    }
  }

  it("walks the plan by date, opening first", async () => {
    const { client } = memoryStorage()

    const summary = await writeTallyPlan(client, TENANT, SESSION, playbackPlan(), "xml")
    const events = await readTallyPlaybackChunk(client, TENANT, SESSION, 0)

    expect(summary.playback).toMatchObject({
      mode: "opening",
      firstDate: "2026-01-01",
      lastDate: "2026-01-15",
      eventCount: 3,
      movementCount: 0,
    })
    expect(summary.playback?.days.map((day) => day.date)).toEqual([
      "2026-01-01",
      "2026-01-05",
      "2026-01-15",
    ])
    expect(events?.map((event) => event.id)).toEqual([
      "opening",
      "guid-1:SAL-0001",
      "guid-2:SAL-0002",
    ])
    // The sale mirror is what opening mode posts, so its stock line is the
    // walkthrough's stock line.
    expect(events?.[1]).toMatchObject({
      type: "voucher",
      number: "SAL-0001",
      debit: 200,
      stock: [{ item: "Test Item A", quantity: 2, direction: "out" }],
    })
  })

  it("walks a closing plan through nothing, because it carries no history", async () => {
    const { client } = memoryStorage()
    const plan = { ...playbackPlan(), mode: "closing" as const }

    const summary = await writeTallyPlan(client, TENANT, SESSION, plan, "xml")

    expect(summary.playback).toBeUndefined()
    expect(await readTallyPlaybackChunk(client, TENANT, SESSION, 0)).toBeNull()
  })
})

describe("plan files are compressed", () => {
  it("stores gzip and still reads plain JSON written before compression", async () => {
    const { writeTallyJson, readTallyJson } = await import("./storage")
    const { client, raw } = memoryStorage()
    const value = { lines: Array.from({ length: 500 }, (_, i) => ({ item: "PARACETAMOL 500MG", qty: i })) }
    await writeTallyJson(client, "tenants/t1/imports/s1/plan-chunk-000.json", value)
    const stored = raw.get("pharmacy-imports/tenants/t1/imports/s1/plan-chunk-000.json")!
    expect([stored[0], stored[1]]).toEqual([0x1f, 0x8b])
    expect(stored.length).toBeLessThan(JSON.stringify(value).length / 5)
    expect(await readTallyJson(client, "tenants/t1/imports/s1/plan-chunk-000.json")).toEqual(value)

    raw.set("pharmacy-imports/old.json", new TextEncoder().encode('{"legacy":true}'))
    expect(await readTallyJson(client, "old.json")).toEqual({ legacy: true })
  })
})
