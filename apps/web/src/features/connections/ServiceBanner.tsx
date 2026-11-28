import { Banner, UiLink } from '@roofline/ui';
import { connections } from '../../copy/connections.ts';
import type { ServiceId } from '../settings/connections-types.ts';
import { useConnection } from './api.ts';

/** Where the owner goes to fix it. */
export const CONNECTIONS_HREF = '/settings/connections';

type ServiceBannerProps = {
  /** The service a feature depends on. */
  service: ServiceId;
  /** One plain line: what is off, and why. Shown while the service is not connected. */
  text: string;
};

/**
 * One line over a feature that depends on an outside service: what is off, why, and a link to Settings, Connections.
 * It shows for the owner only and only while that service is not connected; while the answer is unknown (loading, not
 * the owner, or refused) it shows nothing at all. A service running on demo data is a note, a refused key a warning.
 */
export function ServiceBanner({ service, text }: ServiceBannerProps) {
  const view = useConnection(service);
  if (view === undefined || view.state === 'connected') return null;
  const refused = view.state === 'refused';
  const line = refused
    ? view.lastError !== null && view.lastError.message !== ''
      ? connections.bannerRefused(view.label, view.lastError.message)
      : connections.bannerRefusedPlain(view.label)
    : text;
  return (
    <Banner
      tone={refused || view.mode === 'off' ? 'warning' : 'info'}
      action={<UiLink href={CONNECTIONS_HREF}>{connections.bannerLink}</UiLink>}
    >
      {line}
    </Banner>
  );
}
