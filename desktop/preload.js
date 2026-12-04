const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  chooseMusic: () => ipcRenderer.invoke('choose-music'),
  chooseSounds: () => ipcRenderer.invoke('choose-sounds'),
  confirmReset: () => ipcRenderer.invoke('confirm-reset'),
  fileUrl: (p) => ipcRenderer.invoke('file-url', p),
  readFile: (p) => ipcRenderer.invoke('read-file', p),
  keepAwake: (on) => ipcRenderer.send('keep-awake', on),
  padLoad: (i) => ipcRenderer.invoke('pad-load', i),
  padSave: (i, bytes) => ipcRenderer.invoke('pad-save', i, bytes),
  padDelete: (i) => ipcRenderer.invoke('pad-delete', i),
  padsClear: () => ipcRenderer.invoke('pads-clear'),
  confirmDeletePad: (name) => ipcRenderer.invoke('confirm-delete-pad', name),
  confirm: (message, detail, ok) => ipcRenderer.invoke('confirm', message, detail, ok),
  confirmDiscard: () => ipcRenderer.invoke('confirm-discard'),
  libraryList: () => ipcRenderer.invoke('library-list'),
  libraryImport: () => ipcRenderer.invoke('library-import'),
  librarySave: (name, bytes) => ipcRenderer.invoke('library-save', name, bytes),
  libraryRead: (name) => ipcRenderer.invoke('library-read', name),
  libraryDelete: (name) => ipcRenderer.invoke('library-delete', name),
  libraryOpenFolder: () => ipcRenderer.invoke('library-open-folder'),
});
