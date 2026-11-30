export type Platform = 'darwin' | 'win32' | 'linux'

export function parsePlatform(value: string): Platform {
  if (value === 'darwin' || value === 'win32' || value === 'linux') return value
  throw new Error(`Unsupported platform: ${value}`)
}
