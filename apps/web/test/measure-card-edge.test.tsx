import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { liftMeasure } from '../src/copy/liftMeasure.ts';
import { cardNumbers, MeasureCard } from '../src/features/measure/lift/MeasureCard.tsx';
import { instantEstimate, type LngLat } from '@roofline/shared';
import type { MeasurementView } from '../src/features/measure/types.ts';

const ring: LngLat[] = [
  [-92.3, 34.7],
  [-92.2998, 34.7],
  [-92.2998, 34.6998],
  [-92.3, 34.6998],
];

function makeView(overrides: Partial<MeasurementView> = {}): MeasurementView {
  const estimate = instantEstimate({ outline: [ring], pitchX12: 6, overhangFt: 1, valleyFt: 0 });
  return {
    id: 'm1',
    propertyId: 'p1',
    jobId: null,
    kind: 'estimate',
    method: 'outline',
    drawMode: false,
    outline: [ring],
    structures: [],
    overhangFt: 1,
    center: [-92.2999, 34.6999],
    estimate,
    facets: 2,
    providerRef: null,
    notes: null,
    createdAt: '2026-10-12T12:00:00.000Z',
    locked: false,
    hasCustomer: true,
    pitchSource: 'default',
    roof: null,
    roof3d: null,
    excludedFacets: [],
    needsReview: null,
    roofPhotoExpired: false,
    ...overrides,
  };
}

describe('MeasureCard boundary cases', () => {
  afterEach(cleanup);

  it('does not render an empty "Needs review" alert alongside a "Verified" badge when needsReview.reasons is empty', () => {
    const m = makeView({ needsReview: { reasons: [] } });
    const numbers = cardNumbers(m, m.estimate, null, 12);
    const { container } = render(
      <MeasureCard
        m={m}
        numbers={numbers}
        scan={{ phase: 'done', progress: 1, elapsedMs: 1200, totalMs: 1200, facets: 2, start: () => undefined, restart: () => undefined }}
        outlineOnly={false}
        editing={false}
        onEdit={() => undefined}
        panels={null}
      />,
    );

    expect(screen.getByText(liftMeasure.confidenceTag.verified)).toBeInTheDocument();
    expect(container.querySelector('[data-tone="review"]')).toBeNull();
  });
});
