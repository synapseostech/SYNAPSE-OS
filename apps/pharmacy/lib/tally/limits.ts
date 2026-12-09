// Shared by the browser and the server. Kept apart from storage.ts, which
// imports node:zlib and cannot be bundled for the browser.

/**
 * One source file's ceiling. The parser in @synapse/db caps a document at the
 * same size and the bucket enforces it on every signed upload, so the three
 * must move together or a file passes one gate and fails the next.
 */
export const TALLY_SOURCE_LIMIT = 50 * 1024 * 1024
