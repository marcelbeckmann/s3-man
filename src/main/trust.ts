export interface TrustConfig {
  /** Origin of the Vite dev server; when set it is the only trusted source. */
  readonly devServerUrl?: string | undefined
  /** file:// URL of the packaged renderer directory. */
  readonly rendererFileUrl?: string | undefined
}

function parse(url: string): URL | undefined {
  try {
    return new URL(url)
  } catch {
    return undefined
  }
}

/** Compares parsed origins and whole path segments instead of raw string prefixes. */
export function isTrustedRendererUrl(url: string, config: TrustConfig): boolean {
  const candidate = parse(url)
  if (!candidate) return false
  if (config.devServerUrl) {
    const dev = parse(config.devServerUrl)
    return dev !== undefined && candidate.origin === dev.origin
  }
  if (!config.rendererFileUrl || candidate.protocol !== 'file:') return false
  const base = config.rendererFileUrl.endsWith('/') ? config.rendererFileUrl : `${config.rendererFileUrl}/`
  return candidate.href.startsWith(base)
}
