import { describe, expect, it } from 'vitest'
import { describeRetention, groupImportObjects, retentionAction, type ImportStorageRow } from './import-retention'

const NOW = new Date('2026-12-10T00:00:00Z')
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString()
const row = (over: Partial<ImportStorageRow>): ImportStorageRow => ({
  tenantId: 't', sessionId: 's', tenantName: 'Pharmacy', status: 'complete', createdAt: daysAgo(3), completedAt: daysAgo(3),
  filesPurgedAt: null, firstFileAt: daysAgo(3), files: 10, bytes: 1000, sourceFiles: 0, sourceBytes: 0, ...over,
})

describe('import retention', () => {
  it('drops the uploaded export of a completed import but keeps its plan', () => {
    expect(retentionAction(row({ sourceFiles: 3, sourceBytes: 600 }), NOW)).toBe('purge_sources')
    expect(retentionAction(row({}), NOW)).toBe('keep')
  })
  it('removes a completed import\'s plan after 30 days', () => {
    expect(retentionAction(row({ completedAt: daysAgo(29) }), NOW)).toBe('keep')
    expect(retentionAction(row({ completedAt: daysAgo(30) }), NOW)).toBe('purge_all')
  })
  it('removes an unfinished import after 14 days', () => {
    expect(retentionAction(row({ status: 'pending', completedAt: null, createdAt: daysAgo(13) }), NOW)).toBe('keep')
    expect(retentionAction(row({ status: 'pending', completedAt: null, createdAt: daysAgo(30), sourceFiles: 14 }), NOW)).toBe('purge_all')
    expect(retentionAction(row({ status: 'failed', completedAt: null, createdAt: daysAgo(15) }), NOW)).toBe('purge_all')
  })
  it('removes files with no import record after 2 days', () => {
    expect(retentionAction(row({ status: null, firstFileAt: daysAgo(1) }), NOW)).toBe('keep')
    expect(retentionAction(row({ status: null, firstFileAt: daysAgo(3) }), NOW)).toBe('purge_all')
  })
  it('clears files written again after a purge, and ignores empty rows', () => {
    expect(retentionAction(row({ filesPurgedAt: daysAgo(1) }), NOW)).toBe('purge_all')
    expect(retentionAction(row({ files: 0 }), NOW)).toBe('keep')
  })
  it('says how long is left', () => {
    expect(describeRetention(row({ completedAt: daysAgo(23) }), NOW)).toBe('Complete; plan kept 7 more days for rollback')
    expect(describeRetention(row({ status: 'pending', createdAt: daysAgo(13) }), NOW)).toBe('Not finished; removed in 1 day')
  })
})

describe('groupImportObjects', () => {
  const t = '11111111-1111-4111-8111-111111111111'
  const s = '22222222-2222-4222-8222-222222222222'
  it('sums each import and separates sources from plans', () => {
    const groups = groupImportObjects([
      { key: `tenants/${t}/imports/${s}/plan-000.json`, size: 100, lastModified: '2026-12-02T00:00:00Z' },
      { key: `tenants/${t}/imports/${s}/uploads/u.xml`, size: 900, lastModified: '2026-12-01T00:00:00Z' },
      { key: `tenants/${t}/other/x`, size: 5, lastModified: '2026-12-01T00:00:00Z' },
      { key: `tenants/not-a-uuid/imports/${s}/a.json`, size: 5, lastModified: '2026-12-01T00:00:00Z' },
    ])
    expect([...groups.values()]).toEqual([
      { tenantId: t, sessionId: s, firstFileAt: '2026-12-01T00:00:00Z', files: 2, bytes: 1000, sourceFiles: 1, sourceBytes: 900 },
    ])
  })
})
