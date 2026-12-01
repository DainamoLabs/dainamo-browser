/**
 * About the project: the About section of dainamo://settings and packaging.
 *
 * PLACEHOLDERS — confirm before the first public build (docs/phase-1-plan.md, "Open items"):
 * the bundle/app id and the repository URL were chosen without an owner's confirmation.
 * The app id is defined here and nowhere else: electron-builder.config.ts and the main
 * process (Windows AppUserModelID) import it. Changing it after a release changes the
 * macOS bundle identity (Keychain items, permissions granted in System Settings) and the
 * Windows install identity.
 */
export const APP_ID = 'com.dainamolabs.browser'

export const PROJECT_URL = 'https://github.com/dainamolabs/dainamo-browser'

export const PROJECT_LICENSE = 'MIT License'
