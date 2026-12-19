import type { Request } from 'express';

/** Slugs are lowercase letters, digits and hyphens. Anything else cannot be a company, so no lookup. */
export const SLUG_RE = /^[a-z0-9-]+$/;

/** Strict hostname validation on Express-parsed `req.hostname` (no ports, whitespace, or special characters). */
export const STRICT_HOSTNAME_RE = /^[a-z0-9.-]+$/;

const SINGLE_HOST_HEADER_RE = /^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d{1,5})?$/i;

export type HostSlugResult =
  | { kind: 'slug'; slug: string }
  | { kind: 'none' }
  | { kind: 'invalid' };

/** The lowercased hostname of a URL (no port), or null when the URL does not parse. */
export function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Resolves `<slug>.<POLICY_PAGES_DOMAIN>` from Express `req.hostname` (which respects `TRUST_PROXY`),
 * rejecting malformed `Host`, whitespace, unstripped ports, or multi-value `X-Forwarded-Host` headers.
 */
export function resolveHostSlug(
  req: Request,
  domain: string | undefined,
  appHosts: ReadonlySet<string>,
): HostSlugResult {
  if (!domain) return { kind: 'none' };

  const xfh = req.headers['x-forwarded-host'];
  if (xfh !== undefined) {
    if (Array.isArray(xfh) || /[\s,]/.test(xfh) || !/^[a-z0-9.-]+(?::\d{1,5})?$/i.test(xfh)) {
      return { kind: 'invalid' };
    }
  }

  const rawHost = req.headers.host;
  if (rawHost !== undefined) {
    if (Array.isArray(rawHost) || /[\s,@]/.test(rawHost) || (rawHost !== '' && !SINGLE_HOST_HEADER_RE.test(rawHost))) {
      return { kind: 'invalid' };
    }
  }

  const hostname = (req.hostname ?? '').toLowerCase();
  // Loopback IPv6 in local tests/dev is not a company subdomain, pass through.
  if (hostname === '::1' || hostname === '[::1]') return { kind: 'none' };

  if (
    hostname === '' ||
    !STRICT_HOSTNAME_RE.test(hostname) ||
    hostname.startsWith('.') ||
    hostname.endsWith('.') ||
    hostname.startsWith('-') ||
    hostname.endsWith('-') ||
    hostname.includes('..')
  ) {
    return { kind: 'invalid' };
  }

  if (appHosts.has(hostname)) return { kind: 'none' };

  const suffix = `.${domain}`;
  if (!hostname.endsWith(suffix)) return { kind: 'none' };

  const prefix = hostname.slice(0, -suffix.length);
  if (prefix === '' || prefix.includes('.') || !SLUG_RE.test(prefix)) {
    return { kind: 'invalid' };
  }
  return { kind: 'slug', slug: prefix };
}
