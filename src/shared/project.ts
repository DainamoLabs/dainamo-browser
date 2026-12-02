/**
 * About the project: the About section of dainamo://settings and packaging.
 *
 * PLACEHOLDER — confirm before the first public build (docs/phase-1-plan.md, "Open items"):
 * the bundle/app id was chosen without an owner's confirmation. It is defined here and
 * nowhere else: electron-builder.config.ts and the main process (Windows AppUserModelID)
 * import it. Changing it after a release changes the macOS bundle identity (Keychain items,
 * permissions granted in System Settings) and the Windows install identity.
 */
export const APP_ID = 'com.dainamolabs.browser'

/** The public repository (also the deb's Homepage field). */
export const PROJECT_URL = 'https://github.com/DainamoLabs/dainamo-browser'

export const PROJECT_LICENSE = 'MIT License'
