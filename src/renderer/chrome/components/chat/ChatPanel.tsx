import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowDown, EyeOff, Settings2 } from 'lucide-react'
import type { ChatMessageState, ChatSnapshot } from '@shared/ipc/contract'
import { DainamoMark } from '../../../ui/brand/DainamoMark'
import { Button } from '../../../ui/components/Button'
import { openModelSettings, stopAnswer, useChat } from '../../state/chat'
import { ChatComposer } from './ChatComposer'
import { ChatMessage } from './ChatMessage'

/** How close to the bottom (px) still counts as following the answer. */
const STICK_THRESHOLD = 32
/** How often a streaming answer is read out to screen readers at most. */
const ANNOUNCE_INTERVAL_MS = 2000

/**
 * The window's chat (P2-2): the conversation, the input and where messages go. Main owns the
 * conversation (D-115); this renders its snapshot.
 */
export function ChatPanel() {
  const snapshot = useChat((state) => state.snapshot)
  if (snapshot === null) return <div className="flex-1" />

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && snapshot.streaming && !event.defaultPrevented) {
      event.preventDefault()
      stopAnswer()
    }
  }

  return (
    // Esc anywhere in the chat stops a streaming answer.
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      {snapshot.messages.length === 0 ? (
        <EmptyState snapshot={snapshot} />
      ) : (
        <MessageList snapshot={snapshot} />
      )}
      <LinkPreview />
      <StreamAnnouncer messages={snapshot.messages} />
      <ChatComposer snapshot={snapshot} />
    </div>
  )
}

function EmptyState({ snapshot }: { readonly snapshot: ChatSnapshot }) {
  return (
    <div
      data-testid="chat-empty"
      className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-6"
    >
      <DainamoMark size={32} className="opacity-90" />
      <h3 className="mt-4 text-[15px] font-semibold tracking-tight text-text">
        Your web. Your models. Your rules.
      </h3>
      {snapshot.model === null && snapshot.hasProviders ? (
        <div
          data-testid="chat-choose-model"
          className="mt-4 flex flex-col gap-2.5 rounded-lg border border-border bg-surface-2/60 px-3.5 py-3"
        >
          <p id="chat-no-model-text" className="text-[13px] font-medium text-text">
            Choose a model to start
          </p>
          <p className="text-[12px] leading-relaxed text-text-muted">
            No default model is set. Pick one below for this window, or choose a default in Settings
            → AI. Nothing is sent until you send a message.
          </p>
          <Button
            data-testid="chat-open-settings"
            className="self-start"
            onClick={openModelSettings}
          >
            <Settings2 size={14} strokeWidth={1.75} aria-hidden="true" />
            Choose a default
          </Button>
        </div>
      ) : snapshot.model === null ? (
        <div
          data-testid="chat-no-model"
          className="mt-4 flex flex-col gap-2.5 rounded-lg border border-border bg-surface-2/60 px-3.5 py-3"
        >
          <p id="chat-no-model-text" className="text-[13px] font-medium text-text">
            No model is set up yet
          </p>
          <p className="text-[12px] leading-relaxed text-text-muted">
            Connect a local model (Ollama, LM Studio, llama.cpp) or a provider with your own key.
            Nothing is sent anywhere until you do.
          </p>
          <Button
            data-testid="chat-open-settings"
            className="self-start"
            onClick={openModelSettings}
          >
            <Settings2 size={14} strokeWidth={1.75} aria-hidden="true" />
            Set up a model
          </Button>
        </div>
      ) : (
        <p className="mt-2 text-[13px] leading-relaxed text-text-muted">
          Ask anything. The page you are on is shared only when you attach it or ask for a summary,
          and you see what is sent first.
        </p>
      )}
      <div className="mt-auto flex flex-col gap-2 pt-6 text-[12px] leading-relaxed text-text-subtle">
        {snapshot.isPrivate ? (
          <p data-testid="chat-private-note" className="flex items-start gap-1.5">
            <EyeOff size={13} strokeWidth={1.75} aria-hidden="true" className="mt-0.5 shrink-0" />
            This is a private window: the chat is not saved, like everything else here.
          </p>
        ) : snapshot.saved ? (
          <p data-testid="chat-saved-note">
            Chats are saved on this device, with any page text you send. Find them under Saved
            chats; delete them there, in Settings → AI or with Clear browsing data.
          </p>
        ) : (
          <p data-testid="chat-memory-note">
            Saving chats is off: this chat is gone when you close this window or quit.
          </p>
        )}
      </div>
    </div>
  )
}

/** The conversation; follows a streaming answer until the user scrolls up. */
function MessageList({ snapshot }: { readonly snapshot: ChatSnapshot }) {
  const scroller = useRef<HTMLDivElement>(null)
  const [following, setFollowing] = useState(true)
  const followingRef = useRef(true)
  const { messages } = snapshot
  const lastText = messages.at(-1)?.text.length ?? 0

  useLayoutEffect(() => {
    const element = scroller.current
    if (element !== null && followingRef.current) element.scrollTop = element.scrollHeight
  }, [messages.length, lastText])

  const onScroll = () => {
    const element = scroller.current
    if (element === null) return
    const atBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight <= STICK_THRESHOLD
    followingRef.current = atBottom
    setFollowing(atBottom)
  }

  const lastIndex = messages.length - 1
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scroller}
        data-testid="chat-messages"
        role="log"
        aria-label="Conversation"
        aria-live="off"
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4"
        onScroll={onScroll}
      >
        {snapshot.isPrivate ? (
          <p className="flex items-center gap-1.5 text-[11px] text-text-subtle">
            <EyeOff size={12} strokeWidth={1.75} aria-hidden="true" />
            Private window: this chat is not saved.
          </p>
        ) : (
          !snapshot.saved && (
            <p
              data-testid="chat-not-saved"
              className="flex items-center gap-1.5 text-[11px] text-text-subtle"
            >
              <EyeOff size={12} strokeWidth={1.75} aria-hidden="true" />
              Saving chats is off: this chat is not kept.
            </p>
          )
        )}
        {snapshot.title !== null && snapshot.saved && (
          <p
            data-testid="chat-title"
            className="truncate text-[12px] font-medium text-text-muted [unicode-bidi:plaintext]"
          >
            {snapshot.title === '' ? 'Untitled chat' : snapshot.title}
          </p>
        )}
        {messages.map((message, index) => (
          <ChatMessage
            key={message.id}
            message={message}
            isLast={index === lastIndex}
            canRegenerate={snapshot.canRegenerate}
          />
        ))}
      </div>
      {!following && (
        <button
          type="button"
          data-testid="chat-jump-latest"
          className="absolute bottom-2 left-1/2 inline-flex -translate-x-1/2 items-center gap-1 rounded-full border border-border-strong bg-surface-2 px-2.5 py-1 text-[11px] text-text-muted shadow-overlay hover:text-text"
          onClick={() => {
            const element = scroller.current
            if (element === null) return
            followingRef.current = true
            setFollowing(true)
            element.scrollTop = element.scrollHeight
          }}
        >
          <ArrowDown size={12} strokeWidth={1.75} aria-hidden="true" />
          Latest
        </button>
      )}
    </div>
  )
}

/** The full URL of the link under the pointer or the focus, like a browser's status bubble. */
function LinkPreview() {
  const url = useChat((state) => state.linkPreview)
  if (url === null) return null
  return (
    <div
      data-testid="chat-link-preview"
      className="shrink-0 border-t border-border bg-surface-0 px-3 py-1 font-mono text-[11px] break-all text-text-muted [unicode-bidi:plaintext]"
    >
      {url}
    </div>
  )
}

/**
 * Reads a streaming answer out politely (D-118): what arrived since the last announcement, at
 * most every two seconds, then the rest and how it ended. Hidden from view.
 */
function StreamAnnouncer({ messages }: { readonly messages: readonly ChatMessageState[] }) {
  const [announcement, setAnnouncement] = useState('')
  const last = messages.at(-1)
  const progress = useRef<{ id: number; announced: number; ended: boolean } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (last?.role !== 'assistant') return
    if (progress.current?.id !== last.id) {
      progress.current = { id: last.id, announced: 0, ended: false }
    }
    const state = progress.current
    if (last.status !== 'streaming') {
      if (state.ended) return
      state.ended = true
      if (timer.current !== null) clearTimeout(timer.current)
      timer.current = null
      const rest = last.text.slice(state.announced)
      state.announced = last.text.length
      const ending =
        last.status === 'stopped'
          ? 'Answer stopped.'
          : last.status === 'error'
            ? 'The answer failed.'
            : 'Answer complete.'
      setAnnouncement(`${rest} ${ending}`.trim())
      return
    }
    if (timer.current !== null) return
    timer.current = setTimeout(() => {
      timer.current = null
      const current = useChat.getState().snapshot?.messages.at(-1)
      if (current?.id !== state.id || state.ended) return
      setAnnouncement(current.text.slice(state.announced))
      state.announced = current.text.length
    }, ANNOUNCE_INTERVAL_MS)
  }, [last])

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current)
    },
    [],
  )

  return (
    <div data-testid="chat-announcer" aria-live="polite" role="status" className="sr-only">
      {announcement}
    </div>
  )
}
