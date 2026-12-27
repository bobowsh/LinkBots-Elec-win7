// The selection window's bridge: the captured frame going in, the dragged
// rectangle (or a cancel) coming out. The page itself runs sandboxed, so this is
// the only Electron surface it gets.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('companionSelection', {
  /** Subscribe to the captured full-screen frame. Returns an unsubscribe function. */
  onFrame: (listener) => {
    const handler = (_event, payload) => { listener(payload) }
    ipcRenderer.on('companion:selection-frame', handler)
    return () => { ipcRenderer.removeListener('companion:selection-frame', handler) }
  },
  /** Report the dragged rectangle, in this window's CSS pixels, or null to cancel. */
  done: (rect) => { ipcRenderer.send('companion:selection-done', rect) },
})