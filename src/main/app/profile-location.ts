import { join } from 'node:path'

/** Appended to the app name for the profile directory of unpackaged (development) runs. */
export const DEVELOPMENT_PROFILE_SUFFIX = ' Dev'

export interface ProfileLocationInput {
  readonly isPackaged: boolean
  /** `--user-data-dir` was passed (e2e tests, throwaway profiles): it always wins. */
  readonly hasUserDataDirSwitch: boolean
  /** `app.getPath('appData')`, e.g. `~/Library/Application Support` on macOS. */
  readonly appDataDir: string
  /** `app.getName()`: the productName, "Dainamo Browser". */
  readonly appName: string
}

/**
 * The userData directory for an unpackaged run, or undefined to keep Electron's default
 * (D-034). Development runs (`npm run dev`, `electron .`) get their own profile, so they
 * never share one with an installed build: the packaged app encrypts cookies (the
 * EnableCookieEncryption fuse) and a development branch may migrate the schema past what
 * the installed version accepts (D-018).
 */
export function developmentUserDataDir(input: ProfileLocationInput): string | undefined {
  if (input.isPackaged || input.hasUserDataDirSwitch) return undefined
  return join(input.appDataDir, `${input.appName}${DEVELOPMENT_PROFILE_SUFFIX}`)
}
