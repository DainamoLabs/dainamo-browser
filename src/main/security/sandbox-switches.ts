/**
 * Chromium command-line switches that turn the sandbox off, entirely or for some processes.
 * A packaged build refuses to start with any of them (D-036). Choosing between sandbox
 * mechanisms (`--disable-setuid-sandbox`, `--disable-namespace-sandbox`) is not on the
 * list: Chromium then uses the other mechanism, or fails to start without either.
 */
export const SANDBOX_DISABLING_SWITCHES = [
  'no-sandbox',
  'no-zygote-sandbox',
  'disable-gpu-sandbox',
  'disable-seccomp-filter-sandbox',
] as const

export type SandboxDisablingSwitch = (typeof SANDBOX_DISABLING_SWITCHES)[number]

/**
 * The sandbox-disabling switches a run was started with, if it must refuse them. Unpackaged
 * (development) runs are not checked: the rule is about what users can be made to run.
 */
export function forbiddenSandboxSwitches(
  isPackaged: boolean,
  hasSwitch: (name: string) => boolean,
): SandboxDisablingSwitch[] {
  if (!isPackaged) return []
  return SANDBOX_DISABLING_SWITCHES.filter((name) => hasSwitch(name))
}
