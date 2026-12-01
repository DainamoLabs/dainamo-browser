import { describe, expect, it } from 'vitest'
import { createSpaceTable } from './local-network-spaces'

describe('createSpaceTable', () => {
  it('records local origins and keeps public ones public for good', () => {
    const table = createSpaceTable(10)
    expect(table.hasLocal()).toBe(false)
    table.record('https://wiki.corp.example', 'local')
    table.record('https://dev.example', 'loopback')
    expect(table.get('https://wiki.corp.example')).toBe('local')
    expect(table.hasLocal()).toBe(true)
    table.record('https://evil.example', 'public')
    table.record('https://evil.example', 'loopback')
    expect(table.get('https://evil.example')).toBe('public')
    // A public document of a local origin makes it public, for good.
    table.record('https://dev.example', 'public')
    table.record('https://dev.example', 'loopback')
    expect(table.get('https://dev.example')).toBe('public')
  })

  it('demotes local origins only, and counts what is left local', () => {
    const table = createSpaceTable(10)
    table.record('https://a.example', 'local')
    table.demote('https://unknown.example')
    expect(table.get('https://unknown.example')).toBeUndefined()
    table.demote('https://a.example')
    expect(table.get('https://a.example')).toBe('public')
    expect(table.hasLocal()).toBe(false)
    table.record('https://a.example', 'local')
    expect(table.get('https://a.example')).toBe('public')
  })

  it('when full, never drops a public origin nor adds a local one', () => {
    const table = createSpaceTable(2)
    table.record('https://p.example', 'public')
    table.record('https://l.example', 'local')
    // A new public record takes the local entry's place.
    table.record('https://q.example', 'public')
    expect(table.get('https://l.example')).toBeUndefined()
    expect(table.get('https://q.example')).toBe('public')
    expect(table.hasLocal()).toBe(false)
    // Full of public entries: nothing new is added, nothing public is dropped.
    table.record('https://r.example', 'public')
    table.record('https://s.example', 'local')
    expect(table.get('https://r.example')).toBeUndefined()
    expect(table.get('https://s.example')).toBeUndefined()
    expect(table.get('https://p.example')).toBe('public')
  })
})
