import { useEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type KeyboardEvent, type RefObject, type SyntheticEvent } from 'react'
import { isLargePaste, PasteDraft, type Paste } from './paste-draft'
import { estimatedTokens } from './token-speed'
import { useUiText } from './language'

export function usePasteDraft(draft: string, setDraft: (text: string) => void, owner: string, inputRef: RefObject<HTMLTextAreaElement>) {
  const t = useUiText()
  const [, redraw] = useState(0)
  const state = useRef({ owner, source: draft, editor: new PasteDraft(draft) })
  const [preview, setPreview] = useState<string>()
  const before = useRef<{ start: number; end: number }>()
  const pending = useRef<Paste>()
  if (state.current.owner !== owner || state.current.source !== draft) {
    state.current = { owner, source: draft, editor: new PasteDraft(draft) }
    before.current = undefined; pending.current = undefined
    if (preview !== undefined) setPreview(undefined)
  }
  const editor = state.current.editor
  useEffect(() => {
    const input = inputRef.current
    const remember = () => { if (input) before.current = { start: input.selectionStart, end: input.selectionEnd } }
    input?.addEventListener('beforeinput', remember)
    return () => input?.removeEventListener('beforeinput', remember)
  }, [inputRef])
  const publish = () => {
    const text = editor.fullText
    state.current.source = text
    setDraft(text)
    redraw(n => n + 1)
  }
  const change = (input: HTMLTextAreaElement, inputType = '') => {
    editor.change(input.value, inputType, pending.current, before.current)
    pending.current = undefined; before.current = undefined
    if (input.value !== editor.text) input.value = editor.text
    publish()
  }
  const insert = (text: string, paste?: Paste) => {
    const input = inputRef.current
    if (!input) return
    const range = editor.range(input.selectionStart, input.selectionEnd)
    input.setSelectionRange(range.start, range.end)
    before.current = range; pending.current = paste
    const next = editor.text.slice(0, range.start) + text + editor.text.slice(range.end)
    // Only insert a single-line marker (or delete it), preserving Chromium undo.
    document.execCommand?.('insertText', false, text)
    if (editor.text !== next) { input.value = next; change(input) }
    queueMicrotask(() => {
      if (inputRef.current === input && state.current.editor === editor) input.setSelectionRange(range.start + text.length, range.start + text.length)
    })
  }
  const marker = (text: string) => {
    const tokens = Math.ceil(estimatedTokens(text)).toLocaleString('en-US')
    const label = editor.label(id => t('[Paste #{id} · {tokens} tokens]', { id, tokens }), text)
    return { label, content: text }
  }
  const closePreview = () => { setPreview(undefined); inputRef.current?.focus() }
  return {
    text: editor.text,
    preview,
    closePreview,
    paste(text: string) {
      text = text.replace(/\r\n?/g, '\n')
      if (!isLargePaste(text)) return false
      const paste = marker(text)
      insert(paste.label, paste)
      return true
    },
    onChange: (event: ChangeEvent<HTMLTextAreaElement>) => change(event.currentTarget, (event.nativeEvent as InputEvent).inputType),
    onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
      const input = event.currentTarget, start = input.selectionStart, end = input.selectionEnd
      if (event.nativeEvent.isComposing) return false
      if (start === end && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const fold = editor.frame.folds.find(fold => event.key === 'ArrowLeft' ? start > fold.start && start <= fold.end : event.key === 'ArrowRight' && start >= fold.start && start < fold.end)
        if (fold) { event.preventDefault(); const at = event.key === 'ArrowLeft' ? fold.start : fold.end; input.setSelectionRange(at, at); return true }
      }
      const range = editor.range(event.key === 'Backspace' && start === end ? Math.max(0, start - 1) : start,
        event.key === 'Delete' && start === end ? end + 1 : end)
      if (['Backspace', 'Delete'].includes(event.key) && editor.foldAt(range.start, range.end)) input.setSelectionRange(range.start, range.end)
      return false
    },
    onDoubleClick(event: SyntheticEvent<HTMLTextAreaElement>) {
      const input = event.currentTarget
      const fold = editor.foldAt(input.selectionStart, input.selectionEnd)
      if (fold) setPreview(fold.paste.content)
    },
    copy(event: ClipboardEvent<HTMLTextAreaElement>, cut = false) {
      const input = event.currentTarget, start = input.selectionStart, end = input.selectionEnd
      if (start === end || !editor.foldAt(start, end)) return
      event.preventDefault()
      event.clipboardData.setData('text/plain', editor.copy(start, end))
      if (cut) insert('')
    },
  }
}
