// The sound library panel: stock sounds made by the app, plus "My sounds" (the user's own files).
// Sounds are dragged onto pads (or double-clicked to go on the next empty pad).
// Library.init({ ctx, onUse }) - ctx() gives the AudioContext for decoding and previews;
// onUse(ref) is called on double-click. Library.load(ref) gives { buffer, name }.
const Library = (() => {
  const DRAG_TYPE = 'application/x-istory-sound';
  const AUDIO = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|webm)$/i;
  const el = (id) => document.getElementById(id);

  let opts = null;
  let category = 'all';
  let query = '';
  let mine = [];                  // file names in My sounds
  const lengths = new Map();      // key -> seconds, once known
  const decoded = new Map();      // my sound name -> Promise<AudioBuffer>
  let preview = null;             // { src, key }

  const keyOf = (ref) => ref.kind + ':' + (ref.id || ref.name);

  function init(o) {
    opts = o;
    const cats = el('libCats');
    for (const [id, label] of [['all', 'All'], ...Stock.CATEGORIES, ['mine', '⭐ My sounds']]) {
      const b = document.createElement('button');
      b.textContent = label;
      b.dataset.cat = id;
      b.onclick = () => { category = id; show(); };
      cats.append(b);
    }
    el('libSearch').addEventListener('input', () => { query = el('libSearch').value.trim().toLowerCase(); show(); });
    el('libSearch').addEventListener('keydown', (e) => { if (e.key === 'Escape') { el('libSearch').value = ''; query = ''; show(); } });
    el('libImport').onclick = importFiles;
    el('libFolder').onclick = () => window.desktop.libraryOpenFolder();

    // Sound files dropped from Windows onto the library are added to My sounds
    const lib = el('library');
    lib.addEventListener('dragover', (e) => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      lib.classList.add('drop');
    });
    lib.addEventListener('dragleave', (e) => { if (!lib.contains(e.relatedTarget)) lib.classList.remove('drop'); });
    lib.addEventListener('drop', async (e) => {
      lib.classList.remove('drop');
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      let added = 0;
      for (const f of e.dataTransfer.files) {
        if (!AUDIO.test(f.name)) continue;
        await window.desktop.librarySave(f.name, new Uint8Array(await f.arrayBuffer()));
        added++;
      }
      if (added) { category = 'mine'; await refreshMine(); toastLib(`Added ${added} sound${added > 1 ? 's' : ''} to My sounds`); }
      else toastLib('Those files are not sounds the app can use.');
    });

    show();
    refreshMine();
    // Make the stock sounds in the background, so their lengths show and they play straight away
    (async () => {
      for (const item of Stock.list) {
        const buf = await Stock.render(item);
        lengths.set(keyOf({ kind: 'stock', id: item.id }), buf.duration);
      }
      show();
    })();
  }

  async function refreshMine() {
    mine = await window.desktop.libraryList();
    for (const name of [...decoded.keys()]) if (!mine.includes(name)) decoded.delete(name);
    show();
  }

  async function importFiles() {
    const added = await window.desktop.libraryImport();
    if (!added.length) return;
    category = 'mine';
    await refreshMine();
    toastLib(`Added ${added.length} sound${added.length > 1 ? 's' : ''} to My sounds`);
  }

  function toastLib(msg) {
    if (opts && opts.toast) opts.toast(msg);
  }

  // Loads a library sound: { buffer, name }
  async function load(ref) {
    if (ref.kind === 'stock') {
      const item = Stock.byId(ref.id);
      if (!item) throw new Error('No such sound');
      return { buffer: await Stock.render(item), name: item.name };
    }
    if (!decoded.has(ref.name)) {
      decoded.set(ref.name, (async () => {
        const bytes = await window.desktop.libraryRead(ref.name);
        return opts.ctx().decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      })());
    }
    try {
      const buffer = await decoded.get(ref.name);
      lengths.set(keyOf(ref), buffer.duration);
      return { buffer, name: ref.name.replace(/\.[^.]+$/, '') };
    } catch (e) {
      decoded.delete(ref.name);
      throw e;
    }
  }

  async function play(ref, row) {
    stopPreview();
    let sound;
    try {
      sound = await load(ref);
    } catch (e) {
      console.error('Library sound', e);
      toastLib("Couldn't play that sound.");
      return;
    }
    const ctx = opts.ctx();
    const src = ctx.createBufferSource();
    src.buffer = sound.buffer;
    src.connect(ctx.destination);
    src.start();
    preview = { src, key: keyOf(ref) };
    row.classList.add('playing');
    const len = row.querySelector('.len');
    if (len) len.textContent = secs(sound.buffer.duration);
    src.onended = () => {
      row.classList.remove('playing');
      if (preview && preview.src === src) preview = null;
    };
  }

  function stopPreview() {
    if (!preview) return;
    try { preview.src.stop(); } catch { /* already stopped */ }
    preview = null;
  }

  function secs(s) {
    return s < 10 ? s.toFixed(1) + 's' : Math.round(s) + 's';
  }

  function row(ref, emoji, name) {
    const r = document.createElement('div');
    r.className = 'lib-item';
    r.draggable = true;
    const len = lengths.get(keyOf(ref));
    r.innerHTML = '<span class="emoji"></span><span class="name"></span><span class="len"></span>';
    r.querySelector('.emoji').textContent = emoji;
    r.querySelector('.name').textContent = name;
    r.querySelector('.len').textContent = len ? secs(len) : '';
    r.title = name + ' — click to hear, drag onto a pad';
    r.addEventListener('click', () => play(ref, r));
    r.addEventListener('dblclick', () => opts.onUse(ref));
    r.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ref));
      e.dataTransfer.effectAllowed = 'copy';
    });
    if (ref.kind === 'mine') {
      const del = document.createElement('button');
      del.className = 'del';
      del.textContent = '🗑';
      del.title = 'Remove from My sounds';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!(await window.desktop.confirm(`Remove “${name}” from My sounds?`, 'The sound file is deleted from the library. Pads already using it keep their sound.', 'Remove'))) return;
        await window.desktop.libraryDelete(ref.name);
        await refreshMine();
      });
      r.append(del);
    }
    return r;
  }

  function show() {
    for (const b of el('libCats').children) b.classList.toggle('on', b.dataset.cat === category);
    const list = el('libList');
    list.textContent = '';
    const matches = (name) => !query || name.toLowerCase().includes(query);
    let count = 0;
    for (const [cat, label] of Stock.CATEGORIES) {
      if (category !== 'all' && category !== cat) continue;
      const items = Stock.list.filter((x) => x.cat === cat && matches(x.name));
      if (!items.length) continue;
      if (category === 'all') {
        const g = document.createElement('div');
        g.className = 'lib-group';
        g.textContent = label;
        list.append(g);
      }
      for (const item of items) list.append(row({ kind: 'stock', id: item.id }, item.emoji, item.name));
      count += items.length;
    }
    if (category === 'all' || category === 'mine') {
      const items = mine.filter((n) => matches(n));
      if (category === 'all' && items.length) {
        const g = document.createElement('div');
        g.className = 'lib-group';
        g.textContent = '⭐ My sounds';
        list.insertBefore(g, list.firstChild);
        let at = g.nextSibling;
        for (const n of items) { list.insertBefore(row({ kind: 'mine', name: n }, '⭐', n.replace(/\.[^.]+$/, '')), at); }
      } else {
        for (const n of items) list.append(row({ kind: 'mine', name: n }, '⭐', n.replace(/\.[^.]+$/, '')));
      }
      count += items.length;
      if (category === 'mine' && !mine.length) {
        const e = document.createElement('div');
        e.className = 'lib-empty';
        e.innerHTML = 'No sounds of your own yet.<br>• Click <b>＋ Add my sounds…</b><br>• or drop sound files from Windows here<br>• or press <b>⭐ Keep</b> in the sound editor to keep a pad\'s sound.';
        list.append(e);
        return;
      }
    }
    if (!count) {
      const e = document.createElement('div');
      e.className = 'lib-empty';
      e.textContent = 'No sounds match “' + query + '”.';
      list.append(e);
    }
  }

  return { init, load, refreshMine, DRAG_TYPE, stopPreview };
})();
