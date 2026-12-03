import { useEffect, useState, type ReactNode } from 'react'
import {
  Download,
  Gauge,
  Import,
  Info,
  LayoutGrid,
  Palette,
  Power,
  Search,
  Shield,
  Sparkles,
  type LucideIcon,
} from 'lucide-react'
import { cx } from '../../ui/cx'
import { PageLayout } from '../layout/PageLayout'
import { AboutSection } from './AboutSection'
import { AiSection } from './AiSection'
import { AppearanceSection } from './AppearanceSection'
import { DownloadsSection } from './DownloadsSection'
import { ImportSection } from './ImportSection'
import { NewTabSection } from './NewTabSection'
import { PerformanceSection } from './PerformanceSection'
import { PrivacySection } from './PrivacySection'
import { SearchEngineSection } from './SearchEngineSection'
import {
  pathOfSection,
  sectionFromPath,
  SETTINGS_SECTIONS,
  type SettingsSectionId,
} from './settings-sections'
import { StartupSection } from './StartupSection'
import { useSettings, type SettingsState } from './use-settings'

const ICONS: Readonly<Record<SettingsSectionId, LucideIcon>> = {
  search: Search,
  startup: Power,
  newtab: LayoutGrid,
  downloads: Download,
  import: Import,
  privacy: Shield,
  appearance: Palette,
  performance: Gauge,
  ai: Sparkles,
  about: Info,
}

/**
 * dainamo://settings: a section list on the left and one section at a time. Each section has
 * a deep link (`dainamo://settings/privacy`); switching sections pushes its path, so back and
 * forward move between them.
 */
export function SettingsPage() {
  const [section, setSection] = useState<SettingsSectionId>(() =>
    sectionFromPath(location.pathname),
  )
  const state = useSettings()

  useEffect(() => {
    const onPopState = () => {
      setSection(sectionFromPath(location.pathname))
    }
    window.addEventListener('popstate', onPopState)
    return () => {
      window.removeEventListener('popstate', onPopState)
    }
  }, [])

  const show = (id: SettingsSectionId) => {
    if (id === section) return
    history.pushState(null, '', pathOfSection(id))
    setSection(id)
    window.scrollTo(0, 0)
  }

  return (
    <PageLayout title="Settings" wide>
      <div className="flex flex-col gap-6 pt-2 md:flex-row md:gap-10">
        <nav
          aria-label="Settings sections"
          className="shrink-0 md:sticky md:top-[72px] md:w-48 md:self-start"
        >
          <ul className="flex flex-wrap gap-1 md:flex-col">
            {SETTINGS_SECTIONS.map(({ id, label }) => {
              const Icon = ICONS[id]
              const current = id === section
              return (
                <li key={id}>
                  <button
                    type="button"
                    data-testid={`settings-nav-${id}`}
                    aria-current={current ? 'page' : undefined}
                    className={cx(
                      'flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] transition-colors duration-100',
                      current
                        ? 'bg-surface-3 font-medium text-text'
                        : 'text-text-muted hover:bg-surface-2 hover:text-text',
                    )}
                    onClick={() => {
                      show(id)
                    }}
                  >
                    <Icon
                      size={15}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      className={current ? 'text-accent' : 'text-text-subtle'}
                    />
                    {label}
                  </button>
                </li>
              )
            })}
          </ul>
        </nav>
        <div className="max-w-2xl min-w-0 flex-1">
          <SectionContent section={section} state={state} />
        </div>
      </div>
    </PageLayout>
  )
}

function SectionContent({
  section,
  state,
}: {
  readonly section: SettingsSectionId
  readonly state: SettingsState
}): ReactNode {
  // Sections that only send intents need no settings snapshot.
  switch (section) {
    case 'privacy':
      return <PrivacySection state={state} />
    case 'ai':
      return <AiSection state={state} />
    case 'about':
      return <AboutSection />
    case 'import':
      return <ImportSection />
    case 'search':
    case 'startup':
    case 'newtab':
    case 'downloads':
    case 'appearance':
    case 'performance':
      break
  }

  const { settings, failed, set, reset, replace } = state
  if (settings === null) {
    return (
      <p role={failed ? 'alert' : 'status'} className="py-8 text-[13px] text-text-muted">
        {failed ? 'Settings could not be loaded.' : 'Loading…'}
      </p>
    )
  }
  switch (section) {
    case 'search':
      return (
        <SearchEngineSection
          engine={settings['search.engine']}
          onChange={(engine) => set('search.engine', engine)}
        />
      )
    case 'startup':
      return (
        <StartupSection
          behavior={settings['startup.behavior']}
          onChange={(behavior) => set('startup.behavior', behavior)}
        />
      )
    case 'downloads':
      return (
        <DownloadsSection
          directory={settings['downloads.directory']}
          askWhereToSave={settings['downloads.askWhereToSave']}
          onAskChange={(value) => set('downloads.askWhereToSave', value)}
          onResetDirectory={() => reset('downloads.directory')}
          onSettings={replace}
        />
      )
    case 'newtab':
      return (
        <NewTabSection
          settings={settings}
          onToggle={(key, value) => {
            set(key, value).catch((error: unknown) => {
              console.error('[settings] saving a new-tab setting failed', { key }, error)
            })
          }}
        />
      )
    case 'appearance':
      return (
        <AppearanceSection
          theme={settings['appearance.theme']}
          onThemeChange={(theme) => set('appearance.theme', theme)}
          bookmarksBar={settings['bookmarksBar.visible']}
          onBookmarksBarChange={(value) => {
            set('bookmarksBar.visible', value).catch((error: unknown) => {
              console.error('[settings] saving the bookmarks bar setting failed', error)
            })
          }}
        />
      )
    case 'performance':
      return (
        <PerformanceSection
          discardTabs={settings['performance.discardTabs']}
          onDiscardTabsChange={(value) => {
            set('performance.discardTabs', value).catch((error: unknown) => {
              console.error('[settings] saving the tab discarding setting failed', error)
            })
          }}
        />
      )
  }
}
