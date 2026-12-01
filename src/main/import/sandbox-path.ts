import scriptPath from './sandbox/import-sandbox?modulePath'

/**
 * The import sandbox's script: electron-vite builds `sandbox/import-sandbox.ts` as its own
 * self-contained bundle next to the main bundle (in the app's asar when packaged) and this
 * is its absolute path (D-087). Main serves it to the sandbox page; it never runs in main.
 * Kept in its own module so unit tests never load it.
 */
export const IMPORT_SANDBOX_SCRIPT_PATH: string = scriptPath
