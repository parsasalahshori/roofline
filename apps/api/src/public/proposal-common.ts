import { createHash, createHmac, hkdfSync } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { publicProposalState, withTenant, type TenantContext } from '@roofline/db';
import { resolveProposalToken } from '@roofline/db/system';
import type { ProposalStatus } from '@roofline/shared';
import type { AppDeps } from '../app.ts';
import type { Config } from '../config.ts';
import { AppError, MESSAGES } from '../errors.ts';
import { BoundedMemoryStore } from '../rate-limit.ts';

const NOT_WORKING = "This proposal link doesn't work.";
const GONE = 'This proposal link has expired.';
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,64}$/;
const GRACE_MS = 30 * 24 * 60 * 60 * 1000;

/** sha256 of the token string, as a Buffer (matches proposals.link_token_hash). */
export function tokenHashOf(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

/** First 8 hex chars of the hash: the only thing ever logged about a token. */
export function tokenHashPrefix(hash: Buffer): string {
  return hash.toString('hex').slice(0, 8);
}

/** Cache-Control: no-store, Referrer-Policy: no-referrer, X-Robots-Tag: noindex. */
export const publicProposalHeaders: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex');
  next();
};

/** The rate-limit key of a link: a prefix of its token's sha256, never the token itself. */
export function tokenRateKey(req: Request): string {
  return `token:${tokenHashOf(String(req.params['token'] ?? '')).toString('hex').slice(0, 32)}`;
}

/**
 * At most `limit` requests per link per `windowMs`, whatever address they come from (the per-IP limit
 * is app-wide). Answers 429 with the plain "going a little fast" sentence. Mount it on `/:token` routes.
 */
export function perTokenRateLimit(limit: number, windowMs: number): RequestHandler {
  return rateLimit({
    windowMs,
    limit,
    store: new BoundedMemoryStore(),
    standardHeaders: false,
    legacyHeaders: false,
    validate: { keyGeneratorIpFallback: false },
    keyGenerator: tokenRateKey,
    handler: (_req, _res, next) => {
      next(new AppError(429, MESSAGES.tooFast));
    },
  });
}

export type ResolvedLink = { ctx: TenantContext; proposalId: string; status: ProposalStatus; validUntil: string; tokenHash: Buffer };

/** Thrown by resolveLink for a gone link. */
export class GoneLinkError extends Error {
  constructor(readonly companyPhone: string | null) {
    super('gone');
  }
}

/**
 * token -> link via resolveProposalToken(deps.pools.system, hash). Unknown (or malformed) token: AppError 404.
 * Gone (replaced, or valid_until + 30 days passed): GoneLinkError, answered 410 { error, companyPhone }.
 */
export async function resolveLink(deps: AppDeps, token: string, now: Date): Promise<ResolvedLink> {
  if (!TOKEN_SHAPE.test(token)) throw new AppError(404, NOT_WORKING);
  const tokenHash = tokenHashOf(token);
  const found = await resolveProposalToken(deps.pools.system, tokenHash);
  if (found === null) throw new AppError(404, NOT_WORKING);
  const ctx: TenantContext = { companyId: found.companyId, userId: null, role: 'system', canApproveSpend: false };
  const validUntilMs = new Date(found.validUntil).getTime();
  const gone = found.status === 'replaced' || (Number.isFinite(validUntilMs) && now.getTime() > validUntilMs + GRACE_MS);
  if (gone) {
    const state = await withTenant(deps.pools, ctx, (tx) => publicProposalState(tx, ctx, found.proposalId));
    throw new GoneLinkError(state?.companyPhone ?? null);
  }
  return { ctx, proposalId: found.proposalId, status: found.status, validUntil: found.validUntil, tokenHash };
}

/**
 * The HMAC key for hashing a homeowner's address: derived from ENCRYPTION_KEY with HKDF under its own info
 * string. Keyed, so a stored hash cannot be reversed by hashing every IPv4 address (security finding 8).
 */
function ipHashKey(config: Pick<Config, 'ENCRYPTION_KEY'>): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(config.ENCRYPTION_KEY, 'base64'), Buffer.alloc(0), 'proposal-event-ip', 32));
}

/** HMAC(key, companyId + ':' + ip) hex, for proposal_events.ip_hash. Per company, so it never links companies. */
export function proposalIpHashFor(config: Pick<Config, 'ENCRYPTION_KEY'>, ip: string, companyId: string): string {
  return createHmac('sha256', ipHashKey(config)).update(`${companyId}:${ip}`).digest('hex');
}

/** Route catch helper: GoneLinkError -> 410 { error, companyPhone }; anything else -> next(err). */
export function handleProposalError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof GoneLinkError) {
    res.status(410).json({ error: GONE, companyPhone: err.companyPhone });
    return;
  }
  next(err);
}
