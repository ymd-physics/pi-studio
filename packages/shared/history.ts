import type { Message } from './desktop'

export const HISTORY_PAGE_COUNT = 48
export const HISTORY_PAGE_BYTES = 512 * 1024
export const HISTORY_MESSAGE_BYTES = 64 * 1024
export const HISTORY_CHUNK_CHARS = 64 * 1024
export const HISTORY_CACHE_COUNT = 192
export const HISTORY_CACHE_BYTES = 2 * 1024 * 1024

export interface HistoryWindow {
  generation: string
  start: number
  end: number
  total: number
}
export interface HistoryPage extends HistoryWindow { messages: Message[]; firstUserText?: string }
export interface HistoryImage { ref: string; generation: string; bytes: number }
export interface HistoryChunk { text: string; cursor?: string }
