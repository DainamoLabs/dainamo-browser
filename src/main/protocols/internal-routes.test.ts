import { describe, expect, it } from 'vitest'
import {
  isWallpaperRequest,
  mimeTypeFor,
  resolveDevProxyUrl,
  resolveFaviconRequest,
  resolveInternalRoute,
} from './internal-routes'

describe('resolveInternalRoute — ui zone', () => {
  it('serves the browser UI document and assets', () => {
    expect(resolveInternalRoute('dainamo://ui/', 'ui')).toEqual({
      kind: 'document',
      file: 'chrome/index.html',
    })
    expect(resolveInternalRoute('dainamo://ui/assets/chrome-Ab12_-x.js', 'ui')).toEqual({
      kind: 'asset',
      file: 'assets/chrome-Ab12_-x.js',
    })
  })

  it('serves the suggestion overlay document (D-040), in the ui zone only', () => {
    expect(resolveInternalRoute('dainamo://ui/suggestions', 'ui')).toEqual({
      kind: 'document',
      file: 'suggestions/index.html',
    })
    expect(resolveInternalRoute('dainamo://ui/suggestions/', 'ui').kind).toBe('not-found')
    expect(resolveInternalRoute('dainamo://ui/suggestions', 'pages').kind).toBe('not-found')
    expect(resolveInternalRoute('dainamo://newtab/suggestions', 'ui').kind).toBe('not-found')
  })

  it('serves nothing for internal page hosts or other paths', () => {
    expect(resolveInternalRoute('dainamo://newtab/', 'ui').kind).toBe('not-found')
    expect(resolveInternalRoute('dainamo://ui/settings', 'ui').kind).toBe('not-found')
  })
})

describe('resolveInternalRoute — pages zone', () => {
  it('serves the internal entry for page routes of known hosts', () => {
    for (const url of [
      'dainamo://newtab/',
      'dainamo://settings/search',
      'dainamo://history/a/b/',
    ]) {
      expect(resolveInternalRoute(url, 'pages')).toEqual({
        kind: 'document',
        file: 'internal/index.html',
      })
    }
  })

  it('never serves the browser UI or unknown hosts', () => {
    expect(resolveInternalRoute('dainamo://ui/', 'pages').kind).toBe('not-found')
    expect(resolveInternalRoute('dainamo://evil/', 'pages').kind).toBe('not-found')
  })

  it('rejects files that are not assets', () => {
    expect(resolveInternalRoute('dainamo://newtab/index.html', 'pages').kind).toBe('not-found')
    expect(resolveInternalRoute('dainamo://newtab/main/index.js', 'pages').kind).toBe('not-found')
  })
})

describe('resolveInternalRoute — hostile input', () => {
  it.each([
    'dainamo://ui/assets/../../main/index.js',
    'dainamo://ui/assets/%2e%2e%2fmain%2findex.js',
    'dainamo://ui/assets/..%2f..%2fpackage.json',
    'dainamo://ui/assets/sub/dir.js',
    'dainamo://ui/assets/.hidden',
    'dainamo://ui/assets/',
    'dainamo://ui:8080/',
    'dainamo://user:pass@ui/',
    'https://ui/',
    'file:///etc/passwd',
    'garbage',
  ])('rejects %s', (url) => {
    expect(resolveInternalRoute(url, 'ui').kind).toBe('not-found')
    expect(resolveInternalRoute(url.replace('//ui', '//newtab'), 'pages').kind).toBe('not-found')
  })
})

describe('resolveDevProxyUrl', () => {
  const dev = 'http://localhost:5173'

  it('maps page routes to the internal entry and passes modules through', () => {
    expect(resolveDevProxyUrl('dainamo://newtab/', dev)).toBe(`${dev}/internal/index.html`)
    expect(resolveDevProxyUrl('dainamo://settings/search', dev)).toBe(`${dev}/internal/index.html`)
    expect(resolveDevProxyUrl('dainamo://newtab/@vite/client', dev)).toBe(`${dev}/@vite/client`)
    expect(resolveDevProxyUrl('dainamo://newtab/internal/main.tsx?t=1', dev)).toBe(
      `${dev}/internal/main.tsx?t=1`,
    )
  })

  it('only passes through the paths internal pages need', () => {
    expect(resolveDevProxyUrl('dainamo://newtab/ui/brand/DainamoMark.tsx', dev)).toBe(
      `${dev}/ui/brand/DainamoMark.tsx`,
    )
    expect(resolveDevProxyUrl('dainamo://newtab/node_modules/.vite/deps/react.js?v=1', dev)).toBe(
      `${dev}/node_modules/.vite/deps/react.js?v=1`,
    )
    for (const path of [
      '/__open-in-editor.x?file=/etc/passwd',
      '/chrome/main.tsx',
      '/package.json',
      '/internal/../../package.json',
    ]) {
      expect(resolveDevProxyUrl(`dainamo://newtab${path}`, dev), path).toBeNull()
    }
    // Dot-less paths are page routes: they get the internal document, never the middleware.
    expect(resolveDevProxyUrl('dainamo://newtab/__open-in-editor?file=x', dev)).toBe(
      `${dev}/internal/index.html`,
    )
  })

  it('refuses unknown hosts and the browser UI host', () => {
    expect(resolveDevProxyUrl('dainamo://ui/', dev)).toBeNull()
    expect(resolveDevProxyUrl('dainamo://evil/x.js', dev)).toBeNull()
    expect(resolveDevProxyUrl('https://newtab/', dev)).toBeNull()
  })
})

describe('mimeTypeFor', () => {
  it('maps known extensions and refuses unknown ones', () => {
    expect(mimeTypeFor('chrome/index.html')).toBe('text/html; charset=utf-8')
    expect(mimeTypeFor('assets/a.JS')).toBe('text/javascript; charset=utf-8')
    expect(mimeTypeFor('assets/logo.svg')).toBe('image/svg+xml')
    expect(mimeTypeFor('assets/file.exe')).toBeNull()
    expect(mimeTypeFor('assets/noext')).toBeNull()
  })
})

describe('resolveFaviconRequest', () => {
  it('reads the page URL on internal page hosts', () => {
    const page = 'https://a.example/x?y=1'
    expect(
      resolveFaviconRequest(`dainamo://history/_favicon?url=${encodeURIComponent(page)}`, 'pages'),
    ).toBe(page)
  })

  it.each([
    ['dainamo://ui/_favicon?url=https%3A%2F%2Fa.example%2F', 'ui'],
    ['dainamo://ui/_favicon?url=https%3A%2F%2Fa.example%2F', 'pages'],
    ['dainamo://evil/_favicon?url=https%3A%2F%2Fa.example%2F', 'pages'],
    ['dainamo://history/_favicon', 'pages'],
    ['dainamo://history/_favicon?url=', 'pages'],
    ['dainamo://history/_favicon/x?url=https%3A%2F%2Fa.example%2F', 'pages'],
    ['dainamo://user@history/_favicon?url=https%3A%2F%2Fa.example%2F', 'pages'],
    ['https://history/_favicon?url=https%3A%2F%2Fa.example%2F', 'pages'],
  ] as const)('ignores %s in the %s zone', (url, zone) => {
    expect(resolveFaviconRequest(url, zone)).toBeNull()
  })
})

describe('isWallpaperRequest', () => {
  it('matches /_wallpaper on the new-tab host of the pages zone only', () => {
    expect(isWallpaperRequest('dainamo://newtab/_wallpaper', 'pages')).toBe(true)
    expect(isWallpaperRequest('dainamo://newtab/_wallpaper?v=12', 'pages')).toBe(true)
    expect(isWallpaperRequest('dainamo://NewTab/_wallpaper', 'pages')).toBe(true)
  })

  it.each([
    'dainamo://settings/_wallpaper',
    'dainamo://history/_wallpaper',
    'dainamo://ui/_wallpaper',
    'dainamo://wallpaper/',
    'dainamo://newtab/_wallpaper/x',
    'dainamo://newtab/_Wallpaper',
    'dainamo://newtab:1/_wallpaper',
    'dainamo://u:p@newtab/_wallpaper',
    'https://newtab/_wallpaper',
    'garbage',
  ])('does not match %s', (url) => {
    expect(isWallpaperRequest(url, 'pages')).toBe(false)
  })

  it('never matches in the browser UI zone', () => {
    expect(isWallpaperRequest('dainamo://newtab/_wallpaper', 'ui')).toBe(false)
  })
})
