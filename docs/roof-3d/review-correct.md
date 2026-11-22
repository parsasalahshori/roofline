# Review and correct (branch feat/review-correct, 2026-11-21)

The owner approved it: "ship it and build the review and correct step." After a 3D measurement, a rep can correct
what the top-down data could not settle, in a few taps; every number downstream follows.

## What a rep can do

- **Review roof** (in the measure card, for a roof measured in 3D that is not an exact report and not locked). The card
  keeps to the lower part of the photo so the roof stays visible and tappable.
  - **Tap a line** (the nearest within a finger's width): change its type (ridge, hip, valley, eave, rake, wall
    flashing), or **Remove line**.
  - **Tap a section** (or its letter on the photo): set **this section's pitch**, or mark it **Not roof** (a deck, a
    pergola, a patio cover). It leaves the area, the squares and its own lines; a line it shared becomes the
    neighbour's eave or rake.
  - **Main pitch**: steeper or flatter for the whole slope (every section within 1.5/12 of the main pitch follows).
- Each change saves at once; squares, the line totals and the Good/Better/Best prices follow on screen.
- The card says **"3 corrections"** with **Undo** (the last one) and **Reset to measured** (all of them).
- Edited lines are drawn dashed; sections marked not roof are shaded out.
- **The review prompt.** A complex roof (18 faces or more) or one trees hide says so: "This is a complex roof. Check
  the highlighted spots before you quote." Review then lists **Look here first**: the lines and sections where a wrong
  answer moves the most money (length or area at a rough price, times how often that kind of line is drawn wrong;
  a section's own confidence counts). These are highlighted on the photo.

## How it is stored and read

- **Migration 0051** (`packages/db/migrations/0051_measurement_roof_corrections.sql`) adds one column:
  `ALTER TABLE "measurements" ADD COLUMN "roof_corrections" jsonb DEFAULT '[]'::jsonb NOT NULL;`
  - It holds an ordered list (`StoredRoofCorrection`). Each entry records the correction, where on the roof it was
    made (a line's two ends, a section's label point), who made it, and when.
  - The table's existing row-level security and grants cover the column; nothing else changes.
  - It is to be applied at deploy, with the owner's OK.
- **One function everyone reads.** `roof3dOf` in the measurements repo applies the list over the stored
  reconstruction (`correctedRoof`, `packages/shared/src/roof-corrections.ts`). Everything goes through it:
  - the measurement view and the web roof drawing;
  - the stored totals that proposals and Good/Better/Best are priced from (re-stored on every change, through
    `updateMeasurement`);
  - the preview, gutters and the instant quote.
  - The original reconstruction is never changed.
  - An exact report still wins: corrections are refused on exact reports (409), as are edits on locked measurements
    (a sent proposal).
- **Re-measuring the home** carries the corrections along. Each one finds its line or section again by where it was
  made; those that no longer fit are dropped, and the card says how many were.
- **Endpoints**, next to the measurement routes:
  - `POST /api/measurements/:id/corrections` takes `{kind:'line-kind', line, to}`, `{kind:'pitch', face?, pitchX12,
    spread?}` or `{kind:'not-roof', face}`, with line and face numbers of the roof as shown.
  - `DELETE /api/measurements/:id/corrections/last` is Undo.
  - `DELETE /api/measurements/:id/corrections` is Reset to measured.
  - The list is a history: a later answer for the same line or section replaces an earlier one. A section's own pitch
    beats the slope's.

## Choices made (the owner can change them)

- "Not roof" keeps the measured outline (it is drawn, not priced) and shades the section.
- Sections left out of the quote stay out by their shape when a correction changes the letters.
- The Adjust panel's whole-roof pitch picker is unchanged. A pitch corrected in Review switches the roof back to each
  section's own pitch.
- The complexity threshold (18 faces) was picked on the 18 dev answer-key houses. It catches all 6 EagleView
  31+-face roofs, with 2 false alarms in 12; a false alarm only invites a review. A house's own error cannot be
  predicted from what we have, so the prompt names the kind of roof, not an error figure.

## Accuracy

Line error is the median error of the five line totals against EagleView.

**Corrections 1-3 only** (retype or remove a line, pitch, not roof), replayed through this exact step on the 11 usable
complex answer-key houses (`work-r5-newflow/replay/results.md`):

| order | 0 taps | 3 taps | 6 taps |
| --- | --- | --- | --- |
| best possible order | 24.0 % | 18.8 % | 17.7 % |
| an order the app could suggest | 24.0 % | 25.6 % | 24.0 % |

- On complex roofs the engine both misses small sections and over-draws lines on the big faces. Today those two
  errors cancel in the totals, so removing the extra lines alone does not help.
- What closes the gap is adding the missing sections. With a perfect re-solve of each added section, the same
  simulation reached 13.2 % in 3 taps and 7.9 % in 6.
- EagleView's own lines differ from its official totals by about 12.5 % on these houses.
- Corrections 1-3 still matter for what a person can see is wrong: a deck counted as roof, a wrong pitch, a line
  named wrong. The main-pitch tap takes the complex roofs' area error from 2.7 to 2.1 %.

**"Add a missing section" is not built.** In the form briefed (tap where a dormer, small gable or bump-out is
missing, pick its kind, accept or discard the section placed there) it does not place sections reliably. Measured
offline on the complex houses (`work-r5-newflow/addsection/results.md`):

- **Placement:** a placed section matched EagleView's (overlap 0.5 or more, pitch within 2/12, its ridge, hip and
  valley within 35 %) for 3 of 32 missed features on dev and 1 of 27 held-out. Median overlap was 0.32 and 0.21.
- **Effect on totals:** applied in an order the app could suggest, the placed sections made the line totals worse
  (25.3 % to 36.9 % after 6 taps).
- **Why:**
  - Google's heights barely show these features: inside a typical one the engine's wrong roof is only 0.15 m off.
  - They are triangles, strips and cones, not rectangles.
  - Taking the pitch from the roof the section sits on is right twice as often as taking it from the heights.
- **What it would take:** the section's footprint from the rep (drawing its outline on the photo, a new gesture that
  needs the owner's approval), with the pitch taken from the roof it sits on and the section's faces built by the
  straight skeleton of the drawn outline (`roof4/skeleton`). Or a photo-based segmentation that can find these small
  shapes, which none of our methods does today.

## Tests

- **Shared:** `roof-corrections.test.ts` (14) and `roof-review.test.ts` (3).
- **API:** `measurement-corrections.test.ts` (6: the one-function rule through stored totals and the preview, each
  correction, undo/reset, refusals, company isolation, re-measure carry-over).
- **Web:** `roof-review.test.ts` (2).
- **e2e:** `review-correct.spec.ts` (measure, change a line type, set the pitch, mark not roof, totals and price
  change, undo, reload keeps, proposal priced from the corrected numbers), on the synthetic house the fake Solar
  layers answer at 7 Review Ridge Rd (`apps/api/src/providers/fakes/review-house.ts`). No Google calls.
