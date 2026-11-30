import { app } from 'electron'
import { parsePlatform } from '@shared/platform'
import type { IpcRouter } from '../router'

export function registerAppHandlers(router: IpcRouter): void {
  router.handle('app:get-info', () => ({
    name: app.getName(),
    version: app.getVersion(),
    platform: parsePlatform(process.platform),
    versions: {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    },
  }))
}
