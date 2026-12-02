/**
 * Hosts that serve Synapse Pharm's own landing page at "/". Any other host is
 * a pharmacy's custom domain: middleware rewrites its "/" to /domain-portal,
 * so the public landing page stays static and is served from the CDN.
 */
const APP_HOSTS = new Set(["pharm.synapseos.tech", "www.pharm.synapseos.tech"])

export function cleanHost(host: string | null | undefined): string {
  return (host ?? "").split(":")[0]?.trim().toLowerCase() ?? ""
}

export function isManagedHost(rawHost: string | null | undefined): boolean {
  const host = cleanHost(rawHost)
  return (
    !host ||
    APP_HOSTS.has(host) ||
    host.endsWith(".vercel.app") ||
    host === "localhost" ||
    host === "127.0.0.1"
  )
}
