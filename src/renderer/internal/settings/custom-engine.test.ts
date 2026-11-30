import { describe, expect, it } from 'vitest'
import { customEngineProblem } from './custom-engine'

describe('customEngineProblem', () => {
  it('accepts an http(s) template with one placeholder', () => {
    expect(customEngineProblem('Kagi', 'https://kagi.com/search?q=%s')).toBeNull()
    expect(customEngineProblem('Local', 'http://127.0.0.1:8080/search?q=%s')).toBeNull()
  })

  it.each([
    ['', 'https://kagi.com/search?q=%s', 'name'],
    ['  ', 'https://kagi.com/search?q=%s', 'name'],
    ['Kagi', 'https://kagi.com/search', '%s'],
    ['Kagi', 'https://kagi.com/search?q=%s&r=%s', 'exactly once'],
    ['Evil', 'javascript:alert(%s)', 'http'],
    ['File', 'file:///tmp/%s', 'http'],
    ['Data', 'data:text/html,%s', 'http'],
    ['Relative', '/search?q=%s', 'http'],
  ])('refuses %j / %j', (name, template, mentions) => {
    expect(customEngineProblem(name, template)).toContain(mentions)
  })
})
