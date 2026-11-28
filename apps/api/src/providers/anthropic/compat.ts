import Anthropic from '@anthropic-ai/sdk';

/*
 * A plain API key must work (key-ready plan, T2). The calls send fields a key may not be allowed to use yet:
 * the server-side fallback beta (`betas`, `fallbacks`), fast mode (`speed`), `output_config.effort` and the
 * one-hour cache lifetime. When the API answers 400 and names one of them, the call is retried ONCE without
 * them, and every later call in this process is sent without them. The structured-output `format` is kept.
 */

let plain = false;

/** True once a 400 has shown that this key cannot use the beta-only fields. */
export function isPlainMode(): boolean {
  return plain;
}

/** Tests only. */
export function resetPlainMode(): void {
  plain = false;
}

/** A note, not an error: the key works, just without the extra fields. Logged once per process. */
function notePlain(detail: string): void {
  if (plain) return;
  plain = true;
  console.info(`[connections] anthropic: note: this key refused an extra request field (${detail}); calls are now sent without the beta-only fields.`);
}

const FIELD_WORDS = /(beta|fallback|speed|effort|output_config|ttl|cache_control|extra inputs|unknown|unsupported|unrecognized|not permitted|not supported|invalid.*(field|parameter))/i;

/** The API's own sentence for a failure, short and with any key-looking text removed. Null when there is none. */
export function apiDetail(err: unknown): string | null {
  const body = (err as { error?: { error?: { message?: unknown } } } | null)?.error;
  const raw = typeof body?.error?.message === 'string' ? body.error.message : null;
  if (raw === null) return null;
  const clean = raw.replace(/sk-ant-[A-Za-z0-9_-]+/g, '[hidden]').replace(/\s+/g, ' ').trim();
  return clean === '' ? null : clean.slice(0, 140);
}

/** True for a 400 whose message points at a field or beta the key cannot use. */
export function isUnsupportedFieldError(err: unknown): boolean {
  if (!(err instanceof Anthropic.APIError) || err.status !== 400) return false;
  const detail = apiDetail(err);
  return detail !== null && FIELD_WORDS.test(detail);
}

/** The same request without the beta-only fields. The input is not changed. */
export function stripBetaFields<T extends Record<string, unknown>>(params: T): T {
  const out: Record<string, unknown> = { ...params };
  delete out.betas;
  delete out.fallbacks;
  delete out.speed;
  const oc = out.output_config as Record<string, unknown> | undefined;
  if (oc) {
    const rest = { ...oc };
    delete rest.effort;
    if (Object.keys(rest).length > 0) out.output_config = rest;
    else delete out.output_config;
  }
  if (Array.isArray(out.system)) {
    out.system = (out.system as Record<string, unknown>[]).map((b) => {
      const cc = b.cache_control as Record<string, unknown> | undefined;
      if (!cc || !('ttl' in cc)) return b;
      const rest = { ...cc };
      delete rest.ttl;
      return { ...b, cache_control: rest };
    });
  }
  return out as T;
}

/** What to send now: the stripped request once plain mode is on. */
export function paramsFor<T extends Record<string, unknown>>(params: T): T {
  return plain ? stripBetaFields(params) : params;
}

/** Runs `send` with the params; on a 400 about an unsupported field, retries once without the beta-only fields. */
export async function withCompat<P extends Record<string, unknown>, R>(params: P, send: (p: P) => Promise<R>): Promise<R> {
  try {
    return await send(paramsFor(params));
  } catch (err) {
    if (plain || !isUnsupportedFieldError(err)) throw err;
    notePlain(apiDetail(err) ?? 'HTTP 400');
    return await send(stripBetaFields(params));
  }
}

/** For streaming calls: marks plain mode after the first refusal; the caller then calls again, which reads `paramsFor`. */
export function markPlainAfter(err: unknown): boolean {
  if (plain || !isUnsupportedFieldError(err)) return false;
  notePlain(apiDetail(err) ?? 'HTTP 400');
  return true;
}
