import { STORM_PAGE_CODE_RE } from '@roofline/db';
import { stormPageForCode } from '@roofline/db/system';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { AppDeps } from '../app.ts';
import { publicPageRateLimit } from '../rate-limit.ts';
import { stormFormErrorMessage } from '../storm/landing.ts';
import { hostnameOf, resolveHostSlug } from './host-slug.ts';
import { POLICY_STYLE_HASH } from './policy-text.ts';
import { STORM_STYLE_HASH, stormPageHtml, stormPageNotFoundHtml } from './storm-page-html.ts';

/** `/storm/<code>` and `/storm/<code>/thanks`. */
const PATH = /^\/storm\/([^/]+)(\/thanks)?$/;

const stormCsp = (styleHash: string) =>
  [
    "default-src 'none'",
    `style-src ${styleHash}`,
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join('; ');

/**
 * The storm landing page, `GET /storm/:code` and `GET /storm/:code/thanks`, on a company host only.
 * Every other request (any other host, any method but GET and HEAD, any other path) passes on, so
 * the web app's own /storm routes still load on the app host.
 */
export function stormPage(deps: AppDeps): Router {
  const router = Router();
  const limit = publicPageRateLimit('storm-page');
  const domain = deps.config.POLICY_PAGES_DOMAIN;
  const appHosts = new Set(
    [deps.config.PUBLIC_BASE_URL, deps.config.APP_ORIGIN]
      .map(hostnameOf)
      .filter((h): h is string => h !== null),
  );

  function send(res: Response, status: number, html: string): void {
    res.status(status);
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Content-Security-Policy', stormCsp(status === 200 ? STORM_STYLE_HASH : POLICY_STYLE_HASH));
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    // helmet's default no-referrer makes a browser send `Origin: null` on the form's POST, which the Origin
    // guard in storm-requests.ts refuses. same-origin keeps the Origin and sends nothing off the site.
    res.set('Referrer-Policy', 'same-origin');
    res.send(html);
  }

  /** Answers one page request. Every 404 is the same generic page; nothing says whose page it was. */
  async function serve(res: Response, slug: string, code: string, thanks: boolean, error: string | undefined): Promise<void> {
    if (!STORM_PAGE_CODE_RE.test(code)) {
      send(res, 404, stormPageNotFoundHtml());
      return;
    }
    const page = await stormPageForCode(deps.pools.system, code.toLowerCase());
    if (
      page === null ||
      page.company.slug !== slug ||
      deps.clock.now().getTime() >= page.activeUntil.getTime()
    ) {
      send(res, 404, stormPageNotFoundHtml());
      return;
    }
    send(
      res,
      200,
      stormPageHtml({
        companyName: page.company.name,
        phoneE164: page.company.phoneE164,
        code: page.code,
        thanks,
        ...(error !== undefined ? { error } : {}),
      }),
    );
  }

  router.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    const resolved = resolveHostSlug(req, domain, appHosts);
    if (resolved.kind === 'invalid') {
      send(res, 404, stormPageNotFoundHtml());
      return;
    }
    if (resolved.kind === 'none') {
      next();
      return;
    }
    const match = PATH.exec(req.path);
    if (match === null) {
      next();
      return;
    }
    const code = match[1] ?? '';
    const thanks = match[2] !== undefined;
    const error = thanks ? undefined : stormFormErrorMessage(req.query.error);
    limit(req, res, (limited?: unknown) => {
      if (limited !== undefined) {
        next(limited);
        return;
      }
      serve(res, resolved.slug, code, thanks, error).catch(next);
    });
  });

  return router;
}
