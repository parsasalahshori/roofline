import { companyForPolicyPage } from '@roofline/db/system';
import { Router, type Response, type NextFunction } from 'express';
import type { AppDeps } from '../app.ts';
import { publicPageRateLimit } from '../rate-limit.ts';
import { hostnameOf, resolveHostSlug, SLUG_RE } from './host-slug.ts';
import { notFoundHtml, POLICY_STYLE_HASH, privacyPolicyHtml, termsHtml } from './policy-text.ts';

/** `/policies/<slug>/<page>` on any host. */
const PATH_FORM = /^\/policies\/([^/]+)\/(privacy|terms)$/;

const POLICY_CSP = [
  "default-src 'none'",
  `style-src ${POLICY_STYLE_HASH}`,
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
].join('; ');

/**
 * The public policy pages (privacy and terms), served without a session. Company hosts answer
 * `/privacy` and `/terms`; the path form works on any host. Everything else passes through.
 */
export function policyPages(deps: AppDeps): Router {
  const router = Router();
  const limit = publicPageRateLimit('policy-pages');
  const domain = deps.config.POLICY_PAGES_DOMAIN;
  const appHosts = new Set(
    [deps.config.PUBLIC_BASE_URL, deps.config.APP_ORIGIN]
      .map(hostnameOf)
      .filter((h): h is string => h !== null),
  );

  function send(res: Response, status: number, html: string): void {
    res.status(status);
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Content-Security-Policy', POLICY_CSP);
    if (status === 200) res.set('Cache-Control', 'public, max-age=300');
    res.send(html);
  }

  function sendNotFound(res: Response): void {
    send(res, 404, notFoundHtml());
  }

  async function servePage(
    res: Response,
    next: NextFunction,
    slug: string,
    page: 'privacy' | 'terms',
  ): Promise<void> {
    if (!SLUG_RE.test(slug)) {
      sendNotFound(res);
      return;
    }
    try {
      const company = await companyForPolicyPage(deps.pools.system, slug);
      if (company === null) {
        sendNotFound(res);
        return;
      }
      send(res, 200, page === 'privacy' ? privacyPolicyHtml(company) : termsHtml(company));
    } catch (err) {
      next(err);
    }
  }

  /** Runs `serve` once the per-IP limit lets the request through; only a request that is a policy page counts. */
  function limited(req: Parameters<typeof limit>[0], res: Response, next: NextFunction, serve: () => void): void {
    limit(req, res, (err?: unknown) => {
      if (err !== undefined) next(err);
      else serve();
    });
  }

  router.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    const resolved = resolveHostSlug(req, domain, appHosts);
    if (resolved.kind === 'invalid') {
      sendNotFound(res);
      return;
    }
    if (resolved.kind === 'slug') {
      if (req.path === '/privacy' || req.path === '/terms') {
        const page = req.path === '/privacy' ? 'privacy' : 'terms';
        limited(req, res, next, () => void servePage(res, next, resolved.slug, page));
      } else if (req.path === '/') {
        res.redirect(302, '/privacy');
      } else {
        sendNotFound(res);
      }
      return;
    }

    const match = PATH_FORM.exec(req.path);
    if (match) {
      const [, rawSlug, page] = match;
      limited(req, res, next, () => void servePage(res, next, (rawSlug ?? '').toLowerCase(), page === 'privacy' ? 'privacy' : 'terms'));
      return;
    }

    next();
  });

  return router;
}
