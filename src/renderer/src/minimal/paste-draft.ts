export const isLargePaste = (text: string) => text.length > 1000 || text.split('\n').length > 10
export interface Paste { label: string; content: string }
interface Fold { start: number; end: number; paste: Paste }
interface Frame { text: string; folds: Fold[] }

/** Presentation only. The owner always receives expanded plain text, never markers.
 * Ranges, not a marker regex, distinguish real folds from literal user text. */
export class PasteDraft {
  private frames: Frame[]
  private position = 0
  private counter = 0
  constructor(text: string) { this.frames = [{ text, folds: [] }] }
  get frame() { return this.frames[this.position] }
  get text() { return this.frame.text }
  get fullText() { return this.expand(this.frame, 0, this.text.length) }
  label(make: (id: number) => string, content: string) {
    let label: string
    do { label = make(++this.counter) } while (this.text.includes(label) || content.includes(label))
    return label
  }
  range(start: number, end: number) {
    // A caret inside an atomic marker inserts after it. It must not silently
    // replace the hidden payload merely because the browser left a caret there.
    if (start === end) {
      const fold = this.foldAt(start)
      if (fold) return { start: fold.end, end: fold.end }
    }
    for (const fold of this.frame.folds) {
      if (start > fold.start && start < fold.end) start = fold.start
      if (end > fold.start && end < fold.end) end = fold.end
    }
    return { start, end }
  }
  foldAt(start: number, end = start) {
    return this.frame.folds.find(fold => start < fold.end && end > fold.start || start === end && start > fold.start && start < fold.end)
  }
  private expand(frame: Frame, start: number, end: number) {
    let text = '', at = start
    for (const fold of frame.folds) {
      if (fold.start < start || fold.end > end) continue
      text += frame.text.slice(at, fold.start) + fold.paste.content
      at = fold.end
    }
    return text + frame.text.slice(at, end)
  }
  copy(start: number, end: number) {
    const range = this.range(start, end)
    return this.expand(this.frame, range.start, range.end)
  }
  /** Chromium keeps its editing/IME/undo transactions. Remember their compact
   * frames so undo restores payloads too, including an atomic deleted marker. */
  change(next: string, inputType = '', paste?: Paste, selection?: { start: number; end: number }) {
    if (inputType === 'historyUndo' || inputType === 'historyRedo') {
      const step = inputType === 'historyUndo' ? -1 : 1
      for (let i = this.position + step; i >= 0 && i < this.frames.length; i += step) {
        if (this.frames[i].text === next) { this.position = i; return }
      }
      return // Never resurrect a previous session's DOM undo text as a draft.
    }
    const old = this.frame
    if (next === old.text) return // Repeated input notifications are not another undo frame.
    let start = 0, end = old.text.length, nextEnd = next.length
    while (start < end && start < nextEnd && old.text[start] === next[start]) start++
    while (end > start && nextEnd > start && old.text[end - 1] === next[nextEnd - 1]) { end--; nextEnd-- }
    if (selection && next.startsWith(old.text.slice(0, selection.start)) && next.endsWith(old.text.slice(selection.end)) &&
      next.length >= selection.start + old.text.length - selection.end) {
      start = selection.start; end = selection.end; nextEnd = next.length - (old.text.length - end)
    }
    const inserted = next.slice(start, nextEnd), range = this.range(start, end)
    const text = old.text.slice(0, range.start) + inserted + old.text.slice(range.end)
    const shift = inserted.length - (range.end - range.start)
    const folds = old.folds.filter(fold => fold.end <= range.start || fold.start >= range.end)
      .map(fold => fold.start >= range.end ? { ...fold, start: fold.start + shift, end: fold.end + shift } : fold)
    if (paste && inserted === paste.label) folds.push({ start: range.start, end: range.start + inserted.length, paste })
    folds.sort((a, b) => a.start - b.start)
    this.frames = [...this.frames.slice(0, this.position + 1), { text, folds }]
    this.position++
    // Payload strings are shared between frames, not copied on every keystroke.
    // Bound the extra presentation undo cache; current content is never evicted.
    const payloads = new Set<Paste>()
    let bytes = 0
    for (let i = this.frames.length - 1; i >= 0; i--) {
      bytes += this.frames[i].text.length * 2
      for (const fold of this.frames[i].folds) if (!payloads.has(fold.paste)) { payloads.add(fold.paste); bytes += fold.paste.content.length * 2 }
      if (i < this.frames.length - 1 && (this.frames.length - i > 100 || bytes > 8 * 1024 * 1024)) {
        this.frames = this.frames.slice(i + 1); this.position = this.frames.length - 1; break
      }
    }
  }
}
