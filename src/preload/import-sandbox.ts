import { ipcRenderer } from 'electron'
import { IMPORT_SANDBOX_PORT_CHANNEL, IMPORT_SANDBOX_PORT_MESSAGE } from '@shared/import'

// The import sandbox (D-087) gets no API at all: this preload only hands the page the one
// MessagePort main sends when the page has loaded, then stops listening. The page never
// sees ipcRenderer.
ipcRenderer.once(IMPORT_SANDBOX_PORT_CHANNEL, (event) => {
  window.postMessage(IMPORT_SANDBOX_PORT_MESSAGE, window.location.origin, event.ports)
})
