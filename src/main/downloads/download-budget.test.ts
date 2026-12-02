import { describe, expect, it } from 'vitest'
import {
  DOWNLOADS_PER_USER_ACTION,
  DownloadBudget,
  INITIAL_DOWNLOADS,
  isUserAction,
  PDF_VIEWER_SAVES,
} from './download-budget'

const takeAll = (budget: DownloadBudget) => {
  let taken = 0
  while (budget.take()) taken += 1
  return taken
}

describe('DownloadBudget', () => {
  it('allows one download before the user acts, then none', () => {
    const budget = new DownloadBudget()
    expect(takeAll(budget)).toBe(INITIAL_DOWNLOADS)
    expect(budget.take()).toBe(false)
  })

  it('refills to a small burst on each user action, without accumulating', () => {
    const budget = new DownloadBudget()
    takeAll(budget)
    budget.userActed()
    budget.userActed()
    budget.userActed()
    expect(takeAll(budget)).toBe(DOWNLOADS_PER_USER_ACTION)
    budget.userActed()
    expect(budget.take()).toBe(true)
  })

  it('starts over with one download when the user loads a URL', () => {
    const budget = new DownloadBudget()
    budget.userActed()
    budget.userNavigated()
    expect(takeAll(budget)).toBe(1)
    budget.userNavigated()
    expect(takeAll(budget)).toBe(1)
  })
})

describe('DownloadBudget: downloads the user asked the browser for', () => {
  it('allows them even when the page has used up its budget, without spending it', () => {
    const budget = new DownloadBudget()
    budget.userActed()
    budget.userRequested('https://a.example/cat.png')
    // The page spends everything first (e.g. from a contextmenu listener).
    expect(takeAll(budget)).toBe(DOWNLOADS_PER_USER_ACTION)
    expect(budget.take('https://a.example/cat.png')).toBe(true)
    // Once only.
    expect(budget.take('https://a.example/cat.png')).toBe(false)
  })

  it('says which URLs the user asked for, without using them up', () => {
    let now = 0
    const budget = new DownloadBudget(() => now)
    budget.userRequested('https://a.example/cat.png')
    expect(budget.isUserRequested('https://a.example/cat.png')).toBe(true)
    expect(budget.isUserRequested('https://a.example/cat.png')).toBe(true)
    expect(budget.isUserRequested('https://a.example/dog.png')).toBe(false)
    expect(budget.take('https://a.example/cat.png')).toBe(true)
    expect(budget.isUserRequested('https://a.example/cat.png')).toBe(false)
    budget.userRequested('https://a.example/cat.png')
    now = 31_000
    expect(budget.isUserRequested('https://a.example/cat.png')).toBe(false)
  })

  it('does not let other URLs through', () => {
    const budget = new DownloadBudget()
    takeAll(budget)
    budget.userRequested('https://a.example/cat.png')
    expect(budget.take('https://a.example/dog.png')).toBe(false)
    expect(budget.take()).toBe(false)
  })

  it('grants each request once, so saving the same image twice works twice', () => {
    const budget = new DownloadBudget()
    takeAll(budget)
    budget.userRequested('https://a.example/cat.png')
    budget.userRequested('https://a.example/cat.png')
    expect(budget.take('https://a.example/cat.png')).toBe(true)
    expect(budget.take('https://a.example/cat.png')).toBe(true)
    expect(budget.take('https://a.example/cat.png')).toBe(false)
  })

  it('keeps at most 16 requests waiting', () => {
    const budget = new DownloadBudget()
    takeAll(budget)
    for (let i = 0; i < 20; i += 1) budget.userRequested('https://a.example/cat.png')
    let granted = 0
    while (budget.take('https://a.example/cat.png')) granted += 1
    expect(granted).toBe(16)
  })

  it('expires requests that never started', () => {
    let now = 1_000
    const budget = new DownloadBudget(() => now)
    takeAll(budget)
    budget.userRequested('https://a.example/cat.png')
    now += 31_000
    expect(budget.take('https://a.example/cat.png')).toBe(false)
  })
})

describe('isUserAction', () => {
  it.each(['mouseDown', 'rawKeyDown', 'keyDown', 'touchStart', 'gestureTap'])('%s is', (type) => {
    expect(isUserAction(type)).toBe(true)
  })

  it.each(['mouseMove', 'mouseWheel', 'mouseUp', 'keyUp', 'char', 'mouseEnter'])(
    '%s is not',
    (type) => {
      expect(isUserAction(type)).toBe(false)
    },
  )
})

describe('DownloadBudget: saving the PDF the built-in viewer shows (D-047)', () => {
  const PDF = 'https://example.com/report.pdf'

  it('lets the viewer save the shown PDF again after the budget is spent', () => {
    const budget = new DownloadBudget(() => 0)
    budget.pdfViewerShows(`${PDF}#page=2`)
    expect(budget.take(PDF)).toBe(true)
    expect(budget.take(PDF)).toBe(true)
    // The page's own budget is untouched by those, and other URLs still need it.
    expect(budget.take('https://example.com/other.pdf')).toBe(true)
    expect(budget.take('https://example.com/other.pdf')).toBe(false)
  })

  it('bounds those saves per minute, and ends with the viewer', () => {
    let now = 0
    const budget = new DownloadBudget(() => now)
    budget.pdfViewerShows(PDF)
    takeAll(budget)
    for (let save = 0; save < PDF_VIEWER_SAVES; save += 1) expect(budget.take(PDF)).toBe(true)
    expect(budget.take(PDF)).toBe(false)
    now += 60_000
    expect(budget.take(PDF)).toBe(true)
    budget.pdfViewerShows(null)
    now += 60_000
    expect(budget.take(PDF)).toBe(false)
  })
})
