// Stock sounds for the sound library. Every sound is made by the app itself (synthesized),
// so there are no files to ship and nothing to license.
// Stock.render(item) gives an AudioBuffer (mono, 48 kHz), made once and then remembered.
const Stock = (() => {
  const RATE = 48000;

  // ---------- Building blocks (all take the OfflineAudioContext `c` and an output node) ----------

  // A gain node whose level jumps to `peak` and dies away (an "envelope")
  function env(c, out, t, { attack = 0.002, peak = 1, decay = 0.3, hold = 0 } = {}) {
    const g = c.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    if (hold) g.gain.setValueAtTime(peak, t + attack + hold);
    g.gain.setTargetAtTime(0, t + attack + hold, decay / 3);
    g.connect(out);
    return g;
  }

  function osc(c, out, type, hz, t, len, glideTo, glideTime) {
    const o = c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(hz, t);
    if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t + (glideTime || len));
    o.connect(out);
    o.start(t);
    o.stop(t + len);
    return o;
  }

  let noiseBuf = null;
  function noise(c, out, t, len) {
    if (!noiseBuf || noiseBuf.sampleRate !== c.sampleRate) {
      noiseBuf = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
      const d = noiseBuf.getChannelData(0);
      let seed = 12345;
      for (let i = 0; i < d.length; i++) {
        seed = (seed * 16807) % 2147483647;
        d[i] = (seed / 2147483647) * 2 - 1;
      }
    }
    const s = c.createBufferSource();
    s.buffer = noiseBuf;
    s.loop = true;
    s.connect(out);
    s.start(t, Math.random() * 1.5);
    s.stop(t + len);
    return s;
  }

  function filter(c, out, type, hz, q = 1) {
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.value = hz;
    f.Q.value = q;
    f.connect(out);
    return f;
  }

  // A struck bar or bell: a few partials (ratio, loudness) that die away, high ones first
  function struck(c, out, hz, t, { partials = [[1, 1], [4, 0.3], [10, 0.08]], decay = 0.6, vol = 0.5, type = 'sine' } = {}) {
    for (const [ratio, amp] of partials) {
      const g = env(c, out, t, { peak: vol * amp, decay: decay / Math.sqrt(ratio) });
      osc(c, g, type, hz * ratio, t, decay * 3 + 0.05);
    }
  }

  const NOTE = { C5: 523.25, D5: 587.33, E5: 659.25, F5: 698.46, G5: 783.99, A5: 880, C6: 1046.5, E6: 1318.5, G6: 1568, A6: 1760 };

  // ---------- The sounds ----------

  const kick = (c, o, t = 0, vol = 1) => {
    const g = env(c, o, t, { peak: vol, decay: 0.45 });
    osc(c, g, 'sine', 150, t, 0.6, 42, 0.18);
    const click = env(c, o, t, { peak: 0.3 * vol, decay: 0.01 });
    noise(c, filter(c, click, 'lowpass', 3000), t, 0.02);
  };
  const snare = (c, o, t = 0, vol = 1) => {
    noise(c, filter(c, env(c, o, t, { peak: 0.7 * vol, decay: 0.18 }), 'bandpass', 1800, 0.7), t, 0.4);
    osc(c, env(c, o, t, { peak: 0.5 * vol, decay: 0.08 }), 'triangle', 190, t, 0.2, 160);
  };
  const clap = (c, o, t = 0, vol = 1) => {
    const bp = filter(c, o, 'bandpass', 1300, 1.2);
    for (const d of [0, 0.011, 0.022]) noise(c, env(c, bp, t + d, { peak: 0.9 * vol, decay: 0.012 }), t + d, 0.03);
    noise(c, env(c, bp, t + 0.033, { peak: 0.7 * vol, decay: 0.16 }), t + 0.033, 0.4);
  };
  const hat = (c, o, t, decay, vol = 0.5) => {
    noise(c, filter(c, env(c, o, t, { peak: vol, decay }), 'highpass', 7500), t, decay * 3 + 0.05);
  };
  const tom = (c, o, hz, t = 0) => {
    osc(c, env(c, o, t, { peak: 0.9, decay: 0.4 }), 'sine', hz, t, 0.6, hz * 0.65, 0.3);
  };
  const crash = (c, o, t = 0, vol = 0.6) => {
    const g = env(c, o, t, { peak: vol, decay: 1.6 });
    noise(c, filter(c, g, 'highpass', 4500), t, 2.2);
    noise(c, filter(c, g, 'bandpass', 3200, 3), t, 2.2);
  };
  const woodblock = (c, o, hz, t = 0, vol = 0.8) => {
    osc(c, env(c, o, t, { peak: vol, decay: 0.06 }), 'sine', hz, t, 0.15);
    noise(c, filter(c, env(c, o, t, { peak: 0.3 * vol, decay: 0.015 }), 'bandpass', hz * 1.5, 4), t, 0.04);
  };
  const xylo = (c, o, hz, t = 0, vol = 0.6) =>
    struck(c, o, hz, t, { partials: [[1, 1], [3.93, 0.35], [9.8, 0.1]], decay: 0.5, vol });
  const bell = (c, o, hz, t = 0, vol = 0.45, decay = 2.2) =>
    struck(c, o, hz, t, { partials: [[0.5, 0.4], [1, 1], [1.19, 0.5], [1.5, 0.35], [2, 0.3], [2.74, 0.2]], decay, vol });
  const beep = (c, o, hz, t, len, vol = 0.4) => {
    osc(c, env(c, o, t, { attack: 0.005, peak: vol, hold: len, decay: 0.03 }), 'sine', hz, t, len + 0.1);
  };

  const list = [
    // Drums
    { id: 'kick', cat: 'drums', emoji: '🥁', name: 'Kick drum', len: 0.7, make: (c, o) => kick(c, o) },
    { id: 'snare', cat: 'drums', emoji: '🥁', name: 'Snare drum', len: 0.5, make: (c, o) => snare(c, o) },
    { id: 'clap', cat: 'drums', emoji: '👏', name: 'Hand clap', len: 0.5, make: (c, o) => clap(c, o) },
    { id: 'hat', cat: 'drums', emoji: '🎩', name: 'Hi-hat', len: 0.2, make: (c, o) => hat(c, o, 0, 0.05) },
    { id: 'openhat', cat: 'drums', emoji: '🎩', name: 'Open hi-hat', len: 0.8, make: (c, o) => hat(c, o, 0, 0.35) },
    { id: 'tomhi', cat: 'drums', emoji: '🪘', name: 'High tom', len: 0.7, make: (c, o) => tom(c, o, 220) },
    { id: 'tomlo', cat: 'drums', emoji: '🪘', name: 'Low tom', len: 0.8, make: (c, o) => tom(c, o, 110) },
    { id: 'crash', cat: 'drums', emoji: '💥', name: 'Crash cymbal', len: 2.4, make: (c, o) => crash(c, o) },
    { id: 'beat', cat: 'drums', emoji: '🎵', name: 'Simple beat', len: 2.1, make: (c, o) => {
      for (let k = 0; k < 8; k++) {
        const t = k * 0.25;
        hat(c, o, t, 0.05, 0.3);
        if (k % 4 === 0) kick(c, o, t);
        if (k % 4 === 2) snare(c, o, t, 0.8);
      }
    } },

    // Percussion
    { id: 'cowbell', cat: 'perc', emoji: '🔔', name: 'Cowbell', len: 0.6, make: (c, o) => {
      const g = env(c, filter(c, o, 'bandpass', 900, 1.5), 0, { peak: 0.7, decay: 0.35 });
      osc(c, g, 'square', 545, 0, 0.6);
      osc(c, g, 'square', 815, 0, 0.6);
    } },
    { id: 'woodblock', cat: 'perc', emoji: '🪵', name: 'Wood block', len: 0.3, make: (c, o) => woodblock(c, o, 900) },
    { id: 'claves', cat: 'perc', emoji: '🥢', name: 'Claves', len: 0.3, make: (c, o) => woodblock(c, o, 2500, 0, 0.6) },
    { id: 'triangle', cat: 'perc', emoji: '🔺', name: 'Triangle', len: 3, make: (c, o) =>
      struck(c, o, 1900, 0, { partials: [[1, 1], [2.76, 0.4], [5.4, 0.25]], decay: 2.6, vol: 0.3 }) },
    { id: 'tambourine', cat: 'perc', emoji: '🪇', name: 'Tambourine', len: 0.8, make: (c, o) => {
      for (const d of [0, 0.03, 0.05]) {
        noise(c, filter(c, env(c, o, d, { peak: 0.5, decay: 0.25 }), 'bandpass', 8000, 2), d, 0.8);
        osc(c, env(c, o, d, { peak: 0.08, decay: 0.2 }), 'square', 5100 + d * 4000, d, 0.6);
      }
    } },
    { id: 'shaker', cat: 'perc', emoji: '🥚', name: 'Shaker', len: 0.6, make: (c, o) => {
      for (const d of [0, 0.25]) {
        const g = c.createGain();
        g.gain.setValueAtTime(0, d);
        g.gain.linearRampToValueAtTime(0.5, d + 0.08);
        g.gain.linearRampToValueAtTime(0, d + 0.2);
        g.connect(o);
        noise(c, filter(c, g, 'bandpass', 6500, 1.5), d, 0.25);
      }
    } },
    { id: 'ticktock', cat: 'perc', emoji: '🕰️', name: 'Tick-tock', len: 2.1, make: (c, o) => {
      for (let k = 0; k < 4; k++) woodblock(c, o, k % 2 ? 700 : 1000, k * 0.5, 0.7);
    } },

    // Notes and chimes
    ...[['C5', 'C'], ['D5', 'D'], ['E5', 'E'], ['G5', 'G'], ['A5', 'A'], ['C6', 'high C']].map(([n, label]) => (
      { id: 'xylo' + n, cat: 'notes', emoji: '🎹', name: `Xylophone ${label}`, len: 1.2, make: (c, o) => xylo(c, o, NOTE[n]) })),
    { id: 'scaleup', cat: 'notes', emoji: '🪜', name: 'Xylophone up', len: 1.8, make: (c, o) => {
      ['C5', 'D5', 'E5', 'F5', 'G5', 'A5', 'C6'].forEach((n, k) => xylo(c, o, NOTE[n], k * 0.12, 0.5));
    } },
    { id: 'scaledown', cat: 'notes', emoji: '🪜', name: 'Xylophone down', len: 1.8, make: (c, o) => {
      ['C6', 'A5', 'G5', 'F5', 'E5', 'D5', 'C5'].forEach((n, k) => xylo(c, o, NOTE[n], k * 0.12, 0.5));
    } },
    { id: 'bell', cat: 'notes', emoji: '🔔', name: 'Bell', len: 3, make: (c, o) => bell(c, o, 660) },
    { id: 'chime', cat: 'notes', emoji: '🎐', name: 'Wind chimes', len: 3.5, make: (c, o) => {
      [1568, 1975, 2349, 1760, 2093, 1568, 2637].forEach((hz, k) => bell(c, o, hz, k * 0.17 + Math.sin(k) * 0.03, 0.16, 1.8));
    } },
    { id: 'musicbox', cat: 'notes', emoji: '🎶', name: 'Music box tune', len: 3, make: (c, o) => {
      ['E6', 'G6', 'A6', 'G6', 'E6', 'C6'].forEach((n, k) =>
        struck(c, o, NOTE[n], k * 0.32, { partials: [[1, 1], [3, 0.2], [5.4, 0.06]], decay: 0.9, vol: 0.4 }));
    } },
    { id: 'tada', cat: 'notes', emoji: '🎺', name: 'Ta-da!', len: 1.8, make: (c, o) => {
      const lp = filter(c, o, 'lowpass', 2600);
      for (const [t, len] of [[0, 0.12], [0.16, 1.1]]) {
        const g = env(c, lp, t, { attack: 0.02, peak: 0.25, hold: len, decay: 0.2 });
        for (const hz of [392, 494, 587, 784]) osc(c, g, 'sawtooth', hz, t, len + 0.4);
      }
    } },
    { id: 'harp', cat: 'notes', emoji: '🪕', name: 'Magic harp', len: 2.2, make: (c, o) => {
      [523, 659, 784, 1047, 1319, 1568, 2093, 2637].forEach((hz, k) =>
        struck(c, o, hz, k * 0.07, { partials: [[1, 1], [2, 0.3]], decay: 1.2, vol: 0.28, type: 'triangle' }));
    } },

    // Fun sounds
    { id: 'boing', cat: 'fun', emoji: '🦘', name: 'Boing', len: 0.9, make: (c, o) => {
      const g = env(c, o, 0, { peak: 0.6, decay: 0.7 });
      const v = osc(c, g, 'sine', 150, 0, 0.9, 420, 0.12);
      const lfo = c.createOscillator();
      const depth = c.createGain();
      lfo.frequency.value = 14;
      depth.gain.value = 60;
      lfo.connect(depth).connect(v.frequency);
      lfo.start(0); lfo.stop(0.9);
    } },
    { id: 'pop', cat: 'fun', emoji: '🫧', name: 'Pop', len: 0.25, make: (c, o) => {
      osc(c, env(c, o, 0, { peak: 0.8, decay: 0.06 }), 'sine', 900, 0, 0.15, 220, 0.06);
    } },
    { id: 'bubbles', cat: 'fun', emoji: '🫧', name: 'Bubbles', len: 1.4, make: (c, o) => {
      [0, 0.17, 0.3, 0.52, 0.66, 0.9, 1.05].forEach((t, k) =>
        osc(c, env(c, o, t, { peak: 0.45, decay: 0.07 }), 'sine', 300 + k * 37, t, 0.12, 1100 + k * 60, 0.08));
    } },
    { id: 'slideup', cat: 'fun', emoji: '⬆️', name: 'Slide whistle up', len: 1, make: (c, o) => {
      const g = env(c, o, 0, { attack: 0.05, peak: 0.4, hold: 0.75, decay: 0.08 });
      osc(c, g, 'sine', 450, 0, 1, 1800, 0.8);
    } },
    { id: 'slidedown', cat: 'fun', emoji: '⬇️', name: 'Slide whistle down', len: 1, make: (c, o) => {
      const g = env(c, o, 0, { attack: 0.05, peak: 0.4, hold: 0.75, decay: 0.08 });
      osc(c, g, 'sine', 1800, 0, 1, 450, 0.8);
    } },
    { id: 'falling', cat: 'fun', emoji: '🪂', name: 'Falling', len: 1.6, make: (c, o) => {
      const g = env(c, o, 0, { attack: 0.02, peak: 0.35, hold: 1.2, decay: 0.15 });
      const v = osc(c, g, 'sine', 1600, 0, 1.6, 180, 1.3);
      const lfo = c.createOscillator();
      const depth = c.createGain();
      lfo.frequency.value = 7;
      depth.gain.value = 25;
      lfo.connect(depth).connect(v.frequency);
      lfo.start(0); lfo.stop(1.6);
    } },
    { id: 'laser', cat: 'fun', emoji: '🔫', name: 'Space laser', len: 0.4, make: (c, o) => {
      osc(c, env(c, filter(c, o, 'lowpass', 4000), 0, { peak: 0.3, decay: 0.25 }), 'square', 1600, 0, 0.35, 120, 0.3);
    } },
    { id: 'zip', cat: 'fun', emoji: '🤐', name: 'Zip', len: 0.4, make: (c, o) => {
      const g = env(c, o, 0, { attack: 0.01, peak: 0.6, hold: 0.2, decay: 0.05 });
      noise(c, filter(c, g, 'bandpass', 3000, 2), 0, 0.3);
      osc(c, env(c, o, 0, { peak: 0.2, hold: 0.2, decay: 0.05 }), 'sawtooth', 200, 0, 0.3, 1200, 0.25);
    } },
    { id: 'honk', cat: 'fun', emoji: '📯', name: 'Bike horn', len: 0.9, make: (c, o) => {
      const bp = filter(c, o, 'bandpass', 1100, 2);
      for (const [t, len] of [[0, 0.18], [0.3, 0.35]]) {
        const g = env(c, bp, t, { attack: 0.01, peak: 0.9, hold: len, decay: 0.05 });
        osc(c, g, 'sawtooth', 420, t, len + 0.1);
        osc(c, g, 'sawtooth', 428, t, len + 0.1);
      }
    } },
    { id: 'siren', cat: 'fun', emoji: '🚨', name: 'Siren', len: 2.2, make: (c, o) => {
      const g = env(c, o, 0, { attack: 0.05, peak: 0.3, hold: 1.9, decay: 0.15 });
      const v = c.createOscillator();
      v.type = 'triangle';
      for (let k = 0; k < 4; k++) {
        v.frequency.setValueAtTime(650, k * 0.5);
        v.frequency.linearRampToValueAtTime(950, k * 0.5 + 0.25);
        v.frequency.linearRampToValueAtTime(650, k * 0.5 + 0.5);
      }
      v.connect(g); v.start(0); v.stop(2.2);
    } },
    { id: 'sparkle', cat: 'fun', emoji: '✨', name: 'Sparkle', len: 1.6, make: (c, o) => {
      for (let k = 0; k < 14; k++) {
        const t = k * 0.06 + (k % 3) * 0.01;
        struck(c, o, 2000 + ((k * 733) % 2200), t, { partials: [[1, 1]], decay: 0.35, vol: 0.18 });
      }
    } },

    // Classroom and games
    { id: 'correct', cat: 'class', emoji: '✅', name: 'Correct!', len: 1.4, make: (c, o) => {
      bell(c, o, NOTE.E6 / 2, 0, 0.35, 1);
      bell(c, o, NOTE.A6 / 2, 0.14, 0.35, 1.2);
    } },
    { id: 'wrong', cat: 'class', emoji: '❌', name: 'Wrong buzzer', len: 0.8, make: (c, o) => {
      const g = env(c, filter(c, o, 'lowpass', 1800), 0, { attack: 0.01, peak: 0.35, hold: 0.55, decay: 0.05 });
      osc(c, g, 'sawtooth', 110, 0, 0.7);
      osc(c, g, 'sawtooth', 116.5, 0, 0.7);
    } },
    { id: 'beep', cat: 'class', emoji: '⏱️', name: 'Countdown beep', len: 0.3, make: (c, o) => beep(c, o, 880, 0, 0.15) },
    { id: 'go', cat: 'class', emoji: '🏁', name: 'Go! beep', len: 0.6, make: (c, o) => beep(c, o, 1760, 0, 0.45) },
    { id: 'countdown', cat: 'class', emoji: '🔢', name: '3, 2, 1, Go!', len: 3.6, make: (c, o) => {
      for (let k = 0; k < 3; k++) beep(c, o, 880, k, 0.15);
      beep(c, o, 1760, 3, 0.45);
    } },
    { id: 'whistle', cat: 'class', emoji: '📣', name: 'Referee whistle', len: 1, make: (c, o) => {
      const g = env(c, o, 0, { attack: 0.02, peak: 0.35, hold: 0.65, decay: 0.06 });
      const v = osc(c, g, 'sine', 2900, 0, 0.85);
      const lfo = c.createOscillator();
      const depth = c.createGain();
      lfo.frequency.value = 38;
      depth.gain.value = 140;
      lfo.connect(depth).connect(v.frequency);
      lfo.start(0); lfo.stop(0.85);
      noise(c, filter(c, env(c, o, 0, { attack: 0.02, peak: 0.12, hold: 0.65, decay: 0.06 }), 'bandpass', 3000, 2), 0, 0.85);
    } },
    { id: 'applause', cat: 'class', emoji: '🙌', name: 'Applause', len: 3.2, make: (c, o) => {
      let seed = 7;
      const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      for (let k = 0; k < 140; k++) {
        const t = rnd() * 2.6;
        const fade = t > 2 ? 1 - (t - 2) / 0.8 : Math.min(1, t * 3 + 0.3);
        const bp = filter(c, o, 'bandpass', 900 + rnd() * 1600, 1.5);
        noise(c, env(c, bp, t, { peak: 0.35 * fade, decay: 0.03 + rnd() * 0.03 }), t, 0.15);
      }
    } },
    { id: 'drumroll', cat: 'class', emoji: '🥁', name: 'Drum roll + crash', len: 4, make: (c, o) => {
      for (let k = 0; k < 40; k++) snare(c, o, k * 0.05, 0.25 + 0.5 * (k / 40));
      kick(c, o, 2.05);
      crash(c, o, 2.05, 0.7);
    } },
    { id: 'levelup', cat: 'class', emoji: '⭐', name: 'Level up', len: 1.2, make: (c, o) => {
      [523, 659, 784, 1047, 1319].forEach((hz, k) =>
        osc(c, env(c, filter(c, o, 'lowpass', 5000), k * 0.08, { peak: 0.15, hold: k === 4 ? 0.3 : 0.05, decay: 0.15 }),
          'square', hz, k * 0.08, 0.6));
    } },
  ];

  const CATEGORIES = [
    ['drums', '🥁 Drums'], ['perc', '🪇 Percussion'], ['notes', '🎹 Notes'],
    ['fun', '🤪 Fun'], ['class', '🏫 Classroom'],
  ];

  const made = new Map();

  // Makes the sound, then trims silence at the end and sets it to a good loudness
  async function render(item) {
    if (made.has(item.id)) return made.get(item.id);
    const job = (async () => {
      const c = new OfflineAudioContext(1, Math.ceil(item.len * RATE), RATE);
      const master = c.createGain();
      master.connect(c.destination);
      item.make(c, master);
      const buf = await c.startRendering();
      const d = buf.getChannelData(0);
      let peak = 0;
      for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
      let end = d.length;
      while (end > 1 && Math.abs(d[end - 1]) < peak * 0.002) end--;
      const out = new AudioBuffer({ length: Math.max(1, end), sampleRate: RATE, numberOfChannels: 1 });
      const s = d.slice(0, end);
      const gain = peak > 0 ? 0.85 / peak : 1;
      const fade = Math.min(Math.round(RATE * 0.004), s.length >> 1);
      for (let i = 0; i < s.length; i++) {
        s[i] *= gain;
        if (i >= s.length - fade) s[i] *= (s.length - 1 - i) / fade;
      }
      out.copyToChannel(s, 0);
      return out;
    })();
    made.set(item.id, job);
    return job;
  }

  return { list, CATEGORIES, render, byId: (id) => list.find((x) => x.id === id) };
})();
