import { useMemo } from 'react'
import { BookOpenCheck, ExternalLink, X } from 'lucide-react'
import type { ChatResearch } from '@shared/ipc/contract'
import { quoteKey } from '@shared/research'
import type { MarkdownCitations } from '../../../ui/markdown/Markdown'
import { dismissCitationNotice, openCitation, openCitationSource, useChat } from '../../state/chat'
import { requestsText } from './chat-copy'

/** "Title (host)", or the host alone, for a source's accessible name. */
function sourceLabel(source: ChatResearch['sources'][number] | undefined): string {
  if (source === undefined) return ''
  if (source.title === '') return source.host
  return source.host === '' ? source.title : `${source.title} (${source.host})`
}

/**
 * A research answer's citations for the Markdown renderer (P3-3): the numbers main resolved,
 * the quotes it checked, and a click that sends only the answer's id and the number.
 */
export function useResearchCitations(
  messageId: number,
  research: ChatResearch | null,
): MarkdownCitations | undefined {
  return useMemo(() => {
    if (research === null) return undefined
    return {
      valid: new Set(research.citations),
      quotes: new Map(
        research.quotes.map((quote) => [quoteKey(quote.numbers, quote.text), quote.found]),
      ),
      label: (number: number) => sourceLabel(research.sources[number - 1]),
      onOpen: (number: number) => {
        void openCitation(messageId, number)
      },
    }
  }, [messageId, research])
}

/** The line above a research answer: how many pages and requests it took. */
export function ResearchLabel({ research }: { readonly research: ChatResearch }) {
  return (
    <span
      data-testid="chat-research-label"
      className="mb-1 flex items-center gap-1 text-[11px] text-text-subtle"
    >
      <BookOpenCheck size={12} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
      Research across {research.sources.length} pages · {requestsText(research.requests)}
      {research.perPage ? ' (one per page, then one to combine)' : ''}
    </span>
  )
}

/**
 * Under a research answer (P3-3, D-148): what main found about its citations, the numbered
 * sources (title and host, as attached; a click switches to the tab if it still shows the
 * page) and, when a source's tab moved on, the offer to open its address in a new tab.
 */
export function ResearchSources({
  messageId,
  research,
  ended,
}: {
  readonly messageId: number
  readonly research: ChatResearch
  /** The answer ended: its citations are resolved. */
  readonly ended: boolean
}) {
  const notice = useChat((state) =>
    state.citationNotice?.messageId === messageId ? state.citationNotice : null,
  )
  const missing = research.quotes.filter((quote) => !quote.found).length
  return (
    <div className="mt-2 flex flex-col gap-1.5 text-[12px]">
      {ended && research.invalid > 0 && (
        <p data-testid="chat-research-invalid" className="text-text-subtle">
          {research.invalid === 1
            ? '1 citation number did not match a source; it is shown as plain text.'
            : `${String(research.invalid)} citation numbers did not match a source; they are shown as plain text.`}
        </p>
      )}
      {ended && missing > 0 && (
        <p data-testid="chat-research-quotes-missing" className="text-danger">
          {missing === 1
            ? '1 quoted passage was not found in the source it cites.'
            : `${String(missing)} quoted passages were not found in the sources they cite.`}
        </p>
      )}
      <div className="rounded-md border border-border bg-surface-1 px-2.5 py-2">
        <p className="mb-1 text-[11px] font-medium text-text-muted">Sources</p>
        <ol data-testid="chat-research-sources" className="flex flex-col gap-0.5">
          {research.sources.map((source) => (
            <li key={source.number} data-testid="chat-research-source" data-source={source.number}>
              <button
                type="button"
                data-testid="chat-research-source-open"
                disabled={source.failed}
                title={source.failed ? undefined : 'Show this page'}
                className="flex w-full min-w-0 items-baseline gap-1.5 rounded-sm px-1 py-0.5 text-left outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-focus-ring disabled:hover:bg-transparent"
                onClick={() => {
                  void openCitation(messageId, source.number)
                }}
              >
                <span className="shrink-0 font-semibold text-accent tabular-nums">
                  [{source.number}]
                </span>
                <span className="min-w-0 truncate text-text [unicode-bidi:plaintext]">
                  {source.title === '' ? source.host : source.title}
                </span>
                {source.host !== '' && source.title !== '' && (
                  <span className="shrink-0 truncate text-text-subtle">{source.host}</span>
                )}
                {source.failed && <span className="shrink-0 text-danger">· could not be read</span>}
                {source.cut && !source.failed && (
                  <span className="shrink-0 text-text-subtle">· cut to fit</span>
                )}
              </button>
            </li>
          ))}
        </ol>
      </div>
      {notice !== null && (
        <div
          data-testid="chat-citation-moved"
          role="status"
          className="flex items-start gap-2 rounded-md border border-border bg-surface-2 px-2.5 py-2"
        >
          <p className="min-w-0 flex-1 text-text-muted [overflow-wrap:anywhere] [unicode-bidi:plaintext]">
            The tab has moved on from source [{notice.source}]
            {notice.title === '' ? '' : `, ${notice.title}`}. Open the page you attached
            {notice.host === '' ? '' : ` (${notice.host})`} in a new tab?
          </p>
          <button
            type="button"
            data-testid="chat-citation-open-source"
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-accent px-2 text-[11px] font-medium text-accent-contrast hover:bg-accent-hover"
            onClick={() => {
              void openCitationSource(notice.messageId, notice.source)
            }}
          >
            <ExternalLink size={11} strokeWidth={2} aria-hidden="true" />
            Open in new tab
          </button>
          <button
            type="button"
            aria-label="Dismiss"
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-surface-3"
            onClick={dismissCitationNotice}
          >
            <X size={12} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  )
}
