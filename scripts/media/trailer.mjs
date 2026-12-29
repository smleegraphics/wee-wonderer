// The trailer: the title, then the figurine walking and climbing in each room, cut together
// with short crossfades (CLAUDE.md, "Making media"). Needs the dev server and ffmpeg.
//
//   node scripts/media/trailer.mjs                  capture every clip, then cut the trailer
//   node scripts/media/trailer.mjs --clip bulldozer capture one clip again (or several: a,b), then cut
//   node scripts/media/trailer.mjs --cut            cut again from the clips already captured
//   node scripts/media/trailer.mjs --aim <scan> '<segments>' <turn,turn,...>
//       try each camera turn before the segments and report whether the figurine climbs:
//       how a route is aimed at something to climb (turn amounts are mouse pixels)
//
// Writes media-out/trailer/: one folder of frames per clip, trailer-web.mp4 (for a page),
// trailer-master.mp4 (higher quality) and trailer-poster.jpg.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { FPS, H, W, ffmpeg, needFfmpeg, open, pool } from './capture.mjs';

const OUT = 'media-out/trailer';
const WALK = 'KeyW', LEFT = 'KeyA', RIGHT = 'KeyD';

// Each clip: the scan and its route. The cut keeps its longest stretch of movement
// (`moving`), so every clip opens and closes on the move; `max` caps its length in seconds.
// A route is a list of segments, run in order:
//   { keys, s, jump? }        hold the keys for s seconds (jump on the first frame), every frame shot
//   { place, turn }           stand the figurine there, seen from `turn` radians round it (capture.mjs; not shot)
//   { turn, up? }             turn the camera (mouse pixels), then let it settle (not shot)
//   { keys, untilOnTop }      hold the keys until a climb has ended standing, and `untilOnTop` frames more
// Walk, don't run (no ShiftLeft): at a run the figurine's sway and the scan's bumps read as
// jitter. Aim with --aim: what a turn faces depends on the scan.
const DECK = 'record-player-table-1m5-crop.spz', LIVING = 'sam-living-room-2m-crop.spz';
/** Walk up to something, jump at it and climb it, and walk on over the top. */
const climbFrom = (place, turn, over = 15) => [{ place, turn }, { keys: [WALK], s: 0.33 }, { keys: [WALK], s: 0.5, jump: true }, { keys: [WALK], untilOnTop: over }];
const CLIPS = [
  { name: 'title', scan: DECK, title: true,                     // the room arrives, and it hops onto the record player
    route: [{ keys: [LEFT], s: 0.2 }, { keys: [LEFT], s: 0.8, jump: true }, { keys: [LEFT], s: 0.5 }] },
  { name: 'sideboard', scan: DECK, route: climbFrom([-0.9, 0, -1.6], 4.4) },          // floor to the top, by the record player
  { name: 'magazines', scan: LIVING,                            // over the magazines on the coffee table
    route: [{ place: [-1.0, 1.3, -0.4], turn: 4.71 }, { keys: [RIGHT], s: 0.7 }, { keys: [RIGHT], s: 1.5, jump: true }] },
  { name: 'sofa', scan: LIVING, route: climbFrom([0.4, 0.03, -2.1], 4.77) },          // rug, seat, cushion, back
  { name: 'counter', scan: 'counter-crop.spz', route: climbFrom([0.04, 0.9, -0.27], 6.67) },  // up the potted plant
  { name: 'bulldozer', scan: 'kitchen-crop.spz',
    route: [{ keys: [], s: 0.5 }, { turn: -100 }, ...climbFrom(null, 0).slice(1)] },
  { name: 'plants', scan: LIVING, route: climbFrom([-1.1, 0.03, -3.68], 0.7) },       // up the plant stand
  { name: 'records', scan: DECK, poster: 75,                    // off the record player, up the wall of records
    route: [...climbFrom([0.1, 2.3, -0.4], 4.5).slice(0, 3), { keys: [WALK], s: 3.4 }] },
];
const SET_OFF = 0.6;  // how much of the room has arrived when the figurine moves
const FADE = 0.33; // seconds of crossfade between clips

/** Run a route's segments, shooting each frame (`capture`: false for --aim). */
async function runRoute(g, route, { capture = true, onFrame = null } = {}) {
  for (const seg of route) {
    if (seg.place) { await g.place(seg.place, seg.turn); continue; }
    if (seg.turn !== undefined) { await g.turn(seg.turn, seg.up ?? 0); continue; }
    if (seg.untilOnTop !== undefined) {
      let climbed = false, after = 0;
      for (let i = 0; i < 10 * FPS && after < seg.untilOnTop; i++) {
        await g.play(seg.keys, 1 / FPS, { capture });
        const d = await g.dbg(); onFrame?.(d);
        if (d.state === 'climb') climbed = true; else if (climbed && d.state === 'ground') after++;
      }
      if (!climbed) console.log('  (no climb: the route no longer reaches the wall)');
      continue;
    }
    if (onFrame) for (let i = 0; i < Math.round(seg.s * FPS); i++) { await g.play(seg.keys, 1 / FPS, { capture, jump: !!seg.jump && i === 0 }); onFrame(await g.dbg()); }
    else await g.play(seg.keys, seg.s, { capture, jump: !!seg.jump });
  }
}

const motionFile = (clip) => `${OUT}/${clip.name}/motion.json`;
const STILL = 0.15; // room units a second: slower than this is standing (a walk is over 1)
const PAUSE = 3;     // frames: standing for longer than this is a stop

/** The frames of a clip to use: its longest stretch of movement, so the figurine is never seen
 *  waiting (it stands for a third of a second after hauling itself over an edge). A frame or two
 *  of standing, as it lands, is not a stop. The title is used whole. */
function moving(clip, frames) {
  if (clip.title) return { a: 0, b: frames - 1 };
  const at = JSON.parse(readFileSync(motionFile(clip)));
  let best = { a: 0, b: 0 }, a = -1, last = -1;
  for (let i = 1; i < at.length; i++) {
    if (Math.hypot(...at[i].map((v, k) => v - at[i - 1][k])) * FPS <= STILL) continue;
    if (a < 0 || i - last > PAUSE) a = i;
    last = i;
    if (last - a > best.b - best.a) best = { a, b: last };
  }
  return { a: best.a, b: Math.min(best.b, best.a + Math.round((clip.max ?? Infinity) * FPS) - 1) };
}

async function captureClip(clip) {
  const g = await open(clip.scan, { outDir: `${OUT}/${clip.name}`, title: clip.title });
  try {
    if (clip.title) await captureTitle(g, clip.route);
    else {
      await g.ready(); await g.hideUI();
      const at = [];
      await runRoute(g, clip.route, { onFrame: (d) => at.push([d.px, d.py, d.pz]) });
      writeFileSync(motionFile(clip), JSON.stringify(at));
    }
    console.log(`${clip.name}: ${g.frames()} frames`);
  } finally { await g.close(); }
}

/** The title screen, Begin pressed, then the room arriving. The scan usually loads before
 *  the title could be held, so the game is paused as soon as it is ready and the title is
 *  shot over that still frame. The figurine sets off as the last of the room arrives. */
async function captureTitle(g, route) {
  await g.page.waitForFunction(() => window.__wwReady === true && window.__step, undefined, { timeout: 120000 });
  await g.pause();
  for (let i = 0; i < 48; i++) await g.shot();
  const begin = g.page.locator('.ww-begin');
  const box = await begin.boundingBox();
  await g.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 12; i++) await g.shot();   // hovering on Begin
  await begin.click();
  await g.page.mouse.move(W - 1, H - 1);
  let d, waited = 0;
  while ((d = await g.dbg()).reveal === 0 && waited++ < 3000) await g.play([], 1 / FPS, { capture: false });
  for (let n = 0; (d = await g.dbg()).reveal < SET_OFF && n < 600; n++) await g.play([], 1 / FPS);
  await g.hideUI();
  await runRoute(g, route);
}

/** Cut the trailer from the captured clips: each clip's frames, crossfaded into the next. */
function cut() {
  const segs = CLIPS.map((c) => {
    const seg = `${OUT}/${c.name}.mp4`, { a, b } = moving(c, readdirSync(`${OUT}/${c.name}`).filter((f) => f.endsWith('.jpg')).length);
    console.log(`${c.name}: frames ${a} to ${b} (${((b - a + 1) / FPS).toFixed(1)} s)`);
    ffmpeg(['-framerate', String(FPS), '-start_number', String(a), '-i', `${OUT}/${c.name}/%05d.jpg`, '-frames:v', String(b - a + 1),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '16', seg]);
    return { seg, dur: (b - a + 1) / FPS };
  });
  const inputs = segs.flatMap((s) => ['-i', s.seg]), chain = [];
  let t = segs[0].dur, prev = '[0:v]';
  for (let i = 1; i < segs.length; i++) {
    chain.push(`${prev}[${i}:v]xfade=transition=fade:duration=${FADE}:offset=${(t - FADE).toFixed(3)}[v${i}]`);
    t += segs[i].dur - FADE; prev = `[v${i}]`;
  }
  for (const [file, crf] of [['trailer-web.mp4', 25], ['trailer-master.mp4', 17]])
    ffmpeg([...inputs, '-filter_complex', chain.join(';'), '-map', prev, '-c:v', 'libx264', '-preset', 'slow', '-crf', String(crf),
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', `${OUT}/${file}`]);
  const p = CLIPS.find((c) => c.poster !== undefined);
  if (p) ffmpeg(['-i', `${OUT}/${p.name}/${String(p.poster).padStart(5, '0')}.jpg`, '-q:v', '3', `${OUT}/trailer-poster.jpg`]);
  console.log(`${OUT}/trailer-web.mp4: ${t.toFixed(1)} s`);
}

/** For each turn: a fresh room, the turn, the route without shooting; the states it went through and how high it got. */
async function aim(scan, route, turns) {
  const g = await open(scan);
  try {
    for (const t of turns) {
      await g.page.reload({ waitUntil: 'load' });
      await g.ready();
      await g.turn(t);
      const states = new Set(); let top = -Infinity, d = null;
      await runRoute(g, route, { capture: false, onFrame: (x) => { d = x; states.add(x.state); top = Math.max(top, x.py); } });
      console.log(`turn ${String(t).padStart(5)}  ${[...states].join(', ').padEnd(32)} highest ${top.toFixed(3)}  ends ${d?.state} at ${d?.py.toFixed(3)}`);
    }
  } finally { await g.close(); }
}

const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
needFfmpeg();
mkdirSync(OUT, { recursive: true });
if (args.includes('--aim')) {
  const i = args.indexOf('--aim');
  await aim(args[i + 1], JSON.parse(args[i + 2]), args[i + 3].split(',').map(Number));
} else {
  if (!args.includes('--cut')) {
    const only = arg('--clip');
    const clips = only ? CLIPS.filter((c) => only.split(',').includes(c.name)) : CLIPS;
    if (!clips.length) { console.error(`no clip "${only}": ${CLIPS.map((c) => c.name).join(', ')}`); process.exit(1); }
    await pool(clips.map((c) => () => captureClip(c)));
  }
  cut();
}
