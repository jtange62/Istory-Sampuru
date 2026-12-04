const { app, BrowserWindow, dialog, ipcMain, powerSaveBlocker, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

let win;
let blockerId = null;

function createWindow() {
  win = new BrowserWindow({
    width: 480,
    height: 820,
    minWidth: 360,
    minHeight: 600,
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

// The sound editor wants a wide window; it goes back to how it was afterwards
let boundsBeforeEditor = null;
ipcMain.on('editor-window', (_e, on) => {
  if (!win || win.isMaximized() || win.isFullScreen()) return;
  if (on && !boundsBeforeEditor) {
    const b = win.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    const width = Math.min(area.width, Math.max(b.width, 1000));
    const height = Math.min(area.height, Math.max(b.height, 700));
    if (width === b.width && height === b.height) return;
    boundsBeforeEditor = b;
    const x = Math.max(area.x, Math.min(b.x - Math.round((width - b.width) / 2), area.x + area.width - width));
    const y = Math.max(area.y, Math.min(b.y, area.y + area.height - height));
    win.setBounds({ x, y, width, height }, true);
  } else if (!on && boundsBeforeEditor) {
    win.setBounds(boundsBeforeEditor, true);
    boundsBeforeEditor = null;
  }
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
