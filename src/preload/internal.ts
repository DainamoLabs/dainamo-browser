/**
 * Preload for tab webContents. It exposes nothing yet. In M1 it will expose the
 * internal-page API, and only when `location.protocol` is `dainamo:`. The main process will
 * still verify the sender of every IPC call regardless (docs/security.md).
 */
export {}
