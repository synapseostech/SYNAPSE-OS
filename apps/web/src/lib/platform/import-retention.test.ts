import { describe, expect, it } from 'vitest'
import { describeRetention, retentionAction, type ImportStorageRow } from './import-retention'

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
