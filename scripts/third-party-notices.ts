// THIRD_PARTY_NOTICES.md: the licenses of the third-party code bundled into the app (D-088).
// `npm run notices` rewrites it from the packages the last build bundled
// (out/*/.bundled-packages.json, written by scripts/vite/bundled-packages.ts);
// scripts/verify-build.ts fails when the file does not match the build. Electron's and
// Chromium's own licenses ship with Electron (LICENSE, LICENSES.chromium.html).
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { format, resolveConfig } from 'prettier'
import { BUNDLED_PACKAGES_FILE } from './vite/bundled-packages.ts'

const root = join(import.meta.dirname, '..')
export const NOTICES_FILE = 'THIRD_PARTY_NOTICES.md'

/** Bundled code that no module graph shows: Tailwind's base styles go into the CSS. */
const ALSO_BUNDLED: Readonly<Record<string, string>> = {
  tailwindcss: 'Its base styles (preflight) and utilities are compiled into the CSS.',
}

/** Notices a package's own files lack (`@sqlite.org/sqlite-wasm` ships no LICENSE file). */
const EXTRA: Readonly<Record<string, { licenseFile?: string; notes: string }>> = {
  '@sqlite.org/sqlite-wasm': {
    licenseFile: 'resources/licenses/Apache-2.0.txt',
    notes: [
      'The npm package is licensed under the Apache License 2.0 (its `license` field and',
      'README; it ships no LICENSE file, so the license text below is the standard Apache',
      'License 2.0). It contains:',
      '',
      '- **SQLite** and its WebAssembly/JavaScript APIs (https://sqlite.org), in the public',
      '  domain: "The author disclaims copyright to this source code. In place of a legal',
      '  notice, here is a blessing: May you do good and not evil. May you find forgiveness',
      '  for yourself and forgive others. May you share freely, never taking more than you',
      '  give."',
      '- **Emscripten** glue code (https://emscripten.org), under the MIT license and the',
      '  University of Illinois/NCSA Open Source License: Copyright (c) 2010-2014 Emscripten',
      '  authors, see the AUTHORS file of https://github.com/emscripten-core/emscripten.',
    ].join('\n'),
  },
}

/** What MPL-2.0 (section 3.2) asks of an executable form: where the source is. */
const MPL_NOTE = [
  'Bundled unmodified into the app; its Source Code Form is available from the source above',
  '(MPL-2.0, section 3.2) and from the npm registry.',
].join('\n')

/**
 * Data the app ships that is not an npm package: the filter lists the ad and tracker
 * blocker is built from (D-096). Their versions are in resources/filter-lists/lists.json.
 */
const DATA_NOTICES = [
  [
    '## EasyList and EasyPrivacy (filter lists)',
    '',
    'Source: https://easylist.to/ (lists: https://easylist.to/easylist/easylist.txt and',
    'https://easylist.to/easylist/easyprivacy.txt). By The EasyList authors',
    '(https://easylist.to/).',
    '',
    'The lists are dual licensed under the GNU General Public License version 3 and the',
    'Creative Commons Attribution-ShareAlike 3.0 Unported license; Dainamo Browser uses them',
    'under **CC BY-SA 3.0** (https://creativecommons.org/licenses/by-sa/3.0/). Unmodified copies',
    'are kept in `resources/filter-lists/` of the source repository. The app ships them parsed',
    'into its filter engine (`out/main/adblock/engine.bin` in `app.asar`), an adaptation of the',
    'lists that is licensed under the same CC BY-SA 3.0 license. When list updates are turned',
    'on, the app downloads the current lists from the URLs above.',
  ].join('\n'),
]

const LICENSE_FILES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license', 'LICENCE']

interface PackageInfo {
  readonly name: string
  readonly version: string
  readonly license: string
  readonly homepage: string
}

async function packageInfo(name: string): Promise<PackageInfo> {
  const manifest = JSON.parse(
    await readFile(join(root, 'node_modules', name, 'package.json'), 'utf8'),
  ) as {
    version?: string
    license?: string
    homepage?: string
    repository?: string | { url?: string }
  }
  const repository =
    typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url
  return {
    name,
    version: manifest.version ?? 'unknown',
    license: manifest.license ?? 'unknown',
    homepage: manifest.homepage ?? repository ?? `https://www.npmjs.com/package/${name}`,
  }
}

async function licenseText(name: string): Promise<string> {
  const extra = EXTRA[name]?.licenseFile
  if (extra !== undefined) return readFile(join(root, extra), 'utf8')
  for (const file of LICENSE_FILES) {
    try {
      return await readFile(join(root, 'node_modules', name, file), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  throw new Error(`${name} has no license file: add it to EXTRA in scripts/third-party-notices.ts`)
}

/** The packages the last build bundled, from each target's list. */
export async function bundledPackages(outDir = join(root, 'out')): Promise<string[]> {
  const names = new Set<string>(Object.keys(ALSO_BUNDLED))
  for (const target of ['main', 'preload', 'renderer']) {
    const list = JSON.parse(
      await readFile(join(outDir, target, BUNDLED_PACKAGES_FILE), 'utf8'),
    ) as string[]
    for (const name of list) names.add(name)
  }
  return [...names].sort()
}

/** The notices file for `names`, formatted as the repository's Prettier check expects. */
export async function renderNotices(names: readonly string[]): Promise<string> {
  const sections: string[] = []
  for (const name of names) {
    const info = await packageInfo(name)
    const text = (await licenseText(name))
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+$/gm, '')
      .trim()
    const notes = [
      ALSO_BUNDLED[name],
      EXTRA[name]?.notes,
      info.license === 'MPL-2.0' ? MPL_NOTE : undefined,
    ].filter((note): note is string => note !== undefined)
    sections.push(
      [
        `## ${name} ${info.version}`,
        '',
        `License: ${info.license}. Source: ${info.homepage}`,
        ...notes.flatMap((note) => ['', note]),
        '',
        '```text',
        text,
        '```',
      ].join('\n'),
    )
  }
  const text = [
    '# Third-party notices',
    '',
    '<!-- Generated by `npm run notices` from the last build; do not edit by hand. -->',
    '',
    'Dainamo Browser (MIT, see LICENSE) bundles the following third-party code into the app.',
    'Electron and Chromium ship their own licenses with the app (`LICENSE` and',
    '`LICENSES.chromium.html` next to it). Build tools that do not end up in the app are not',
    'listed. Data the app ships (filter lists) follows the packages.',
    '',
    ...sections.flatMap((section) => [section, '']),
    ...DATA_NOTICES.flatMap((section) => [section, '']),
  ].join('\n')
  const path = join(root, NOTICES_FILE)
  return format(text, { ...(await resolveConfig(path)), filepath: path })
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  const text = await renderNotices(await bundledPackages())
  await writeFile(join(root, NOTICES_FILE), text)
  console.log(`Wrote ${NOTICES_FILE}.`)
}
