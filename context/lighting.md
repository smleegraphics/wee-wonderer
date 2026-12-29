# Lighting the figurine from the scan

How the figurine picks up the scan's lighting, and what was tried. Read this before
changing lights, the environment map, or anything that renders the splats from a
second camera. The code is in `src/lighting/scan-light.ts` (`SCAN_LIGHT`, `SCAN_PROBE`,
`captureScanLight`, `applyScanLight`, `updateScanLight`).

## The problem

A splat scan has its lighting baked into the splat colours. There are no light
sources to query. The figurine was lit by one fixed hemisphere light and one fixed
directional "sun", the same in every scan and every spot.

## What it does now

One light probe, captured at the figurine.

1. Hide the figurine and debug overlays; set the backdrop to the plain colour.
2. `PMREMGenerator.fromScene(scene, …, { position })` renders the splats into a
   cubemap from the figurine's head height and prefilters it (64 px).
3. The result becomes the scene's environment light. While it is in use, both fixed
   lights (the hemisphere fill and the sun) are switched off; they remain as the
   fallback when scan lighting is off or a capture has failed. The `?meshonly=1`
   view never captures (the scan is hidden, so there is nothing to capture) and
   always uses the fixed lights.

**When it is captured.** `requestScanLight()` only records that a capture is wanted;
`updateScanLight` takes it on the first frame it can (`scanLightReady`: a scan is
loaded, the figurine is loaded, and the scan's collision exists, which is when the
figurine has been placed on it). So a request can be made at any time, including
before the scan has loaded, and a scan load that is superseded by another never
captures. With "Scan light: follow figurine" on, a capture is also wanted when the
figurine has moved one body-height from the last capture point, at most twice a
second. The probe's numbers are all in `SCAN_PROBE`.

**The first capture is taken before the room is shown.** It is requested once the scan
is in place, while the figurine is still paper and the room has not begun to arrive,
so the light is ready before anyone sees the figurine in colour. The render loop hides
the room until its arrival starts (`room.visible = arrived > 0`), so `captureScanLight`
shows it for the capture as well as drawing it fully arrived (`revealPaused`), and puts
both back after. From 2026-10-07 (the reveal) to 2026-10-16 it did only the second:
every load's capture saw nothing but the fill, so the figurine was lit by one flat
colour and the debug panorama was a single grey. `uicheck` now fails if the panorama
after a load is one flat colour.

**Gap fill.** Where the scan has no splats (usually the ceiling, which phone scans
rarely capture), the probe would see the dark backdrop and read it as "no light from
there", leaving the figurine dark on top. During a capture the backdrop is instead
`scanFill`: the average colour of the scan's upper half, computed once at load by
`estimateScanFill` (splats above the median height, weighted by opacity × size). It
is an estimate, not a measurement. It only shows through where nothing was captured,
so a scan with a real ceiling is unaffected. This is the same idea as a game
engine's ambient-probe fallback; the research equivalent is inpainting the
environment map with a diffusion model (ComGS), which is far too heavy here.

**Debug view.** "Scan light: debug view" shows a panorama of the capture in the
top-left corner (up at the top, down at the bottom, all the way round left to
right) and three balls above the figurine lit by it: a mirror, a half-rough metal
and a matte white one. The panorama is the thing to look at first when lighting
seems wrong: a band of one flat colour is a gap being filled.

**Cross-fade.** There are two captures, not one. A new capture is rendered into
whichever is not showing, and `scanLightMix` fades over to it ("Scan light: blend",
0.4 s by default). The environment is a node, `mix(pmremTexture(a), pmremTexture(b),
scanLightMix)`, set as `scene.environmentNode`, so the fade is one uniform and never
rebuilds a shader. Every capture, whether requested or from follow mode, waits
until the current fade has finished: mid-fade both captures are on screen, so there
is nowhere to render a new one without a pop.

## Room key light

The probe alone lights the figurine softly from all round: its lit side is only a little
brighter than its dark side, the change between them is gradual, and nothing on it casts
a shadow, so it looks flat and pasted on. The room key light (`ROOM_KEY` in
`scan-light.ts`) gives it a lit side and a shadow side without changing how bright it is.

- **Where the light comes from.** Each capture also renders a 32 px cube from the probe's
  point, inside the same set-up (figurine hidden, gaps filled), and reads it back
  (`fitRoomKey`, asynchronously; until the read lands a capture keeps the fit already
  showing). `measureRoomKey` splits the light into an even part and a one-sided part (the
  first two spherical-harmonic terms, the standard way to pull a dominant light out of an
  environment): `mean` luminance, the direction it leans (`dir`) and how far (`lean`, 0 =
  even all round). The colour is the light from that side, at unit luminance.
- **How strong.** The light moves out of the probe and into a directional light; it is
  never added on top. A directional light of strength K gives a surface K/4 + (K/2)(n·dir)
  to first order, so a key of 4π·E·mean·lean carries the probe's one-sided part and the
  probe keeps (1 - lean) of its strength (`updateRoomKey`). Averaged over every way a
  surface can face, the figurine gets what the probe alone gave it. `strength` (default 1,
  "Key strength" in the Debug card) exaggerates the lean: 1 is the room as captured. It was
  3, picked while the scan's colours were turned into sRGB twice (above): that flattened the
  room's light, and the leans measured smaller (Living Room 0.15 then, 0.26 now). With the
  colours right, 3 put Living Room, Counter and Record Player Table at 0.72 to 0.82: a bright
  side, a hard line down the face and a dark side. 1 gives a soft lit side (Sam, from a
  sheet of every room at 0, 0.5, 1, 1.5, 2 and 3). However it is exaggerated, the lean the
  key carries stops at `leanMax` (0.4): a matte surface facing away from the light gets
  (1 - 2·lean) of the mean, so past 0.5 the dark side would get nothing.
- **Shadow.** Only the figurine casts and receives (`character.ts` sets it on load), into a
  1024 px map whose camera spans one body height around it. The light sits 4 body heights
  from the figurine, follows it every frame, and fades between captures with `scanLightMix`.
- **What the rooms give.** With the colours right: Living Room 0.26, Counter 0.24, Record
  Player Table 0.27 (from the window side), Kitchen 0.06, nearly even, so it barely changes:
  it is a tabletop scan with no window or lamp in it. (Before the colour fix: Living Room,
  Counter and Playroom from above at 0.15, 0.10, 0.10, Kitchen from the side at 0.04. Then,
  at strength 3, from a front three-quarter view, the figurine stayed within about 6% of its
  brightness without the key, and was about 12% darker in Living Room. Not measured again
  since.)

- **Never from below.** A floor gives back only light that falls on it, so one brighter than the
  room above it means the scan missed its light: colours stop at white, and ceilings are rarely
  captured. Our Living Room's pale rug put the key 32° below the horizon (lean 0.16), a hard light
  under the chin; Kitchen's was 19° below (0.06). A lean to below is mirrored to above. (Leaving
  the vertical part out instead put the key on the horizon and left the figurine flat.)

**Tried and rejected: the brightest patch.** The first version shone the key from the
brightest 3% of the view, against its average for the strength. It found bright surfaces,
not lights: the yellow bulldozer in Kitchen, the countertop under the figurine on Counter
(a key from below). Its prototype also left the gap fill out of its capture, so unscanned
directions were black and every room looked 3 to 10 times more contrasty than it is.

**Cube read-back layout.** `cubeTexelDir` maps a read-back texel to its direction. three.js's
cube camera is mirrored in x against the obvious layout; the mapping was checked with a
bright ball on each of the six sides (all within 0.12). Check it again after a three.js
upgrade.

## What is known

- **A scan's colours are sRGB; the scene is lit and blended in linear light.** The splat
  turns its colours into linear light as it draws them (`colourFromSRGB`, room.ts), first of
  everything that wraps the splat's colour, and the renderer turns the frame back into sRGB at
  the end. Before that, nothing did: three's `GaussianSplat` passes colours on as stored, so
  they were turned into sRGB twice and every scan showed greyed and lightened (a stored 0.5 at
  0.74). The fix darkened and saturated every room, and the figurine with it, since the probe
  sees the room as drawn, so the strength went from 1.5 to 2 ("Strength" below).
  `estimateScanFill` averages in linear light for the same reason.
  Splats now blend in linear light where they were trained to blend in sRGB: a difference at
  soft edges only.
- **The native `GaussianSplat` renders correctly into a cube camera.** This was the
  main risk.
- **A capture costs about 5 ms of main-thread time** on Counter (45 ms the first
  time). GPU time was not measured separately.
- **It only sees colours.** The scan is low dynamic range, so a window and a white
  wall can read as equally bright; strong sources are underestimated.
- **Where the scan has no splats the probe sees the dark backdrop**, so the figurine
  is under-lit near holes or in scans with no ceiling.
- **The cross-fade removes the pop.** On a fixed 4 s walk on Counter with two
  re-captures, the figurine's on-screen brightness jumped by 22.8 and 12.8 (of 255)
  in single frames without blending, and those two jumps were gone with it. Repeated
  twice with the same numbers.
- **Without the sun the figurine is darker and flatter** than under the fixed lights,
  because the scan's light is low dynamic range. "Scan light: strength" is still 1.
- **Tested on all four demo scans** (headless, one walk each). No errors on any.
  - *Playroom:* the figurine picks up the warm colour of the play mat and reads as
    well lit. This is the scan it suits best: enclosed, bright, colourful.
  - *Kitchen and Counter* (tabletop scans surrounded by empty space): the figurine
    is dark, because most directions see the black backdrop.
  - *Living Room:* dark and flat.
- **After a capture the splats must be re-sorted for the main camera.**
  `GaussianSplat` re-sorts only when the view direction changes by more than about
  1.8°, and a capture leaves it sorted for the probe's last view (looking along −Z).
  That order is wrong for any other camera position: everything nearer than the
  probe falls in one depth bin and is not sorted at all. With the camera parked
  looking along −Z on Counter, 36% of the screen's pixels differed from a correctly
  sorted frame, against 0.07% after the fix. `captureScanLight` now clears the
  splat's private `_sortInitialized`, so the next frame sorts again. In normal play
  it needed the camera level and pointing within 1.8° of −Z, so it was rare.
- **Do not let `PMREMGenerator` paint the backdrop.** Given a solid-colour
  `scene.background` it draws a unit box at the world origin, once, from wherever its
  cube camera was left by the *previous* capture. So the first two captures look
  right, and any capture after one taken more than half a unit from the origin gets
  black gaps. On Counter (spawn at y = 1.4) 38–47% of the panorama was near-black
  with the fill switched on. The probe now uses its own dome (`scanFillDome`),
  centred on the probe, with `scene.background` null; near-black dropped to 0–1%.
  Earlier brightness numbers for Counter and Kitchen were taken with this bug and
  are not repeated here.
- **Strength.** Face brightness at spawn (0–255) by "Scan light: strength", with the
  fill on:

  | Scan | 1 | 1.5 | 2 | 2.5 | 3 | Old fixed lights |
  |---|---|---|---|---|---|---|
  | Counter | 103 | 125 | 143 | 159 | 172 | 148 |
  | Kitchen | 111 | 134 | 153 | 169 | 184 | 144 |
  | Living Room | 86 | 105 | 119 | 132 | 143 | 137 |
  | Playroom | 131 | 157 | 177 | 196 | 212 | 150 |

  Measured while the scan's colours were turned into sRGB twice (see above), which made
  the light it gives about 1.9× too bright (Kitchen 1.9×, Living Room 2.0×, Counter 1.9×,
  Record Player Table 1.5×: the average splat brightness, as stored and in linear light).
  The default was 1.5 then. With the colours right it is 2, set by eye: the figurine a
  little darker than it was, not all the way back. At 1 it was dull on Counter, Kitchen and
  Living Room. Living Room stays the dimmest: its scan is dim and has the most gaps, so it
  leans hardest on the fill estimate.
- **Follow mode hitches on Playroom.** The 5 ms figure is only the time to submit a
  capture. On Playroom (30 ms a frame to begin with) the worst frame during a walk
  went from 60 ms to 128 ms with follow on, and the mean from 30.6 to 33.6 ms. On
  Living Room there was no measurable change (16.6 ms either way).
- **The cross-fade also helped on Living Room** (biggest one-frame brightness jump
  6.8 → 1.2). On Playroom it made no measurable difference (4.0 either way), and on
  Kitchen the brightness measurement was swamped by the figurine moving against
  the background.

## Tried and rejected: a probe grid

three.js ships `LightProbeGrid` (`three/addons/lighting/LightProbeGrid.js`), which
works with the WebGPU renderer: it captures a cubemap at every point of a 3D grid,
reduces each to L2 spherical harmonics in a 3D texture, and blends per pixel. It was
built over the walkable volume and removed again (it is in history as two commits
and their reverts).

- **Bake cost is about 30 ms per probe**, because each probe re-sorts and redraws
  the whole scan six times. On Counter: 2,394 probes (two body-heights apart) took
  67–80 s; 440 probes (four apart) took 12.9 s.
- **Baking in one call froze the page for over 30 s.** `bake()` takes `start` and
  `count`, so it can be spread over frames.
- **No measurable per-frame cost once baked**, and at the spawn point it looked the
  same as the single probe.
- **The walkable area is much bigger than the visible scene** (about 19 × 17 units
  on Counter), so most probes sat in space the figurine never reaches.
- Not resolved: whether it looks better while moving, and whether probes inside
  furniture cause dark patches.

For one small figurine the single probe gives the same result where compared, with
reflections, no load-time wait, and almost no cost. Revisit the grid if many objects
need lighting, or if probes can be computed from splat colours without rendering.

## Open

- **The thresholds are first guesses** (one body-height, half a second).
- **One strength for every scan is a compromise.** Scaling it per scan to a target
  brightness would even the scans out, at the cost of the figurine no longer getting
  dimmer in a dim room.
- **The fill colour is a plain average**, so it is dimmer than a real ceiling usually
  is. A brighter estimate would help gap-heavy scans such as Living Room.
- **The fill is one colour per scan.** A per-capture fill, from what each probe
  actually sees around the gap, would adapt to bright and dark parts of a room.
- **The room key light's direction is fixed per capture.** Without "Follow figurine" it is
  worked out once where the figurine stands at load. Its frame cost was not measurable
  against Playroom's run-to-run spread in one sitting.
- No contact shadow. The collision mesh could act as a shadow receiver.

## Contact shadow

Code: `CONTACT_SHADOW`, `installContactShadow`, `updateContactShadow` in `src/lighting/contact-shadow.ts`.

**Why it is done in the splat shader.** The splats are transparent and write no
depth, so a shadow drawn as its own layer (a decal, or a shadow-catcher mesh, which
is what PlayCanvas documents) is either hidden under the floor splats or shows
through whatever stands in front of it. So each scan's splat material is extended to
darken itself, the same idea as Spark's `SplatEdit`.

**How.** Two tests at different rates:

- *Per splat* (vertex stage): how far the splat's centre is off the contact plane
  (`lift`). Splats further than `SHADOW_THICKNESS` are left alone.
- *Per pixel*, only inside those splats: where the view ray through the pixel meets
  the plane the figurine stands on, and how far that is from the contact point.

The contact point is the feet when standing, the walkable ground below when
airborne (fainter and wider with height, gone by two body-heights), and the wall
behind the chest when climbing. The light probe's capture skips the shadow.

**Things learned, each the hard way**

- **Three's `GaussianSplat` does not expose its centres or draw order.** The shadow
  reads both from private fields (`_buffers.centerRead`, `_sort.orderRead`), which
  are already on the GPU for the splat's own drawing, so it adds no buffer of its
  own. Every private field the app touches is listed in `splatInternals`; check it
  on a three.js upgrade. If the fields go away the shadow turns itself off with a
  console warning.
- **A view ray may not meet the contact plane.** Rays running alongside it, or
  heading away from it, are skipped; without that, a hit behind the camera counts as
  inside the disc.
- **The shadow's normal eases toward a new facing, but jumps past a right angle.**
  Blending two opposed unit vectors passes through zero, and short of halfway
  normalises back to the start, so it would never arrive.
- **Darkening whole splats by their centre does not work.** Floors are often a few
  very large flat splats (about 500 per body-width on Playroom's rug), so it gives a
  faint smudge in the wrong place.
- **Reconstructing position per pixel from depth does not work either.** A splat's
  pixels all carry its centre's depth, so the reconstruction lies on a camera-facing
  plane, not the floor.
- **Project onto the figurine's plane, not the splat's own height.** The visible
  floor is not where the feet are: median splat height relative to the feet was
  +0.18 body-heights on Playroom, −0.17 on Living Room, −0.25 on Counter. A disc
  placed at each splat's height lands visibly in front of the figurine; on the feet
  plane it lands under it. This is also why `SHADOW_THICKNESS` is as wide as 0.5.
- **Do not ray-cast for the ground when standing.** A down-ray from the feet could
  start beneath the collision surface and hit something far below, which faded and
  misplaced the shadow.

**Cost.** On Playroom, 20.6 → 26.8 ms a frame at rest (alternating runs). Not
measurable on the lighter scans, which sit at the display's refresh rate.

**Not verified / open**

- The climbing shadow: in the one test view it was hidden behind the figurine, so
  on and off looked the same.
- On Counter and Living Room the default shadow was not clearly visible in
  screenshots (clutter under the feet; camera too close).
- Low objects within half a body-height of the feet's level get darkened too.
- It is a blob, not the figurine's shape. A shaped shadow needs a light direction,
  which the scan does not give.
