import { memo, useEffect, useMemo, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { Check, Copy } from 'lucide-react'
import {
  parseMarkdown,
  type MarkdownBlock,
  type MarkdownInline,
  type TableAlignment,
} from '@shared/markdown/parse'
import { citationInlines, quoteKey, type CitationMarker, type CitedInline } from '@shared/research'
import { cx } from '../cx'
import { useFlash } from '../hooks/use-flash'
import { useStreamingSource } from './use-streaming-source'

export interface MarkdownProps {
  /** Untrusted text (model output). */
  readonly source: string
  /** The source is still growing: it is re-parsed at most every 150 ms until it stops. */
  readonly streaming?: boolean
  /** A link was clicked or activated with the keyboard (its URL is http(s), D-117). */
  readonly onOpenLink: (href: string) => void
  /** A code block's copy button; resolves whether it worked. */
  readonly onCopy: (text: string) => Promise<boolean>
  /** The link under the pointer or the focus (null: none), to show its URL. */
  readonly onLinkPreview?: (href: string | null) => void
  /** A research answer's citations (P3-3), as main resolved them. */
  readonly citations?: MarkdownCitations
  readonly className?: string
}

/**
 * Citations of a research answer (P3-3, D-148), as main resolved them. A marker becomes a
 * citation only when every number in it is one main lists in `valid`; its number is all a
 * click sends back. Any other marker stays the text the model wrote.
 */
export interface MarkdownCitations {
  readonly valid: ReadonlySet<number>
  /** Quotes main checked, by `quoteKey`: whether the source holds them. */
  readonly quotes: ReadonlyMap<string, boolean>
  /** The source's label for the citation's accessible name (its title and host). */
  readonly label: (source: number) => string
  readonly onOpen: (source: number) => void
}

const NO_PREVIEW = (): void => undefined

interface RenderContext {
  readonly onOpenLink: (href: string) => void
  readonly onCopy: (text: string) => Promise<boolean>
  readonly onLinkPreview: (href: string | null) => void
  readonly citations?: MarkdownCitations
}

/**
 * Model output as limited Markdown (D-117), rendered as React elements only: text is always a
 * text node, never HTML. Images are shown as their alt text and address, never loaded. A link
 * is an element with the link role, not an `<a href>`: nothing navigates the browser UI, its
 * full URL shows on hover and focus, and it opens only through `onOpenLink` (main checks the
 * URL again and opens a new tab).
 */
export const Markdown = memo(function Markdown({
  source,
  streaming = false,
  onOpenLink,
  onCopy,
  onLinkPreview = NO_PREVIEW,
  citations,
  className,
}: MarkdownProps) {
  const rendered = useStreamingSource(source, streaming)
  const blocks = useMemo(() => parseMarkdown(rendered), [rendered])
  const context: RenderContext = {
    onOpenLink,
    onCopy,
    onLinkPreview,
    ...(citations !== undefined && { citations }),
  }
  return (
    <div className={cx('flex min-w-0 flex-col gap-2.5 break-words', className)}>
      {renderBlocks(blocks, context)}
    </div>
  )
})

function renderBlocks(blocks: readonly MarkdownBlock[], context: RenderContext): ReactNode[] {
  return blocks.map((block, index) => renderBlock(block, index, context))
}

const HEADING_CLASSES = {
  1: 'text-[16px] font-semibold',
  2: 'text-[15px] font-semibold',
  3: 'text-[14px] font-semibold',
  4: 'text-[13px] font-semibold',
  5: 'text-[13px] font-medium',
  6: 'text-[13px] font-medium text-text-muted',
} as const

const ALIGN_CLASSES: Record<NonNullable<TableAlignment>, string> = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right',
}

function renderBlock(block: MarkdownBlock, key: number, context: RenderContext): ReactNode {
  switch (block.type) {
    case 'paragraph':
      return <p key={key}>{renderInlines(block.children, context)}</p>
    case 'heading': {
      const Tag = `h${String(block.level)}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
      return (
        <Tag
          key={key}
          className={cx('mt-1 tracking-tight text-text', HEADING_CLASSES[block.level])}
        >
          {renderInlines(block.children, context)}
        </Tag>
      )
    }
    case 'code':
      return (
        <CodeBlock key={key} language={block.language} text={block.text} onCopy={context.onCopy} />
      )
    case 'quote':
      return (
        <blockquote
          key={key}
          className="flex flex-col gap-2 border-l-2 border-border-strong pl-3 text-text-muted"
        >
          {renderBlocks(block.children, context)}
        </blockquote>
      )
    case 'list': {
      const items = block.items.map((item, index) => (
        <li key={index} className="pl-0.5 [&>div]:gap-1.5">
          <div className="flex flex-col gap-1.5">{renderBlocks(item, context)}</div>
        </li>
      ))
      return block.ordered ? (
        <ol
          key={key}
          start={block.start}
          className="flex list-decimal flex-col gap-1 pl-5 marker:text-text-subtle"
        >
          {items}
        </ol>
      ) : (
        <ul key={key} className="flex list-disc flex-col gap-1 pl-5 marker:text-text-subtle">
          {items}
        </ul>
      )
    }
    case 'table':
      return (
        <div key={key} className="overflow-x-auto rounded-md border border-border">
          <table className="w-full border-collapse text-[12px]">
            <thead className="bg-surface-2">
              <tr>
                {block.head.map((cell, index) => (
                  <th
                    key={index}
                    className={cx(
                      'border-b border-border px-2.5 py-1.5 font-semibold text-text',
                      ALIGN_CLASSES[block.align[index] ?? 'left'],
                    )}
                  >
                    {renderInlines(cell, context)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className="border-b border-border last:border-b-0">
                  {row.map((cell, index) => (
                    <td
                      key={index}
                      className={cx(
                        'px-2.5 py-1.5 align-top',
                        ALIGN_CLASSES[block.align[index] ?? 'left'],
                      )}
                    >
                      {renderInlines(cell, context)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'rule':
      return <hr key={key} className="border-border" />
  }
}

function renderInlines(nodes: readonly MarkdownInline[], context: RenderContext): ReactNode[] {
  // Markers are found the way main finds them (`citationMarkers`): same tree, same scan.
  if (context.citations !== undefined) {
    return renderCitedInlines(citationInlines(nodes), context, context.citations)
  }
  return nodes.map((node, index) => renderInline(node, index, context))
}

function renderCitedInlines(
  nodes: readonly CitedInline[],
  context: RenderContext,
  citations: MarkdownCitations,
): ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.type) {
      case 'citation':
        return <Citation key={index} marker={node} citations={citations} />
      case 'emphasis':
        return <em key={index}>{renderCitedInlines(node.children, context, citations)}</em>
      case 'strong':
        return (
          <strong key={index} className="font-semibold text-text">
            {renderCitedInlines(node.children, context, citations)}
          </strong>
        )
      case 'strike':
        return <s key={index}>{renderCitedInlines(node.children, context, citations)}</s>
      default: {
        // A link's label is not searched for markers: a citation is never inside a link.
        const plain: RenderContext = {
          onOpenLink: context.onOpenLink,
          onCopy: context.onCopy,
          onLinkPreview: context.onLinkPreview,
        }
        return renderInline(node, index, plain)
      }
    }
  })
}

/**
 * A marker of a research answer: each number main resolved is a button that opens that
 * source; a marker with any other number stays the text the model wrote (D-148).
 */
function Citation({
  marker,
  citations,
}: {
  readonly marker: CitationMarker
  readonly citations: MarkdownCitations
}) {
  if (!marker.numbers.every((number) => citations.valid.has(number))) {
    return <span data-testid="chat-citation-invalid">{marker.raw}</span>
  }
  const found =
    marker.quote === null ? undefined : citations.quotes.get(quoteKey(marker.numbers, marker.quote))
  return (
    <span className="whitespace-nowrap">
      {marker.numbers.map((number, index) => (
        <button
          key={index}
          type="button"
          data-testid="chat-citation"
          data-source={number}
          aria-label={`Source ${String(number)}: ${citations.label(number)}`}
          title={citations.label(number)}
          className={cx(
            'mx-px inline-flex h-4 min-w-4 -translate-y-px items-center justify-center rounded-sm px-1',
            'align-middle text-[10px] font-semibold text-accent tabular-nums',
            'bg-accent/10 outline-none hover:bg-accent/20 focus-visible:ring-2 focus-visible:ring-focus-ring',
          )}
          onClick={() => {
            citations.onOpen(number)
          }}
        >
          {number}
        </button>
      ))}
      {found === false && (
        <span
          data-testid="chat-quote-not-found"
          className="ml-1 text-[11px] font-medium whitespace-normal text-danger"
        >
          (quote not found in the source)
        </span>
      )}
    </span>
  )
}

function renderInline(node: MarkdownInline, key: number, context: RenderContext): ReactNode {
  switch (node.type) {
    case 'text':
      return node.text
    case 'break':
      return <br key={key} />
    case 'code':
      return (
        <code
          key={key}
          className="rounded-sm border border-border bg-surface-2 px-1 py-px font-mono text-[0.92em]"
        >
          {node.text}
        </code>
      )
    case 'emphasis':
      return <em key={key}>{renderInlines(node.children, context)}</em>
    case 'strong':
      return (
        <strong key={key} className="font-semibold text-text">
          {renderInlines(node.children, context)}
        </strong>
      )
    case 'strike':
      return <s key={key}>{renderInlines(node.children, context)}</s>
    case 'image':
      // Never an <img>: an image in model output could be a tracking pixel or a request to a
      // local service. Its alt text and address are shown as text instead.
      return (
        <span key={key} data-markdown-image="" className="text-text-muted">
          [Image: {node.alt === '' ? 'no description' : node.alt}
          {node.src === '' ? '' : ` (${node.src})`}]
        </span>
      )
    case 'link':
      // Keyed by its URL too: a link whose URL changes (while an answer streams) is a new
      // element, so a preview shown for the old URL is cleared and a click opens what the
      // element shows.
      return (
        <MarkdownLink
          key={`${String(key)}:${node.href}`}
          href={node.href}
          context={context}
          label={node.children}
        />
      )
  }
}

function MarkdownLink({
  href,
  label,
  context,
}: {
  readonly href: string
  readonly label: readonly MarkdownInline[]
  readonly context: RenderContext
}) {
  const { onLinkPreview } = context
  // Whether this link's URL is the one previewed (hovered or focused).
  const previewing = useRef(false)
  const preview = (shown: boolean) => {
    previewing.current = shown
    onLinkPreview(shown ? href : null)
  }
  // A link removed while previewed (a new chat, a re-rendered answer) clears its preview.
  useEffect(() => {
    const state = previewing
    return () => {
      if (state.current) onLinkPreview(null)
    }
  }, [onLinkPreview])
  const open = () => {
    context.onOpenLink(href)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    open()
  }
  return (
    <span
      role="link"
      tabIndex={0}
      title={href}
      aria-description={href}
      data-href={href}
      className={cx(
        'cursor-pointer rounded-sm text-accent underline decoration-accent/40 underline-offset-2',
        'outline-none hover:decoration-accent focus-visible:ring-2 focus-visible:ring-focus-ring',
        '[unicode-bidi:isolate]',
      )}
      onClick={(event) => {
        event.preventDefault()
        open()
      }}
      onKeyDown={onKeyDown}
      onMouseEnter={() => {
        preview(true)
      }}
      onMouseLeave={() => {
        preview(false)
      }}
      onFocus={() => {
        preview(true)
      }}
      onBlur={() => {
        preview(false)
      }}
    >
      {renderInlines(label, context)}
    </span>
  )
}

function CodeBlock({
  language,
  text,
  onCopy,
}: {
  readonly language: string
  readonly text: string
  readonly onCopy: (text: string) => Promise<boolean>
}) {
  const [copied, flashCopied] = useFlash(1500)
  return (
    <div className="overflow-hidden rounded-md border border-border bg-surface-0">
      <div className="flex h-7 items-center justify-between border-b border-border pr-1 pl-2.5">
        <span className="font-mono text-[11px] text-text-subtle">{language || 'code'}</span>
        <button
          type="button"
          aria-label={copied ? 'Copied' : 'Copy code'}
          title={copied ? 'Copied' : 'Copy code'}
          data-testid="chat-code-copy"
          className={cx(
            'inline-flex size-6 items-center justify-center rounded-sm text-text-muted',
            'transition-colors duration-100 hover:bg-surface-3 hover:text-text',
          )}
          onClick={() => {
            void onCopy(text).then((done) => {
              if (done) flashCopied()
            })
          }}
        >
          {copied ? (
            <Check size={13} strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Copy size={13} strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>
      </div>
      <pre className="overflow-x-auto px-3 py-2.5 font-mono text-[12px] leading-relaxed text-text">
        <code>{text}</code>
      </pre>
    </div>
  )
}
