// Sample editor: see a pad's sound as a waveform, mark a part of it and change it,
// or slice it into pieces and put each piece on its own pad.
// Editor.open({ title, color, ctx, samples, rate, padIndex, padColors, padsFilled(),
//               onSave(samples), onSlices(startPad, [samples...]), onRecord(), onDelete() })
// Edits are made on a copy, so Cancel leaves the pad as it was.
const Editor = (() => {
  const MAX_UNDO = 40;
  const MAX_SECONDS = 30;           // pitching down makes sounds longer; keep them reasonable
  const PADS = 8;
  const RULER = 22;                 // height of the time ruler at the top of the waveform (CSS px)
  const GRAB = 10;                  // how close (CSS px) the pointer must be to grab a marker
  const el = (id) => document.getElementById(id);

  let opts = null;                  // what open() was given
  let samples = null;               // the sound being edited (mono Float32Array)
  let rate = 48000;
  let mode = 'edit';                // 'edit' or 'slice'
  let a = 0, b = 0;                 // the marked part: samples a (inclusive) to b (exclusive)
  let cuts = [];                    // where the sound is sliced (sorted sample positions)
  let sel = 0;                      // the chosen slice (slice screen)
  let startPad = 0;                 // slice 1 goes on this pad, slice 2 on the next...
  let sensitivity = 0.5;
  let viewA = 0, viewB = 1;         // the part of the sound shown in the big waveform
  let undo = [], redo = [];
  let changed = false;
  let loop = false;
  let snap = true;
  let player = null;                // { src, ctx, startedAt, from, loop }
  let playhead = null;              // sample position of the playhead while playing
  let drag = null;                  // what the pointer is dragging
  let hover = null;                 // 'a', 'b' or a cut number when the pointer is over a marker
  let raf = 0;
  let built = false;
  let keysActive = false;           // the last click was in the editor, so it gets the keyboard

  // ---------- Opening and closing ----------

  function open(o) {
    if (!built) build();
    opts = o;
    samples = Float32Array.from(o.samples);
    rate = o.rate;
    a = 0; b = samples.length;
    cuts = []; sel = 0;
    startPad = o.padIndex || 0;
    viewA = 0; viewB = samples.length;
    undo = []; redo = [];
    changed = false;
    mode = 'edit';
    el('edTitle').textContent = o.title;
    el('editor').style.setProperty('--pad', o.color);
    el('editor').hidden = false;
    el('edEmpty').hidden = true;
    keysActive = true;
    refresh();
    if (o.onChange) o.onChange();
  }

  function isOpen() {
    return !!opts;
  }

  // Closes without saving (also used by Reset)
  function close() {
    if (!opts) return;
    stop();
    const o = opts;
    opts = null;
    samples = null;
    keysActive = false;
    el('editor').hidden = true;
    el('edEmpty').hidden = false;
    if (o.onChange) o.onChange();
  }

  // Before showing a different sound: asks first if there are unsaved changes
  async function confirmLeave() {
    if (!opts || !changed) return true;
    return window.desktop.confirmDiscard();
  }

  function padIndex() {
    return opts ? opts.padIndex : -1;
  }

  async function cancel() {
    if (changed && !(await window.desktop.confirmDiscard())) return;
    close();
  }

  async function save() {
    if (!opts || !changed) return;
    const o = opts;
    const out = Float32Array.from(samples);
    close();
    await o.onSave(out);
  }

  function setMode(m) {
    if (m === mode) return;
    stop();
    mode = m;
    if (mode === 'slice') {
      if (!cuts.length) autoSlice(true);
      syncSel();
    } else {
      a = 0; b = samples.length;
    }
    refresh();
  }

  // ---------- Building the page ----------

  function build() {
    built = true;
    el('edCancel').onclick = cancel;
    el('edSave').onclick = save;
    el('edUndo').onclick = doUndo;
    el('edRedo').onclick = doRedo;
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
    el('edKeep').onclick = async () => {
      if (!opts) return;
      const name = await opts.onKeep(Float32Array.from(samples), rate);
      if (name) flash('Kept in My sounds as “' + name.replace(/\.wav$/, '') + '”', 2000);
    };
    el('edModeEdit').onclick = () => setMode('edit');
    el('edModeSlice').onclick = () => setMode('slice');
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

    // Edit screen
    el('edAll').onclick = () => { a = 0; b = samples.length; refresh(); };
    el('edCrop').onclick = () => edit('Trim', crop);
    el('edCut').onclick = () => edit('Cut out', cut);
    el('edSilence').onclick = () => edit('Silence', (s) => { s.fill(0, a, b); });
    el('edFadeIn').onclick = () => edit('Fade in', (s) => fade(s, true));
    el('edFadeOut').onclick = () => edit('Fade out', (s) => fade(s, false));
    el('edReverse').onclick = () => edit('Reverse', (s) => { s.subarray(a, b).reverse(); });
    el('edNormalize').onclick = () => edit('Max volume', normalize);
    el('edLouder').onclick = () => edit('Louder', (s) => gain(s, 2));
    el('edQuieter').onclick = () => edit('Quieter', (s) => gain(s, 0.5));
    el('edPitchUp').onclick = () => edit('Higher', (s) => pitch(s, 1));
    el('edPitchDown').onclick = () => edit('Lower', (s) => pitch(s, -1));

    // Slice screen
    el('edHits').onclick = () => autoSlice(false);
    el('edSens').value = sensitivity;
    el('edSens').oninput = () => { sensitivity = +el('edSens').value; };
    el('edSens').onchange = () => autoSlice(false);
    for (const n of [2, 4, 8]) el('edEqual' + n).onclick = () => equalSlices(n);
    el('edPlayWhole').onclick = () => (player && player.whole ? stop() : play(0, true));
    el('edMerge').onclick = mergeSelected;
    el('edClearCuts').onclick = () => changeCuts('Slices cleared', () => { cuts = []; });
    el('edSend').onclick = sendToPads;
    const chips = el('edChips');
    for (let p = 0; p < PADS; p++) {
      const c = document.createElement('button');
      c.className = 'ed-chip';
      c.title = `Start the slices on pad ${p + 1}`;
      c.onclick = () => { startPad = p; refresh(); };
      chips.append(c);
    }

    const wave = el('edWave');
    wave.addEventListener('pointerdown', waveDown);
    wave.addEventListener('pointermove', waveMove);
    wave.addEventListener('pointerup', waveUp);
    wave.addEventListener('pointercancel', () => { drag = null; });
    wave.addEventListener('pointerleave', () => { if (!drag) { hover = null; draw(); } });
    wave.addEventListener('wheel', waveWheel, { passive: false });
    wave.addEventListener('dblclick', waveDouble);
    wave.addEventListener('contextmenu', waveRightClick);

    const over = el('edOverview');
    over.addEventListener('pointerdown', (e) => {
      over.setPointerCapture(e.pointerId);
      drag = { what: 'overview' };
      centreViewAt(e);
    });
    over.addEventListener('pointermove', (e) => { if (drag && drag.what === 'overview') centreViewAt(e); });
    over.addEventListener('pointerup', () => { drag = null; });

    // The editor gets the keyboard after a click in it; a click anywhere else gives it back
    document.addEventListener('pointerdown', (e) => { keysActive = !!opts && el('editor').contains(e.target); }, true);
    new ResizeObserver(() => { if (opts) draw(); }).observe(el('edWaveWrap'));
  }

  // Returns true when the editor used the key
  function handleKey(e) {
    if (!opts || !keysActive || (e.target.tagName === 'INPUT' && e.target.type !== 'range')) return false;
    const used = onKey(e);
    return used !== false;
  }

  function onKey(e) {
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) player ? stop() : play();
    } else if (ctrl && key === 'z' && !e.shiftKey) {
      e.preventDefault(); doUndo();
    } else if (ctrl && (key === 'y' || (key === 'z' && e.shiftKey))) {
      e.preventDefault(); doRedo();
    } else if (ctrl && key === 's') {
      e.preventDefault(); save();
    } else if (e.key === 'Escape') {
      e.preventDefault(); cancel();
    } else if (e.key === '+' || e.key === '=') {
      zoom(0.5, (viewA + viewB) / 2);
    } else if (e.key === '-') {
      zoom(2, (viewA + viewB) / 2);
    } else if (mode === 'edit') {
      if (ctrl && key === 'a') {
        e.preventDefault(); a = 0; b = samples.length; refresh();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault(); edit('Cut out', cut);
      } else {
        return false;   // other keys (like 1-8 for the pads) are for the main window
      }
    } else if (mode === 'slice') {
      if (/^[1-8]$/.test(e.key) && !e.repeat) {
        // Number keys play the slices
        e.preventDefault();
        const k = +e.key - 1;
        if (k < slices().length) { sel = k; syncSel(); play(); }
      } else if (key === 's' && !ctrl && !e.repeat) {
        // S while playing: slice right there, in time with the sound
        e.preventDefault();
        if (playhead === null) { flash('Play the sound, then press S on each hit'); return; }
        addCut(Math.round(playhead), true);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault(); mergeSelected();
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        sel = Math.max(0, Math.min(slices().length - 1, sel + (e.key === 'ArrowRight' ? 1 : -1)));
        syncSel(); play();
      } else {
        return false;
      }
    } else {
      return false;
    }
  }

  // ---------- Undo ----------

  function snapshot() {
    return { samples: Float32Array.from(samples), a, b, cuts: cuts.slice(), sel };
  }

  function remember(state) {
    undo.push(state || snapshot());
    if (undo.length > MAX_UNDO) undo.shift();
    redo = [];
    changed = true;
  }

  function doUndo() {
    if (!undo.length) return;
    stop();
    redo.push(snapshot());
    restore(undo.pop());
    flash('Undo');
  }

  function doRedo() {
    if (!redo.length) return;
    stop();
    undo.push(snapshot());
    restore(redo.pop());
    flash('Redo');
  }

  function restore(s) {
    samples = s.samples; a = s.a; b = s.b; cuts = s.cuts; sel = s.sel;
    changed = true;
    if (viewB > samples.length) { viewA = 0; viewB = samples.length; }
    if (mode === 'slice') syncSel();
    refresh();
  }

  // ---------- Editing (edit screen) ----------

  // Runs one change with undo. fn changes the array in place, or returns a new one.
  function edit(name, fn) {
    if (!samples || b <= a) return;
    stop();
    const before = snapshot();
    const oldLength = samples.length;
    const result = fn(samples);
    if (result === false) return;   // nothing done
    if (result instanceof Float32Array) samples = result;
    remember(before);
    a = Math.max(0, Math.min(a, samples.length));
    b = Math.max(a, Math.min(b, samples.length));
    // Slices no longer line up once the sound is a different length
    if (samples.length !== oldLength && cuts.length) { cuts = []; name += ' · slices cleared'; }
    if (viewB > samples.length || viewB - viewA < 16) { viewA = 0; viewB = samples.length; }
    flash(name);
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

  // ---------- Slicing (slice screen) ----------

  const minGap = () => Math.round(rate * 0.02);   // slices are at least 20 ms long

  // [start, end] of every slice
  function slices() {
    const edges = [0, ...cuts, samples.length];
    const out = [];
    for (let i = 0; i < edges.length - 1; i++) out.push([edges[i], edges[i + 1]]);
    return out;
  }

  // The marked part follows the chosen slice
  function syncSel() {
    const list = slices();
    sel = Math.max(0, Math.min(sel, list.length - 1));
    [a, b] = list[sel];
  }

  function sliceAt(pos) {
    let k = 0;
    while (k < cuts.length && pos >= cuts[k]) k++;
    return k;
  }

  // Runs one change to the slices with undo
  function changeCuts(name, fn) {
    stop();
    const before = snapshot();
    if (fn() === false) return;
    cuts.sort((x, y) => x - y);
    remember(before);
    syncSel();
    if (name) flash(name);
    refresh();
  }

  function addCut(pos, live) {
    pos = snapped(pos);
    if (pos < minGap() || pos > samples.length - minGap()) return;
    if (cuts.some((c) => Math.abs(c - pos) < minGap())) return;
    if (cuts.length >= PADS - 1) { toast(`That's ${PADS} slices already — one for each pad.`); return; }
    if (live) {
      // While playing: keep playing, just add the line
      remember();
      cuts.push(pos);
      cuts.sort((x, y) => x - y);
      sel = sliceAt(pos);
      syncSel();
      flash('Slice added');
      refresh();
      return;
    }
    changeCuts('Slice added', () => { cuts.push(pos); sel = sliceAt(pos); });
  }

  function mergeSelected() {
    if (!cuts.length) return;
    // Removes the line at the start of the chosen slice (or after the first slice)
    const k = sel > 0 ? sel - 1 : 0;
    changeCuts('Slices joined', () => { cuts.splice(k, 1); sel = k; });
  }

  function equalSlices(n) {
    changeCuts(`${n} equal slices`, () => {
      cuts = [];
      for (let k = 1; k < n; k++) cuts.push(snapped(Math.round((samples.length * k) / n)));
      sel = 0;
    });
  }

  // Finds the hits (drum hits, claps, syllables...) and slices just before each one
  function autoSlice(quiet) {
    const found = findHits(sensitivity);
    if (quiet) {
      cuts = found;
      sel = 0;
      syncSel();
      flash(found.length ? `Found ${found.length + 1} hits` : 'Double-click the wave to add slices');
      return;
    }
    changeCuts(found.length ? `Found ${found.length + 1} hits` : 'No separate hits found — try more sensitive', () => {
      cuts = found;
      sel = 0;
    });
  }

  function findHits(sens) {
    const hop = Math.max(64, Math.round(rate * 0.005));
    const frames = Math.floor(samples.length / hop);
    if (frames < 4) return [];
    // Loudness of each 5 ms frame, in tenths of decibels (log10 of energy)
    const level = new Float32Array(frames);
    let loudest = 0;
    for (let f = 0; f < frames; f++) {
      let e = 0;
      for (let i = f * hop; i < (f + 1) * hop; i++) e += samples[i] * samples[i];
      e /= hop;
      loudest = Math.max(loudest, e);
      level[f] = Math.log10(e + 1e-10);
    }
    const floor = Math.log10(loudest + 1e-10) - (2.5 + sens * 2);   // ignore very quiet parts
    // How much louder each frame is than the frames just before it
    const jump = new Float32Array(frames);
    for (let f = 4; f < frames; f++) {
      const before = Math.max(level[f - 2], level[f - 3], level[f - 4]);
      jump[f] = level[f] > floor ? level[f] - before : 0;
    }
    const need = 1.4 - sens * 1.15;   // 14 dB jump when not sensitive, 2.5 dB when very sensitive
    const gap = Math.round((rate * (0.12 - sens * 0.07)) / hop);
    const hits = [];
    for (let f = 4; f < frames; f++) {
      if (jump[f] < need) continue;
      let top = true;
      for (let d = -3; d <= 3; d++) if (jump[f + d] > jump[f]) top = false;
      if (top) hits.push({ f, strength: jump[f] });
    }
    // Keep the strongest hits that aren't too close together, at most one per pad
    hits.sort((x, y) => y.strength - x.strength);
    const kept = [];
    for (const h of hits) {
      if (kept.some((k) => Math.abs(k - h.f) < gap)) continue;
      kept.push(h.f);
    }
    const found = kept
      .map((f) => snapped(Math.max(0, (f - 1) * hop)))      // just before the hit
      .filter((p) => p >= minGap() && p <= samples.length - minGap())
      .sort((x, y) => x - y)
      .filter((p, i, all) => i === 0 || p - all[i - 1] >= minGap());
    // If the sound starts with a hit, don't make a near-silent first slice before it
    if (found.length && peakOf(samples, 0, found[0]) < 0.1 * peakOf(samples, 0, samples.length)) found.shift();
    return found.slice(0, PADS - 1);
  }

  // A slice ready to go on a pad: a very short fade at each end so it doesn't click
  function sliceSound([s, e]) {
    const out = samples.slice(s, e);
    const n = Math.min(Math.round(rate * 0.003), out.length >> 1);
    for (let i = 0; i < n; i++) {
      out[i] *= i / n;
      out[out.length - 1 - i] *= i / n;
    }
    return out;
  }

  async function sendToPads() {
    const list = slices();
    const fit = Math.min(list.length, PADS - startPad);
    if (list.length < 2 || !fit) return;
    const targets = Array.from({ length: fit }, (_, k) => startPad + k);
    const filled = opts.padsFilled();
    const replaced = targets.filter((p) => filled[p] && p !== opts.padIndex);
    const lost = changed && !targets.includes(opts.padIndex);
    const notes = [];
    if (replaced.length) notes.push(`Pad${replaced.length > 1 ? 's' : ''} ${replaced.map((p) => p + 1).join(', ')} already ha${replaced.length > 1 ? 've' : 's'} a sound, which will be replaced.`);
    if (targets.includes(opts.padIndex)) notes.push(`This pad (${opts.padIndex + 1}) gets slice ${opts.padIndex - startPad + 1} in place of the whole sound.`);
    if (lost) notes.push('Your other changes to this sound will not be saved.');
    if (fit < list.length) notes.push(`Only ${fit} of the ${list.length} slices fit on the pads.`);
    const range = fit > 1 ? `pads ${startPad + 1}–${startPad + fit}` : `pad ${startPad + 1}`;
    if (notes.length && !(await window.desktop.confirm(`Put the slices on ${range}?`, notes.join('\n'), 'Put on pads'))) return;
    const sounds = list.slice(0, fit).map(sliceSound);
    const o = opts;
    close();
    await o.onSlices(startPad, sounds);
  }

  // ---------- Playing ----------

  // Plays the marked part (or slice) from `from`; whole = the entire sound
  function play(from, whole) {
    stop();
    if (!samples || !samples.length) return;
    const ctx = opts.ctx();
    const buf = ctx.createBuffer(1, samples.length, rate);
    buf.copyToChannel(samples, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    const lo = whole ? 0 : a;
    const hi = whole ? samples.length : (b > a ? b : samples.length);
    const start = from !== undefined && from >= lo && from < hi ? from : lo;
    if (loop && !whole && b > a) {
      src.loop = true;
      src.loopStart = a / rate;
      src.loopEnd = b / rate;
      src.start(0, start / rate);
    } else {
      src.start(0, start / rate, (hi - start) / rate);
    }
    const p = { src, ctx, startedAt: ctx.currentTime, from: start, loop: src.loop, whole: !!whole };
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

  function pointerX(e) {
    return e.clientX - el('edWave').getBoundingClientRect().left;
  }

  function sampleAt(e) {
    const r = el('edWave').getBoundingClientRect();
    const x = Math.max(0, Math.min(r.width, e.clientX - r.left));
    return Math.round(viewA + (x / r.width) * (viewB - viewA));
  }

  // The marker under the pointer: 'a' / 'b' on the edit screen, a cut number on the slice screen
  function markerNear(e) {
    const w = el('edWave').clientWidth;
    const x = pointerX(e);
    if (mode === 'slice') {
      let best = null, bestD = GRAB + 1;
      cuts.forEach((c, k) => {
        const d = Math.abs(x - xOf(c, w));
        if (d < bestD) { best = k; bestD = d; }
      });
      return best;
    }
    const da = Math.abs(x - xOf(a, w));
    const db = Math.abs(x - xOf(b, w));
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
    el('edWave').setPointerCapture(e.pointerId);
    const m = markerNear(e);
    const at = sampleAt(e);
    if (mode === 'slice') {
      drag = m !== null ? { what: 'cut', k: m, before: snapshot(), moved: false } : { what: 'pick', x: e.clientX };
      return;
    }
    drag = m ? { what: m } : { what: 'new', from: at, x: e.clientX, moved: false };
  }

  function waveMove(e) {
    if (!drag) {
      const h = markerNear(e);
      if (h !== hover) { hover = h; draw(); }
      el('edWave').style.cursor = h !== null ? 'ew-resize' : mode === 'slice' ? 'pointer' : 'crosshair';
      return;
    }
    const at = sampleAt(e);
    if (drag.what === 'cut') {
      if (!drag.moved) { drag.moved = true; stop(); }
      const lo = (drag.k > 0 ? cuts[drag.k - 1] : 0) + minGap();
      const hi = (drag.k < cuts.length - 1 ? cuts[drag.k + 1] : samples.length) - minGap();
      cuts[drag.k] = Math.max(lo, Math.min(hi, at));
      syncSel();
    } else if (drag.what === 'a') {
      a = Math.min(at, b);
    } else if (drag.what === 'b') {
      b = Math.max(at, a);
    } else if (drag.what === 'new') {
      if (!drag.moved && Math.abs(e.clientX - drag.x) < 4) return;
      drag.moved = true;
      a = Math.min(drag.from, at);
      b = Math.max(drag.from, at);
    } else {
      return;
    }
    refresh();
  }

  function waveUp(e) {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.what === 'pick') {
      // A click on the slice screen: choose that slice and play it
      sel = sliceAt(sampleAt(e));
      syncSel();
      play();
      return;
    }
    if (d.what === 'cut') {
      if (d.moved) {
        cuts[d.k] = snapped(cuts[d.k]);
        remember(d.before);
        syncSel();
        refresh();
      }
      return;
    }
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

  function waveDouble(e) {
    e.preventDefault();
    if (mode === 'slice') {
      if (markerNear(e) === null) addCut(sampleAt(e));
    } else {
      a = 0; b = samples.length;   // mark the whole sound
      refresh();
    }
  }

  function waveRightClick(e) {
    e.preventDefault();
    if (mode !== 'slice') return;
    const k = markerNear(e);
    if (k !== null) changeCuts('Slice line removed', () => { cuts.splice(k, 1); sel = k; });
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

  // The pad colour each slice will go to (grey if it won't fit on the pads)
  function sliceColor(k) {
    const p = startPad + k;
    return p < PADS ? opts.padColors[p] : '#78909C';
  }

  function refresh() {
    if (!opts) return;
    const slicing = mode === 'slice';
    el('edModeEdit').classList.toggle('on', !slicing);
    el('edModeSlice').classList.toggle('on', slicing);
    el('edEditTools').hidden = slicing;
    el('edSliceTools').hidden = !slicing;
    el('edInfo').textContent = `${secs(samples.length)} · ${(rate / 1000).toFixed(1)} kHz`;
    el('edStartLabel').textContent = slicing ? `Slice ${sel + 1} starts` : 'Start';
    el('edStart').textContent = secs(a);
    el('edEnd').textContent = secs(b);
    el('edLen').textContent = secs(b - a);
    const peak = peakOf(samples, a, b);
    el('edPeak').textContent = peak > 0 ? (20 * Math.log10(peak)).toFixed(1) + ' dB' : '–∞ dB';
    const playingPart = player && !player.whole;
    el('edPlay').textContent = playingPart ? '■ Stop' : slicing ? `▶ Slice ${sel + 1}` : '▶ Play';
    el('edPlay').classList.toggle('on', !!playingPart);
    el('edLoop').classList.toggle('on', loop);
    el('edSnap').classList.toggle('on', snap);
    el('edUndo').disabled = !undo.length;
    el('edRedo').disabled = !redo.length;
    el('edSave').disabled = !changed;
    const whole = a === 0 && b === samples.length;
    el('edCrop').disabled = whole;
    el('edCut').disabled = whole;
    el('edMarkedLabel').textContent = whole ? 'Whole sound' : 'Marked part';
    if (slicing) showSliceTools();
    draw();
  }

  function showSliceTools() {
    const list = slices();
    const fit = Math.min(list.length, PADS - startPad);
    el('edPlayWhole').textContent = player && player.whole ? '■ Stop' : '▶ Play all';
    el('edPlayWhole').classList.toggle('on', !!(player && player.whole));
    el('edMerge').disabled = !cuts.length;
    el('edClearCuts').disabled = !cuts.length;
    el('edSliceCount').textContent = list.length === 1 ? 'No slices yet' : `${list.length} slices`;
    const filled = opts.padsFilled();
    [...el('edChips').children].forEach((c, p) => {
      const k = p - startPad;
      const gets = k >= 0 && k < list.length;
      c.classList.toggle('gets', gets);
      c.classList.toggle('start', p === startPad);
      c.style.background = gets ? opts.padColors[p] : '';
      const replaces = gets && filled[p] && p !== opts.padIndex;
      c.innerHTML = `<small>Pad ${p + 1}</small><b>${gets ? '✂ ' + (k + 1) : filled[p] ? '♪' : '–'}</b>`
        + (replaces ? '<i title="Its sound will be replaced">replaces</i>' : '');
    });
    const send = el('edSend');
    send.disabled = list.length < 2;
    send.textContent = list.length < 2
      ? 'Add slices first'
      : `→ Put ${fit} slice${fit > 1 ? 's' : ''} on pad${fit > 1 ? `s ${startPad + 1}–${startPad + fit}` : ` ${startPad + 1}`}`;
    el('edFitNote').textContent = fit < list.length
      ? `Only ${fit} of ${list.length} slices fit from pad ${startPad + 1} — click an earlier pad.`
      : 'Click a pad to choose where slice 1 goes.';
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

  // Draws the wave with each slice in its pad's colour
  function drawSlicedWave(g, from, to, w, top, height, mid, amp, xFor) {
    slices().forEach(([s, e], k) => {
      const x1 = Math.max(0, xFor(s)), x2 = Math.min(w, xFor(e));
      if (x2 <= x1) return;
      g.save();
      g.beginPath();
      g.rect(x1, top, x2 - x1, height);
      g.clip();
      drawWave(g, from, to, 0, w, mid, amp, sliceColor(k));
      g.restore();
    });
  }

  function niceStep(secondsPerPx) {
    const want = secondsPerPx * 90;   // a label about every 90px
    for (const s of [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10]) {
      if (s >= want) return s;
    }
    return 10;
  }

  function flag(g, x, text, color, right) {
    g.fillStyle = color;
    const tw = Math.max(14, g.measureText(text).width + 8);
    g.beginPath();
    if (right) { g.moveTo(x, 0); g.lineTo(x - tw, 0); g.lineTo(x - tw, 13); g.lineTo(x, RULER); }
    else { g.moveTo(x, 0); g.lineTo(x + tw, 0); g.lineTo(x + tw, 13); g.lineTo(x, RULER); }
    g.fill();
    g.fillStyle = '#222';
    g.fillText(text, right ? x - tw + 4 : x + 4, 7);
  }

  function draw() {
    if (!opts) return;
    const slicing = mode === 'slice';
    const { g, w, h } = fitCanvas(el('edWave'));
    g.clearRect(0, 0, w, h);
    const top = RULER, waveH = h - RULER;
    const mid = top + waveH / 2;
    const amp = waveH / 2 - 6;
    const x = (n) => xOf(n, w);

    // Ruler with time labels
    g.fillStyle = '#1a2327';
    g.fillRect(0, 0, w, RULER);
    const step = niceStep((viewB - viewA) / rate / w);
    g.font = '11px "Segoe UI", sans-serif';
    g.textBaseline = 'middle';
    for (let t = Math.ceil(viewA / rate / step) * step; t * rate <= viewB; t += step) {
      const lx = Math.round(x(t * rate)) + 0.5;
      g.fillStyle = 'rgba(255,255,255,0.08)';
      g.fillRect(lx, top, 1, waveH);
      g.fillStyle = 'rgba(255,255,255,0.55)';
      g.fillRect(lx, RULER - 6, 1, 6);
      const decimals = step < 0.01 ? 3 : step < 0.1 ? 2 : step < 1 ? 1 : 0;
      g.fillText(t.toFixed(decimals) + 's', lx + 4, RULER / 2);
    }

    // Level lines: middle, and half way
    g.fillStyle = 'rgba(255,255,255,0.18)';
    g.fillRect(0, Math.round(mid), w, 1);
    g.fillStyle = 'rgba(255,255,255,0.06)';
    g.fillRect(0, Math.round(mid - amp / 2), w, 1);
    g.fillRect(0, Math.round(mid + amp / 2), w, 1);

    // The marked part (or chosen slice) is lit up
    const xa = x(a), xb = x(b);
    g.fillStyle = 'rgba(255,255,255,0.06)';
    g.fillRect(Math.max(0, xa), top, Math.min(w, xb) - Math.max(0, xa), waveH);

    if (slicing) drawSlicedWave(g, viewA, viewB, w, top, waveH, mid, amp, x);
    else drawWave(g, viewA, viewB, 0, w, mid, amp, opts.color);

    // Outside the marked part is dimmed
    g.fillStyle = slicing ? 'rgba(15,20,23,0.45)' : 'rgba(15,20,23,0.6)';
    if (xa > 0) g.fillRect(0, top, Math.min(w, xa), waveH);
    if (xb < w) g.fillRect(Math.max(0, xb), top, w - Math.max(0, xb), waveH);

    g.font = 'bold 10px "Segoe UI", sans-serif';
    if (slicing) {
      // Slice lines, each with a numbered flag to grab
      slices().forEach(([s], k) => {
        const sx = x(s);
        if (sx < -40 || sx > w + GRAB) return;
        const lit = hover === k - 1 || (drag && drag.what === 'cut' && drag.k === k - 1);
        if (k > 0) {
          g.fillStyle = lit ? '#fff' : 'rgba(255,255,255,0.8)';
          g.fillRect(Math.round(sx) - 1, 0, 2, h);
        }
        flag(g, Math.max(0, sx), String(k + 1), lit || k === sel ? '#fff' : sliceColor(k) === '#78909C' ? '#90A4AE' : '#FFD54F');
      });
    } else {
      // Start and end markers, with a flag in the ruler to grab
      for (const [which, mx] of [['a', xa], ['b', xb]]) {
        if (mx < -GRAB || mx > w + GRAB) continue;
        const lit = hover === which || (drag && drag.what === which);
        g.fillStyle = lit ? '#fff' : '#FFD54F';
        g.fillRect(Math.round(mx) - 1, 0, 2, h);
        flag(g, mx, which === 'a' ? 'S' : 'E', lit ? '#fff' : '#FFD54F', which === 'b');
      }
      // Slices made on the slice screen show faintly
      g.fillStyle = 'rgba(255,255,255,0.25)';
      for (const c of cuts) g.fillRect(Math.round(x(c)), top, 1, waveH);
    }

    // Playhead
    if (playhead !== null) {
      g.fillStyle = '#fff';
      g.fillRect(Math.round(x(playhead)), top, 2, waveH);
    }

    drawOverview();
  }

  function drawOverview() {
    const { g, w, h } = fitCanvas(el('edOverview'));
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#1a2327';
    g.fillRect(0, 0, w, h);
    const len = samples.length;
    const x = (n) => (n / len) * w;
    if (mode === 'slice') drawSlicedWave(g, 0, len, w, 0, h, h / 2, h / 2 - 2, x);
    else drawWave(g, 0, len, 0, w, h / 2, h / 2 - 2, opts.color);
    g.fillStyle = 'rgba(15,20,23,0.55)';
    g.fillRect(0, 0, x(a), h);
    g.fillRect(x(b), 0, w - x(b), h);
    g.fillStyle = 'rgba(255,255,255,0.6)';
    for (const c of cuts) g.fillRect(Math.round(x(c)), 0, 1, h);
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
  function flash(msg, ms = 900) {
    const f = el('edFlash');
    f.textContent = msg;
    f.classList.add('show');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => f.classList.remove('show'), ms);
  }

  function toast(msg) {
    flash(msg, 2400);
  }

  return { open, close, isOpen, confirmLeave, padIndex, handleKey };
})();
