import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigationType, type Location } from 'react-router-dom'
import { MessageSquare } from 'lucide-react'
import Comment from './Comment'
import CommentForm from './CommentForm'
import { useComments } from '../../hooks/useComments'
import { useAuth } from '../../hooks/useAuth'
import { useLateContent, LATE_WAIT_MS, noteJump, restoredFor } from '../../hooks/useScrollMemory'
import { landingTakesFocus } from '../../hooks/useHashJump'
import { focusInPlace, focusLeftNowhere, startTabHere } from '../../utils/focus'
import { COMMENTS_ID } from '../../utils/pageAnchors'
import { takeDraft } from '../../utils/commentDraft'
import { awaitingData } from '../../utils/queryState'

interface CommentSectionProps {
  contentType: 'walkthrough' | 'collectible' | 'level'
  contentId: number
}

export default function CommentSection({ contentType, contentId }: CommentSectionProps) {
  // Keyed on its thread, so a draft or an open dialog never carries over to another page.
  return <CommentThread key={`${contentType}:${contentId}`} contentType={contentType} contentId={contentId} />
}

function CommentThread({ contentType, contentId }: CommentSectionProps) {
  const threadQuery = useComments(contentType, contentId)
  const {
    data: comments = [],
    isLoading,
    isFetching,
    isPaused,
    // Only an error with no thread held (TanStack's isLoadingError): a first load that
    // failed, with nothing posted meanwhile. A failed reload keeps the thread TanStack
    // holds on screen, with any dialog open over it.
    isLoadingError,
    postComment,
    postReply,
    editComment,
    deleteComment,
  } = threadQuery
  const awaiting = awaitingData(threadQuery)

  const location = useLocation()
  const navigationType = useNavigationType()
  const { isAuthenticated } = useAuth()
  const thread = `${contentType}:${contentId}`
  const [highlightId, setHighlightId] = useState<number | null>(null)
  // The navigation handled: its location object, since a key can repeat ('default'). Comment
  // mutations change `comments` and re-run the effect; only a new navigation lands again.
  const landedFor = useRef<Location | null>(null)
  // The navigation whose comment the thread lacked when it first loaded.
  const missedFor = useRef<Location | null>(null)
  // Focus lands here after a delete, which takes its own Delete button with it, and after a password
  // sign-in or a sign-up from the comment form, which returns to the header row's id.
  const headingRef = useRef<HTMLHeadingElement>(null)
  // A restore whose place reaches the thread waits for it.
  const sectionRef = useRef<HTMLElement>(null)
  // isLoading rather than awaiting, so a thread held offline doesn't hold up a restore.
  useLateContent(sectionRef, !isLoading, LATE_WAIT_MS)

  // Highlight on navigation to a #comment-<id> anchor — from the notification
  // bell, or a directly-shared link. Waits for comments to render (the
  // `comments` dep) then scrolls + highlights once per navigation. No-op if the
  // target isn't present (deleted/collapsed) — you just land on the page.
  useEffect(() => {
    if (awaiting || landedFor.current === location) return
    // Each navigation leaves lit only the comment it lands on, so none after a Back the restore claims.
    setHighlightId(null)
    const m = location.hash.match(/^#comment-(\d+)$/)
    if (!m) return
    // A Back, Forward or reload to an entry with a saved place goes back there, with no highlight.
    if (restoredFor(location, navigationType)) {
      landedFor.current = location
      return
    }
    const el = document.getElementById(`comment-${m[1]}`)
    if (!el) {
      // Not rendered yet (re-runs when `comments` updates), or gone, as a deleted reply is: the next
      // Tab starts where the reader is rather than after the link left in the bell's panel.
      if (missedFor.current !== location && landingTakesFocus(location, navigationType) && focusLeftNowhere()) startTabHere()
      missedFor.current = location
      return
    }
    landedFor.current = location
    el.scrollIntoView({ behavior: 'instant', block: 'center' })
    // Its landing is the reader's place, even where its scroll doesn't count.
    noteJump(location)
    setHighlightId(Number(m[1]))
    // A link, the bell's included, hands focus to the comment, as a section link does to its
    // heading. It wears no ring, as those headings don't: the highlight shows where it is.
    if (landingTakesFocus(location, navigationType)) focusInPlace(el, { preventScroll: true, focusVisible: false })
  }, [awaiting, comments, location, navigationType])

  // A comment half-written before the reader followed the form's Sign in, back once they return
  // signed in: under its comment when it was a reply to one that still shows, else in the thread's
  // own box. Taken once the thread has loaded, and any refetch of a cached one has landed, which
  // says whether that comment still shows: a reply form a refetch took away would take the text.
  // isPaused: a fetch held offline hasn't landed either.
  const [draft, setDraft] = useState<{ reply: number | null; body: string } | null>(null)
  const draftTaken = useRef(false)
  useEffect(() => {
    if (!isAuthenticated || isFetching || isPaused || draftTaken.current) return
    draftTaken.current = true
    const kept = takeDraft(location.pathname, thread, Date.now())
    if (!kept) return
    const replyShows = kept.reply !== null && comments.some(c => c.id === kept.reply && !c.is_deleted)
    setDraft({ reply: replyShows ? kept.reply : null, body: kept.body })
  }, [isAuthenticated, isFetching, isPaused, comments, location.pathname, thread])

  // Clear the highlight a moment later — decoupled from the nav effect so a
  // comment mutation mid-highlight can't cancel or restart the timer.
  useEffect(() => {
    if (highlightId === null) return
    const t = setTimeout(() => setHighlightId(null), 2000)
    return () => clearTimeout(t)
  }, [highlightId])

  const totalCount = comments.reduce((sum, c) => sum + 1 + (c.replies?.length ?? 0), 0)

  return (
    <section ref={sectionRef} className="my-8 pt-8 border-t border-gray-800">
      {/* Header. The comments' id is on this row, as a section's is on the section: never on the
          section, whose id the level and type pages' Contents would light, nor on the heading,
          which the browser's own landing on an id (a typed fragment, Back) would focus. */}
      <div id={COMMENTS_ID} className="scroll-anchor flex items-center gap-2 mb-4">
        <MessageSquare className="w-5 h-5 text-cyan-400" />
        <h2 ref={headingRef} data-comments-heading tabIndex={-1} className="text-lg font-semibold text-white">
          Comments
          {/* Read from its own copy, which carries the space the margin shows: inline, the
              name ran together ("Comments(5)"). */}
          {totalCount > 0 && (<>
            <span aria-hidden="true" className="ml-2 text-sm font-normal text-gray-400">({totalCount})</span>
            <span className="sr-only"> ({totalCount})</span>
          </>)}
        </h2>
      </div>

      {/* Post a comment */}
      <div className="mb-4">
        {/* Mounted again for a draft, which its box starts with. */}
        <CommentForm
          key={draft?.reply === null ? 'draft' : 'form'}
          onSubmit={postComment}
          thread={thread}
          initialBody={draft?.reply === null ? draft.body : undefined}
        />
      </div>

      {/* Comments list */}
      {awaiting ? (
        <div className="space-y-4">
          {[1, 2, 3].map(i => (
            <div key={i} className="animate-pulse">
              <div className="flex items-center gap-2 mb-2">
                <div className="w-7 h-7 rounded-full bg-gray-700" />
                <div className="h-4 w-24 bg-gray-700 rounded" />
                <div className="h-4 w-12 bg-gray-700/50 rounded ml-auto" />
              </div>
              <div className="h-4 bg-gray-700/50 rounded w-3/4 mb-1" />
              <div className="h-4 bg-gray-700/50 rounded w-1/2" />
            </div>
          ))}
        </div>
      ) : isLoadingError ? (
        <p className="text-gray-400 text-sm">Failed to load comments</p>
      ) : comments.length === 0 ? (
        <p className="text-gray-400 text-sm">No comments yet. Be the first!</p>
      ) : (
        <div className="divide-y divide-gray-800/50">
          {comments.map(comment => (
            <Comment
              key={comment.id}
              comment={comment}
              contentType={contentType}
              contentId={contentId}
              onReply={postReply}
              onEdit={editComment}
              onDelete={deleteComment}
              headingRef={headingRef}
              highlightId={highlightId}
              draftReply={draft !== null && draft.reply === comment.id ? draft.body : undefined}
            />
          ))}
        </div>
      )}
    </section>
  )
}