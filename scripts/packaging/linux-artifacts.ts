// Linux packaging rules (D-036): nothing may start the app with Chromium's sandbox off.

/** Files whose contents decide how the app is launched or installed. */
export function isLaunchFile(path: string): boolean {
  const name = path.split('/').pop() ?? ''
  return (
    name.endsWith('.desktop') ||
    name === 'AppRun' ||
    ['preinst', 'postinst', 'prerm', 'postrm'].includes(name) ||
    name.endsWith('.sh')
  )
}

/** Sandbox-disabling switches as they would appear on a command line. */
const NO_SANDBOX =
  /--(no-sandbox|no-zygote-sandbox|disable-gpu-sandbox|disable-seccomp-filter-sandbox)\b/

/** Problems with the launch files of one artifact (`label`, e.g. the .deb's name). */
export function sandboxFindings(
  label: string,
  files: readonly { readonly path: string; readonly text: string }[],
): string[] {
  return files
    .filter((file) => isLaunchFile(file.path) && NO_SANDBOX.test(file.text))
    .map(
      (file) =>
        `${label}: ${file.path} turns the sandbox off (${NO_SANDBOX.exec(file.text)?.[0] ?? ''})`,
    )
}

/** Artifact types that must not be produced (D-036). */
export function forbiddenArtifact(name: string): string | undefined {
  if (name.endsWith('.AppImage'))
    return `${name}: AppImage is not a supported target (its launcher falls back to --no-sandbox)`
  if (name.endsWith('.snap')) return `${name}: snap is not a supported target`
  return undefined
}
