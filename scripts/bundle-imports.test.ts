import { describe, expect, it } from 'vitest'
import { importsOf } from './bundle-imports.ts'

describe('importsOf (verify-build check 4)', () => {
  it('finds static imports, re-exports, dynamic imports and require calls', () => {
    const code = `
      import a from 'a'
      import { b } from "b"
      export * from 'c'
      const d = await import('d')
      const e = require('e')
      const f = module.require('f')
      const g = x.y.require('g')
      const h = globalThis['require']('h')
      const i = require(name)
    `
    expect(importsOf(code).sort()).toEqual(
      ['<computed>', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].sort(),
    )
  })

  it('ignores strings and other calls that only look like imports', () => {
    const code = `
      switch (x) { case "from": break }
      const s = "import x from 'fake'"
      const t = 'require("fake")'
      requireSomething('fake')
      x.requireAll('fake')
    `
    expect(importsOf(code)).toEqual([])
  })
})
