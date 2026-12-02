import { describe, expect, it } from 'vitest'
import { loginsToCsv, MAX_CSV_ROWS, parseCsvRows, parseLoginCsv } from './login-csv'

describe('CSV rows (D-108)', () => {
  it('parses quoted fields, escaped quotes, commas, line breaks and CRLF', () => {
    expect(parseCsvRows('a,"b,1","c ""q""\nd"\r\nx,,y\n', 10)).toEqual([
      ['a', 'b,1', 'c "q"\nd'],
      ['x', '', 'y'],
    ])
  })

  it('skips a BOM and blank lines, and keeps a last row without a newline', () => {
    expect(parseCsvRows('﻿a,b\n\n\nc,d', 10)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ])
  })

  it.each([
    ['an unterminated quote', 'a,"b\n'],
    ['text after a closing quote', 'a,"b"c\n'],
    ['a quote inside a field', 'a,b"c\n'],
    ['too many columns', `${Array.from({ length: 65 }, () => 'x').join(',')}\n`],
    ['a huge field', `a,${'x'.repeat(20_000)}\n`],
    ['a huge quoted field', `a,"${'x'.repeat(20_000)}"\n`],
  ])('refuses %s', (_name, text) => {
    expect(parseCsvRows(text, 10)).toBeNull()
  })

  it('stops at the row limit', () => {
    expect(parseCsvRows('a\nb\nc\n', 2)).toBe('too-many-rows')
  })

  it('is linear on hostile input (a megabyte of quotes, commas or newlines)', () => {
    const started = performance.now()
    parseCsvRows('"",'.repeat(300_000), 10)
    parseCsvRows(','.repeat(1_000_000), 10)
    parseCsvRows('\n'.repeat(1_000_000), 10)
    expect(performance.now() - started).toBeLessThan(2_000)
  })
})

describe('password CSV import (D-108)', () => {
  it("reads Chrome's export", () => {
    const parsed = parseLoginCsv(
      'name,url,username,password,note\r\nexample.com,https://example.com/login,alice,pw1,\r\n',
    )
    expect(parsed).toEqual({
      ok: true,
      logins: [{ origin: 'https://example.com', username: 'alice', password: 'pw1' }],
      invalid: 0,
    })
  })

  it("reads Firefox's export", () => {
    const parsed = parseLoginCsv(
      '"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"\n' +
        '"https://a.example:8443","bob","p,w""2",,"https://a.example:8443","{x}","1","2","3"\n',
    )
    expect(parsed).toEqual({
      ok: true,
      logins: [{ origin: 'https://a.example:8443', username: 'bob', password: 'p,w"2' }],
      invalid: 0,
    })
  })

  it("reads Safari's export", () => {
    const parsed = parseLoginCsv(
      'Title,URL,Username,Password,Notes,OTPAuth\nB (carol),https://b.example/,carol,pw3,,\n',
    )
    expect(parsed).toMatchObject({
      ok: true,
      logins: [{ origin: 'https://b.example', username: 'carol', password: 'pw3' }],
    })
  })

  it('drops rows that are not web logins', () => {
    const parsed = parseLoginCsv(
      [
        'url,username,password',
        'javascript:alert(1),x,pw',
        'android://hash@com.app/,x,pw',
        'file:///etc/passwd,x,pw',
        'https://user:pw@c.example/,x,pw',
        'https://c.example/,nopassword,',
        `https://c.example/,${'u'.repeat(1025)},pw`,
        `https://c.example/,x,${'p'.repeat(4097)}`,
        'https://c.example/,nul\0,pw',
        'not a url,x,pw',
        'https://c.example/,ok,pw',
      ].join('\n'),
    )
    expect(parsed).toEqual({
      ok: true,
      logins: [{ origin: 'https://c.example', username: 'ok', password: 'pw' }],
      invalid: 9,
    })
  })

  it('needs url and password columns, and a valid, bounded file', () => {
    expect(parseLoginCsv('a,b\n1,2\n')).toEqual({ ok: false, reason: 'no-columns' })
    expect(parseLoginCsv('')).toEqual({ ok: false, reason: 'no-columns' })
    expect(parseLoginCsv('url,password\n"x\n')).toEqual({ ok: false, reason: 'not-csv' })
    expect(
      parseLoginCsv(`url,password\n${'https://a.example/,p\n'.repeat(MAX_CSV_ROWS + 1)}`),
    ).toEqual({ ok: false, reason: 'too-many-rows' })
  })
})

describe('password CSV export', () => {
  it("writes Chrome's format, quoting what needs it, and reads back", () => {
    const logins = [
      { id: 1, origin: 'https://a.example', username: 'alice', password: 'p,w"1\n' },
      { id: 2, origin: 'http://127.0.0.1:8080', username: ' spaced ', password: '=1+2' },
    ]
    const csv = loginsToCsv(logins)
    expect(csv.split('\r\n')[0]).toBe('name,url,username,password,note')
    expect(csv).toContain('a.example,https://a.example/,alice,"p,w""1\n",')
    expect(parseLoginCsv(csv)).toEqual({
      ok: true,
      logins: logins.map(({ origin, username, password }) => ({ origin, username, password })),
      invalid: 0,
    })
  })
})
