import { connections } from '../../copy/connections.ts';
import { AdConnections } from './AdConnections.tsx';
import { CalendarConnection } from './CalendarConnection.tsx';
import form from './form.module.css';
import { ServicesSection } from './ServicesSection.tsx';

/** The Connections settings tab: the outside services (owner only), the person's calendar, the ad accounts, then the one line about connections still to come. */
export function ConnectionsTab() {
  return (
    <>
      <ServicesSection />
      <CalendarConnection />
      <AdConnections />
      <p className={form.help}>{connections.later}</p>
    </>
  );
}
