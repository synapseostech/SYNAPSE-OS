/**
 * Imported first by app/_layout.tsx, before any module that may reach for
 * `crypto.getRandomValues` while loading. See native-crypto.ts.
 */
import { installCryptoPolyfill } from './native-crypto'

installCryptoPolyfill()
