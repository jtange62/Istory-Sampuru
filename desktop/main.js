const { app, BrowserWindow, dialog, ipcMain, powerSaveBlocker, screen, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

let win;
let blockerId = null;

function createWindow() {
  // A big window on the desktop: game on the left, pads and editor in the middle, library on the right
  const area = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.min(1600, Math.round(area.width * 0.92)),
    height: Math.min(1000, Math.round(area.height * 0.92)),
    minWidth: 1000,
    minHeight: 660,
    backgroundColor: '#37474F',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      // Keep the stop timer and music going while the window is minimized.
      backgroundThrottling: false,
    },
  });
  // The title bar shows the app's name, so a Lab build says "Istory Sampuru Lab"
  win.on('page-title-updated', (e) => e.preventDefault());
  win.setTitle(app.getName());
  win.loadFile(path.join(__dirname, 'index.html'));
}

ipcMain.handle('choose-music', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: 'Choose music',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Audio', extensions: ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac', 'webm'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  return result.canceled ? [] : result.filePaths;
});

ipcMain.handle('choose-sounds', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: 'Add stop sounds',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Audio', extensions: ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac', 'webm'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  return result.canceled ? [] : result.filePaths;
});

ipcMain.handle('confirm-reset', async () => {
  const result = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Reset',
    message: 'Reset everything?',
    detail: 'This clears your chosen music, settings, saved song spots and sound pads. Your music files are not deleted.',
    buttons: ['Reset', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
  });
  return result.response === 0;
});

// Sound pads are saved as pads/pad1.wav ... pad8.wav in the app's settings folder
const padsDir = () => path.join(app.getPath('userData'), 'pads');
function padFile(i) {
  if (!Number.isInteger(i) || i < 0 || i >= 8) throw new Error('No such pad: ' + i);
  return path.join(padsDir(), `pad${i + 1}.wav`);
}
ipcMain.handle('pad-load', async (_e, i) => {
  try { return await fs.promises.readFile(padFile(i)); } catch { return null; }
});
ipcMain.handle('pad-save', async (_e, i, bytes) => {
  await fs.promises.mkdir(padsDir(), { recursive: true });
  await fs.promises.writeFile(padFile(i), Buffer.from(bytes));
});
ipcMain.handle('pad-delete', (_e, i) => fs.promises.rm(padFile(i), { force: true }));
ipcMain.handle('pads-clear', () => fs.promises.rm(padsDir(), { recursive: true, force: true }));
ipcMain.handle('confirm-delete-pad', async (_e, name) => {
  const result = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Delete sound',
    message: `Delete the sound on ${name}?`,
    buttons: ['Delete', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
  });
  return result.response === 0;
});

ipcMain.handle('confirm', async (_e, message, detail, ok) => {
  const result = await dialog.showMessageBox(win, {
    type: 'question',
    title: app.getName(),
    message: String(message),
    detail: String(detail || ''),
    buttons: [String(ok || 'OK'), 'Cancel'],
    defaultId: 0,
    cancelId: 1,
  });
  return result.response === 0;
});

ipcMain.handle('confirm-discard', async () => {
  const result = await dialog.showMessageBox(win, {
    type: 'question',
    title: 'Sound editor',
    message: 'Close without saving?',
    detail: 'Your changes to this sound will be lost.',
    buttons: ['Close without saving', 'Keep editing'],
    defaultId: 1,
    cancelId: 1,
  });
  return result.response === 0;
});

// The sound library's own sounds ("My sounds") live in the library folder in the app's settings folder
const libraryDir = () => path.join(app.getPath('userData'), 'library');
const AUDIO = ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac', 'webm'];
function libraryFile(name) {
  const base = path.basename(String(name));
  if (!base || base !== String(name)) throw new Error('Bad sound name');
  return path.join(libraryDir(), base);
}
// A file name not used yet in the library: "Clap.wav", "Clap (2).wav"...
async function freeName(name) {
  const ext = path.extname(name);
  const stem = path.basename(name, ext).replace(/[<>:"/\|?*]/g, '').trim() || 'Sound';
  for (let k = 1; ; k++) {
    const candidate = stem + (k > 1 ? ` (${k})` : '') + ext;
    try { await fs.promises.access(path.join(libraryDir(), candidate)); } catch { return candidate; }
  }
}
ipcMain.handle('library-list', async () => {
  try {
    const names = await fs.promises.readdir(libraryDir());
    return names.filter((n) => AUDIO.includes(path.extname(n).slice(1).toLowerCase())).sort((x, y) => x.localeCompare(y));
  } catch { return []; }
});
ipcMain.handle('library-import', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: 'Add sounds to the library',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Audio', extensions: AUDIO }, { name: 'All files', extensions: ['*'] }],
  });
  if (result.canceled) return [];
  await fs.promises.mkdir(libraryDir(), { recursive: true });
  const added = [];
  for (const p of result.filePaths) {
    const name = await freeName(path.basename(p));
    await fs.promises.copyFile(p, path.join(libraryDir(), name));
    added.push(name);
  }
  return added;
});
ipcMain.handle('library-save', async (_e, name, bytes) => {
  await fs.promises.mkdir(libraryDir(), { recursive: true });
  const free = await freeName(String(name));
  await fs.promises.writeFile(path.join(libraryDir(), free), Buffer.from(bytes));
  return free;
});
ipcMain.handle('library-read', (_e, name) => fs.promises.readFile(libraryFile(name)));
ipcMain.handle('library-delete', (_e, name) => fs.promises.rm(libraryFile(name), { force: true }));
ipcMain.handle('library-open-folder', async () => {
  await fs.promises.mkdir(libraryDir(), { recursive: true });
  shell.openPath(libraryDir());
});

ipcMain.handle('file-url', (_e, p) => pathToFileURL(p).href);

ipcMain.handle('read-file', (_e, p) => fs.promises.readFile(p));

// Stops the screen and computer from sleeping while a game is running.
ipcMain.on('keep-awake', (_e, on) => {
  if (on && blockerId === null) {
    blockerId = powerSaveBlocker.start('prevent-display-sleep');
  } else if (!on && blockerId !== null) {
    powerSaveBlocker.stop(blockerId);
    blockerId = null;
  }
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
