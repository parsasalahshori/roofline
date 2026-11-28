import type { Config } from '../../config.ts';
import { AdPlatformError } from '../ads-google.ts';
import type { AdsMeta } from '../ads-meta.ts';
import { createCampaign, findCampaign, setStatus } from './campaigns.ts';
import { createMetaHttp, type MetaHttp } from './http.ts';
import { verifyAccess } from './link.ts';
import { metaStats } from './report.ts';

/** Shown when ads are real but no Facebook Page id is set (META_PAGE_ID). */
export const META_PAGE_MISSING =
  'Facebook ads need a Facebook Page to run as. Paste its id as META_PAGE_ID in the key file, then try again.';

/**
 * The real Meta adapter, or null when any META_* setting is missing. `fetchImpl` exists so that
 * tests can inject a fake network; production passes nothing and gets the global fetch.
 */
export function metaAdsFor(config: Config, fetchImpl?: typeof fetch): AdsMeta | null {
  const { META_APP_ID, META_APP_SECRET, META_SYSTEM_USER_TOKEN, META_BUSINESS_ID } = config;
  if (!META_APP_ID || !META_APP_SECRET || !META_SYSTEM_USER_TOKEN || !META_BUSINESS_ID) return null;

  const http: MetaHttp = createMetaHttp({
    appSecret: META_APP_SECRET,
    token: META_SYSTEM_USER_TOKEN,
    version: config.META_GRAPH_VERSION,
    fetch: fetchImpl,
  });

  // The system user id is read once from `me`. A failed read is not cached, so the next call retries.
  let systemUser: Promise<string> | undefined;
  const systemUserId = (): Promise<string> => {
    systemUser ??= (async () => {
      const me = (await http.get('me', { fields: 'id' })) as { id?: unknown } | null;
      if (typeof me?.id !== 'string' || me.id === '') throw new AdPlatformError('access');
      return me.id;
    })().catch((err: unknown) => {
      systemUser = undefined;
      throw err;
    });
    return systemUser;
  };

  const pageId = config.META_PAGE_ID;
  return {
    configured: true,
    businessId: META_BUSINESS_ID,
    setupProblem: () => (pageId ? null : META_PAGE_MISSING),
    verifyAccess: async (adAccountId) => verifyAccess(http, adAccountId, await systemUserId()),
    findCampaign: (adAccountId, nameTag) => findCampaign(http, adAccountId, nameTag),
    createCampaign: (c) => createCampaign(http, c, pageId),
    // DEMO_MODE (plan D3): the demo's made-up storms must never spend real money, so a campaign stays PAUSED.
    setStatus: async (adAccountId, campaignId, s) => {
      if (config.DEMO_MODE && s === 'active') return;
      await setStatus(http, adAccountId, campaignId, s);
    },
    stats: (adAccountId, campaignId) => metaStats(http, adAccountId, campaignId),
  };
}
