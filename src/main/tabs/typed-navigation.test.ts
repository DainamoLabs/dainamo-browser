import { describe, expect, it } from 'vitest'
import { TypedNavigation } from './typed-navigation'

describe('TypedNavigation', () => {
  it('counts the document a typed load commits, through redirects', () => {
    const typed = new TypedNavigation()
    typed.loaded('https://a.example', true)
    typed.started('https://a.example/', false)
    // A redirect is not a new did-start-navigation.
    expect(typed.committed()).toBe(true)
    expect(typed.committed()).toBe(false)
  })

  it('does not count loads that were not typed, or another navigation started meanwhile', () => {
    const typed = new TypedNavigation()
    typed.loaded('https://a.example/', false)
    expect(typed.committed()).toBe(false)
    typed.loaded('https://a.example/', true)
    typed.started('https://b.example/', false)
    expect(typed.committed()).toBe(false)
  })

  it('ends with a failed load', () => {
    const typed = new TypedNavigation()
    typed.loaded('https://a.example/', true)
    typed.failed()
    expect(typed.committed()).toBe(false)
  })

  it('ends when the typed load stays in the same document, so a later page load is not typed', () => {
    const typed = new TypedNavigation()
    typed.loaded('https://a.example/page#x', true)
    typed.started('https://a.example/page#x', true)
    typed.inPage()
    // Later, the page itself loads that URL as a new document.
    typed.started('https://a.example/page#x', false)
    expect(typed.committed()).toBe(false)

    const other = new TypedNavigation()
    other.loaded('https://a.example/page#x', true)
    other.inPage()
    expect(other.committed()).toBe(false)
  })
})
