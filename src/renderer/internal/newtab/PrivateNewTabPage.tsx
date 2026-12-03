import { useEffect } from 'react'
import { Check, HatGlasses, X } from 'lucide-react'
import { NewTabSearch } from './NewTabSearch'
import { useNewTabPreferences } from './use-new-tab-preferences'

/** What a private window keeps off the disk (D-051). Every item here must stay true. */
const NOT_KEPT = [
  'The pages you visit and what you type in the address bar (no history, no suggestions from it)',
  'Cookies, site data, cache and sign-ins',
  'Site permissions you allow or block',
  'This window’s tabs and its list of downloads',
] as const

/** What private browsing does not do: no claims beyond what the browser controls. */
const NOT_HIDDEN = [
  'Your activity from the websites you visit, especially once you sign in to them',
  'Your activity from your employer, school or whoever runs the network you use',
  'Your activity from your internet service provider',
] as const

const KEPT = 'Files you download and bookmarks you add are kept.'

/**
 * The new-tab page of a private window (D-050): what private browsing does and does not do,
 * and the Web input, with Ask AI going to this window's chat, which is not saved either
 * (D-128). No shortcuts, wallpaper, feature cards or customization: those belong to the
 * regular profile, whose "Show AI elements" choice Ask AI follows.
 */
export function PrivateNewTabPage() {
  const { preferences } = useNewTabPreferences()
  useEffect(() => {
    document.title = 'New Private Tab'
  }, [])

  return (
    <div className="relative min-h-full overflow-x-hidden" data-testid="private-newtab">
      <main className="relative mx-auto flex w-full max-w-[760px] flex-col items-center px-6 pt-[12vh] pb-16">
        <header className="flex flex-col items-center gap-4 text-center">
          <div className="flex size-14 items-center justify-center rounded-full border border-border bg-surface-2 text-text-muted">
            <HatGlasses size={26} strokeWidth={1.5} aria-hidden="true" />
          </div>
          <h1 className="text-[28px] leading-none font-semibold tracking-tight text-text">
            Private window
          </h1>
          <p className="max-w-[520px] text-[13px] leading-relaxed text-text-muted">
            Dainamo forgets this browsing when you close your last private window. Other people who
            use this device won’t see it here.
          </p>
        </header>

        <section className="mt-10 w-full" aria-label="Search">
          <NewTabSearch aiAvailable={preferences?.showAiElements === true} />
        </section>

        <section
          className="mt-10 grid w-full gap-4 sm:grid-cols-2"
          aria-label="What private browsing does"
          data-testid="private-explainer"
        >
          <ExplainerCard title="Dainamo doesn’t save" items={NOT_KEPT} kind="kept" />
          <ExplainerCard title="It doesn’t hide" items={NOT_HIDDEN} kind="hidden" />
        </section>
        <p className="mt-4 w-full text-[12px] text-text-subtle">{KEPT}</p>
      </main>
    </div>
  )
}

function ExplainerCard({
  title,
  items,
  kind,
}: {
  readonly title: string
  readonly items: readonly string[]
  readonly kind: 'kept' | 'hidden'
}) {
  const Icon = kind === 'kept' ? Check : X
  return (
    <div className="rounded-xl border border-border bg-surface-2/60 px-4 py-3.5">
      <h2 className="text-[13px] font-semibold text-text">{title}</h2>
      <ul className="mt-2.5 flex flex-col gap-2">
        {items.map((item) => (
          <li key={item} className="flex gap-2 text-[13px] leading-snug text-text-muted">
            <Icon size={14} strokeWidth={1.75} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
