import workerPath from './worker/import-worker?modulePath'

/**
 * The import process's script: electron-vite builds `worker/import-worker.ts` as its own
 * self-contained bundle next to the main bundle (in the app's asar when packaged) and this
 * is its absolute path (D-071). Kept in its own module so unit tests never load it.
 */
export const IMPORT_WORKER_PATH: string = workerPath
