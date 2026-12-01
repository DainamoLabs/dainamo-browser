/**
 * Entry point of the import sandbox (D-087): the script of a hidden, OS-sandboxed renderer
 * that main starts for one import and closes when it is done, cancelled or the app quits.
 * It parses other browsers' files from bytes main reads and hands over; it has no file
 * system, no network and no Node, and it talks to nothing but the one MessagePort main
 * gives it. scripts/verify-build.ts checks its bundle imports nothing.
 *
 * Built by electron-vite as a separate bundle next to main's (`?modulePath`); it runs in a
 * renderer, so it must use web APIs only (ESLint keeps Node out of this folder).
 */
import { IMPORT_SANDBOX_PORT_MESSAGE } from '@shared/import'
import { serveImportPort, type PortLike } from './port-session'

interface PortEvent {
  readonly data: unknown
  readonly source: unknown
  readonly ports: readonly PortLike[]
}

interface SandboxWindow {
  addEventListener(type: 'message', listener: (event: PortEvent) => void): void
  removeEventListener(type: 'message', listener: (event: PortEvent) => void): void
}

const page = globalThis as unknown as SandboxWindow

const takePort = (event: PortEvent) => {
  // Only the preload (same window) posts here, once, with exactly one port.
  if (event.source !== page || event.data !== IMPORT_SANDBOX_PORT_MESSAGE) return
  const [port] = event.ports
  if (port === undefined || event.ports.length !== 1) return
  page.removeEventListener('message', takePort)
  serveImportPort(port)
}

page.addEventListener('message', takePort)
