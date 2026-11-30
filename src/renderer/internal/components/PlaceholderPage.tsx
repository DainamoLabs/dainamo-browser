import { PageLayout } from '../layout/PageLayout'

/** Internal pages that later milestones build (new tab, settings, downloads). */
export function PlaceholderPage({ title }: { readonly title: string }) {
  return (
    <PageLayout title={title}>
      <div className="flex flex-col items-center gap-2 py-24 text-center">
        <span className="rounded-md border border-border px-2 py-0.5 text-[11px] font-medium tracking-wide text-text-subtle">
          WIP
        </span>
        <p className="text-[13px] text-text-muted">This page is not built yet.</p>
      </div>
    </PageLayout>
  )
}
