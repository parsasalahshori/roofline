import { Button } from '@roofline/ui';
import { paidReports } from '../../copy/billing.ts';
import { connections } from '../../copy/connections.ts';
import { measure } from '../../copy/measure.ts';
import { useConnection } from '../connections/api.ts';
import styles from './EstimateChoice.module.css';

export type PriceChoice = 'free' | 'exact';

const OPTIONS: { value: PriceChoice; label: string; note: string }[] = [
  { value: 'free', label: measure.choiceFree, note: measure.choiceFreeNote },
  { value: 'exact', label: paidReports.exactChoice, note: measure.choiceExactNote },
];

/** Free estimate (the default) or a paid exact report, which goes through the usual approval. */
export function EstimateChoice({ choice, onChoose, disabled = false }: { choice: PriceChoice; onChoose: (next: PriceChoice) => void; disabled?: boolean }) {
  // The exact report is bought from EagleView: say before the click when it is not connected
  const eagleview = useConnection('eagleview');
  const exactOff = eagleview !== undefined && (eagleview.mode === 'off' || (eagleview.mode === 'real' && eagleview.state !== 'connected'));
  return (
    <section className={styles.root} aria-labelledby="measure-choice">
      <h2 id="measure-choice" className={styles.title}>
        {measure.choiceTitle}
      </h2>
      <div role="group" aria-labelledby="measure-choice" className={styles.options}>
        {OPTIONS.map((o) => (
          <Button
            key={o.value}
            variant="default"
            className={styles.option}
            aria-pressed={choice === o.value}
            data-state={choice === o.value ? 'on' : 'off'}
            disabled={disabled}
            onClick={() => onChoose(o.value)}
          >
            <span className={styles.label}>{o.label}</span>
            <span className={styles.note}>{o.value === 'exact' && exactOff ? connections.exactNotSet : o.note}</span>
          </Button>
        ))}
      </div>
    </section>
  );
}
