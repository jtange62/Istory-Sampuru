// Sample editor: see a pad's sound as a waveform, mark a part of it and change it.
// Editor.open({ title, color, ctx, samples, rate, onSave(samples) }) shows it full-window.
// Edits are made on a copy, so Cancel leaves the pad as it was.
const Editor = (() => {
  const MAX_UNDO = 40;
  const MAX_SECONDS = 30;           // pitching down makes sounds longer; keep them reasonable
  const RULER = 22;                 // height of the time ruler at the top of the waveform (CSS px)
  const GRAB = 10;                  // how close (CSS px) the pointer must be to grab a marker
  const el = (id) => document.getElementById(id);

  let opts = null;                  // what open() was given
  let samples = null;               // the sound being edited (mono Float32Array)
  let rate = 48000;
  let a = 0, b = 0;                 // the marked part: samples a (inclusive) to b (exclusive)
  let viewA = 0, viewB = 1;         // the part of the sound shown in the big waveform
  let undo = [], redo = [];
  let changed = false;
  let loop = false;
  let snap = true;
  let player = null;                // { src, startedAt, from, to, loop }
  let playhead = null;              // sample position of the playhead while playing
  let drag = null;                  // what the pointer is dragging
  let hover = null;                 // 'a' or 'b' when the pointer is over a marker
  let raf = 0;
  let built = false;

  // ---------- Opening and closing ----------

  function open(o) {
    if (!built) build();
    opts = o;
    samples = Float32Array.from(o.samples);
    rate = o.rate;
    a = 0; b = samples.length;
    viewA = 0; viewB = samples.length;
    undo = []; redo = [];
    changed = false;
    el('edTitle').textContent = o.title;
    el('editor').style.setProperty('--pad', o.color);
    el('editor').hidden = false;
    document.body.style.overflow = 'hidden';
    window.desktop.editorWindow(true);
    refresh();
  }

  function isOpen() {
    return !!opts;
  }

  // Closes without saving (also used by Reset)
  function close() {
    if (!opts) return;
    stop();
    opts = null;
    samples = null;
    el('editor').hidden = true;
    document.body.style.overflow = '';
    window.desktop.editorWindow(false);
  }

  async function cancel() {
    if (changed && !(await window.desktop.confirmDiscard())) return;
    close();
  }

  async function save() {
    if (!opts) return;
    const o = opts;
    const out = Float32Array.from(samples);
    close();
    await o.onSave(out);
  }

  // ---------- Building the page ----------

  function build() {
    built = true;
    el('edCancel').onclick = cancel;
    el('edSave').onclick = save;
    el('edUndo').onclick = doUndo;
    el('edRecord').onclick = async () => {
      if (changed && !(await window.desktop.confirmDiscard())) return;
      const o = opts;
      close();
      o.onRecord();
    };
    el('edDelete').onclick = async () => {
      if (!(await window.desktop.confirmDeletePad(opts.title))) return;
      const o = opts;
      close();
      o.onDelete();
    };
    el('edRedo').onclick = doRedo;
    el('edPlay').onclick = () => (player ? stop() : play());
    el('edLoop').onclick = () => {
      loop = !loop;
      if (player) play(player.from);
      refresh();
    };
    el('edSnap').onclick = () => { snap = !snap; refresh(); };
    el('edZoomIn').onclick = () => zoom(0.5, (viewA + viewB) / 2);
    el('edZoomOut').onclick = () => zoom(2, (viewA + viewB) / 2);
    el('edZoomFit').onclick = () => { viewA = 0; viewB = samples.length; draw(); };
    el('edZoomSel').onclick = zoomToMarked;
    el('edAll').onclick = () => { a = 0; b = samples.length; refresh(); };

    el('edCrop').onclick = () => edit('Crop', crop);
    el('edCut').onclick = () => edit('Cut', cut);
    el('edSilence').onclick = () => edit('Silence', (s) => { s.fill(0, a, b); });
    el('edFadeIn').onclick = () => edit('Fade in', (s) => fade(s, true));
    el('edFadeOut').onclick = () => edit('Fade out', (s) => fade(s, false));
    el('edReverse').onclick = () => edit('Reverse', (s) => { s.subarray(a, b).reverse(); });
    el('edNormalize').onclick = () => edit('Normalize', normalize);
    el('edLouder').onclick = () => edit('Louder', (s) => gain(s, 2));
    el('edQuieter').onclick = () => edit('Quieter', (s) => gain(s, 0.5));
    el('edPitchUp').onclick = () => edit('Higher', (s) => pitch(s, 1));
    el('edPitchDown').onclick = () => edit('Lower', (s) => pitch(s, -1));

    const wave = el('edWave');
    wave.addEventListener('pointerdown', waveDown);
    wave.addEventListener('pointermove', waveMove);
    wave.addEventListener('pointerup', waveUp);
    wave.addEventListener('pointercancel', () => { drag = null; });
    wave.addEventListener('pointerleave', () => { if (!drag) { hover = null; draw(); } });
    wave.addEventListener('wheel', waveWheel, { passive: false });
    wave.addEventListener('dblclick', (e) => {
      // Double-click: mark the whole sound
      e.preventDefault();
      a = 0; b = samples.length;
      refresh();
    });

    const over = el('edOverview');
    over.addEventListener('pointerdown', (e) => {
      over.setPointerCapture(e.pointerId);
      drag = { what: 'overview' };
      centreViewAt(e);
    });
    over.addEventListener('pointermove', (e) => { if (drag && drag.what === 'overview') centreViewAt(e); });
    over.addEventListener('pointerup', () => { drag = null; });

    document.addEventListener('keydown', onKey);
    new ResizeObserver(() => { if (opts) draw(); }).observe(el('edWaveWrap'));
  }

  function onKey(e) {
    if (!opts) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) player ? stop() : play();
    } else if (ctrl && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      e.preventDefault(); doUndo();
    } else if (ctrl && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
      e.preventDefault(); doRedo();
    } else if (ctrl && e.key.toLowerCase() === 'a') {
      e.preventDefault(); a = 0; b = samples.length; refresh();
    } else if (ctrl && e.key.toLowerCase() === 's') {
      e.preventDefault(); save();
    } else if (e.key === 'Escape') {
      e.preventDefault(); cancel();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault(); edit('Cut', cut);
    } else if (e.key === '+' || e.key === '=') {
      zoom(0.5, (viewA + viewB) / 2);
    } else if (e.key === '-') {
      zoom(2, (viewA + viewB) / 2);
    }
  }

  // ---------- Editing ----------

  // Runs one change with undo. fn changes the array in place, or returns a new one.
  function edit(name, fn) {
    if (!samples || b <= a) return;
    stop();
    const before = { samples: Float32Array.from(samples), a, b };
    const result = fn(samples);
    if (result === false) return;   // nothing done
    if (result instanceof Float32Array) samples = result;
    undo.push(before);
    if (undo.length > MAX_UNDO) undo.shift();
    redo = [];
    changed = true;
    a = Math.max(0, Math.min(a, samples.length));
    b = Math.max(a, Math.min(b, samples.length));
    if (viewB > samples.length || viewB - viewA < 16) { viewA = 0; viewB = samples.length; }
    flash(name);
    refresh();
  }

  function doUndo() {
    if (!undo.length) return;
    stop();
    redo.push({ samples, a, b });
    restore(undo.pop());
    flash('Undo');
  }

  function doRedo() {
    if (!redo.length) return;
    stop();
    undo.push({ samples, a, b });
    restore(redo.pop());
    flash('Redo');
  }

  function restore(s) {
    samples = s.samples; a = s.a; b = s.b;
    changed = true;
    if (viewB > samples.length) { viewA = 0; viewB = samples.length; }
    refresh();
  }

  // Keep only the marked part
  function crop(s) {
    if (a === 0 && b === s.length) return false;
    const out = s.slice(a, b);
    a = 0; b = out.length;
    viewA = 0; viewB = out.length;
    return out;
  }

  // Take the marked part out
  function cut(s) {
    if (b - a >= s.length - Math.round(rate * 0.01)) {
      toast('Mark only part of the sound to cut it out.');
      return false;
    }
    const out = new Float32Array(s.length - (b - a));
    out.set(s.subarray(0, a));
    out.set(s.subarray(b), a);
    smoothJoin(out, a);
    a = 0; b = out.length;
    viewA = 0; viewB = out.length;
    return out;
  }

  // A very short dip where two pieces were joined, so the join doesn't click
  function smoothJoin(s, at) {
    const n = Math.min(Math.round(rate * 0.002), at, s.length - at);
    for (let i = 0; i < n; i++) {
      s[at - n + i] *= 1 - i / n;
      s[at + i] *= i / n;
    }
  }

  function fade(s, fadeIn) {
    const n = b - a;
    for (let i = 0; i < n; i++) {
      const t = fadeIn ? i / n : 1 - i / n;
      s[a + i] *= t * t;   // curved, sounds smoother than a straight line
    }
  }

  function peakOf(s, from, to) {
    let p = 0;
    for (let i = from; i < to; i++) p = Math.max(p, Math.abs(s[i]));
    return p;
  }

  function normalize(s) {
    const p = peakOf(s, a, b);
    if (p < 0.0005) { toast('That part is silent.'); return false; }
    gain(s, 0.95 / p);
  }

  function gain(s, g) {
    for (let i = a; i < b; i++) s[i] = Math.max(-1, Math.min(1, s[i] * g));
  }

  // Raises or lowers the marked part by a semitone (it gets shorter or longer, like a tape)
  function pitch(s, semitones) {
    const r = Math.pow(2, semitones / 12);
    const part = s.subarray(a, b);
    const n = Math.max(1, Math.round(part.length / r));
    if (s.length - part.length + n > rate * MAX_SECONDS) {
      toast(`Sounds can be up to ${MAX_SECONDS} seconds long.`);
      return false;
    }
    const out = new Float32Array(s.length - part.length + n);
    out.set(s.subarray(0, a));
    for (let i = 0; i < n; i++) {
      const x = i * r;
      const j = Math.floor(x);
      const f = x - j;
      const p0 = part[Math.min(j, part.length - 1)];
      const p1 = part[Math.min(j + 1, part.length - 1)];
      out[a + i] = p0 + (p1 - p0) * f;
    }
    out.set(s.subarray(b), a + n);
    b = a + n;
    return out;
  }

  // ---------- Playing ----------

  function play(from) {
    stop();
    if (!samples || !samples.length) return;
    const ctx = opts.ctx();
    const buf = ctx.createBuffer(1, samples.length, rate);
    buf.copyToChannel(samples, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    // Plays the marked part (or from a clicked spot to the end of the marked part)
    const start = from !== undefined && from >= a && from < b ? from : a;
    const end = b > a ? b : samples.length;
    if (loop && b > a) {
      src.loop = true;
      src.loopStart = a / rate;
      src.loopEnd = b / rate;
      src.start(0, start / rate);
    } else {
      src.start(0, start / rate, (end - start) / rate);
    }
    const p = { src, ctx, startedAt: ctx.currentTime, from: start, loop: src.loop };
    player = p;
    src.onended = () => { if (player === p) { player = null; playhead = null; refresh(); } };
    refresh();
    animate();
  }

  function stop() {
    if (!player) return;
    const p = player;
    player = null;
    playhead = null;
    try { p.src.stop(); } catch { /* already stopped */ }
    cancelAnimationFrame(raf);
    if (opts) refresh();
  }

  function animate() {
    cancelAnimationFrame(raf);
    const step = () => {
      if (!player) return;
      let pos = player.from + (player.ctx.currentTime - player.startedAt) * rate;
      if (player.loop && pos >= b) pos = a + ((pos - a) % (b - a));
      playhead = pos;
      // Follow the playhead when zoomed in
      if (viewB - viewA < samples.length && (pos > viewB || pos < viewA)) {
        const w = viewB - viewA;
        viewA = Math.max(0, Math.min(samples.length - w, pos - w * 0.1));
        viewB = viewA + w;
      }
      draw();
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }

  // ---------- Pointer on the waveform ----------

  function xOf(sample, width) {
    return ((sample - viewA) / (viewB - viewA)) * width;
  }

  function sampleAt(e) {
    const r = el('edWave').getBoundingClientRect();
    const x = Math.max(0, Math.min(r.width, e.clientX - r.left));
    return Math.round(viewA + (x / r.width) * (viewB - viewA));
  }

  function markerNear(e) {
    const r = el('edWave').getBoundingClientRect();
    const x = e.clientX - r.left;
    const da = Math.abs(x - xOf(a, r.width));
    const db = Math.abs(x - xOf(b, r.width));
    if (Math.min(da, db) > GRAB) return null;
    return da <= db ? 'a' : 'b';
  }

  // Moves a marker to the nearest spot where the wave crosses the middle line, to avoid clicks
  function snapped(pos) {
    if (!snap) return pos;
    const reach = Math.round(rate * 0.004);
    for (let d = 0; d <= reach; d++) {
      for (const p of [pos - d, pos + d]) {
        if (p <= 0 || p >= samples.length) return Math.max(0, Math.min(samples.length, p));
        if ((samples[p - 1] <= 0 && samples[p] >= 0) || (samples[p - 1] >= 0 && samples[p] <= 0)) return p;
      }
    }
    return pos;
  }

  function waveDown(e) {
    if (e.button !== 0) return;
    const wave = el('edWave');
    wave.setPointerCapture(e.pointerId);
    const m = markerNear(e);
    const at = sampleAt(e);
    drag = m ? { what: m } : { what: 'new', from: at, x: e.clientX, moved: false };
  }

  function waveMove(e) {
    if (!drag) {
      const h = markerNear(e);
      if (h !== hover) { hover = h; draw(); }
      el('edWave').style.cursor = h ? 'ew-resize' : 'crosshair';
      return;
    }
    const at = sampleAt(e);
    if (drag.what === 'a') {
      a = Math.min(at, b);
    } else if (drag.what === 'b') {
      b = Math.max(at, a);
    } else if (drag.what === 'new') {
      if (!drag.moved && Math.abs(e.clientX - drag.x) < 4) return;
      drag.moved = true;
      a = Math.min(drag.from, at);
      b = Math.max(drag.from, at);
    }
    refresh();
  }

  function waveUp(e) {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.what === 'new' && !d.moved) {
      // A click: play from there
      play(sampleAt(e));
      return;
    }
    a = snapped(a);
    b = snapped(b);
    if (b < a) b = a;
    if (b - a < 2) { a = 0; b = samples.length; }  // too small to be a part: mark everything
    refresh();
  }

  function waveWheel(e) {
    e.preventDefault();
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      // Scroll sideways
      const w = viewB - viewA;
      const d = ((e.shiftKey ? e.deltaY : e.deltaX) / el('edWave').clientWidth) * w;
      viewA = Math.max(0, Math.min(samples.length - w, viewA + d));
      viewB = viewA + w;
      draw();
    } else {
      zoom(e.deltaY > 0 ? 1.25 : 0.8, sampleAt(e));
    }
  }

  // Zoom by factor (<1 = closer), keeping the sample `around` in the same place
  function zoom(factor, around) {
    const len = samples.length;
    const minW = Math.min(len, 64);
    const w = Math.max(minW, Math.min(len, (viewB - viewA) * factor));
    const t = (around - viewA) / (viewB - viewA);
    viewA = Math.max(0, Math.min(len - w, around - t * w));
    viewB = viewA + w;
    draw();
  }

  function zoomToMarked() {
    if (b - a < 2) return;
    const pad = (b - a) * 0.05;
    viewA = Math.max(0, a - pad);
    viewB = Math.min(samples.length, b + pad);
    draw();
  }

  function centreViewAt(e) {
    const r = el('edOverview').getBoundingClientRect();
    const at = ((e.clientX - r.left) / r.width) * samples.length;
    const w = viewB - viewA;
    viewA = Math.max(0, Math.min(samples.length - w, at - w / 2));
    viewB = viewA + w;
    draw();
  }

  // ---------- Showing ----------

  function secs(n) {
    return (n / rate).toFixed(n / rate < 10 ? 3 : 2) + 's';
  }

  function refresh() {
    if (!opts) return;
    el('edInfo').textContent = `${secs(samples.length)} · ${(rate / 1000).toFixed(1)} kHz`;
    el('edStart').textContent = secs(a);
    el('edEnd').textContent = secs(b);
    el('edLen').textContent = secs(b - a);
    const peak = peakOf(samples, a, b);
    el('edPeak').textContent = peak > 0 ? (20 * Math.log10(peak)).toFixed(1) + ' dB' : '–∞ dB';
    el('edPlay').textContent = player ? '■ Stop' : '▶ Play';
    el('edPlay').classList.toggle('on', !!player);
    el('edLoop').classList.toggle('on', loop);
    el('edSnap').classList.toggle('on', snap);
    el('edUndo').disabled = !undo.length;
    el('edRedo').disabled = !redo.length;
    el('edSave').disabled = !changed;
    const whole = a === 0 && b === samples.length;
    el('edCrop').disabled = whole;
    el('edCut').disabled = whole;
    el('edMarkedLabel').textContent = whole ? 'Whole sound' : 'Marked part';
    draw();
  }

  function fitCanvas(c) {
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth, h = c.clientHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { g, w, h };
  }

  // Draws samples from..to across x0..x0+w, centred on mid with half-height amp
  function drawWave(g, from, to, x0, w, mid, amp, color) {
    const per = (to - from) / w;
    g.fillStyle = color;
    g.strokeStyle = color;
    if (per > 1) {
      // Many samples per pixel: draw the loudest point in each column
      for (let x = 0; x < w; x++) {
        const s = Math.floor(from + x * per);
        const e = Math.min(samples.length, Math.floor(from + (x + 1) * per));
        let lo = 1, hi = -1;
        for (let i = s; i < e; i++) {
          const v = samples[i];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        if (hi < lo) continue;
        const y1 = mid - hi * amp, y2 = mid - lo * amp;
        g.fillRect(x0 + x, y1, 1, Math.max(1, y2 - y1));
      }
    } else {
      // Zoomed right in: a line through each sample, with dots when they're far apart
      g.lineWidth = 1.5;
      g.beginPath();
      const s = Math.max(0, Math.floor(from));
      const e = Math.min(samples.length - 1, Math.ceil(to));
      for (let i = s; i <= e; i++) {
        const x = x0 + (i - from) / per;
        const y = mid - samples[i] * amp;
        i === s ? g.moveTo(x, y) : g.lineTo(x, y);
      }
      g.stroke();
      if (per < 0.12) {
        for (let i = s; i <= e; i++) {
          g.beginPath();
          g.arc(x0 + (i - from) / per, mid - samples[i] * amp, 2.5, 0, Math.PI * 2);
          g.fill();
        }
      }
    }
  }

  function niceStep(secondsPerPx) {
    const want = secondsPerPx * 90;   // a label about every 90px
    for (const s of [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10]) {
      if (s >= want) return s;
    }
    return 10;
  }

  function draw() {
    if (!opts) return;
    const color = opts.color;
    const { g, w, h } = fitCanvas(el('edWave'));
    g.clearRect(0, 0, w, h);
    const top = RULER, waveH = h - RULER;
    const mid = top + waveH / 2;
    const amp = waveH / 2 - 6;

    // Ruler with time labels
    g.fillStyle = '#1a2327';
    g.fillRect(0, 0, w, RULER);
    const step = niceStep((viewB - viewA) / rate / w);
    g.font = '11px "Segoe UI", sans-serif';
    g.textBaseline = 'middle';
    for (let t = Math.ceil(viewA / rate / step) * step; t * rate <= viewB; t += step) {
      const x = Math.round(xOf(t * rate, w)) + 0.5;
      g.fillStyle = 'rgba(255,255,255,0.08)';
      g.fillRect(x, top, 1, waveH);
      g.fillStyle = 'rgba(255,255,255,0.55)';
      g.fillRect(x, RULER - 6, 1, 6);
      const decimals = step < 0.01 ? 3 : step < 0.1 ? 2 : step < 1 ? 1 : 0;
      g.fillText(t.toFixed(decimals) + 's', x + 4, RULER / 2);
    }

    // Level lines: middle, and half way
    g.fillStyle = 'rgba(255,255,255,0.18)';
    g.fillRect(0, Math.round(mid), w, 1);
    g.fillStyle = 'rgba(255,255,255,0.06)';
    g.fillRect(0, Math.round(mid - amp / 2), w, 1);
    g.fillRect(0, Math.round(mid + amp / 2), w, 1);

    // The marked part is lit up
    const xa = xOf(a, w), xb = xOf(b, w);
    g.fillStyle = 'rgba(255,255,255,0.06)';
    g.fillRect(Math.max(0, xa), top, Math.min(w, xb) - Math.max(0, xa), waveH);

    drawWave(g, viewA, viewB, 0, w, mid, amp, color);

    // Outside the marked part is dimmed
    g.fillStyle = 'rgba(15,20,23,0.6)';
    if (xa > 0) g.fillRect(0, top, Math.min(w, xa), waveH);
    if (xb < w) g.fillRect(Math.max(0, xb), top, w - Math.max(0, xb), waveH);

    // Markers, with a flag in the ruler to grab
    for (const [which, x] of [['a', xa], ['b', xb]]) {
      if (x < -GRAB || x > w + GRAB) continue;
      const lit = hover === which || (drag && drag.what === which);
      g.fillStyle = lit ? '#fff' : '#FFD54F';
      g.fillRect(Math.round(x) - 1, 0, 2, h);
      g.beginPath();
      if (which === 'a') { g.moveTo(x, 0); g.lineTo(x + 14, 0); g.lineTo(x + 14, 12); g.lineTo(x, RULER); }
      else { g.moveTo(x, 0); g.lineTo(x - 14, 0); g.lineTo(x - 14, 12); g.lineTo(x, RULER); }
      g.fill();
      g.fillStyle = '#222';
      g.font = 'bold 10px "Segoe UI", sans-serif';
      g.fillText(which === 'a' ? 'S' : 'E', which === 'a' ? x + 4 : x - 11, 7);
    }

    // Playhead
    if (playhead !== null) {
      const x = xOf(playhead, w);
      g.fillStyle = '#fff';
      g.fillRect(Math.round(x), top, 2, waveH);
    }

    drawOverview();
  }

  function drawOverview() {
    const { g, w, h } = fitCanvas(el('edOverview'));
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#1a2327';
    g.fillRect(0, 0, w, h);
    const len = samples.length;
    drawWave(g, 0, len, 0, w, h / 2, h / 2 - 2, opts.color);
    const x = (n) => (n / len) * w;
    g.fillStyle = 'rgba(15,20,23,0.55)';
    g.fillRect(0, 0, x(a), h);
    g.fillRect(x(b), 0, w - x(b), h);
    // The part shown above
    if (viewB - viewA < len) {
      g.strokeStyle = '#fff';
      g.lineWidth = 1.5;
      g.strokeRect(x(viewA) + 0.75, 0.75, Math.max(3, x(viewB) - x(viewA)) - 1.5, h - 1.5);
    }
    if (playhead !== null) {
      g.fillStyle = '#fff';
      g.fillRect(x(playhead), 0, 1, h);
    }
  }

  let flashTimer = 0;
  function flash(msg) {
    const f = el('edFlash');
    f.textContent = msg;
    f.classList.add('show');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => f.classList.remove('show'), 700);
  }

  function toast(msg) {
    flash(msg);
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => el('edFlash').classList.remove('show'), 2200);
  }

  return { open, close, isOpen };
})();
