import { describe, expect, it } from 'vitest'
import { pathOfSection, sectionFromPath, SETTINGS_SECTIONS } from './settings-sections'

describe('settings sections', () => {
  it.each([
    ['/', 'search'],
    ['', 'search'],
    ['/search', 'search'],
    ['/startup', 'startup'],
    ['/privacy/', 'privacy'],
    ['/PRIVACY', 'privacy'],
    ['/about/license', 'about'],
    ['/unknown', 'search'],
    ['/__proto__', 'search'],
  ])('maps %j to %s', (path, section) => {
    expect(sectionFromPath(path)).toBe(section)
  })

  it('round-trips every section through its path', () => {
    for (const { id } of SETTINGS_SECTIONS) expect(sectionFromPath(pathOfSection(id))).toBe(id)
  })
})
