const COLOR_IDLE = '#37474F';
const COLOR_PLAY = '#2E7D32';
const COLOR_STOP = '#C62828';
const COLOR_PAUSE = '#F9A825';
// One colour per song in "Switch songs" mode (no red or yellow, those mean stop and pause)
const SONG_COLORS = ['#2E7D32', '#1565C0', '#6A1B9A', '#EF6C00', '#00838F', '#AD1457', '#4E342E', '#283593'];

const $ = (id) => document.getElementById(id);
const bigText = $('big');
const subText = $('sub');
const songText = $('song');
const seekBar = $('seek');
const timeText = $('time');
const mainButton = $('main');
const stopPauseButton = $('stopPause');

const audio = new Audio();
let songs = [];        // file paths
let songIndex = 0;
let positions = [];    // where each song left off, for "Switch songs" mode
let ready = false;     // audio has a song loaded
let state = 'IDLE';    // IDLE, PLAYING, STOPPED, PAUSED
let pausedFrom = 'IDLE';
let countdown = 0;
let stopTimer = null;
let tickTimer = null;
let userSeeking = false;

// Settings (seconds)
function loadSetting(key, def) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? def : JSON.parse(v);
  } catch { return def; }
}
let minPlay, maxPlay, restTime, autoRestart, mode, switchPause, startAt, highlights, stopSound, mySounds, padMode;
// Reads the saved settings; anything not saved gets its default
function loadSettings() {
  minPlay = loadSetting('minPlay', 10);
  maxPlay = loadSetting('maxPlay', 30);
  restTime = loadSetting('restTime', 10);
  autoRestart = loadSetting('autoRestart', true);
  mode = loadSetting('mode', 'chairs');  // 'chairs' or 'switch'
  switchPause = loadSetting('switchPause', 3);  // STOP screen between songs, 0 = fade straight over
  // "Switch songs": where each song starts - 'catchy' part, 'random' spot, or 'resume' where it left off
  startAt = loadSetting('startAt', 'catchy');
  // Per song file: { starts: [seconds of the catchy part], mark: seconds chosen by hand }
  highlights = loadSetting('highlights', {});
  // A key of STOP_SOUNDS, 'file:' + one of mySounds, 'random-mine' or 'random-all'
  stopSound = loadSetting('stopSound', 'chime');
  mySounds = loadSetting('mySounds', []);  // the user's own sound files
  // Sound pads: 'oneshot' plays all the way through, 'gate' plays only while held
  padMode = loadSetting('padMode', 'oneshot');
}
loadSettings();

function saveSettings() {
  localStorage.setItem('startAt', JSON.stringify(startAt));
  localStorage.setItem('mode', JSON.stringify(mode));
  localStorage.setItem('switchPause', JSON.stringify(switchPause));
  localStorage.setItem('minPlay', JSON.stringify(minPlay));
  localStorage.setItem('maxPlay', JSON.stringify(maxPlay));
  localStorage.setItem('restTime', JSON.stringify(restTime));
  localStorage.setItem('autoRestart', JSON.stringify(autoRestart));
  localStorage.setItem('stopSound', JSON.stringify(stopSound));
  localStorage.setItem('mySounds', JSON.stringify(mySounds));
}

// ---------- UI ----------

let toastTimer = null;
function toast(msg, ms = 2000) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

const stepperRefreshers = [];  // redraw each stepper's value after a reset to defaults

function stepper(label, get, set, min, max, step) {
  const row = document.createElement('div');
  row.className = 'stepper';
  row.innerHTML = '<span class="name"></span><button>−</button><span class="value"></span><button>+</button>';
  const [minus, plus] = row.querySelectorAll('button');
  const value = row.querySelector('.value');
  row.querySelector('.name').textContent = label;
  const show = () => { value.textContent = get() + ' s'; };
  minus.onclick = () => { set(Math.max(min, get() - step)); show(); saveSettings(); };
  plus.onclick = () => { set(Math.min(max, get() + step)); show(); saveSettings(); };
  show();
  stepperRefreshers.push(show);
  return row;
}

let minRow, maxRow, restRow, pauseRow;

// The desktop layout: library on/off, settings open/closed (both remembered)
function buildLayout() {
  const showLibrary = (on) => {
    $('app').classList.toggle('no-library', !on);
    $('libToggle').classList.toggle('on', on);
    localStorage.setItem('libraryOpen', JSON.stringify(on));
    showPads();
  };
  showLibrary(loadSetting('libraryOpen', true));
  $('libToggle').onclick = () => showLibrary($('app').classList.contains('no-library'));
  const box = $('settingsBox');
  box.open = loadSetting('settingsOpen', true);
  box.addEventListener('toggle', () => localStorage.setItem('settingsOpen', JSON.stringify(box.open)));
  Library.init({ ctx: padAudio, onUse: useOnEmptyPad, toast });
}

function buildUi() {
  window.addEventListener('resize', fitBigText);
  minRow = stepper('', () => minPlay, (v) => { minPlay = v; }, 3, 300, 1);
  maxRow = stepper('', () => maxPlay, (v) => { maxPlay = v; }, 3, 300, 1);
  restRow = stepper('Stop time before restart', () => restTime, (v) => { restTime = v; }, 1, 120, 1);
  pauseRow = stepper('Stop between songs', () => switchPause, (v) => { switchPause = v; }, 0, 60, 1);
  $('steppers').append(minRow, maxRow, restRow, pauseRow);

  $('modeChairs').onclick = () => setMode('chairs');
  $('modeSwitch').onclick = () => setMode('switch');
  showMode();

  const auto = $('auto');
  auto.checked = autoRestart;
  auto.onchange = () => {
    autoRestart = auto.checked;
    saveSettings();
    if (state === 'STOPPED') {
      clearTimeout(tickTimer);
      countdown = restTime;
      if (autoRestart) tickTimer = setTimeout(tick, 1000);
      updateUi();
    }
  };

  showSounds();
  $('sound').onchange = () => { stopSound = $('sound').value; saveSettings(); trySound(); };
  $('trySound').onclick = trySound;
  $('addSounds').onclick = addSounds;
  $('clearSounds').onclick = clearSounds;

  $('startCatchy').onclick = () => setStartAt('catchy');
  $('startRandom').onclick = () => setStartAt('random');
  $('startResume').onclick = () => setStartAt('resume');
  $('mark').onclick = markSpot;
  $('unmark').onclick = unmarkSpot;

  mainButton.onclick = onMainButton;
  stopPauseButton.onclick = onStopPause;
  $('reset').onclick = async () => {
    if (await window.desktop.confirmReset()) resetToDefaults();
  };
  $('pick').onclick = pickMusic;

  seekBar.addEventListener('input', () => {
    userSeeking = true;
    timeText.textContent = formatTime(+seekBar.value) + ' / ' + formatTime(audio.duration);
  });
  seekBar.addEventListener('change', () => {
    userSeeking = false;
    if (ready) audio.currentTime = +seekBar.value;
  });

  // Keep focus off buttons so Space always works the main button.
  document.addEventListener('mousedown', (e) => {
    if (e.target.tagName === 'BUTTON') e.preventDefault();
  });
  document.addEventListener('keydown', (e) => {
    if (Editor.handleKey(e)) return;  // the sound editor uses the keys after a click in it
    if (e.repeat || e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.code === 'Space') {
      e.preventDefault();
      onMainButton();
    } else if (e.key === 'p' || e.key === 'P') {
      e.preventDefault();
      onStopPause();
    } else if (/^[1-8]$/.test(e.key)) {
      e.preventDefault();
      padDown(+e.key - 1);
    }
  });
  document.addEventListener('keyup', (e) => {
    if (/^[1-8]$/.test(e.key)) padUp(+e.key - 1);
  });

  buildPads();
}

function setMode(m) {
  if (m === mode) return;
  mode = m;
  resetGame();
  saveSettings();
  showMode();
  updateUi();
  if (mode === 'switch' && startAt === 'catchy') findCatchyParts();
}

function showMode() {
  const switching = mode === 'switch';
  $('modeChairs').classList.toggle('on', !switching);
  $('modeSwitch').classList.toggle('on', switching);
  minRow.querySelector('.name').textContent = switching ? 'Switch song after at least' : 'Music plays at least';
  maxRow.querySelector('.name').textContent = switching ? 'Switch song after at most' : 'Music plays at most';
  restRow.hidden = switching;
  pauseRow.hidden = !switching;
  $('autoRow').hidden = switching;
  $('startRow').hidden = !switching;
  $('startCatchy').classList.toggle('on', startAt === 'catchy');
  $('startRandom').classList.toggle('on', startAt === 'random');
  $('startResume').classList.toggle('on', startAt === 'resume');
  showMark();
}

function setStartAt(s) {
  startAt = s;
  saveSettings();
  showMode();
  if (startAt === 'catchy') findCatchyParts();
}

// ---------- Catchy parts ----------

let analyzing = null;  // { done, total } while songs are being analyzed

// Analyzes any chosen songs not analyzed yet, one at a time, in the background
async function findCatchyParts() {
  if (analyzing) return;
  const todo = () => songs.filter((p) => !highlights[p] || !highlights[p].starts);
  analyzing = { done: 0, total: todo().length };
  updateUi();
  let path;
  while ((path = todo()[0])) {
    let starts = [];
    try {
      starts = await analyzeSong(path);
    } catch (e) {
      console.error('Could not analyze', path, e);
    }
    // Skip a song that was cleared by a reset while it was being analyzed
    if (songs.includes(path)) {
      highlights[path] = { ...highlights[path], starts };
      try { localStorage.setItem('highlights', JSON.stringify(highlights)); } catch { /* storage full */ }
    }
    // The first song was cued up before its analysis finished: cue it to the catchy part now
    if (path === songs[songIndex] && state === 'IDLE' && ready) audio.currentTime = startPosition(songIndex);
    analyzing.done++;
    updateUi();
  }
  analyzing = null;
  updateUi();
}

async function analyzeSong(path) {
  const bytes = await window.desktop.readFile(path);
  const ctx = new OfflineAudioContext(1, 1, Highlights.RATE);
  const buf = await ctx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  return Highlights.find(toMono(buf), buf.sampleRate).starts;
}

// All channels of an AudioBuffer mixed into one
function toMono(buf) {
  const mono = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const data = buf.getChannelData(c);
    for (let i = 0; i < data.length; i++) mono[i] += data[i] / buf.numberOfChannels;
  }
  return mono;
}

function showMark() {
  const song = songs[songIndex];
  $('markRow').hidden = !(mode === 'switch' && startAt === 'catchy' && ready);
  $('unmark').hidden = !(song && highlights[song] && highlights[song].mark != null);
}

// Sets where the current song starts from now on (just before now, to allow for reaction time)
function markSpot() {
  if (!ready) return;
  const song = songs[songIndex];
  const at = Math.max(0, Math.round((audio.currentTime - 0.3) * 10) / 10);
  highlights[song] = { ...highlights[song], mark: at };
  localStorage.setItem('highlights', JSON.stringify(highlights));
  toast(songTitle(song) + ' will start at ' + formatTime(at));
  updateUi();
}

function unmarkSpot() {
  const song = songs[songIndex];
  if (!highlights[song]) return;
  delete highlights[song].mark;
  localStorage.setItem('highlights', JSON.stringify(highlights));
  toast(songTitle(song) + ' will start at its catchy part');
  updateUi();
}

// Whether the STOP countdown runs by itself ("Switch songs" always moves on)
function autoNext() {
  return mode === 'switch' || autoRestart;
}

// Shrinks the big words (like a long song name) until they fit their box
function fitBigText() {
  bigText.style.fontSize = '';
  let size = parseFloat(getComputedStyle(bigText).fontSize);
  const range = document.createRange();
  range.selectNodeContents(bigText);
  const fits = () => {
    const r = range.getBoundingClientRect();
    return r.height <= bigText.clientHeight - 4 && r.width <= bigText.clientWidth + 1;
  };
  while (size > 14 && !fits()) {
    size -= 2;
    bigText.style.fontSize = size + 'px';
  }
}

function updateUi() {
  window.desktop.keepAwake(state === 'PLAYING' || state === 'STOPPED');
  let bg;
  bigText.classList.remove('title');
  switch (state) {
    case 'PLAYING':
      if (mode === 'switch') {
        bg = SONG_COLORS[songIndex % SONG_COLORS.length];
        bigText.textContent = songTitle(songs[songIndex]);
        bigText.classList.add('title');
      } else {
        bg = COLOR_PLAY;
        bigText.textContent = '🎵 Walk! 🎵';
      }
      subText.textContent = '';
      mainButton.textContent = 'Pause';
      break;
    case 'STOPPED':
      bg = COLOR_STOP;
      bigText.textContent = 'STOP!\n🪑';
      subText.textContent = autoNext()
        ? (mode === 'switch' ? 'Next song in ' : 'Music in ') + countdown + '…'
        : 'Press “Play now” when ready';
      mainButton.textContent = 'Play now';
      break;
    case 'PAUSED':
      bg = COLOR_PAUSE;
      bigText.textContent = 'Paused';
      if (pausedFrom === 'STOPPED' && autoNext()) {
        // Paused during the automatic stop: start the music now, or let the countdown carry on
        subText.textContent = (mode === 'switch' ? 'Next song in ' : 'Music in ') + countdown + ' (paused)';
        mainButton.textContent = 'Play now';
      } else {
        subText.textContent = '';
        mainButton.textContent = 'Resume';
      }
      break;
    default:
      bg = COLOR_IDLE;
      bigText.textContent = 'Istory\nSampuru';
      subText.textContent = songs.length === 0 ? 'Choose music to begin'
        : mode === 'switch' && songs.length < 2 ? 'Choose 2 or more songs' : '';
      mainButton.textContent = 'Start';
  }
  const autoStop = autoNext() && (state === 'STOPPED'
    || (state === 'PAUSED' && pausedFrom === 'STOPPED'));
  stopPauseButton.hidden = !autoStop;
  stopPauseButton.textContent = state === 'PAUSED' ? '▶ Resume' : '⏸ Pause';
  document.body.style.backgroundColor = bg;
  fitBigText();
  songText.textContent = songs.length === 0 ? 'No music chosen'
    : '♪ ' + songName(songs[songIndex]) + (songs.length > 1
      ? '  (' + (songIndex + 1) + '/' + songs.length + ')' : '');
  if (analyzing && mode === 'switch' && startAt === 'catchy') {
    songText.textContent += '  ·  finding catchy parts ' + analyzing.done + '/' + analyzing.total + '…';
  }
  showMark();
  updateProgress();
}

function updateProgress() {
  seekBar.disabled = !ready;
  if (!ready) {
    seekBar.max = 1;
    seekBar.value = 0;
    timeText.textContent = '0:00 / 0:00';
    return;
  }
  const duration = audio.duration || 0;
  if (!userSeeking) {
    seekBar.max = Math.max(duration, 1);
    seekBar.value = audio.currentTime;
  }
  timeText.textContent = formatTime(+seekBar.value) + ' / ' + formatTime(duration);
}

function formatTime(sec) {
  const s = Math.floor(Math.max(sec || 0, 0));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

// ---------- Game logic ----------

function onMainButton() {
  switch (state) {
    case 'IDLE': startPlaying(); break;
    case 'PLAYING': pauseGame(); break;
    case 'PAUSED':
      if (pausedFrom === 'STOPPED' && autoNext()) {
        // "Play now" while the automatic stop is paused
        state = 'STOPPED';
        startPlaying();
      } else {
        resumeGame();
      }
      break;
    case 'STOPPED': startPlaying(); break;
  }
}

// The small Pause button during the automatic stop: holds the countdown without starting the music
function onStopPause() {
  if (stopPauseButton.hidden) return;
  if (state === 'STOPPED') pauseGame();
  else if (state === 'PAUSED') resumeGame();
}

async function startPlaying() {
  if (songs.length === 0) {
    toast('Choose music first');
    pickMusic();
    return;
  }
  if (mode === 'switch' && songs.length < 2) {
    toast('Choose 2 or more songs for “Switch songs”');
    pickMusic();
    return;
  }
  clearTimeout(tickTimer);
  clearTimeout(stopTimer);
  hushStopSound();
  if (mode === 'switch' && state === 'STOPPED') {
    // After the STOP screen, carry on with a different song
    if (!(await preparePlayer(pickNext())) || state !== 'STOPPED') return;
  }
  await preparing;
  if (songs.length === 0) return;  // reset while the song was loading
  if (!ready && !(await preparePlayer(songIndex))) return;
  audio.volume = 1;
  audio.play().catch(() => {});
  state = 'PLAYING';
  scheduleStop();
  updateUi();
}

function scheduleStop() {
  const lo = Math.min(minPlay, maxPlay);
  const hi = Math.max(minPlay, maxPlay);
  // random time in milliseconds between lo and hi seconds
  const ms = lo * 1000 + Math.random() * (hi - lo) * 1000;
  stopTimer = setTimeout(switchTime, ms);
}

// The random moment: stop (musical chairs, or "Switch songs" with a stop), or fade to the next song.
function switchTime() {
  clearTimeout(stopTimer);
  if (mode === 'switch' && switchPause === 0) switchSong();
  else doStop();
}

// A random song other than the current one
function pickNext() {
  let next = Math.floor(Math.random() * (songs.length - 1));
  if (next >= songIndex) next++;
  return next;
}

function savePosition() {
  positions[songIndex] = audio.ended ? 0 : audio.currentTime;
}

// A random spot in the song that leaves enough music to play until the next switch
function randomSpot(duration) {
  const room = duration - Math.max(minPlay, maxPlay) - 2;
  return room > 0 ? Math.random() * room : 0;
}

// Where song i starts in "Switch songs" mode
function startPosition(i) {
  if (startAt === 'resume') return positions[i] || 0;
  const h = highlights[songs[i]];
  if (startAt === 'catchy' && h) {
    if (h.mark != null) return h.mark;
    // One of the places the catchy part is played, picked at random
    if (h.starts && h.starts.length) return h.starts[Math.floor(Math.random() * h.starts.length)];
  }
  return randomSpot(audio.duration);
}

let fadeTimer = null;
let switchId = 0;

function fadeOut(ms) {
  return new Promise((resolve) => {
    const steps = 10;
    let n = 0;
    fadeTimer = setInterval(() => {
      audio.volume = Math.max(0, 1 - ++n / steps);
      if (n >= steps) { clearInterval(fadeTimer); resolve(); }
    }, ms / steps);
  });
}

// Stops a song switch that is part way through (on pause or reset).
function cancelSwitch() {
  clearInterval(fadeTimer);
  switchId++;
}

// "Switch songs" mode: fade out, then carry on with a different song from where it left off.
async function switchSong() {
  clearTimeout(stopTimer);
  const id = ++switchId;
  await fadeOut(400);
  if (id !== switchId) return;
  audio.pause();
  savePosition();
  if (!(await preparePlayer(pickNext())) || id !== switchId) return;
  audio.volume = 1;
  audio.play().catch(() => {});
  scheduleStop();
  updateUi();
}

function doStop() {
  audio.pause();
  if (mode === 'switch') savePosition();
  playStopSound();
  state = 'STOPPED';
  countdown = mode === 'switch' ? switchPause : restTime;
  updateUi();
  if (autoNext()) tickTimer = setTimeout(tick, 1000);
}

function tick() {
  countdown--;
  if (countdown <= 0) {
    startPlaying();
  } else {
    updateUi();
    tickTimer = setTimeout(tick, 1000);
  }
}

function pauseGame() {
  if (state === 'PLAYING') {
    clearTimeout(stopTimer);
    cancelSwitch();
    audio.pause();
  } else if (state === 'STOPPED') {
    clearTimeout(tickTimer);
  }
  pausedFrom = state;
  state = 'PAUSED';
  updateUi();
}

function resumeGame() {
  if (pausedFrom === 'STOPPED') {
    state = 'STOPPED';
    updateUi();
    if (autoNext()) tickTimer = setTimeout(tick, 1000);
  } else {
    startPlaying();
  }
}

function resetGame() {
  hushStopSound();
  clearTimeout(stopTimer);
  clearTimeout(tickTimer);
  cancelSwitch();
  audio.pause();
  if (ready) audio.currentTime = mode === 'switch' && startAt !== 'resume' ? startPosition(songIndex) : 0;
  state = 'IDLE';
  updateUi();
}

// The Reset button: back to how the app is on first install - no music, default settings, no saved spots.
function resetToDefaults() {
  resetGame();
  songs = [];
  songIndex = 0;
  positions = [];
  localStorage.clear();
  loadSettings();
  // Unload the song once any load in progress has finished
  preparing = preparing.then(() => {
    ready = false;
    audio.removeAttribute('src');
    audio.load();
    updateUi();
    return false;
  });
  stepperRefreshers.forEach((show) => show());
  $('auto').checked = autoRestart;
  showSounds();
  cancelRecording();
  Editor.close();
  for (let i = 0; i < Pads.COUNT; i++) stopGate(i);
  pads = [];
  padNames = [];
  window.desktop.padsClear();
  showPads();
  showMode();
  updateUi();
  toast('Reset to defaults');
}

// ---------- Sound pads ----------

const PAD_COLORS = ['#E91E63', '#8E24AA', '#3949AB', '#039BE5', '#00897B', '#7CB342', '#FB8C00', '#6D4C41'];
let pads = [];          // AudioBuffer for each pad, undefined while the pad is empty
let recording = null;   // the pad being recorded: { pad, starting, stream, recorder, started, saving, cancelled }
let padNames = loadSetting('padNames', []);  // what each pad's sound is called, shown on the pad
let padWavesDrawn = [];   // which sound each pad's little waveform was drawn from
let gateSounds = [];      // the sound playing on each gate pad while it is held
let padCtx = null;

function padAudio() {
  padCtx = padCtx || new AudioContext({ latencyHint: 'interactive' });
  if (padCtx.state === 'suspended') padCtx.resume();
  return padCtx;
}

function buildPads() {
  const grid = $('pads');
  for (let i = 0; i < Pads.COUNT; i++) {
    const b = document.createElement('button');
    b.className = 'pad';
    b.innerHTML = '<canvas class="padWave"></canvas><span class="padLabel"></span>'
      + '<span class="padEdit" title="See and edit this sound">✎</span><span class="padName"></span>';
    // Sounds play the moment the pad is pressed (and gate pads stop when it's let go)
    b.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('.padEdit')) { editPad(i); return; }
      padDown(i);
    });
    // Sounds dragged from the library, or sound files from Windows, go onto the pad
    b.addEventListener('dragover', (e) => {
      const types = e.dataTransfer.types;
      if (!types.includes(Library.DRAG_TYPE) && !types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      b.classList.add('drop');
    });
    b.addEventListener('dragleave', () => b.classList.remove('drop'));
    b.addEventListener('drop', (e) => {
      b.classList.remove('drop');
      e.preventDefault();
      dropOnPad(i, e.dataTransfer);
    });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, () => padUp(i));
    // Right-click opens the sound editor
    b.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (pads[i] && !recording) editPad(i);
    });
    grid.append(b);
  }
  window.addEventListener('resize', showPads);  // redraw the little waveforms at the new size
  $('padOneShot').onclick = () => setPadMode('oneshot');
  $('padHold').onclick = () => setPadMode('gate');
  showPads();
}

function setPadMode(m) {
  for (let i = 0; i < Pads.COUNT; i++) stopGate(i);
  padMode = m;
  localStorage.setItem('padMode', JSON.stringify(padMode));
  showPads();
}

function showPads() {
  $('pads').querySelectorAll('.pad').forEach((b, i) => {
    const rec = recording && recording.pad === i ? recording : null;
    b.classList.toggle('rec', !!rec);
    b.classList.toggle('empty', !rec && !pads[i]);
    b.style.backgroundColor = !rec && pads[i] ? PAD_COLORS[i] : '';
    b.querySelector('.padLabel').textContent = rec
      ? (rec.starting ? '…' : rec.saving ? 'Saving…' : '● ' + Math.floor((Date.now() - rec.started) / 1000) + 's')
      : pads[i] ? String(i + 1) : '🎙';
    drawPadWave(b.querySelector('.padWave'), i, rec ? null : pads[i]);
    b.querySelector('.padName').textContent = !rec && pads[i] ? (padNames[i] || '') : '';
    b.classList.toggle('open', Editor.padIndex() === i);
  });
  $('padOneShot').classList.toggle('on', padMode !== 'gate');
  $('padHold').classList.toggle('on', padMode === 'gate');
  $('padsHint').textContent = 'Click 🎙 to record (click again to stop) or drag a sound from the library onto a pad. '
    + (padMode === 'gate' ? 'Pads play only while held.' : 'A click plays the whole sound.')
    + ' Keys 1–8 play the pads.';
}

function setPadName(i, name) {
  padNames[i] = name || '';
  localStorage.setItem('padNames', JSON.stringify(padNames));
}

// A sound dropped on a pad: from the library, or a sound file from Windows
async function dropOnPad(i, data) {
  try {
    const ref = data.getData(Library.DRAG_TYPE);
    if (ref) {
      const sound = await Library.load(JSON.parse(ref));
      await putSoundOnPad(i, sound.buffer, sound.name);
    } else if (data.files.length) {
      const f = data.files[0];
      const decoded = await padAudio().decodeAudioData(await f.arrayBuffer());
      await putSoundOnPad(i, decoded, f.name.replace(/\.[^.]+$/, ''));
    }
  } catch (e) {
    console.error('Dropped sound', e);
    toast("Couldn't use that sound. Try a different file.", 3000);
  }
}

// Double-click in the library: the sound goes on the next empty pad
async function useOnEmptyPad(ref) {
  const i = pads.findIndex((p, k) => k < Pads.COUNT && !p);
  const free = i >= 0 ? i : (pads.length < Pads.COUNT ? pads.length : -1);
  if (free < 0) { toast('All pads have sounds — drag the sound onto the pad to replace.', 3000); return; }
  try {
    const sound = await Library.load(ref);
    await putSoundOnPad(free, sound.buffer, sound.name);
  } catch (e) {
    console.error('Library sound', e);
    toast("Couldn't use that sound.", 3000);
  }
}

// Puts a sound on a pad (asking first if it would replace one), and saves it
async function putSoundOnPad(i, buffer, name) {
  if (recording) return;
  if (pads[i]) {
    const ok = await window.desktop.confirm(`Replace the sound on pad ${i + 1}?`,
      `Pad ${i + 1}${padNames[i] ? ' (“' + padNames[i] + '”)' : ''} will play “${name}” instead.`, 'Replace');
    if (!ok) return;
  }
  const editing = Editor.padIndex() === i;
  if (editing) {
    if (!(await Editor.confirmLeave())) return;
    Editor.close();
  }
  let samples = toMono(buffer);
  const max = 30 * buffer.sampleRate;
  if (samples.length > max) {
    samples = samples.slice(0, max);
    toast('That sound was long, so the pad keeps its first 30 seconds.', 3500);
  }
  const ctx = padAudio();
  const buf = ctx.createBuffer(1, samples.length, buffer.sampleRate);
  buf.copyToChannel(samples, 0);
  stopGate(i);
  pads[i] = buf;
  setPadName(i, name);
  showPads();
  const b = $('pads').children[i];
  b.classList.add('hit');
  setTimeout(() => b.classList.remove('hit'), 200);
  try {
    await window.desktop.padSave(i, Pads.wav(samples, buffer.sampleRate));
  } catch (e) {
    console.error('Saving pad', e);
    toast("Couldn't save that sound. Please try again.", 3000);
  }
  if (editing) editPad(i);
}

// A pad (or number key) pressed: open its menu while editing, else play / record / stop recording
function padDown(i) {
  if (recording) {
    if (recording.pad === i) stopRecording();
    return;
  }
  if (pads[i]) playPad(i);
  else startRecording(i);
}

// A pad (or number key) let go: gate pads stop
function padUp(i) {
  stopGate(i);
}

function playPad(i) {
  const ctx = padAudio();
  const src = ctx.createBufferSource();
  const gain = ctx.createGain();
  src.buffer = pads[i];
  src.connect(gain).connect(ctx.destination);
  src.start();
  if (padMode === 'gate') {
    stopGate(i);
    const sound = { src, gain };
    gateSounds[i] = sound;
    src.onended = () => { if (gateSounds[i] === sound) gateSounds[i] = null; };
  }
  const b = $('pads').children[i];
  b.classList.add('hit');
  setTimeout(() => b.classList.remove('hit'), 120);
}

// Stops a gate pad's sound with a very short fade, so it doesn't click
function stopGate(i) {
  const sound = gateSounds[i];
  if (!sound) return;
  gateSounds[i] = null;
  const t = padCtx.currentTime;
  sound.gain.gain.setValueAtTime(sound.gain.gain.value, t);
  sound.gain.gain.linearRampToValueAtTime(0, t + 0.015);
  sound.src.stop(t + 0.02);
}

// The little waveform drawn faintly across each pad
function drawPadWave(c, i, buf) {
  const w = c.clientWidth, h = c.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  const key = buf ? buf : null;
  if (padWavesDrawn[i] === key && c.width === Math.round(w * dpr)) return;
  padWavesDrawn[i] = key;
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  if (!buf || !w) return;
  const data = buf.getChannelData(0);
  const per = data.length / c.width;
  const mid = c.height / 2, amp = c.height / 2 - 4 * dpr;
  g.fillStyle = 'rgba(255, 255, 255, 0.35)';
  for (let x = 0; x < c.width; x++) {
    let peak = 0;
    const end = Math.min(data.length, Math.floor((x + 1) * per));
    for (let j = Math.floor(x * per); j < end; j++) peak = Math.max(peak, Math.abs(data[j]));
    const y = Math.max(dpr, peak * amp);
    g.fillRect(x, mid - y, 1, y * 2);
  }
}

function deletePad(i) {
  stopGate(i);
  pads[i] = undefined;
  setPadName(i, '');
  window.desktop.padDelete(i);
  showPads();
}

// Shows a pad's sound in the sound editor; saving replaces the pad's sound
async function editPad(i) {
  if (!pads[i] || recording || Editor.padIndex() === i) return;
  if (!(await Editor.confirmLeave())) return;
  Editor.close();
  stopGate(i);
  const buf = pads[i];
  Editor.open({
    title: `Pad ${i + 1}` + (padNames[i] ? ' · ' + padNames[i] : ''),
    color: PAD_COLORS[i],
    ctx: padAudio,
    samples: toMono(buf),
    rate: buf.sampleRate,
    padIndex: i,
    padColors: PAD_COLORS,
    padsFilled: () => Array.from({ length: Pads.COUNT }, (_, p) => !!pads[p]),
    onSlices: (start, sounds) => putSlicesOnPads(start, sounds, buf.sampleRate),
    onRecord: () => { if (!recording) startRecording(i); },
    onDelete: () => deletePad(i),
    onChange: showPads,
    onKeep: async (samples, rate) => {
      const name = (padNames[i] || `Pad ${i + 1} sound`) + '.wav';
      try {
        const saved = await window.desktop.librarySave(name, Pads.wav(samples, rate));
        await Library.refreshMine();
        return saved;
      } catch (e) {
        console.error('Keeping sound', e);
        toast("Couldn't keep that sound. Please try again.", 3000);
        return null;
      }
    },
    onSave: async (samples) => {
      if (!samples.length) {
        toast('That sound was empty, so it was not saved.');
        return;
      }
      const ctx = padAudio();
      const edited = ctx.createBuffer(1, samples.length, buf.sampleRate);
      edited.copyToChannel(samples, 0);
      pads[i] = edited;
      showPads();
      editPad(i);   // keep showing it in the editor
      try {
        await window.desktop.padSave(i, Pads.wav(samples, buf.sampleRate));
        toast('Sound saved');
      } catch (e) {
        console.error('Saving edited pad', e);
        toast("Couldn't save that sound. Please try again.", 3000);
      }
    },
  });
}

// Each slice from the sound editor goes on its own pad, starting at pad `start`
async function putSlicesOnPads(start, sounds, rate) {
  const ctx = padAudio();
  sounds.forEach((s, k) => {
    const p = start + k;
    stopGate(p);
    const buf = ctx.createBuffer(1, s.length, rate);
    buf.copyToChannel(s, 0);
    pads[p] = buf;
    setPadName(p, 'Slice ' + (k + 1));
  });
  showPads();
  // Flash the pads that got slices
  sounds.forEach((_, k) => {
    const b = $('pads').children[start + k];
    setTimeout(() => { b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 180); }, k * 90);
  });
  try {
    for (let k = 0; k < sounds.length; k++) await window.desktop.padSave(start + k, Pads.wav(sounds[k], rate));
    const n = sounds.length;
    toast(n > 1 ? `Slices are on pads ${start + 1}–${start + n}` : `Slice is on pad ${start + 1}`, 2500);
  } catch (e) {
    console.error('Saving slices', e);
    toast("Couldn't save the slices. Please try again.", 3000);
  }
}

async function startRecording(i) {
  const rec = { pad: i, starting: true };
  recording = rec;
  showPads();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      // Raw sound: no echo cancelling (it would cut out the music being recorded)
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch (e) {
    console.error('Microphone', e);
    if (recording === rec) recording = null;
    showPads();
    toast("Couldn't use the microphone. Check that Windows lets apps use it.", 3500);
    return;
  }
  if (rec.cancelled) {
    stream.getTracks().forEach((t) => t.stop());
    return;
  }
  const chunks = [];
  rec.stream = stream;
  rec.recorder = new MediaRecorder(stream);
  rec.recorder.ondataavailable = (e) => chunks.push(e.data);
  rec.recorder.onstop = () => finishRecording(rec, chunks);
  rec.recorder.start();
  rec.started = Date.now();
  rec.starting = false;
  rec.ticker = setInterval(showPads, 250);
  rec.limit = setTimeout(stopRecording, Pads.MAX_SECONDS * 1000);
  showPads();
}

function stopRecording() {
  const rec = recording;
  if (!rec || !rec.recorder || rec.saving) return;
  rec.saving = true;
  clearInterval(rec.ticker);
  clearTimeout(rec.limit);
  rec.recorder.stop();
  showPads();
}

async function finishRecording(rec, chunks) {
  rec.stream.getTracks().forEach((t) => t.stop());
  if (rec.cancelled) return;
  try {
    const ctx = padAudio();
    const decoded = await ctx.decodeAudioData(await new Blob(chunks).arrayBuffer());
    const sound = Pads.tidy(toMono(decoded), decoded.sampleRate);
    if (rec.cancelled) return;
    if (!sound) {
      toast("Didn't hear anything. Try again a bit closer to the microphone.", 3000);
    } else {
      const buf = ctx.createBuffer(1, sound.length, decoded.sampleRate);
      buf.copyToChannel(sound, 0);
      pads[rec.pad] = buf;
      setPadName(rec.pad, 'Recording');
      await window.desktop.padSave(rec.pad, Pads.wav(sound, decoded.sampleRate));
      if (rec.cancelled) window.desktop.padDelete(rec.pad);  // reset while saving
    }
  } catch (e) {
    console.error('Recording', e);
    toast("Couldn't save that sound. Please try again.", 3000);
  }
  if (recording === rec) recording = null;
  showPads();
}

// Throws away a recording in progress (on reset)
function cancelRecording() {
  const rec = recording;
  if (!rec) return;
  rec.cancelled = true;
  clearInterval(rec.ticker);
  clearTimeout(rec.limit);
  if (rec.recorder && rec.recorder.state !== 'inactive') rec.recorder.stop();
  recording = null;
}

async function loadPads() {
  for (let i = 0; i < Pads.COUNT; i++) {
    const bytes = await window.desktop.padLoad(i);
    if (!bytes) continue;
    try {
      pads[i] = await padAudio().decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    } catch (e) {
      console.error('Could not load pad', i + 1, e);
    }
  }
  showPads();
}

// ---------- Stop sounds ----------

let soundCtx = null;

// One bell-like note: fades in quickly, then dies away over `decay` seconds
function note(hz, at, { vol = 0.3, decay = 0.2, len = 1 } = {}) {
  const t = soundCtx.currentTime + at;
  const osc = soundCtx.createOscillator();
  const gain = soundCtx.createGain();
  osc.frequency.value = hz;
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(vol, t + 0.01);
  gain.gain.setTargetAtTime(0, t + 0.01, decay / 3);
  osc.connect(gain).connect(soundCtx.destination);
  osc.start(t);
  osc.stop(t + len);
}

// One jingle bell struck: a few out-of-tune metal tones; the high ones die away first
function jingleBell(hz, at, vol, decay) {
  const t = soundCtx.currentTime + at;
  for (const [ratio, amp] of [[1, 1], [2.32, 0.5], [4.25, 0.25], [6.8, 0.12]]) {
    const osc = soundCtx.createOscillator();
    const gain = soundCtx.createGain();
    osc.frequency.value = hz * ratio;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(vol * amp, t + 0.002);
    gain.gain.setTargetAtTime(0, t + 0.002, decay / (1 + ratio * 0.6));
    osc.connect(gain).connect(soundCtx.destination);
    osc.start(t);
    osc.stop(t + decay * 4);
  }
}

// The rattle of the pellets inside the bells: a short band of hiss
function rattle(at, len, vol) {
  const buf = soundCtx.createBuffer(1, Math.floor(soundCtx.sampleRate * len), soundCtx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / data.length, 2);
  const src = soundCtx.createBufferSource();
  src.buffer = buf;
  const filter = soundCtx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = 8000;
  filter.Q.value = 1.5;
  const gain = soundCtx.createGain();
  gain.gain.value = vol;
  src.connect(filter).connect(gain).connect(soundCtx.destination);
  src.start(soundCtx.currentTime + at);
}

const STOP_SOUNDS = {
  chime: {
    name: 'Chime',
    play() {
      // Soft two-note "ding-dong"
      note(784, 0, { decay: 0.6 });
      note(523, 0.28, { decay: 0.6 });
    },
  },
  sleigh: {
    name: '🛷 Sleigh bells',
    play() {
      // "Jingle - jingle - jingle": a strap of six bells shaken three times; each shake strikes every bell once or twice
      for (const at of [0, 0.35, 0.7]) {
        for (const hz of [1250, 1480, 1700, 1950, 2250, 2600]) {
          const hits = 1 + Math.floor(Math.random() * 2);
          for (let h = 0; h < hits; h++) {
            jingleBell(hz * (0.99 + Math.random() * 0.02), at + Math.random() * 0.08, 0.06 * (0.5 + Math.random() * 0.5), 0.4);
          }
        }
        rattle(at, 0.13, 0.043);
      }
    },
  },
  bell: {
    name: '🔔 Big bell',
    play() {
      // A church bell's mix of tones; the low ones ring longest
      for (const [ratio, vol, decay] of [[0.5, 0.11, 3], [1, 0.14, 2.2], [1.19, 0.07, 1.6], [1.5, 0.05, 1.3], [2, 0.07, 1.1], [2.74, 0.03, 0.8], [3.76, 0.02, 0.6]]) {
        note(196 * ratio, 0, { vol, decay, len: 3.5 });
      }
    },
  },
  jingle: {
    name: '🎶 Jingle Bells tune',
    play() {
      // "Jingle bells, jingle bells, jingle all the way" on bells
      const E = 1318.5, G = 1568, C = 1046.5, D = 1174.7;
      const beat = 0.2;
      let at = 0;
      for (const [hz, beats] of [[E, 1], [E, 1], [E, 2], [E, 1], [E, 1], [E, 2], [E, 1], [G, 1], [C, 1.5], [D, 0.5], [E, 4]]) {
        note(hz, at, { vol: 0.22, decay: 0.5 });
        note(hz * 2, at, { vol: 0.04, decay: 0.2 });
        at += beats * beat;
      }
    },
  },
  sparkle: {
    name: '✨ Magic sparkle',
    play() {
      // Quick rising twinkles
      for (let k = 0; k < 14; k++) {
        note(1500 + k * 180 + Math.random() * 300, k * 0.05, { vol: 0.1, decay: 0.4, len: 0.6 });
      }
    },
  },
};

const sfx = new Audio();  // plays the user's own sound files
let lastSound = null;     // the sound played at the last stop

// Fills the Stop sound menu: the built-in sounds, the user's own, then the random choices
function showSounds() {
  const menu = $('sound');
  menu.replaceChildren();
  for (const [key, s] of Object.entries(STOP_SOUNDS)) menu.add(new Option(s.name, key));
  for (const p of mySounds) menu.add(new Option('🎵 ' + songTitle(p), 'file:' + p));
  if (mySounds.length) menu.add(new Option('🎲 Random: my sounds', 'random-mine'));
  menu.add(new Option('🎲 Random: all sounds', 'random-all'));
  // A sound that is no longer there falls back to the chime
  menu.value = [...menu.options].some((o) => o.value === stopSound) ? stopSound : 'chime';
  $('mySoundsName').textContent = mySounds.length === 0 ? 'My sounds: none'
    : 'My sounds: ' + mySounds.length;
  $('clearSounds').hidden = mySounds.length === 0;
}

async function addSounds() {
  const picked = await window.desktop.chooseSounds();
  if (picked.length === 0) return;
  mySounds = [...new Set([...mySounds, ...picked])];
  // Start with the new sound, or with all of them at random if several were added
  stopSound = picked.length === 1 ? 'file:' + picked[0] : 'random-mine';
  saveSettings();
  showSounds();
}

function clearSounds() {
  mySounds = [];
  if (stopSound.startsWith('file:') || stopSound === 'random-mine') stopSound = 'chime';
  saveSettings();
  showSounds();
}

// The sound for this stop: the chosen one, or a random one (not the same twice in a row)
function pickSound() {
  const mine = mySounds.map((p) => 'file:' + p);
  const choice = $('sound').value;
  const pool = choice === 'random-mine' ? mine
    : choice === 'random-all' ? [...Object.keys(STOP_SOUNDS), ...mine] : [choice];
  const others = pool.length > 1 ? pool.filter((k) => k !== lastSound) : pool;
  return others[Math.floor(Math.random() * others.length)] || 'chime';
}

async function playStopSound() {
  const key = pickSound();
  lastSound = key;
  if (key.startsWith('file:')) {
    sfx.src = await window.desktop.fileUrl(key.slice(5));
    sfx.play().catch(() => {});
    return;
  }
  try {
    soundCtx = soundCtx || new AudioContext();
    STOP_SOUNDS[key].play();
  } catch { /* no sound device */ }
}

// Cuts a long sound file short when the music starts again
function hushStopSound() {
  sfx.pause();
}

function trySound() {
  hushStopSound();
  playStopSound();
}

// ---------- Music ----------

function loadSong(path) {
  return new Promise(async (resolve) => {
    const done = (ok) => {
      audio.removeEventListener('loadedmetadata', onOk);
      audio.removeEventListener('error', onErr);
      resolve(ok);
    };
    const onOk = () => done(true);
    const onErr = () => done(false);
    audio.addEventListener('loadedmetadata', onOk);
    audio.addEventListener('error', onErr);
    audio.src = await window.desktop.fileUrl(path);
    audio.load();
  });
}

// Loads one song at a time, so a Start pressed while a song is loading waits for it.
let preparing = Promise.resolve(false);
function preparePlayer(index) {
  preparing = preparing.then(() => loadPlayer(index));
  return preparing;
}

async function loadPlayer(index) {
  ready = false;
  for (let tries = 0; tries < songs.length; tries++) {
    const i = (index + tries) % songs.length;
    if (await loadSong(songs[i])) {
      songIndex = i;
      ready = true;
      audio.loop = songs.length === 1;
      if (mode === 'switch') audio.currentTime = startPosition(i);
      return true;
    }
  }
  audio.removeAttribute('src');
  toast("Couldn't open the music. Please choose it again.", 3500);
  return false;
}

audio.addEventListener('ended', async () => {
  if (songs.length <= 1) return;
  if (mode === 'switch') {
    if (state === 'PLAYING') switchTime();
    return;
  }
  const wasPlaying = state === 'PLAYING';
  if (await preparePlayer((songIndex + 1) % songs.length) && wasPlaying) {
    audio.play().catch(() => {});
  }
  updateUi();
});

async function pickMusic() {
  const picked = await window.desktop.chooseMusic();
  if (picked.length === 0) return;
  localStorage.setItem('songs', JSON.stringify(picked));

  resetGame();
  songs = picked;
  songIndex = 0;
  positions = [];
  await preparePlayer(0);
  updateUi();
  if (mode === 'switch' && startAt === 'catchy') findCatchyParts();
}

function songName(path) {
  return path.split(/[\\/]/).pop() || 'Song';
}

// File name without the extension, e.g. "Happy.mp3" -> "Happy"
function songTitle(path) {
  return songName(path).replace(/\.[^.]+$/, '');
}

// ---------- Start ----------

songs = loadSetting('songs', []);
buildUi();
buildLayout();
updateUi();
if (songs.length > 0) preparePlayer(0).then(updateUi);
if (mode === 'switch' && startAt === 'catchy') findCatchyParts();
loadPads();
setInterval(updateProgress, 500);
