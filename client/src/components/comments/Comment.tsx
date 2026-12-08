import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { MessageSquare, Pencil, Trash2, User, ChevronDown, ChevronUp } from 'lucide-react'
import { useAuth } from '../../hooks/useAuth'
import type { CommentData } from '../../hooks/useComments'
import { ApiError, errorMessage } from '../../services/api'
import { COMMENT_CHALLENGE_MESSAGE } from '../../constants/errorCopy'
import { useToast } from '../../context/ToastContext'
import { canDeleteComment, roleRank } from '../../utils/roles'
import { focusBelowNavbar, focusLeftNowhere, giveUpFocus, showsBelowNavbar, startTabHere } from '../../utils/focus'
import { pressedByPointer } from '../../utils/pointerPress'
import { showIfDialogClosed, showIfGone } from '../../utils/unseenResult'
import CommentForm from './CommentForm'
import ConfirmModal from '../ConfirmModal'
import BusyLabel from '../BusyLabel'

interface CommentProps {
  comment: CommentData
  contentType: string
  contentId: number
  onReply: (parentId: number, body: string) => Promise<void>
  onEdit: (commentId: number, body: string) => Promise<void>
  onDelete: (commentId: number) => Promise<void>
  // Takes focus once a delete takes away the Delete button that had it, or a refusal
  // shows that button is out of date.
  headingRef: RefObject<HTMLHeadingElement | null>
  depth?: number
  highlightId?: number | null
  // A reply to this comment, half-written before a sign-in: its form opens again with it.
  draftReply?: string
}

function timeAgo(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 30) return `${days}d ago`
  return new Date(dateStr).toLocaleDateString()
}

export default function Comment({
  comment,
  contentType,
  contentId,
  onReply,
  onEdit,
  onDelete,
  headingRef,
  depth = 0,
  highlightId = null,
  draftReply,
}: CommentProps) {
  const { user } = useAuth()
  const { showToast } = useToast()
  const [showReplyForm, setShowReplyForm] = useState(false)
  // The draft the reply form opens with, until it closes. It takes no focus, which a sign-in's
  // return has given the Comments heading.
  const [replyDraft, setReplyDraft] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (draftReply === undefined) return
    setReplyDraft(draftReply)
    setShowReplyForm(true)
  }, [draftReply])
  const [isEditing, setIsEditing] = useState(false)
  const [editBody, setEditBody] = useState(comment.body)
  const [editError, setEditError] = useState<string | null>(null)
  const [showReplies, setShowReplies] = useState(true)
  const [isDeleting, setIsDeleting] = useState(false)
  const [showDeleteModal, setShowDeleteModal] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const deleteButtonRef = useRef<HTMLButtonElement>(null)
  // Read when a delete settles. The browser closes the dialog at once, a task or a frame before its
  // close event, and leaving the page takes it with the comment.
  const deleteDialogRef = useRef<HTMLDialogElement>(null)
  // Where focus goes after the dialog follows the outcome. A cancel or a failed
  // delete gives it back to the Delete button, unless the server refused it
  // (below) or the button is off screen or behind the navbar. A successful delete
  // takes that button with the comment's actions, so the heading gets it once both
  // the dialog's close and the list's update have landed: the list updates on
  // TanStack's timer, in no fixed order with the close.
  const deleted = useRef(false)
  const dialogGone = useRef(false)
  const listUpdated = useRef(false)
  // A refused delete shows the Delete button is out of date. The refusal's session
  // refresh (the viewer's role) or thread reload (the author's), whichever carries the
  // change, normally takes it away. If that one fails, the stale button stays until a
  // later one of the same kind lands, and focus still goes to the heading. This holds
  // until the dialog opens again: a later failure in the same dialog doesn't change it.
  const refused = useRef(false)
  // Whether the result landed with its dialog already closed: Back, Forward or a forced close.
  const landedUnseen = useRef(false)
  // preventScroll: the heading can be a long way up a thread. A result that landed unseen can find
  // it out of sight: focus stays on the page then, and the next Tab starts where the reader is.
  const focusHeading = useCallback(() => {
    const heading = headingRef.current
    if (!heading) return
    if (!landedUnseen.current || showsBelowNavbar(heading)) heading.focus({ preventScroll: true })
    else if (focusLeftNowhere(deleteButtonRef.current)) {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      startTabHere()
    }
  }, [headingRef])
  const focusHeadingOnceDeleted = useCallback(() => {
    if (!deleted.current || !dialogGone.current || !listUpdated.current) return
    // Only when the delete left focus nowhere: anyone who moved on meanwhile keeps their place.
    if (!focusLeftNowhere(deleteButtonRef.current)) return
    focusHeading()
  }, [focusHeading])
  // The list's update reaches this comment one of two ways: a soft delete
  // re-renders it as deleted, and a hard removal unmounts it.
  useEffect(() => {
    if (!comment.is_deleted || !deleted.current) return
    listUpdated.current = true
    focusHeadingOnceDeleted()
  }, [comment.is_deleted, focusHeadingOnceDeleted])
  useEffect(() => () => {
    if (!deleted.current) return
    listUpdated.current = true
    focusHeadingOnceDeleted()
  }, [focusHeadingOnceDeleted])
  const [isSaving, setIsSaving] = useState(false)
  // Focus follows the edit: into the text box, caret at the end, when it opens, and back
  // to Edit once Cancel or a save closes it. Each takes away the control that had focus.
  const editorRef = useRef<HTMLDivElement>(null)
  const editBoxRef = useRef<HTMLTextAreaElement>(null)
  const editButtonRef = useRef<HTMLButtonElement>(null)
  const editClosed = useRef(false)
  // Whether the editor showed below the navbar as it closed. If not, the reader scrolled away
  // while a save was out, and focus stays on the page: an Edit they can't see would
  // take their next Space, and moving focus to it mustn't scroll them back either.
  const editorOnScreen = useRef(true)
  // Cancel pressed by a key or a screen reader: Edit takes focus back with the ring.
  const editRing = useRef(false)
  useEffect(() => {
    if (isEditing) {
      const box = editBoxRef.current
      if (box) {
        box.focus()
        box.setSelectionRange(box.value.length, box.value.length)
      }
    } else if (editClosed.current) {
      editClosed.current = false
      // Not if someone moved on while a save was out. An editor scrolled away leaves focus on the
      // page, and the next Tab starts where the reader is.
      if (!focusLeftNowhere()) return
      const edit = editButtonRef.current
      if (!editorOnScreen.current) startTabHere()
      else if (edit) focusBelowNavbar(edit, editRing.current ? { focusVisible: true } : undefined)
    }
  }, [isEditing])
  // Focus goes back to Reply once Cancel or a reply that landed closes the reply form,
  // on the same terms as Edit: not if someone moved on while a reply was posting, or
  // scrolled the form off the screen or behind the navbar.
  const replyFormRef = useRef<HTMLDivElement>(null)
  const replyButtonRef = useRef<HTMLButtonElement>(null)
  const replyClosed = useRef(false)
  const replyFormOnScreen = useRef(true)
  const replyRing = useRef(false)
  useEffect(() => {
    if (showReplyForm || !replyClosed.current) return
    replyClosed.current = false
    if (!focusLeftNowhere()) return
    const reply = replyButtonRef.current
    if (!replyFormOnScreen.current) startTabHere()
    else if (reply) focusBelowNavbar(reply, replyRing.current ? { focusVisible: true } : undefined)
  }, [showReplyForm])

  // A comment whose author deleted their account arrives with user null, and a
  // guest is null too: compared bare, undefined === undefined would make a guest
  // its owner.
  const isOwner = !!comment.user && user?.id === comment.user.id
  // Edit is the author's alone; Delete follows rank (utils/roles.ts mirrors the server).
  const canDelete = canDeleteComment(user, comment.user)
  const hasReplies = comment.replies && comment.replies.length > 0
  const saveRefused = !editBody.trim() || editBody.trim() === comment.body || !!editError

  // ring: Cancel, or the Post or Save that landed, was pressed by a key or a screen reader.
  const closeReply = (ring = false) => {
    const form = replyFormRef.current
    replyRing.current = ring
    replyFormOnScreen.current = !form || showsBelowNavbar(form)
    replyClosed.current = true
    setShowReplyForm(false)
    setReplyDraft(undefined)
  }
  const handleReply = async (body: string, ring: boolean) => {
    await onReply(comment.id, body)
    closeReply(ring)
  }

  const closeEdit = (ring = false) => {
    const editor = editorRef.current
    editRing.current = ring
    editorOnScreen.current = !editor || showsBelowNavbar(editor)
    editClosed.current = true
    setIsEditing(false)
    setEditError(null)
  }
  const handleEdit = async (ring: boolean) => {
    const trimmed = editBody.trim()
    if (!trimmed || trimmed === comment.body) { closeEdit(ring); return }
    setEditError(null)
    setIsSaving(true)
    try {
      await onEdit(comment.id, trimmed)
      closeEdit(ring)
    } catch (err) {
      // Collapsing the replies above, or leaving the page, can take the editor away while
      // its save is out. The error then has nowhere to show but a toast, as a delete's
      // does once the browser has closed its dialog, with no text left to copy.
      if (editorRef.current) setEditError(errorMessage(err, 'Failed to edit comment', COMMENT_CHALLENGE_MESSAGE))
      else showToast(errorMessage(err, 'Failed to edit comment'))
    } finally {
      setIsSaving(false)
    }
  }
  const openDeleteModal = () => {
    deleted.current = false
    refused.current = false
    landedUnseen.current = false
    dialogGone.current = false
    listUpdated.current = false
    setDeleteError(null)
    setShowDeleteModal(true)
  }
  // ring: Cancel or ✕ closed the dialog by a key or a screen reader.
  const handleDialogClosed = (ring: boolean) => {
    dialogGone.current = true
    if (deleted.current) focusHeadingOnceDeleted()
    // The refusal showed the Delete button is out of date: its refresh or reload
    // normally takes it away, before or after this close.
    else if (refused.current) focusHeading()
    else if (deleteButtonRef.current) {
      const button = deleteButtonRef.current
      // Back, Forward or a typed fragment can leave it off screen or behind the navbar, where it
      // would take the reader's next Space: focus stays on the page then, even where the dialog's
      // close gave it, and the next Tab starts where the reader is. Partly behind the bar, it comes
      // out from under it first.
      if (showsBelowNavbar(button)) focusBelowNavbar(button, ring ? { focusVisible: true } : undefined)
      else if (focusLeftNowhere(button)) giveUpFocus(button)
    }
    // Gone for good already: the session ended, or a refresh landed after a reopen.
    else headingRef.current?.focus({ preventScroll: true })
  }
  const closeDeleteModal = () => {
    setDeleteError(null)
    setShowDeleteModal(false)
  }

  const handleDelete = async () => {
    setDeleteError(null)
    setIsDeleting(true)
    try {
      await onDelete(comment.id)
      // Its dialog closed first, so the result can land out of sight: a toast says it went through.
      const unseen = !deleteDialogRef.current?.open
      landedUnseen.current = unseen
      deleted.current = true
      closeDeleteModal()
      const toast = () => showToast('The comment was deleted.', { variant: 'info' })
      if (unseen) toast()
      // Landed just before Back to another page, the change never paints there.
      else showIfGone(() => headingRef.current, toast)
    } catch (err) {
      refused.current ||= err instanceof ApiError && err.status === 403 && err.fromServer
      landedUnseen.current = !deleteDialogRef.current?.open
      const message = errorMessage(err, 'Failed to delete comment')
      // A dialog the browser closed mid-delete has nowhere to show the error, and nor has one that
      // Back closes before any frame paints it.
      if (deleteDialogRef.current?.open) {
        setDeleteError(message)
        showIfDialogClosed(() => deleteDialogRef.current, () => showToast(message))
      } else {
        showToast(message)
        // That close gave focus back to the Delete button, which the refusal shows is
        // out of date: its refresh or reload normally takes it away.
        if (refused.current && focusLeftNowhere(deleteButtonRef.current)) focusHeading()
      }
    } finally {
      setIsDeleting(false)
    }
  }

  return (
    <div
      id={`comment-${comment.id}`}
      className={`scroll-mt-24 transition-[box-shadow,background-color,border-radius] duration-700 ${depth > 0 ? 'pl-4 border-l border-gray-800' : ''} ${comment.id === highlightId ? 'rounded-lg ring-2 ring-cyan-400/60 bg-cyan-500/5' : ''}`}
    >
      <div className="py-4">
        {/* Author row */}
        <div className="flex items-center gap-2 mb-2">
          <div className="w-7 h-7 rounded-full bg-cyan-400/20 border border-cyan-400/20 flex items-center justify-center overflow-hidden flex-shrink-0">
            {comment.user?.avatar_url
              // The name beside it is read; the avatar would say it twice.
              ? <img src={comment.user.avatar_url} alt={comment.user.username} aria-hidden="true" className="w-full h-full object-cover" />
              : <User className="w-3.5 h-3.5 text-cyan-400" />
            }
          </div>
          <span className="text-sm font-medium text-gray-200">
            {comment.user?.username ?? '[deleted]'}
          </span>
          {/* Moderators and admins only, as on the admin page: a role typed by hand
              outside the three ranks as a user and gets none. */}
          {comment.user && roleRank(comment.user.role) > roleRank('user') && (
            <span className="text-xs px-1.5 py-0.5 rounded bg-cyan-400/10 text-cyan-400 border border-cyan-400/20">
              {comment.user.role}
            </span>
          )}
          <span className="text-xs text-gray-400 ml-auto mr-4">{timeAgo(comment.created_at)}</span>
        </div>

        {/* Body */}
        {comment.is_deleted ? (
          <p className="text-gray-400 text-sm italic">[deleted]</p>
        ) : isEditing ? (
          <div ref={editorRef} className="space-y-2">
              <textarea
                ref={editBoxRef}
                value={editBody}
                onChange={e => { setEditBody(e.target.value); setEditError(null) }}
                // Held while a save is out: the editor closes when it lands, and
                // anything typed meanwhile would be lost.
                readOnly={isSaving}
                rows={3}
                maxLength={2000}
                className="w-full px-3.5 py-3 rounded-xl bg-primary border border-gray-700 text-white focus:outline-hidden focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500/30 transition-colors text-sm resize-none"
              />
              <div className="flex gap-2 justify-end">
                {editError
                  ? <p role="alert" className="text-red-400 text-xs my-auto mr-auto">{editError}</p>
                  : <span className="text-xs text-gray-400 my-auto mr-auto">{editBody.length}/2000</span>
                }
                <button
                  // Refused while a save is out, as the delete dialog refuses its way
                  // out mid-delete: the save would still land after the editor closed.
                  onClick={e => { if (!isSaving) closeEdit(!pressedByPointer(e)) }}
                  // aria-disabled, not disabled: a disabled button drops focus to <body>.
                  aria-disabled={isSaving}
                  className="px-3 py-1.5 text-sm text-gray-400 hover:text-white transition-colors cursor-pointer aria-disabled:opacity-50 aria-disabled:cursor-not-allowed"
                >
                  Cancel
                </button>
                <button
                  // Busy rather than disabled while the save runs, so it keeps focus and
                  // doesn't dim, as the delete dialog's Delete does. Refused, and dimmed
                  // (grey in forced colours, through index.css), while there's nothing
                  // new to save or an error stands.
                  onClick={e => { if (!isSaving && !saveRefused) void handleEdit(!pressedByPointer(e)) }}
                  aria-busy={isSaving}
                  aria-disabled={!isSaving && saveRefused}
                  className="px-4 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 aria-disabled:bg-cyan-500/30 aria-disabled:hover:bg-cyan-500/30 aria-disabled:cursor-not-allowed aria-busy:cursor-progress text-black font-semibold text-sm transition-all cursor-pointer"
                >
                  <BusyLabel label="Save" busy={isSaving} />
                </button>
                {/* Save keeps its name while busy, so the busy text is read out from here. */}
                <span className="sr-only" aria-live="polite">{isSaving ? 'Saving…' : ''}</span>
              </div>
          </div>
        ) : (
          <p className="text-gray-300 text-sm leading-relaxed whitespace-pre-wrap">{comment.body}</p>
        )}

        {/* Actions */}
        {!comment.is_deleted && !isEditing && (
          <div className="flex items-center gap-3 mt-2">
            {depth === 0 && user && !showReplyForm && (
              <button
                ref={replyButtonRef}
                onClick={() => setShowReplyForm(true)}
                title="Reply to comment"
                className="flex items-center gap-1 text-xs text-gray-400 hover:text-cyan-400 transition-colors cursor-pointer"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                Reply
              </button>
            )}

            {canDelete && !showReplyForm && (
              <>
                {isOwner && (
                  <button
                    ref={editButtonRef}
                    onClick={() => { setIsEditing(true); setEditBody(comment.body) }}
                    title="Edit comment"
                    className="flex items-center gap-1 text-xs text-gray-400 hover:text-gray-100 transition-colors cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    Edit
                  </button>
                )}
                <button
                  ref={deleteButtonRef}
                  // Ignored while a delete is out. If the browser closes the dialog
                  // mid-delete, this is where the delete shows until it lands.
                  onClick={() => { if (!isDeleting) openDeleteModal() }}
                  aria-busy={isDeleting}
                  title="Delete comment"
                  className="flex items-center text-xs text-gray-400 hover:text-red-400 transition-colors cursor-pointer aria-busy:cursor-progress"
                >
                  <BusyLabel label="Delete" busy={isDeleting} icon={<Trash2 className="w-3.5 h-3.5" />} gap="gap-1" />
                </button>
                {/* The dialog's own announcement goes with it, so this reads out a
                    delete the browser closed the dialog on. */}
                <span className="sr-only" aria-live="polite">{isDeleting && !showDeleteModal ? 'Deleting…' : ''}</span>
              </>
            )}

            {hasReplies && (
              <button
                onClick={() => setShowReplies(p => !p)}
                className="flex items-center gap-1 text-xs text-gray-400 hover:text-white transition-colors ml-auto mr-4 cursor-pointer"
              >
                {showReplies ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                {comment.replies!.length} {comment.replies!.length === 1 ? 'reply' : 'replies'}
              </button>
            )}
          </div>
        )}

        {/* Reply form */}
        {showReplyForm && (
          <div ref={replyFormRef} className="mt-3">
            <CommentForm
              onSubmit={handleReply}
              thread={`${contentType}:${contentId}`}
              replyTo={comment.id}
              initialBody={replyDraft}
              placeholder={`Reply to ${comment.user?.username ?? 'comment'}...`}
              buttonLabel="Reply"
              autoFocus={replyDraft === undefined}
              onCancel={byPointer => closeReply(!byPointer)}
            />
          </div>
        )}
      </div>

      {/* Nested replies */}
      {hasReplies && showReplies && (
        <div className="space-y-0">
          {comment.replies!.map(reply => (
            <Comment
              key={reply.id}
              comment={reply}
              contentType={contentType}
              contentId={contentId}
              onReply={onReply}
              onEdit={onEdit}
              onDelete={onDelete}
              headingRef={headingRef}
              depth={depth + 1}
              highlightId={highlightId}
            />
          ))}
        </div>
      )}

      {/* Delete confirmation, mounted only while open */}
      {showDeleteModal && (
        <ConfirmModal
          title="Delete comment"
          message="This comment will be removed. This action cannot be undone."
          confirmLabel="Delete"
          onConfirm={() => void handleDelete()}
          onCancel={closeDeleteModal}
          // The delete, if one is out, carries on; the Delete button shows it.
          onForcedClose={closeDeleteModal}
          onClosed={handleDialogClosed}
          dialogRef={deleteDialogRef}
          isLoading={isDeleting}
          error={deleteError}
        />
      )}
    </div>
  )
}