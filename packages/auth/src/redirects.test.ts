import { describe, expect, it } from 'vitest'
import { safeInternalPath } from './redirects'

describe('safeInternalPath', () => {
  it.each([
    ['/os/kampala/clinical', '/os/kampala/clinical'],
    ['/portal/dashboard?tab=sales#top', '/portal/dashboard?tab=sales#top'],
    ['/a/../b', '/b'],
  ])('keeps same-site path %s', (input, out) => {
    expect(safeInternalPath(input, '/home')).toBe(out)
  })

  it.each([
    'https://evil.example',
    '//evil.example/login',
    '/\\evil.example',
    '\\\\evil.example',
    'javascript:alert(1)',
    ' https://evil.example',
    '/\tevil',
    'evil.example',
    '',
    null,
    undefined,
  ])('falls back for %s', (input) => {
    expect(safeInternalPath(input as string | null | undefined, '/home')).toBe('/home')
  })
})
