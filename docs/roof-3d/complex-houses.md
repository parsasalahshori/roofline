# Complex houses: which input closes the gap to EagleView (track r5-newflow, 2026-11-21)

The owner: "I need the big complicated houses to match EagleView." Complex = EagleView counts 31 or more faces (12 of the
32 answer-key houses). Today the median line total there is about 25 % off; we find about half of EagleView's faces.
37 % of EagleView's faces are under 2.5 m2 (turret and bay facets, dormer faces, small hip ends), and their edges are
in its totals. Given perfect heights (EagleView's planes rendered as the height map) the current engine reaches every
total within 4 %; on Google's heights it cannot, because Google's top-down height map holds nothing below about 1 m.
So the question is which INPUT or INTERACTION supplies the small features, within the owner's rules (no paid data;
Google only inside its free quota; no screen redesign without his approval).

## Ranking (evidence in `~/RooflineWork/roof-bench/better/work-r5-newflow/`)

| rank | input | evidence | verdict |
| --- | --- | --- | --- |
| 1 | confirm and correct: the rep fixes the uncertain parts in a few taps | simulation on the complex houses (taps/results.md): from 25.3 % median line error, best tap order 14.6 % after 3 taps and 11.8 % after 5; with "this line is a hip / not a line" taps as well, every complex house reaches 15 % (median 3 taps) and 9/11 reach 10 % (median 6). An order the app could choose without the key: 15 % on 6-8 of 11 (median 6 taps). EagleView's own lines differ from its official totals by 12.5 % median on these houses: 10-15 % is EagleView level. | the only input that closes the gap; needs screens (owner approval) and, for "add this dormer", a re-solve from one tap |
| 2 | photos or a capture by the rep at the house | not benchmarkable (no captures of the key houses); the phone's lidar (about 5 m) cannot see a roof from the ground; multi-photo ground reconstruction of roofs is done commercially | the only automatic route to small-feature geometry within the rules; a large build |
| 3 | honest routing: say "complex roof" at measure time | our face count flags EagleView-complex houses with AUC 0.95 dev / 0.90 held-out (Google's segment count 0.85 / 0.93); a house's own error is not predictable (AUC 0.73 / 0.40); complex houses run about 26 % line error at the median against 19 % for the rest | reliable as a class label, no accuracy gain |
| 4 | USGS lidar | on EagleView's faces, a plane on the data with facing within 30 deg and pitch within 2/12: under 2.5 m2 lidar 9 % vs Google 28 %; 2.5-5 m2 46 % vs 45 %; 5-10 m2 71 % vs 69 %. Complex houses: QL1 on 6, QL2 on 6, leaf-off on 2, flights 1-11 years older than Google's imagery | no small-feature gain; roof under leaf-off trees only |
| 5 | the sharp photo as the source of small features | photo line segments recover 39-47 % of EagleView's line length; brightness separates 45-52 % of small creases | dead with classical detection |
| 6 | Google Photorealistic 3D Tiles | Map Tiles API policies: "don't trace or digitize features from satellite imagery, build 3D or terrain models"; no "non-visualization use cases, such as image analysis ... geodata extraction" | prohibited |

What the simulation also showed: on complex roofs the engine over-draws lines on the BIG faces (with every missed feature
added back, valleys stay +30 % of the official total, hips +14 %, ridges +13 %); today those cancel the missed small
features in the totals. Adding features alone stalls at about 18 %; the "wrong line" correction is the other half.

## Built (no screen change): `packages/shared/src/roof-corrections.ts`

`applyRoofCorrections(roof, corrections)` applies a person's corrections to a stored reconstruction:
- `{ kind: 'line-kind', line, to }`: retype a line, or delete it (`to: 'none'`);
- `{ kind: 'pitch', face, pitchX12, spread? }`: the face's slope takes the pitch (faces within 1.5/12 of it as measured;
  `spread: 0` the face alone); sloped areas and line rises follow, the measured pitch stays as `fitPitchX12`.
Both are exact on the stored roof (the answer is the correction). Pure, never throws, the input is not changed; every
refused correction comes back with a reason. Nothing calls it yet. Check on the 18 dev houses: setting the main pitch to
the key's reproduces the simulation exactly (main pitch exact 15 -> 18/18, area median 3.9 -> 3.8 %, OBJECTIVE 18.0 ->
17.4).

Not built: "add this feature" and "this is not roof" change the outline and the faces' shapes, so they need the height
map: a new measurement with the person's tap as an input (for a dormer or a bay, a small block fitted at the tap: the
block-union prototype in `scripts/roof-bench-blocks/`, see `block-union.md`), measured against the simulation's
perfect re-solve before any screen is designed.
