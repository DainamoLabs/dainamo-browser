import type { WallpaperOutcome } from '@shared/ipc/contract'

/** What to tell the user when choosing or removing a wallpaper did not work. */
export const WALLPAPER_OUTCOME_MESSAGES: Readonly<
  Partial<Record<WallpaperOutcome | 'failed', string>>
> = {
  'too-large': 'That image is too large. Choose one under 15 MB.',
  unsupported: 'That file is not a PNG, JPEG, WebP or AVIF image.',
  failed: 'The wallpaper could not be changed.',
}
