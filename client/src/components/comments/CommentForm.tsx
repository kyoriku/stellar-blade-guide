import { useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Send } from 'lucide-react'
import BusyLabel from '../BusyLabel'
import { useAuth } from '../../hooks/useAuth'
import { errorMessage } from '../../services/api'
import { COMMENT_CHALLENGE_MESSAGE } from '../../constants/errorCopy'
import { useToast } from '../../context/ToastContext'
import { COMMENTS_ID } from '../../utils/pageAnchors'
import { pressedByPointer } from '../../utils/pointerPress'
import { saveDraft } from '../../utils/commentDraft'

interface CommentFormProps {
  // ring: the post button was pressed by a key or a screen reader.
  onSubmit: (body: string, ring: boolean) => Promise<void>
  // The thread, as `${contentType}:${contentId}`, and the comment a reply is to: what a draft
  // kept through Sign in is filed under.
  thread: string
  replyTo?: number
  // A draft kept through Sign in, back in the box.
  initialBody?: string
  placeholder?: string
  buttonLabel?: string
  autoFocus?: boolean
  // byPointer: a mouse, pen or finger pressed Cancel, not a key or a screen reader.
  onCancel?: (byPointer: boolean) => void
}

export default function CommentForm({
  onSubmit,
  thread,
  replyTo,
  initialBody = '',
  placeholder = 'Share your thoughts, tips, or questions…',
  buttonLabel = 'Post comment',
  autoFocus = false,
  onCancel,
}: CommentFormProps) {
  const { isAuthenticated } = useAuth()
  const [body, setBody] = useState(initialBody)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const location = useLocation()
  const { showToast } = useToast()
  const formRef = useRef<HTMLFormElement>(null)
  // Whether the post button's last press came from a key or a screen reader.
  const submitRing = useRef(false)

  if (!isAuthenticated) {
    // Signing in comes back to the comments, not the top of the page.
    const from = `${location.pathname}#${COMMENTS_ID}`
    // Text typed before the session ended goes with a plain click, which leaves this tab, and is
    // back in its box on return (utils/commentDraft.ts). A click the browser takes leaves it here.
    const keepDraft = (e: React.MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return
      saveDraft({ path: location.pathname, thread, reply: replyTo ?? null, body }, Date.now())
    }
    return (
      <div className="flex items-center justify-center gap-2 py-5 px-4 rounded-xl border border-gray-800 text-gray-300 text-sm">
        <Link
          to="/login"
          state={{ from }}
          onClick={keepDraft}
          className="text-cyan-400 hover:text-cyan-300 transition-colors font-medium">
          Sign in
        </Link>
        <span>or</span>
        <Link
          to="/register"
          state={{ from }}
          onClick={keepDraft}
          className="text-cyan-400 hover:text-cyan-300 transition-colors font-medium">
          create an account
        </Link>
        <span>to leave a comment</span>
      </div>
    )
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const ring = submitRing.current
    submitRing.current = false
    const trimmed = body.trim()
    // The button is busy or refused rather than disabled, so its presses come here.
    if (isSubmitting || !trimmed || error) return
    setError(null)
    setIsSubmitting(true)
    try {
      await onSubmit(trimmed, ring)
      setBody('')
    } catch (err) {
      // Leaving the page, or a sign-out that swaps the form for its sign-in links, can
      // take the form away while its post is out. The error then has nowhere to show but
      // a toast, as a refused edit's does, with no text left to copy.
      if (formRef.current) setError(errorMessage(err, 'Failed to post comment', COMMENT_CHALLENGE_MESSAGE))
      else showToast(errorMessage(err, 'Failed to post comment'))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <form ref={formRef} onSubmit={(e) => void handleSubmit(e)} className="space-y-2">
      <textarea
        value={body}
        onChange={e => { setBody(e.target.value); setError(null) }}
        placeholder={placeholder}
        autoFocus={autoFocus}
        // Held while a post is out: the form empties or closes when it lands, and
        // anything typed meanwhile would be lost.
        readOnly={isSubmitting}
        rows={3}
        maxLength={2000}
        className="w-full px-3.5 py-3 rounded-xl bg-primary border border-gray-700 text-white placeholder-gray-500 focus:outline-hidden focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500/30 transition-colors text-sm resize-none"
      />
      <div className="flex items-center justify-between">
        {error
          ? <p role="alert" className="text-red-400 text-xs">{error}</p>
          : <span className="text-xs text-gray-400">{body.length}/2000</span>
        }
        <div className="flex items-center gap-2">
          {onCancel && (
            <button
              type="button"
              // Refused while a post is out: it would still land after the form closed.
              onClick={e => { if (!isSubmitting) onCancel(pressedByPointer(e)) }}
              // aria-disabled, not disabled: a disabled button drops focus to <body>.
              aria-disabled={isSubmitting}
              className="px-3 py-1.5 text-sm text-gray-400 hover:text-white transition-colors cursor-pointer aria-disabled:opacity-50 aria-disabled:cursor-not-allowed"
            >
              Cancel
            </button>
          )}
          <button
            type="submit"
            // Busy rather than disabled while the post runs, so it keeps focus and doesn't
            // dim, as the delete dialog's Delete does. Refused, and dimmed (grey in
            // forced colours, through index.css), while the box is empty or an error
            // stands; handleSubmit ignores those presses.
            aria-busy={isSubmitting}
            aria-disabled={!isSubmitting && (!body.trim() || !!error)}
            // Its click comes before the submit, which carries no sign of what pressed it.
            onClick={e => { submitRing.current = !pressedByPointer(e) }}
            className="flex items-center px-4 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 aria-disabled:bg-cyan-500/50 aria-disabled:hover:bg-cyan-500/50 aria-disabled:cursor-not-allowed aria-busy:cursor-progress text-black font-semibold text-sm transition-all duration-200 cursor-pointer"
          >
            <BusyLabel label={buttonLabel} busy={isSubmitting} icon={<Send className="w-3.5 h-3.5" />} gap="gap-1.5" />
          </button>
          {/* The button keeps its name while busy, so the busy text is read out from here. */}
          <span className="sr-only" aria-live="polite">{isSubmitting ? 'Posting…' : ''}</span>
        </div>
      </div>
    </form>
  )
}