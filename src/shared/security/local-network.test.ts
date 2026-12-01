import { describe, expect, it } from 'vitest'
import { addressSpaceOfHost, addressSpaceOfUrl, isLocalNetworkUrl } from './local-network'

describe('addressSpaceOfUrl', () => {
  it.each([
    'http://127.0.0.1/',
    'http://127.255.0.9:8080/x',
    'http://localhost/',
    'http://LOCALHOST:3000/',
    'http://localhost./',
    'http://localhost../',
    'http://app.localhost/',
    'ws://localhost:9222/devtools',
    'http://[::1]/',
    // Forms Chromium (and WHATWG URL) normalise to 127.0.0.1.
    'http://0x7f.1/',
    'http://2130706433/',
    'http://017700000001/',
    'http://127.1/',
    'http://0x7f000001/',
    // IPv4 inside IPv6.
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:7f00:1]/',
    'http://[::127.0.0.1]/',
    'http://[64:ff9b::127.0.0.1]/',
    'http://[::ffff:0:127.0.0.1]/', // IPv4-translated
    'http://[0:0:0:0:0:0:0:1]/',
  ])('%s is loopback', (url) => {
    expect(addressSpaceOfUrl(url)).toBe('loopback')
  })

  it.each([
    'http://10.0.0.1/',
    'http://10.255.255.255/',
    'http://172.16.0.1/',
    'http://172.31.255.254/',
    'https://192.168.1.1/admin',
    'http://192.168.0x1.1/',
    'http://3232235777/', // 192.168.1.1
    'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.1/',
    'http://100.127.255.255/',
    'http://0.0.0.0:8000/',
    'http://0/',
    'http://255.255.255.255/',
    'http://224.0.0.251/',
    'http://[::]/',
    'http://[fc00::1]/',
    'http://[fd12:3456::1]/',
    'http://[fe80::1]/',
    'http://[febf::1]/',
    'http://[fec0::1]/',
    'http://[ff02::fb]/',
    'http://[::ffff:192.168.1.1]/',
    'http://[::ffff:a00:1]/',
    'http://[64:ff9b::10.0.0.1]/',
    'http://[::ffff:0:192.168.1.1]/',
    'http://[64:ff9b:1::7f00:1]/', // local-use NAT64
    'http://[64:ff9b:1:abcd::8.8.8.8]/',
    'http://printer.local/',
    'http://printer.local./',
    'http://router.local../',
    'http://nas.home.arpa/',
    'http://wiki.corp.internal/',
    'http://router.lan/',
    'http://router/',
    'http://intranet:8080/',
    'wss://nas/socket',
  ])('%s is local', (url) => {
    expect(addressSpaceOfUrl(url)).toBe('local')
  })

  it.each([
    'https://example.com/',
    'https://8.8.8.8/',
    'http://1.1.1.1/',
    'http://172.15.255.255/',
    'http://172.32.0.1/',
    'http://100.63.255.255/',
    'http://100.128.0.0/',
    'http://169.253.1.1/',
    'http://192.167.1.1/',
    'http://11.0.0.1/',
    'http://126.255.255.255/',
    'http://128.0.0.1/',
    'http://[2606:4700:4700::1111]/',
    'http://[2001:db8::1]/',
    'http://[::ffff:8.8.8.8]/',
    'http://[64:ff9b::8.8.8.8]/',
    'http://[::ffff:0:8.8.8.8]/',
    'https://local.example.com/',
    'https://localhost.example.com/',
    'https://example.lan.com/',
    'https://internal.example/',
    'https://example.localhostx/',
  ])('%s is public', (url) => {
    expect(addressSpaceOfUrl(url)).toBe('public')
  })

  it('has no answer for URLs without a host', () => {
    expect(addressSpaceOfUrl('not a url')).toBeNull()
    expect(addressSpaceOfUrl('about:blank')).toBeNull()
    expect(addressSpaceOfUrl('data:text/html,x')).toBeNull()
    expect(isLocalNetworkUrl('not a url')).toBe(false)
  })

  it('treats malformed IPv6 text as local rather than public', () => {
    expect(addressSpaceOfHost('[1::2::3]')).toBe('local')
    expect(addressSpaceOfHost('[zz::1]')).toBe('local')
  })

  it('names hosts on this machine or the local network', () => {
    expect(isLocalNetworkUrl('http://127.0.0.1:5000/')).toBe(true)
    expect(isLocalNetworkUrl('http://192.168.1.20/')).toBe(true)
    expect(isLocalNetworkUrl('https://example.com/')).toBe(false)
  })
})
