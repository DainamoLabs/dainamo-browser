/**
 * The sections of dainamo://settings, in navigation order. Each has a deep link
 * (`dainamo://settings/<id>`); the root path shows the first one.
 */
export const SETTINGS_SECTIONS = [
  { id: 'search', label: 'Search engine' },
  { id: 'startup', label: 'On startup' },
  { id: 'newtab', label: 'New tab' },
  { id: 'downloads', label: 'Downloads' },
  { id: 'import', label: 'Import' },
  { id: 'privacy', label: 'Privacy' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'performance', label: 'Performance' },
  { id: 'ai', label: 'AI' },
  { id: 'about', label: 'About' },
] as const

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]['id']

export const DEFAULT_SETTINGS_SECTION: SettingsSectionId = 'search'

/** The section a page path deep-links to (`/privacy`, `/privacy/`); the default otherwise. */
export function sectionFromPath(pathname: string): SettingsSectionId {
  const segment = pathname
    .split('/')
    .find((part) => part !== '')
    ?.toLowerCase()
  return SETTINGS_SECTIONS.find((section) => section.id === segment)?.id ?? DEFAULT_SETTINGS_SECTION
}

export function pathOfSection(id: SettingsSectionId): string {
  return `/${id}`
}
