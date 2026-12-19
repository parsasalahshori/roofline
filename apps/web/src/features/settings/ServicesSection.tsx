import { Banner, Button, Icon, Panel, Skeleton, Tag, type IconName, type TagTone } from '@roofline/ui';
import { useState } from 'react';
import { ApiError } from '../../api/client.ts';
import { connections } from '../../copy/connections.ts';
import { useConnections, useTestConnection } from '../connections/api.ts';
import type { ConnectionState, ConnectionView, OwnerStep } from '@roofline/shared';
import styles from './ServicesSection.module.css';

/** The keys file's name on the owner's own computer. It is a name, not a word on screen, so it lives here and not in the copy. */
const KEYS_FILE = '.env.keys';

/** Refused first (it needs the owner now), then half-filled, then not started, then the ones that work. */
const ORDER: Record<ConnectionState, number> = { refused: 0, incomplete: 1, not_set: 2, connected: 3 };

const LOOK: Record<ConnectionState, { tone: TagTone; icon: IconName }> = {
  connected: { tone: 'ok', icon: 'check' },
  not_set: { tone: 'neutral', icon: 'minus' },
  incomplete: { tone: 'warn', icon: 'alert' },
  refused: { tone: 'bad', icon: 'alert' },
};

const STEP_LOOK = {
  done: { icon: 'check', word: connections.stepDone },
  todo: { icon: 'minus', word: connections.stepNotDone },
  unknown: { icon: 'clock', word: connections.stepCheck },
} as const;

/** A time as the owner reads it: "Dec 3, 2:15 PM". An unreadable one is shown as it came. */
function whenText(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date);
}

/** The settings still to add: the ones named missing, or every required one while nothing is set. */
function namesToAdd(view: ConnectionView): string[] {
  if (view.missing.length > 0) return view.missing;
  return view.settings.filter((setting) => setting.required && !setting.present).map((setting) => setting.name);
}

function Step({ step }: { step: OwnerStep }) {
  const look = step.done === null ? STEP_LOOK.unknown : step.done ? STEP_LOOK.done : STEP_LOOK.todo;
  return (
    <li className={styles.step} data-done={step.done === true ? 'true' : undefined}>
      <Icon name={look.icon} size={16} className={styles.stepIcon} />
      <span className={styles.stepText}>{step.text}</span>
      <span className={styles.stepWord}>{look.word}</span>
    </li>
  );
}

/** What the last test or the last problem said, with the time. */
function Trace({ label, ok, message, at }: { label: string; ok: boolean | null; message: string; at: string }) {
  return (
    <p className={styles.trace} data-ok={ok === null ? undefined : ok ? 'true' : 'false'}>
      <span className={styles.traceLabel}>{label}</span> {ok === null ? '' : ok ? `${connections.testOk}. ` : `${connections.testFailed}. `}
      {message} <span className={styles.when}>{connections.atTime(whenText(at))}</span>
    </p>
  );
}

function ServiceCard({ view }: { view: ConnectionView }) {
  const test = useTestConnection();
  const [expanded, setExpanded] = useState(view.state !== 'connected');
  const look = LOOK[view.state];
  const add = view.state === 'connected' ? [] : namesToAdd(view);
  const demo = view.mode === 'demo' && view.state !== 'connected';
  // Connected services start collapsed into a compact summary; anything needing attention stays expanded.
  const isExpanded = view.state !== 'connected' || expanded;
  const missingCredentials = view.missing.length > 0 || view.state === 'not_set';
  // A service tested a moment ago answers 429: a calm line, not an error
  const tooSoon = test.error instanceof ApiError && test.error.status === 429;
  const compactSummary = view.powers[0] ?? connections.connectedSummaryFallback;

  return (
    <Panel
      title={view.label}
      headingLevel={3}
      actions={
        <span className={styles.tags}>
          {demo ? <Tag tone="info">{connections.demoNote}</Tag> : null}
          <Tag tone={look.tone} icon={look.icon}>
            {connections.serviceStates[view.state]}
          </Tag>
          {view.state === 'connected' ? (
            <Button
              variant="ghost"
              size="sm"
              className={styles.toggle}
              aria-expanded={expanded}
              onClick={() => setExpanded((current) => !current)}
            >
              {expanded ? connections.hideDetails : connections.showDetails}
              <Icon name={expanded ? 'chevd' : 'chev'} size={16} />
            </Button>
          ) : null}
        </span>
      }
    >
      {!isExpanded ? (
        <div className={styles.compact} data-collapsed="true">
          <p className={styles.compactText}>{compactSummary}</p>
          {view.lastTest !== null ? (
            <Trace label={connections.lastTestLabel} ok={view.lastTest.ok} message={view.lastTest.message} at={view.lastTest.at} />
          ) : null}
        </div>
      ) : (
        <div className={styles.body}>
          {demo ? <p className={styles.help}>{connections.demoNoteLong}</p> : null}
          {view.powers.length > 0 ? (
            <div>
              <p className={styles.label}>{connections.poweredLabel}</p>
              <ul className={styles.powers}>
                {view.powers.map((power) => (
                  <li key={power}>{power}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {add.length > 0 ? (
            <div>
              <p className={styles.label}>{connections.pasteLabel}</p>
              <ul className={styles.names}>
                {add.map((name) => (
                  <li key={name}>
                    <code>{name}</code>
                  </li>
                ))}
              </ul>
              <p className={styles.help}>{connections.pasteHere(KEYS_FILE)}</p>
              <p className={styles.help}>{connections.pasteWebsite}</p>
            </div>
          ) : null}
          {view.ownerSteps.length > 0 ? (
            <div>
              <p className={styles.label}>{connections.stepsTitle}</p>
              <ul className={styles.steps}>
                {view.ownerSteps.map((step) => (
                  <Step key={step.id} step={step} />
                ))}
              </ul>
            </div>
          ) : null}
          {view.lastError !== null ? <Trace label={connections.lastErrorLabel} ok={null} message={view.lastError.message} at={view.lastError.at} /> : null}
          {view.lastTest !== null ? <Trace label={connections.lastTestLabel} ok={view.lastTest.ok} message={view.lastTest.message} at={view.lastTest.at} /> : null}
          {view.testable ? (
            <div className={styles.actions}>
              <Button
                variant="default"
                disabled={missingCredentials}
                busy={test.isPending && test.variables === view.id}
                onClick={() => {
                  if (!missingCredentials) test.mutate(view.id);
                }}
              >
                {connections.test}
              </Button>
              {missingCredentials ? <p className={styles.help}>{connections.testDisabledMissing}</p> : null}
              {tooSoon ? <p className={styles.help}>{connections.testBusy}</p> : null}
              {test.isError && !tooSoon ? <p className={styles.help}>{connections.testError}</p> : null}
            </div>
          ) : null}
        </div>
      )}
    </Panel>
  );
}

/**
 * Settings, Connections, Services: one card per outside service, the ones that need the owner first. Owner only: the
 * server answers 403 to anyone else, and then nothing at all is shown. A key is never typed here; the cards say which
 * settings to add and where.
 */
export function ServicesSection() {
  const query = useConnections();
  if (query.isPending && query.fetchStatus === 'idle') return null;
  if (query.isPending) {
    return (
      <div role="status" aria-label={connections.servicesLoading}>
        <Skeleton lines={3} />
      </div>
    );
  }
  if (query.isError) {
    // Not the owner (403): nothing extra. Any other failure is said once.
    if (query.error instanceof ApiError && query.error.status === 403) return null;
    return <Banner tone="warning">{connections.servicesLoadFailed}</Banner>;
  }
  const services = [...query.data.services].sort((a, b) => ORDER[a.state] - ORDER[b.state]);
  const connected = services.filter((service) => service.state === 'connected').length;
  return (
    <section className={styles.section} aria-labelledby="services-heading">
      <div className={styles.head}>
        <h2 id="services-heading" className={styles.title}>
          {connections.servicesTitle}
        </h2>
        <p className={styles.summary}>{connections.servicesSummary(connected, services.length)}</p>
        <p className={styles.help}>{connections.servicesIntro}</p>
      </div>
      <div className={styles.cards}>
        {services.map((view) => (
          <ServiceCard key={view.id} view={view} />
        ))}
      </div>
    </section>
  );
}
