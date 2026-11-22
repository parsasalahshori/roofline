import { Banner, Button, Chip } from '@roofline/ui';
import { roofReview } from '../../../copy/roofReview.ts';
import type { MeasurementView } from '../types.ts';
import { CORRECTABLE_KINDS, type ReviewSession } from './review.ts';
import { facetName, LINE_COLORS, type RoofModel } from './roofModel.ts';
import styles from './MeasureCard.module.css';

const MIN_PITCH = 1;
const MAX_PITCH = 24;

/** "3 corrections · Undo · Reset to measured": shown on the card whenever the roof carries corrections. */
export function CorrectionsLine({ review }: { review: ReviewSession }) {
  if (review.count === 0 && review.dropped === 0) return null;
  return (
    <div className={styles.note} data-tone="corrected" role="status" data-corrections={review.count}>
      {review.count > 0 ? <strong>{roofReview.corrections(review.count)}</strong> : null}
      {review.dropped > 0 ? <span className={styles.reason}>{roofReview.dropped(review.dropped)}</span> : null}
      {review.canCorrect && review.count > 0 ? (
        <span className={styles.reviewActions}>
          <Button variant="ghost" size="sm" disabled={review.busy} onClick={review.undo}>
            {roofReview.undo}
          </Button>
          <Button variant="ghost" size="sm" disabled={review.busy} onClick={review.reset}>
            {roofReview.reset}
          </Button>
        </span>
      ) : null}
    </div>
  );
}

/** A pitch with steeper and flatter steps (whole x/12). */
function PitchStep({ label, value, onChange, disabled }: { label: string; value: number; onChange: (x: number) => void; disabled: boolean }) {
  return (
    <div className={styles.reviewRow} role="group" aria-label={label}>
      <span className={styles.cellLabel}>{label}</span>
      <span className={styles.reviewStep}>
        <Button variant="default" size="sm" aria-label={roofReview.flatter} disabled={disabled || value <= MIN_PITCH} onClick={() => onChange(value - 1)}>
          −
        </Button>
        <strong data-pitch={value}>{roofReview.pitchValue(value)}</strong>
        <Button variant="default" size="sm" aria-label={roofReview.steeper} disabled={disabled || value >= MAX_PITCH} onClick={() => onChange(value + 1)}>
          +
        </Button>
      </span>
    </div>
  );
}

/**
 * Review: what to look at, the main pitch, and the controls for what was tapped: a line's type (or remove it), or a
 * section's own pitch (or "not roof"). Every change saves at once and the numbers above follow.
 */
export function ReviewPanel({ review, m, model }: { review: ReviewSession; m: MeasurementView; model: RoofModel | null }) {
  const roof = m.roof3d ?? null;
  const picked = review.picked;
  const line = picked?.kind === 'line' ? roof?.lines[picked.index] : undefined;
  const face = picked?.kind === 'face' ? roof?.faces[picked.index] : undefined;
  const letter = picked?.kind === 'face' ? facetName(model?.facets[picked.index]?.id ?? '', picked.index) : '';
  return (
    <div className={styles.review} data-review="">
      {review.prompt !== null ? (
        <p className={styles.reviewPrompt} data-tone="review">
          {review.prompt.complex ? roofReview.complexPrompt : roofReview.treesPrompt}
        </p>
      ) : null}
      <p className={styles.sectionsHint}>{roofReview.hint}</p>
      {review.spots.length > 0 && roof !== null ? (
        <div className={styles.reviewSpots} data-spots="">
          <span className={styles.cellLabel}>{roofReview.lookFirst}</span>
          <div className={styles.reviewKinds} role="group" aria-label={roofReview.lookFirst}>
            {review.spots.map((spot) => {
              const on = picked?.kind === spot.kind && picked.index === spot.index;
              if (spot.kind === 'line') {
                const l = roof.lines[spot.index];
                if (l === undefined) return null;
                const name = roofReview.kinds[l.kind as keyof typeof roofReview.kinds] ?? l.kind;
                return (
                  <Chip key={`l${spot.index}`} pressed={on} data-spot-line={spot.index} onClick={() => review.pick({ kind: 'line', index: spot.index })}>
                    {roofReview.line(name, l.lengthFt)}
                  </Chip>
                );
              }
              return (
                <Chip key={`f${spot.index}`} pressed={on} data-spot-face={spot.index} onClick={() => review.pick({ kind: 'face', index: spot.index })}>
                  {roofReview.spotSection(facetName(model?.facets[spot.index]?.id ?? '', spot.index))}
                </Chip>
              );
            })}
          </div>
        </div>
      ) : null}
      {review.mainPitch !== null ? (
        <PitchStep label={roofReview.mainPitch} value={review.mainPitch} disabled={review.busy} onChange={(x) => review.apply({ kind: 'pitch', pitchX12: x })} />
      ) : null}
      {line !== undefined && picked !== null ? (
        <div className={styles.reviewPick} data-picked="line">
          <strong>{roofReview.line(roofReview.kinds[line.kind as keyof typeof roofReview.kinds] ?? line.kind, line.lengthFt)}</strong>
          <span className={styles.cellLabel}>{roofReview.changeLineTo}</span>
          <div className={styles.reviewKinds} role="group" aria-label={roofReview.changeLineTo}>
            {CORRECTABLE_KINDS.map((k) => (
              <Chip
                key={k}
                pressed={line.kind === k}
                disabled={review.busy}
                icon={<span className={styles.dash} style={{ background: LINE_COLORS[k] }} aria-hidden="true" />}
                onClick={() => (line.kind !== k ? review.apply({ kind: 'line-kind', line: picked.index, to: k }) : undefined)}
              >
                {roofReview.kinds[k]}
              </Chip>
            ))}
          </div>
          <Button variant="ghost" size="sm" disabled={review.busy} onClick={() => review.apply({ kind: 'line-kind', line: picked.index, to: 'none' })}>
            {roofReview.removeLine}
          </Button>
        </div>
      ) : null}
      {face !== undefined && picked !== null ? (
        <div className={styles.reviewPick} data-picked="face">
          <strong>{roofReview.section(letter, Math.round(face.pitchX12), face.slopedAreaSqFt)}</strong>
          {!face.flat ? (
            <PitchStep
              label={roofReview.sectionPitch}
              value={Math.round(face.pitchX12)}
              disabled={review.busy}
              onChange={(x) => review.apply({ kind: 'pitch', face: picked.index, pitchX12: x, spread: 0 })}
            />
          ) : null}
          <Button variant="default" size="sm" disabled={review.busy || (roof?.faces.length ?? 0) < 2} onClick={() => review.apply({ kind: 'not-roof', face: picked.index })}>
            {roofReview.notRoof}
          </Button>
          <span className={styles.sectionsHint}>{roofReview.notRoofHint}</span>
        </div>
      ) : null}
      {review.failed ? <Banner tone="danger">{roofReview.failed}</Banner> : null}
    </div>
  );
}
