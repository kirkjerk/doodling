// Doodle: a pencil-first drawing page for the iPad. See README.md.

// ---- Tunables ------------------------------------------------------------

// MS Paint's 20 colors, in Paint's own layout (dark row, then light row).
const PALETTE = [
  '#000000', '#7F7F7F', '#880015', '#ED1C24', '#FF7F27', '#FFF200', '#22B14C', '#00A2E8', '#3F48CC', '#A349A4',
  '#FFFFFF', '#C3C3C3', '#B97A57', '#FFAEC9', '#FFC90E', '#EFE4B0', '#B5E61D', '#99D9EA', '#7092BE', '#C8BFE7',
];
// Stroke widths in CSS px: five per tool, as picked in the tool menu.
const SIZES = {
  pen: [1.5, 2.5, 4, 7, 12],
  marker: [8, 14, 24, 36, 52],
  eraser: [6, 12, 24, 40, 64], // pixel eraser; the object eraser uses ERASER_R
};
// How big each size's dot looks in the tool menu: clearly stepped, not literal
// (literal pen sizes are too small to tell apart, big markers too big to fit).
const DOT_PX = {
  pen: [4, 7, 10, 15, 22],
  marker: [8, 14, 22, 30, 40],
  eraser: [8, 13, 20, 30, 40],
};
const TOOL_NAMES = { pen: 'Pen', marker: 'Marker', fill: 'Fill', eraser: 'Eraser' };
const TOOL_ICONS = { pen: 'pen', marker: 'highlighter', fill: 'paint-bucket', eraser: 'eraser' }; // ids in icons.svg
const PEN_TAPER = 16;      // pen strokes thin out over this many px at each end
const TAPER_MIN = 0.3;     // ...down to this fraction of full width
const SMOOTHING = 0.5;     // 0 = raw input; nearer 1 = smoother but lags the pencil
const MIN_STEP = 1.5;      // ignore input points closer than this (px)
const TAP_SLOP = 6;        // a press that closes a menu draws only if it moves this far (px)
const ERASER_R = 12;       // object eraser reach (px)
const FILL_TOL = 64;       // fill spreads over pixels this close to the tapped one (0-255 a channel)
const FILL_GROW = 1;       // fills reach this far (px) under the lines around them, so no white seam shows
const FILL_SIMPLIFY = 0.7; // a fill's outline may stray this far (canvas px) from the pixels, to keep it small
const ROTATE_DEAD = 30;    // in rotate mode, a press this close to the dot moves it (turning there is too twitchy)
const ROTATE_SNAP = 1.5;   // rotate mode catches at level / quarter turns within this many degrees
const RECENT_MAX = 10;     // recent colors kept (one row of the palette)
const SHADE_STEP = 0.1;    // lighter/darker buttons move HSL lightness this much
const EXPORT_PAD = 24;     // white margin around the cropped image (px)
const EXPORT_SCALE = 2;    // exported image pixels per CSS px

// ---- State ---------------------------------------------------------------

// The staging copy (kirk.is/staging/doodling/) shares kirk.is's localStorage
// with the live one, so it saves under its own names and marks itself.
const STAGING = location.pathname.includes('/staging/');
const LS_DOC = STAGING ? 'staging.doodle.current' : 'doodle.current';
const LS_PREFS = STAGING ? 'staging.doodle.prefs' : 'doodle.prefs';
if (STAGING) {
  document.body.classList.add('staging');
  document.title += ' (staging)';
}

const doc = load(LS_DOC, {});
// A stroke: { tool: 'pen'|'marker'|'erase', color, w, pts: [[x, y], ...] }.
// 'erase' is the pixel eraser: drawn in order like the others, but it cuts
// through both the pen and marker layers instead of adding color.
// A fill is a stroke too: { tool: 'fill', color, w: 0, pts, rings: [n, ...] },
// a filled shape whose outline(s) are pts, n points at a time (see Fill).
// Strokes are never edited after they're made, and every change makes a new
// `strokes` array, so undo can just keep the old arrays.
let strokes = doc.strokes || [];
let tool = doc.tool || 'pen';
const toolState = {
  pen: { color: '#000000', size: 2 },
  marker: { color: '#FFF200', size: 2 },
  fill: { color: '#99D9EA' },
  eraser: { size: 'object' }, // 0-4 = area (pixel) eraser sizes, or 'object'
  ...doc.toolState,
};
const prefs = { fingerDraws: true, penSeen: false, ...load(LS_PREFS, {}) };
if (prefs.tentative) { // older versions put picked-but-unused colors in the recents
  prefs.recentColors = (prefs.recentColors || []).filter((c) => c !== prefs.tentative);
  delete prefs.tentative;
}

let undoStack = [];
let redoStack = [];
let active = null;        // the stroke or erase in progress
let rot = null;           // rotate mode, when it's on (see "Rotate the drawing")
let needRedraw = false;

// ---- DOM -----------------------------------------------------------------

const $ = (s) => document.querySelector(s);
const stage = $('#stage');
const paper = $('#paper');
const layers = { hl: $('#hl'), hlLive: $('#hlLive'), pen: $('#pen'), penLive: $('#penLive') };
const ctx = {};
for (const k in layers) ctx[k] = layers[k].getContext('2d');

let rect = stage.getBoundingClientRect();

// Stroke points are stored relative to the CENTER of the drawing area, so
// rotating the screen keeps the drawing centered (same size; whatever doesn't
// fit is cropped at the edges), and rotating back puts it exactly where it was.
let cx = 0, cy = 0;
let needsCentering = strokes.length > 0 && doc.origin !== 'center'; // pre-1.1 saves

function resize() {
  rect = stage.getBoundingClientRect();
  cx = rect.width / 2;
  cy = rect.height / 2;
  if (needsCentering) {
    // Old drawings were stored from the top-left corner: move them once.
    for (const s of strokes) s.pts = s.pts.map(([x, y]) => [round1(x - cx), round1(y - cy)]);
    needsCentering = false;
    save();
  }
  const dpr = window.devicePixelRatio || 1;
  for (const k in layers) {
    layers[k].width = Math.round(rect.width * dpr);
    layers[k].height = Math.round(rect.height * dpr);
    setView(ctx[k]);
  }
  redrawAll();
  drawLive();
  drawPreview(); // the bar's sample may have changed width
  if (rot) showRotate();
}

// Canvas coordinates: CSS px from the center, turned by rotate mode's angle if it's on.
function setView(c) {
  const dpr = window.devicePixelRatio || 1;
  c.setTransform(dpr, 0, 0, dpr, cx * dpr, cy * dpr);
  if (rot) { // where the drawing's been turned to so far (not counting a turn in progress)
    c.translate(rot.t[0], rot.t[1]);
    c.rotate(rot.a);
  }
}

// ---- Drawing strokes -----------------------------------------------------

// Marker and fills go on the lower layer, under the pen.
const layerFor = (s) => (s.tool === 'marker' || s.tool === 'fill' ? 'hl' : 'pen');
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const round1 = (n) => Math.round(n * 10) / 10;

function clear(c) {
  c.save();
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, c.canvas.width, c.canvas.height);
  c.restore();
}

function redrawAll() {
  clear(ctx.hl);
  clear(ctx.pen);
  for (const s of strokes) paint(s, ctx.hl, ctx.pen);
}

// Draw a stroke onto its layer; a pixel-erase stroke goes onto both.
function paint(s, hl, pen) {
  if (s.tool === 'erase') { drawStroke(hl, s); drawStroke(pen, s); }
  else drawStroke(layerFor(s) === 'hl' ? hl : pen, s);
}

// Turn the stored points into a smooth curve (Catmull-Rom), sampled every ~1.5px.
function densify(pts) {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || pts[i + 1];
    const steps = Math.max(1, Math.ceil(dist(p1, p2) / 1.5));
    for (let k = 1; k <= steps; k++) {
      const t = k / steps, t2 = t * t, t3 = t2 * t;
      out.push([
        0.5 * (2 * p1[0] + (p2[0] - p0[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (3 * p1[0] - p0[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (p2[1] - p0[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (3 * p1[1] - p0[1] - 3 * p2[1] + p3[1]) * t3),
      ]);
    }
  }
  return out;
}

// Strokes are opaque within their layer, so overlapping bits of the same
// stroke can't double up. The full-width middle is one path; the tapered ends
// are drawn as short segments of shrinking width.
function drawStroke(c, s) {
  if (s.tool === 'erase') {
    c.save();
    c.globalCompositeOperation = 'destination-out';
    drawStroke(c, { ...s, tool: 'erasing', color: '#000' });
    c.restore();
    return;
  }
  if (s.tool === 'fill') { drawFill(c, s); return; }
  const path = densify(s.pts);
  const n = path.length;
  c.fillStyle = c.strokeStyle = s.color;
  c.lineCap = 'round';
  c.lineJoin = 'round';

  const len = [0];
  for (let i = 1; i < n; i++) len[i] = len[i - 1] + dist(path[i - 1], path[i]);
  const total = len[n - 1];

  if (n < 2 || total < 0.5) { // a tap: just a dot
    c.beginPath();
    c.arc(path[0][0], path[0][1], s.w / 2, 0, Math.PI * 2);
    c.fill();
    return;
  }

  const taper = s.tool === 'pen' ? Math.min(PEN_TAPER, total / 2) : 0;
  const widthAt = (l) => {
    if (!taper) return s.w;
    const t = Math.min(1, l / taper, (total - l) / taper);
    return s.w * (TAPER_MIN + (1 - TAPER_MIN) * Math.sin((t * Math.PI) / 2));
  };

  let a = 0;
  while (a < n - 1 && len[a] < taper) a++;
  let b = n - 1;
  while (b > 0 && len[b] > total - taper) b--;

  if (b > a) {
    c.lineWidth = s.w;
    c.beginPath();
    c.moveTo(path[a][0], path[a][1]);
    for (let i = a + 1; i <= b; i++) c.lineTo(path[i][0], path[i][1]);
    c.stroke();
  }
  for (let i = 0; i < n - 1; i++) {
    if (i >= a && i < b) continue;
    c.lineWidth = widthAt((len[i] + len[i + 1]) / 2);
    c.beginPath();
    c.moveTo(path[i][0], path[i][1]);
    c.lineTo(path[i + 1][0], path[i + 1][1]);
    c.stroke();
  }
}

// ---- Live layer (stroke in progress, eraser ring) ------------------------

let liveQueued = false;
function scheduleLive() {
  if (liveQueued) return;
  liveQueued = true;
  requestAnimationFrame(() => { liveQueued = false; drawLive(); });
}

function drawLive() {
  if (needRedraw) { needRedraw = false; redrawAll(); }
  clear(ctx.hlLive);
  clear(ctx.penLive);
  if (!active || active.pending || active.kind === 'fill') return;
  if (active.kind === 'draw' && active.stroke.tool !== 'erase') {
    drawStroke(ctx[layerFor(active.stroke) + 'Live'], active.stroke);
  } else if (active.kind === 'draw') {
    // Pixel eraser: cut straight into the real layers as it goes (redrawing
    // the same erase path again is harmless), and show its size.
    paint(active.stroke, ctx.hl, ctx.pen);
    const pts = active.stroke.pts;
    eraserRing(pts[pts.length - 1], active.stroke.w / 2);
  } else {
    eraserRing(active.last, ERASER_R);
  }
}

function eraserRing(p, r) {
  const c = ctx.penLive;
  c.lineWidth = 1.5;
  c.strokeStyle = '#888';
  c.beginPath();
  c.arc(p[0], p[1], r, 0, Math.PI * 2);
  c.stroke();
}

// ---- Input ---------------------------------------------------------------

// Stop iOS from scrolling, zooming or showing the magnifier. Cancelling
// touchstart also works around Safari cutting Pencil strokes short.
for (const t of ['touchstart', 'touchmove', 'touchend']) {
  stage.addEventListener(t, (e) => e.preventDefault(), { passive: false });
}
document.addEventListener('gesturestart', (e) => e.preventDefault());

const pos = (e) => [round1(e.clientX - rect.left - cx), round1(e.clientY - rect.top - cy)];

stage.addEventListener('pointerdown', (e) => {
  if (rot) return rotateDown(e);
  const toolMenuOpen = !toolMenu.hidden || !palette.hidden;
  let closed = closePopovers();
  if (active) return;          // one stroke at a time (ignores a resting palm)
  if (e.pointerType === 'pen' && !prefs.penSeen) {
    prefs.penSeen = true;
    prefs.fingerDraws = false;
    savePrefs();
    updateUI();
    toast('Pencil found, so fingers won’t draw now. (Change it in the ⋯ menu.)');
  }
  if (e.pointerType === 'touch' && !prefs.fingerDraws) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;

  e.preventDefault();
  stage.setPointerCapture(e.pointerId);
  // Re-measure every stroke: Safari's address bar can shift the page without a resize event.
  rect = stage.getBoundingClientRect();
  const p = pos(e);
  const t = toolState[tool];
  if (tool === 'fill') {
    active = { id: e.pointerId, kind: 'fill' }; // fills on lift, where it was pressed
    // A fill is always a tap, so the tap that closes the tool menu (just after
    // picking the bucket or its color) fills too. Closing the ⋯ menu doesn't.
    if (toolMenuOpen) closed = false;
  } else if (tool === 'eraser' && t.size === 'object') {
    active = { id: e.pointerId, kind: 'erase', last: p, before: strokes, erased: false };
    if (!closed) eraseAlong(p, p);
  } else {
    const stroke = tool === 'eraser'
      ? { tool: 'erase', w: SIZES.eraser[t.size], pts: [p] }
      : { tool, color: t.color, w: SIZES[tool][t.size], pts: [p] };
    active = { id: e.pointerId, kind: 'draw', smooth: [...p], stroke };
  }
  // If this press closed a menu, it has no effect until it moves: a stroke
  // draws from where it began, but a plain tap just closes the menu.
  active.start = p;
  active.pending = closed;
  scheduleLive();
});

stage.addEventListener('pointermove', (e) => {
  if (rot) return rotateMove(e);
  if (!active || e.pointerId !== active.id) return;
  // The Pencil reports far more often than once per frame; get all of it.
  const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
  for (const ev of evs.length ? evs : [e]) addPoint(pos(ev));
  scheduleLive();
});

stage.addEventListener('pointerup', endStroke);
stage.addEventListener('pointercancel', endStroke);

function addPoint(p) {
  if (active.pending && dist(p, active.start) >= TAP_SLOP) active.pending = false;
  if (active.kind === 'fill') return;
  if (active.kind === 'erase') {
    if (active.pending) return;
    eraseAlong(active.last, p);
    active.last = p;
    return;
  }
  // Ease toward the pencil a little, to take out jitter.
  const sm = active.smooth;
  sm[0] += (p[0] - sm[0]) * (1 - SMOOTHING);
  sm[1] += (p[1] - sm[1]) * (1 - SMOOTHING);
  const pts = active.stroke.pts;
  if (dist(sm, pts[pts.length - 1]) >= MIN_STEP) pts.push([round1(sm[0]), round1(sm[1])]);
}

function endStroke(e) {
  if (rot) return rotateUp(e);
  if (!active || e.pointerId !== active.id) return;
  if (active.pending) { active = null; return; }
  if (active.kind === 'fill') {
    const s = makeFill(active.start, toolState.fill.color);
    if (s) {
      rememberColor(s.color);
      pushUndo(strokes);
      strokes = [...strokes, s];
      paint(s, ctx.hl, ctx.pen);
    }
  } else if (active.kind === 'draw') {
    const pts = active.stroke.pts;
    if (e.type === 'pointerup') {
      const p = pos(e); // end exactly where the pencil lifted
      if (dist(p, pts[pts.length - 1]) > 0.5) pts.push(p);
    }
    const s = active.stroke;
    if (s.color) rememberColor(s.color);
    pushUndo(strokes);
    strokes = [...strokes, s];
    paint(s, ctx.hl, ctx.pen);
  } else if (active.erased) {
    pushUndo(active.before);
  }
  active = null;
  save();
  updateUI();
  scheduleLive();
}

// ---- Eraser: removes whole strokes it touches ---------------------------

const bboxes = new WeakMap();
function bbox(s) {
  let b = bboxes.get(s);
  if (!b) {
    b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of s.pts) {
      b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y);
      b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y);
    }
    bboxes.set(s, b);
  }
  return b;
}

function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function hits(s, p) {
  if (s.tool === 'erase') return false; // never "un-erase" by removing an eraser stroke
  const r = ERASER_R + s.w / 2;
  const b = bbox(s);
  if (p[0] < b[0] - r || p[0] > b[2] + r || p[1] < b[1] - r || p[1] > b[3] + r) return false;
  if (s.tool === 'fill') return insideFill(s, p);
  const pts = s.pts;
  if (pts.length === 1) return dist(p, pts[0]) <= r;
  for (let i = 0; i < pts.length - 1; i++) if (segDist(p, pts[i], pts[i + 1]) <= r) return true;
  return false;
}

function eraseAlong(a, b) {
  const steps = Math.max(1, Math.ceil(dist(a, b) / (ERASER_R / 2)));
  const probes = [];
  for (let i = 0; i <= steps; i++) {
    probes.push([a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps]);
  }
  const keep = strokes.filter((s) => !probes.some((p) => hits(s, p)));
  if (keep.length !== strokes.length) {
    strokes = keep;
    active.erased = true;
    needRedraw = true;
  }
}

// ---- Fill ----------------------------------------------------------------

// A tap fills the area around it, like Paint's bucket: every pixel that
// connects to the tapped one (up, down or sideways) and looks about the same
// color, as the drawing shows on screen. Tapping inside a marker or fill area
// recolors it.
//
// The fill is done on pixels once, then its edge is traced into outlines and
// kept as a stroke like any other: it rotates, undoes, erases and exports
// with the rest, stays sharp, and never changes if the lines around it do
// later. It goes on the marker layer, so it sits under the pen lines, and it
// reaches a little under them (FILL_GROW), so their soft edges don't leave a
// pale seam. An area that runs off the screen isn't closed: no fill.

function makeFill(p, color) {
  const dpr = window.devicePixelRatio || 1;
  const W = layers.pen.width, H = layers.pen.height;
  const sx = Math.floor((p[0] + cx) * dpr), sy = Math.floor((p[1] + cy) * dpr);
  if (sx < 0 || sy < 0 || sx >= W || sy >= H) return null;
  if (ctx.pen.getImageData(sx, sy, 1, 1).data[3] > 128) {
    toast('Tap inside a shape, not on a line');
    return null;
  }
  // What the screen shows: marker layer, then pen, on white.
  const flat = Object.assign(document.createElement('canvas'), { width: W, height: H });
  const fc = flat.getContext('2d', { willReadFrequently: true });
  fc.fillStyle = '#fff';
  fc.fillRect(0, 0, W, H);
  fc.drawImage(layers.hl, 0, 0);
  fc.drawImage(layers.pen, 0, 0);
  const px = fc.getImageData(0, 0, W, H).data;
  // Already this color: nothing to do (and no pointless undo step).
  const i0 = (sy * W + sx) * 4, n = parseInt(color.slice(1), 16);
  if (Math.abs(px[i0] - (n >> 16)) + Math.abs(px[i0 + 1] - ((n >> 8) & 255)) + Math.abs(px[i0 + 2] - (n & 255)) < 6) return null;

  const mask = floodMask(px, W, H, sx, sy);
  if (!mask) { toast('That area isn’t closed, so it would fill everything'); return null; }
  const rings = traceMask(mask, W, H).map((ring) => simplifyRing(ring, FILL_SIMPLIFY));
  const pts = [], counts = [];
  for (const ring of rings) {
    if (ring.length < 3) continue;
    for (const [x, y] of ring) pts.push([round1(x / dpr - cx), round1(y / dpr - cy)]);
    counts.push(ring.length);
  }
  if (!counts.length) return null;
  return { tool: 'fill', color, w: 0, pts, rings: counts };
}

// Scanline flood fill from (sx, sy) over pixels within FILL_TOL of its color.
// Returns { bits, x0, y0, x1, y1 } (1 = filled), or null if it reaches the edge.
function floodMask(px, W, H, sx, sy) {
  const i0 = (sy * W + sx) * 4;
  const r0 = px[i0], g0 = px[i0 + 1], b0 = px[i0 + 2];
  const bits = new Uint8Array(W * H);
  const same = (j) => {
    if (bits[j]) return false;
    const i = j * 4;
    return Math.abs(px[i] - r0) <= FILL_TOL && Math.abs(px[i + 1] - g0) <= FILL_TOL && Math.abs(px[i + 2] - b0) <= FILL_TOL;
  };
  let x0 = sx, x1 = sx, y0 = sy, y1 = sy;
  const stack = [sx, sy];
  while (stack.length) {
    const y = stack.pop(), x = stack.pop();
    const row = y * W;
    if (!same(row + x)) continue;
    let l = x, r = x;
    while (l > 0 && same(row + l - 1)) l--;
    while (r < W - 1 && same(row + r + 1)) r++;
    if (l === 0 || r === W - 1 || y === 0 || y === H - 1) return null; // ran off the screen
    for (let i = l; i <= r; i++) bits[row + i] = 1;
    if (l < x0) x0 = l;
    if (r > x1) x1 = r;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    // Queue each run of fillable pixels just above and below.
    for (const ny of [y - 1, y + 1]) {
      const nrow = ny * W;
      let inRun = false;
      for (let i = l; i <= r; i++) {
        const ok = same(nrow + i);
        if (ok && !inRun) stack.push(i, ny);
        inRun = ok;
      }
    }
  }
  return { bits, x0, y0, x1, y1 };
}

// The edges between filled and unfilled pixels, joined into closed outlines
// (pixel-corner coordinates). Holes come out as outlines too: drawn with the
// even-odd rule, they stay unfilled.
function traceMask({ bits, x0, y0, x1, y1 }, W) {
  const V = W + 1; // corner (x, y) is y * V + x
  const next = new Map();
  const edge = (ax, ay, bx, by) => {
    const a = ay * V + ax, list = next.get(a);
    if (list) list.push(by * V + bx); else next.set(a, [by * V + bx]);
  };
  const on = (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1 && bits[y * W + x] === 1;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!on(x, y)) continue;
      // Clockwise around the pixel, only where it borders the outside.
      if (!on(x, y - 1)) edge(x, y, x + 1, y);
      if (!on(x + 1, y)) edge(x + 1, y, x + 1, y + 1);
      if (!on(x, y + 1)) edge(x + 1, y + 1, x, y + 1);
      if (!on(x - 1, y)) edge(x, y + 1, x, y);
    }
  }
  const rings = [];
  for (const start of next.keys()) {
    while (next.get(start).length) {
      const ring = [];
      let v = start;
      do {
        ring.push([v % V, Math.floor(v / V)]);
        v = next.get(v).pop();
      } while (v !== start);
      rings.push(ring);
    }
  }
  return rings;
}

// Fewer points for a closed outline: drop the pixel staircase, keeping its
// shape within tol (Ramer-Douglas-Peucker, from the point farthest from the first).
function simplifyRing(ring, tol) {
  if (ring.length < 4) return ring;
  let far = 0, best = -1;
  for (let i = 1; i < ring.length; i++) {
    const d = dist(ring[0], ring[i]);
    if (d > best) { best = d; far = i; }
  }
  const a = simplifyRun(ring.slice(0, far + 1), tol);
  const b = simplifyRun([...ring.slice(far), ring[0]], tol);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}
function simplifyRun(pts, tol) {
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [0, pts.length - 1];
  while (stack.length) {
    const j = stack.pop(), i = stack.pop();
    let worst = 0, at = -1;
    for (let k = i + 1; k < j; k++) {
      const d = segDist(pts[k], pts[i], pts[j]);
      if (d > worst) { worst = d; at = k; }
    }
    if (worst > tol) { keep[at] = 1; stack.push(i, at, at, j); }
  }
  return pts.filter((_, k) => keep[k]);
}

// Each outline in turn, as [start, end) indexes into s.pts.
function* fillRings(s) {
  let i = 0;
  for (const n of s.rings) { yield [i, i + n]; i += n; }
}

function drawFill(c, s) {
  c.beginPath();
  for (const [i, j] of fillRings(s)) {
    c.moveTo(s.pts[i][0], s.pts[i][1]);
    for (let k = i + 1; k < j; k++) c.lineTo(s.pts[k][0], s.pts[k][1]);
    c.closePath();
  }
  c.fillStyle = c.strokeStyle = s.color;
  c.fill('evenodd');
  c.lineWidth = FILL_GROW * 2; // half of it reaches outward, under the lines
  c.lineJoin = 'round';
  c.stroke();
}

// Is p inside the fill (even-odd, like it's drawn)?
function insideFill(s, [x, y]) {
  let inside = false;
  for (const [i, j] of fillRings(s)) {
    for (let k = i, m = j - 1; k < j; m = k++) {
      const [ax, ay] = s.pts[k], [bx, by] = s.pts[m];
      if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    }
  }
  return inside;
}

// ---- Undo ----------------------------------------------------------------

function pushUndo(before) {
  undoStack.push(before);
  if (undoStack.length > 300) undoStack.shift();
  redoStack = [];
}
function undo() {
  if (active || rot || !undoStack.length) return;
  redoStack.push(strokes);
  strokes = undoStack.pop();
  redrawAll(); save(); updateUI();
}
function redo() {
  if (active || rot || !redoStack.length) return;
  undoStack.push(strokes);
  strokes = redoStack.pop();
  redrawAll(); save(); updateUI();
}
function clearPage() {
  if (!strokes.length) return;
  pushUndo(strokes);
  strokes = [];
  redrawAll(); save(); updateUI();
  toast('Cleared. (Undo brings it back.)');
}

// ---- Rotate the drawing --------------------------------------------------

// For straightening a drawing done at an angle. Rotate mode turns the whole
// drawing around a dot (it starts at the drawing's center) like a dial: press
// anywhere, and the drawing follows the pencil or finger around. Press on the
// dot to drag it somewhere else, then turn around that. Guide lines stay fixed
// to the screen (lined up on the dot) to line the drawing up against.
//
// Turns around different spots add up to one turn plus a shift, kept in
// rot.a / rot.t (a point goes to R(a)·p + t), so nothing piles up: Done moves
// every stroke's points just once, as one undo step, and lines stay crisp.
// While a press turns, the canvases just turn with CSS (smooth, but a bit
// soft, and nothing past the screen's edge shows); on lift the turn is folded
// into a / t and they're redrawn sharp.
// rot: { pivot: [x, y], a, t: [x, y], turn: this press's turn (after snapping),
//        raw: total angle as dragged, drag: { id, dot: moving the dot?, last, grab } or null }
const rotatePanel = $('#rotatePanel'), guides = $('#guides'), pivotDot = $('#pivot');
const TURN = Math.PI * 2;

function startRotate() {
  const b = inkBounds();
  if (!b) { toast('Nothing to rotate yet'); return; }
  rot = { pivot: [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], a: 0, t: [0, 0], turn: 0, raw: 0, drag: null };
  document.body.classList.add('rotating');
  rotatePanel.hidden = guides.hidden = pivotDot.hidden = false;
  showRotate();
}

function endRotate(keep) {
  const { t: [tx, ty] } = rot;
  const a = rot.a - Math.round(rot.a / TURN) * TURN; // whole turns are no change
  rot = null;
  document.body.classList.remove('rotating');
  rotatePanel.hidden = guides.hidden = pivotDot.hidden = true;
  paper.style.transform = '';
  if (keep && (Math.abs(a) > 1e-9 || Math.hypot(tx, ty) > 0.05)) {
    const cos = Math.cos(a), sin = Math.sin(a);
    const move = ([x, y]) => [round1(x * cos - y * sin + tx), round1(x * sin + y * cos + ty)];
    pushUndo(strokes);
    strokes = strokes.map((s) => ({ ...s, pts: s.pts.map(move) }));
    save(); updateUI();
  }
  for (const k in ctx) setView(ctx[k]);
  redrawAll();
}

// Show the dot, the guides, and the angle; the canvases turn by CSS for
// whatever this press has turned so far.
function showRotate() {
  const px = cx + rot.pivot[0], py = cy + rot.pivot[1];
  paper.style.transformOrigin = `${px}px ${py}px`;
  paper.style.transform = rot.turn ? `rotate(${rot.turn}rad)` : '';
  pivotDot.style.left = px + 'px';
  pivotDot.style.top = py + 'px';
  guides.style.backgroundPosition = `${px}px ${py}px`; // a grid line through the dot each way
  const deg = Math.round(((((rot.a + rot.turn) * 180) / Math.PI) % 360 + 540) % 360 - 180);
  $('#rotateDeg').textContent = (deg > 0 ? '↻ ' : deg < 0 ? '↺ ' : '') + Math.abs(deg) + '°';
}

function rotateDown(e) {
  if (rot.drag) return; // one finger at a time
  e.preventDefault();
  stage.setPointerCapture(e.pointerId);
  rect = stage.getBoundingClientRect();
  const p = pos(e);
  // On (or right by) the dot: move it. Turning from there would be too twitchy anyway.
  const dot = dist(p, rot.pivot) < ROTATE_DEAD;
  rot.drag = { id: e.pointerId, dot, last: null, grab: [rot.pivot[0] - p[0], rot.pivot[1] - p[1]] };
  rot.raw = rot.a;
  if (!dot) rotateMove(e);
}

function rotateMove(e) {
  const d = rot.drag;
  if (!d || e.pointerId !== d.id) return;
  const p = pos(e);
  if (d.dot) {
    rot.pivot = [p[0] + d.grab[0], p[1] + d.grab[1]];
    showRotate();
    return;
  }
  const dx = p[0] - rot.pivot[0], dy = p[1] - rot.pivot[1];
  // Right by the dot, a tiny move is a big angle: wait till it's farther out.
  if (Math.hypot(dx, dy) < ROTATE_DEAD) { d.last = null; return; }
  const a = Math.atan2(dy, dx);
  if (d.last !== null) rot.raw += a - d.last - Math.round((a - d.last) / TURN) * TURN; // across ±180°
  d.last = a;
  // Catch at level and quarter turns (but only while near them: raw keeps going).
  const q = Math.round(rot.raw / (Math.PI / 2)) * (Math.PI / 2);
  const total = Math.abs(rot.raw - q) < (ROTATE_SNAP * Math.PI) / 180 ? q : rot.raw;
  rot.turn = total - rot.a;
  showRotate();
}

function rotateUp(e) {
  if (!rot.drag || e.pointerId !== rot.drag.id) return;
  rot.drag = null;
  if (rot.turn) {
    // Fold this press's turn (around the dot) into a / t, and redraw sharp
    // (which also shows what was past the screen's edge).
    const cos = Math.cos(rot.turn), sin = Math.sin(rot.turn);
    const [px, py] = rot.pivot, [tx, ty] = rot.t;
    rot.t = [px + (tx - px) * cos - (ty - py) * sin, py + (tx - px) * sin + (ty - py) * cos];
    rot.a += rot.turn;
    rot.turn = 0;
    for (const k in ctx) setView(ctx[k]);
    redrawAll();
  }
  showRotate();
}

$('#rotateDone').addEventListener('click', () => endRotate(true));
$('#rotateCancel').addEventListener('click', () => endRotate(false));

// ---- Export: cropped PNG on white ----------------------------------------

// The box around all the ink (strokes' width included), or null if there's none.
function inkBounds() {
  const inked = strokes.filter((s) => s.tool !== 'erase');
  if (!inked.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of inked) {
    const b = bbox(s), h = s.w / 2;
    x0 = Math.min(x0, b[0] - h); y0 = Math.min(y0, b[1] - h);
    x1 = Math.max(x1, b[2] + h); y1 = Math.max(y1, b[3] + h);
  }
  return [x0, y0, x1, y1];
}

function exportCanvas() {
  const ink = inkBounds();
  if (!ink) return null;
  const x0 = ink[0] - EXPORT_PAD, y0 = ink[1] - EXPORT_PAD, x1 = ink[2] + EXPORT_PAD, y1 = ink[3] + EXPORT_PAD;

  const W = Math.ceil((x1 - x0) * EXPORT_SCALE), H = Math.ceil((y1 - y0) * EXPORT_SCALE);
  const mk = () => Object.assign(document.createElement('canvas'), { width: W, height: H });
  // Same layers as on screen: marker and pen drawn separately (so the pixel
  // eraser can cut through both), then stacked on white.
  const out = mk(), hl = mk(), pen = mk();
  const oc = out.getContext('2d'), hc = hl.getContext('2d'), pc = pen.getContext('2d');
  for (const c of [hc, pc]) c.setTransform(EXPORT_SCALE, 0, 0, EXPORT_SCALE, -x0 * EXPORT_SCALE, -y0 * EXPORT_SCALE);
  for (const s of strokes) paint(s, hc, pc);

  oc.fillStyle = '#fff';
  oc.fillRect(0, 0, W, H);
  oc.drawImage(hl, 0, 0);
  oc.drawImage(pen, 0, 0);
  return out;
}

// Built synchronously (no await before share/copy) so iOS still counts it
// as part of the tap.
function pngBlob(canvas) {
  const bin = atob(canvas.toDataURL('image/png').split(',')[1]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: 'image/png' });
}

function fileName() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `doodle-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.png`;
}

function imageFile() {
  const cv = exportCanvas();
  if (!cv) { toast('Nothing drawn yet'); return null; }
  return new File([pngBlob(cv)], fileName(), { type: 'image/png' });
}

async function sendImage() {
  const file = imageFile();
  if (!file) return;
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
    } catch (err) {
      if (err.name !== 'AbortError') toast('Share failed: ' + err.message);
    }
  } else {
    downloadFile(file);
  }
}

async function copyImage() {
  const file = imageFile();
  if (!file) return;
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': file })]);
    toast('Copied, ready to paste');
  } catch (err) {
    toast('Copy failed: ' + err.message);
  }
}

function downloadFile(file) {
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement('a'), { href: url, download: file.name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---- Saving (this device only) -------------------------------------------

function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; }
}
let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 400);
}
function saveNow() {
  clearTimeout(saveTimer);
  try {
    localStorage.setItem(LS_DOC, JSON.stringify({ origin: 'center', strokes, tool, toolState }));
  } catch (err) {
    toast('Couldn’t save on this device: ' + err.message);
  }
}
function savePrefs() {
  localStorage.setItem(LS_PREFS, JSON.stringify(prefs));
}
addEventListener('pagehide', saveNow);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });

// ---- Bar, popovers, toast ------------------------------------------------

const palette = $('#palette');
const menu = $('#menu');

// Palette popover. Left column: lighter, a big box of the current color,
// darker, and the "any color" picker. Right: Paint's 20 colors, then the most
// recent colors drawn with (Paint ones too, so you don't have to remember
// where a color came from).
// It opens from a color square in the tool menu, for that square's tool.
// Choosing a color also switches to that tool; just looking doesn't.
let paletteTool = 'pen';
function setColor(color) {
  tool = paletteTool;
  toolState[tool].color = color;
  if (!toolMenu.hidden) buildToolMenu(); // still open behind the palette
  save(); updateUI();
}

// Drawing with a color keeps it in the recent row (moved to the front).
// Only drawing does: picking or shading a color doesn't, and the row is
// rebuilt each time the palette opens, so it never shifts while you look.
function rememberColor(color) {
  const recent = prefs.recentColors || [];
  if (recent[0] === color) return savePrefs();
  prefs.recentColors = [color, ...recent.filter((c) => c !== color)].slice(0, RECENT_MAX);
  savePrefs();
}

function swatch(color) {
  const b = document.createElement('button');
  b.style.background = color;
  b.dataset.color = color;
  b.setAttribute('aria-label', color);
  // On pointerdown, not click: with the iOS picker open, a tap's click can get
  // lost. closePalette() also closes the picker.
  b.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    setColor(color);
    closePalette();
  });
  return b;
}

const side = document.createElement('div');
side.className = 'side';
const swatches = document.createElement('div');
swatches.className = 'swatches';
for (const c of PALETTE) swatches.append(swatch(c));
const recentLabel = document.createElement('div');
recentLabel.className = 'label';
recentLabel.textContent = 'Recent';
const recents = document.createElement('div');
recents.className = 'swatches';
const main = document.createElement('div');
main.append(swatches, recentLabel, recents);
palette.append(side, main);

// Lighter / darker: step the current color's lightness, keeping its hue.
// Steps count from the color you started at, so going back lands on it
// exactly (and its hue survives a trip to white or black).
let shading = null; // { base: starting color, steps, color: last result }
// The color `n` steps lighter (dir 1) or darker (-1) than the current one,
// or null if it can't go any further. `far` lets it run past white/black
// (stopping there) instead, for the buttons' gradients.
function nextShade(dir, n = 1, far = false) {
  const color = toolState[paletteTool].color;
  const from = shading && shading.color === color ? shading : { base: color, steps: 0, color };
  const [h, sat, l0] = hexToHsl(from.base);
  const steps = from.steps + dir * n;
  const l = l0 + steps * SHADE_STEP;
  if (!far && (l > 1 + SHADE_STEP / 2 || l < -SHADE_STEP / 2)) return null;
  const next = steps ? hslToHex(h, sat, Math.min(1, Math.max(0, l))) : from.base;
  return next === color ? null : { base: from.base, steps, color: next };
}
// Each button shows a little gradient from the current color toward where
// it goes (a few steps out, so the direction is easy to see).
function shadeButton(dir) {
  const b = document.createElement('button');
  b.className = 'shade';
  b.innerHTML = '<span class="ramp"></span>' + (dir > 0 ? '↑' : '↓');
  b.setAttribute('aria-label', dir > 0 ? 'Lighter' : 'Darker');
  b.addEventListener('click', () => {
    const next = nextShade(dir);
    if (!next) return;
    shading = next;
    colorInput.value = next.color.toLowerCase();
    setColor(next.color);
  });
  return b;
}
const lighter = shadeButton(1), darker = shadeButton(-1);
// The big box: the current color. Tapping it uses that color as is.
const current = document.createElement('button');
current.className = 'current';
current.setAttribute('aria-label', 'Use current color');
current.addEventListener('click', () => { setColor(toolState[paletteTool].color); closePalette(); });
side.append(lighter, current, darker);

function hexToHsl(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const l = (max + min) / 2;
  if (!d) return [0, 0, l];
  const sat = d / (1 - Math.abs(2 * l - 1));
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  return [h < 0 ? h + 360 : h, sat, l];
}
function hslToHex(h, sat, l) {
  const c = (1 - Math.abs(2 * l - 1)) * sat, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return '#' + [r, g, b].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}

// The native picker, as an invisible input over a rainbow swatch, so a tap
// lands right on it (iOS won't open a picker from a scripted click). It's
// built once and never removed or hidden while picking: iOS fires 'change'
// every time you lift off the spectrum, and hiding the input closes the picker.
const anyColor = document.createElement('label');
anyColor.className = 'any';
anyColor.setAttribute('aria-label', 'Any color');
const colorInput = document.createElement('input');
colorInput.type = 'color';
// A last event can arrive as the picker closes: too late once the palette is gone.
const pickColor = () => { if (!palette.hidden) setColor(colorInput.value.toUpperCase()); };
colorInput.addEventListener('input', pickColor);
colorInput.addEventListener('change', pickColor);
anyColor.append(colorInput);
side.append(anyColor);

function renderRecents() {
  const list = prefs.recentColors || [];
  recents.replaceChildren(...list.map(swatch));
  updateUI();
}

// Closes just the palette (and the native picker), back to the tool menu.
function closePalette() {
  palette.hidden = true;
  colorInput.blur();
}

function closePopovers() {
  const wasOpen = !palette.hidden || !menu.hidden || !toolMenu.hidden;
  menu.hidden = toolMenu.hidden = true;
  closePalette();
  return wasOpen;
}

// Tool menu: a row per tool, a dot per size (black for pen and
// marker; dashed for eraser), plus "Object" for the whole-stroke eraser.
// One tap picks tool + size. It stays open, so you can change color too; a
// tap anywhere else (or on the tool button) closes it, and so does drawing. Pen and marker rows end with a
// square of their color, which opens the palette.
const toolMenu = $('#toolMenu');

const icon = (id) => `<svg class="i"><use href="icons.svg#${id}"/></svg>`;

// A tool's button (a row header; fill's is at the end of its row). Picks the
// tool at whatever size it had last.
function toolHead(t) {
  const head = document.createElement('button');
  head.className = 'head' + (tool === t ? ' current' : '');
  head.innerHTML = icon(TOOL_ICONS[t]);
  head.setAttribute('aria-label', TOOL_NAMES[t]);
  head.addEventListener('click', () => {
    tool = t;
    buildToolMenu();
    save(); updateUI();
  });
  return head;
}

// A square of the tool's color, which opens the palette for it.
function colorSquare(t) {
  const b = document.createElement('button');
  b.className = 'color';
  b.innerHTML = '<span></span>';
  b.firstChild.style.background = toolState[t].color;
  b.setAttribute('aria-label', TOOL_NAMES[t] + ' color');
  b.addEventListener('click', () => openPalette(t));
  return b;
}

function buildToolMenu() {
  toolMenu.replaceChildren();
  for (const t of ['pen', 'marker', 'eraser']) {
    toolMenu.append(toolHead(t));
    const choices = [...SIZES[t].keys()];
    if (t === 'eraser') choices.push('object');
    for (const size of choices) {
      const b = document.createElement('button');
      // The current tool's size is selected; the other tools' last sizes get a
      // light box, so you can see what tapping their row header brings back.
      if (toolState[t].size === size) b.classList.add(tool === t ? 'on' : 'last');
      if (size === 'object') {
        b.innerHTML = icon('mouse-pointer-click');
        b.setAttribute('aria-label', 'Object eraser (whole strokes)');
      } else {
        const dot = document.createElement('span');
        const d = DOT_PX[t][size] + 'px';
        dot.className = 'sz' + (t === 'eraser' ? ' erase' : '');
        dot.style.width = dot.style.height = d;
        b.append(dot);
        b.setAttribute('aria-label', `${TOOL_NAMES[t]} size ${size + 1}`);
      }
      b.addEventListener('click', () => {
        tool = t;
        toolState[t].size = size;
        buildToolMenu();
        save(); updateUI();
      });
      toolMenu.append(b);
    }
    if (t !== 'eraser') toolMenu.append(colorSquare(t)); // where the eraser row has Object
  }
  // Fill: last row, its color then the bucket at the right end (no sizes).
  const gap = document.createElement('span');
  gap.style.gridColumn = 'span 5';
  const head = toolHead('fill');
  head.classList.add('end');
  toolMenu.append(gap, colorSquare('fill'), head);
}

$('#toolBtn').addEventListener('click', () => {
  const opening = toolMenu.hidden;
  closePopovers();
  if (!opening) return;
  buildToolMenu();
  toolMenu.hidden = false;
});

function squiggle(W, H) {
  const pts = [];
  for (let i = 0; i <= 16; i++) pts.push([8 + (i * (W - 16)) / 16, H / 2 - Math.sin((i / 16) * Math.PI * 2) * 6]);
  return pts;
}

// The bar's sample of what the current tool would draw.
function drawPreview() {
  const cv = $('#toolPreview');
  const W = cv.clientWidth || 72, H = 34, dpr = window.devicePixelRatio || 1; // narrower on phones
  cv.width = W * dpr;
  cv.height = H * dpr;
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const pts = squiggle(W, H);

  const t = toolState[tool];
  // White and near-white wouldn't show on the sample's white box, so gray it.
  cv.style.background = tool !== 'eraser' && hexToHsl(t.color)[2] > 0.9 ? '#999' : '';
  // The object eraser shows the same icon as its spot in the tool menu.
  const objectEraser = tool === 'eraser' && t.size === 'object';
  cv.hidden = objectEraser;
  $('#previewIcon').hidden = !objectEraser;
  if (objectEraser) return;

  if (tool === 'eraser') {
    eraserSample(c, W, H, t.size, pts);
  } else if (tool === 'fill') {
    // A blob of the color, outlined like something drawn and filled in.
    c.beginPath();
    c.ellipse(W / 2, H / 2, W / 2 - 8, H / 2 - 6, 0, 0, Math.PI * 2);
    c.fillStyle = t.color;
    c.fill();
    c.lineWidth = 2;
    c.strokeStyle = '#000';
    c.stroke();
  } else {
    drawStroke(c, { tool, color: t.color, w: Math.min(SIZES[tool][t.size], H - 6), pts });
  }
}

// A gray squiggle with a hole erased in the middle.
function eraserSample(c, W, H, size, pts) {
  drawStroke(c, { tool: 'sample', color: '#999', w: 6, pts });
  const w = Math.min(SIZES.eraser[size], H - 4);
  drawStroke(c, { tool: 'erase', w, pts: [[W / 2, H / 2]] });
  eraserDash(c, W / 2, H / 2, w / 2);
}

function eraserDash(c, x, y, r) {
  c.setLineDash([3, 3]);
  c.lineWidth = 1;
  c.strokeStyle = '#666';
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.stroke();
  c.setLineDash([]);
}

// The palette covers most of the tool menu, set a bit up and to the right, so
// the menu shows as a layer behind it.
const PALETTE_OFFSET = 28;
function openPalette(t) {
  paletteTool = t;
  colorInput.value = toolState[t].color.toLowerCase(); // picker starts at the current shade
  palette.hidden = false;
  renderRecents();
  const wrap = $('#wrap');
  const left = Math.min(toolMenu.offsetLeft + PALETTE_OFFSET, wrap.clientWidth - palette.offsetWidth - 8);
  const bottom = Math.min(6 + PALETTE_OFFSET, wrap.clientHeight - palette.offsetHeight - 6);
  palette.style.left = Math.max(8, left) + 'px';
  palette.style.bottom = Math.max(6, bottom) + 'px';
}
// Only slivers of the tool menu's buttons show behind the palette, so a tap
// there doesn't press them: it just closes the palette, back to the menu.
// A swatch closes the palette on pointerdown, so the rest of that tap could
// land on the menu under it: only clicks whose press began in the menu count.
// (detail 0 = not a pointer, e.g. the keyboard)
let pressedInMenu = false;
document.addEventListener('pointerdown', (e) => { pressedInMenu = toolMenu.contains(e.target); }, true);
toolMenu.addEventListener('click', (e) => {
  if (palette.hidden && (pressedInMenu || e.detail === 0)) return;
  e.stopPropagation();
  if (pressedInMenu) closePalette();
}, true);

// Empty parts of the bar (disabled buttons too, see style.css) count as "anywhere else".
$('#bar').addEventListener('pointerdown', (e) => { if (!e.target.closest('button')) closePopovers(); });

$('#undoBtn').addEventListener('click', () => { closePopovers(); undo(); });
$('#redoBtn').addEventListener('click', () => { closePopovers(); redo(); });
$('#sendBtn').addEventListener('click', () => { closePopovers(); sendImage(); });

$('#menuBtn').addEventListener('click', () => {
  const opening = menu.hidden;
  closePopovers();
  menu.hidden = !opening;
});
$('#aboutBtn').addEventListener('click', () => { closePopovers(); $('#about').showModal(); });
// Tapping outside the About box (on the backdrop) closes it too.
$('#about').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
$('#copyBtn').addEventListener('click', () => { closePopovers(); copyImage(); });
$('#saveBtn').addEventListener('click', () => {
  closePopovers();
  const f = imageFile();
  if (f) downloadFile(f);
});
$('#rotateBtn').addEventListener('click', () => { closePopovers(); startRotate(); });
$('#clearBtn').addEventListener('click', () => { closePopovers(); clearPage(); });
$('#fingerChk').addEventListener('change', (e) => {
  prefs.fingerDraws = e.target.checked;
  savePrefs();
});

addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    e.shiftKey ? redo() : undo();
  }
});

function updateUI() {
  $('#toolIcon').setAttribute('href', 'icons.svg#' + TOOL_ICONS[tool]);
  $('#toolBtn').setAttribute('aria-label', TOOL_NAMES[tool] + ': tool and size');
  drawPreview();
  const color = toolState[paletteTool].color;
  // Outline the matching Paint color, or else the matching recent one.
  const box = PALETTE.includes(color) ? swatches : recents;
  for (const b of palette.querySelectorAll('[data-color]')) {
    b.classList.toggle('on', b.parentNode === box && b.dataset.color === color);
  }
  current.style.background = color;
  for (const [b, dir] of [[lighter, 1], [darker, -1]]) {
    const next = nextShade(dir);
    b.disabled = !next;
    b.firstChild.style.background = next
      ? `linear-gradient(to right, ${color}, ${nextShade(dir, 3, true).color})` : color;
  }
  $('#undoBtn').disabled = !undoStack.length;
  $('#redoBtn').disabled = !redoStack.length;
  $('#fingerChk').checked = prefs.fingerDraws;
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2500);
}

// ---- Start ---------------------------------------------------------------

// Resize the canvases whenever the drawing area changes size (rotation, Safari's
// toolbars showing/hiding, late layout), not just on window resize.
new ResizeObserver(resize).observe(stage);
if (window.visualViewport) visualViewport.addEventListener('resize', resize);
resize();
updateUI();

// Only show the share button where the browser can share an image file
// (iOS/iPadOS Safari can; many desktop browsers can't). Copy and Download stay in ⋯.
try {
  const probe = new File([new Uint8Array(1)], 'probe.png', { type: 'image/png' });
  $('#sendBtn').hidden = !(navigator.canShare && navigator.canShare({ files: [probe] }));
} catch {
  $('#sendBtn').hidden = true;
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
