import { describe, expect, it } from "vitest"

import type { ObjectStore } from "@synapse/db/object-store"
import { readTallyJson, readTallySource, removeTallySource, tallyStorage, writeTallyJson, type TallyStorageClient } from "./storage"

const TENANT = "11111111-1111-1111-1111-111111111111"
const SESSION = "22222222-2222-2222-2222-222222222222"
const PLAN = `tenants/${TENANT}/imports/${SESSION}/plan.json`
const OLD = `tenants/${TENANT}/imports/${SESSION}/uploads/old.xml`

function memoryOracle() {
  const objects = new Map<string, Uint8Array>()
  const store: ObjectStore = {
    bucket: "synapse-imports",
    presignPut: (key) => `https://oracle.example/synapse-imports/${key}?X-Amz-Signature=x`,
    put: async (key, body) => {
      objects.set(key, body)
    },
    get: async (key) => objects.get(key) ?? null,
    remove: async (keys) => {
      for (const k of keys) objects.delete(k)
      return 0
    },
    list: async (prefix) =>
      [...objects.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, v]) => ({ key, size: v.length, lastModified: "" })),
  }
  return { store, objects }
}

/** Supabase holding one file written before the switch. */
function legacySupabase() {
  const removed: string[] = []
  const client: TallyStorageClient = {
    storage: {
      getBucket: async () => ({ data: null, error: { message: "should not be called" } }),
      createBucket: async () => ({ data: null, error: { message: "should not be called" } }),
      updateBucket: async () => ({ data: null, error: null }),
      from: () => ({
        createSignedUploadUrl: async () => ({ data: null, error: { message: "should not be called" } }),
        download: async (path: string) =>
          path === OLD
            ? { data: new Blob([new TextEncoder().encode("<ENVELOPE/>")]), error: null }
            : { data: null, error: { message: "Object not found" } },
        upload: async () => ({ data: null, error: { message: "should not be called" } }),
        remove: async (paths: string[]) => {
          removed.push(...paths)
          return { data: [], error: null }
        },
      }),
    },
  }
  return { client, removed }
}

describe("Tally files on Oracle", () => {
  it("writes and reads plans in Oracle, not Supabase", async () => {
    const { store, objects } = memoryOracle()
    const { client } = legacySupabase()
    const db = tallyStorage(client, store)
    await writeTallyJson(db, PLAN, { hello: "world" })
    expect(objects.has(PLAN)).toBe(true)
    expect(await readTallyJson(db, PLAN)).toEqual({ hello: "world" })
  })

  it("still reads a file uploaded to Supabase before the switch", async () => {
    const { store } = memoryOracle()
    const { client } = legacySupabase()
    const bytes = await readTallySource(tallyStorage(client, store), OLD)
    expect(new TextDecoder().decode(bytes)).toBe("<ENVELOPE/>")
  })

  it("gives the browser an Oracle upload URL", async () => {
    const { store } = memoryOracle()
    const { client } = legacySupabase()
    const db = tallyStorage(client, store)
    const { data } = await db.storage.from("pharmacy-imports").createSignedUploadUrl(OLD)
    expect(data?.signedUrl).toMatch(/^https:\/\/oracle\.example\/synapse-imports\//)
  })

  it("removes from both stores", async () => {
    const { store, objects } = memoryOracle()
    const { client, removed } = legacySupabase()
    const db = tallyStorage(client, store)
    await writeTallyJson(db, PLAN, {})
    await removeTallySource(db, PLAN)
    expect(objects.has(PLAN)).toBe(false)
    expect(removed).toEqual([PLAN])
  })

  it("is Supabase unchanged when Oracle is not configured", () => {
    const { client } = legacySupabase()
    expect(tallyStorage(client, null)).toBe(client)
  })

  it("wraps only once", () => {
    const { store } = memoryOracle()
    const { client } = legacySupabase()
    const once = tallyStorage(client, store)
    expect(tallyStorage(once, store)).toBe(once)
  })
})
