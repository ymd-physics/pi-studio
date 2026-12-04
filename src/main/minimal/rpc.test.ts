import { describe, expect, it } from 'vitest'
import { JsonLines } from './rpc'

describe('Pi RPC framing', () => {
  it('enforces a UTF-8 byte limit before parsing, regardless of pipe chunking', () => {
    const bytes = Buffer.from(JSON.stringify({ type: 'event', text: '雪'.repeat(400) }) + '\n')
    for (const size of [1, 17, 65536]) {
      const received: unknown[] = []
      const reader = new JsonLines(record => received.push(record), 1024)
      expect(() => {
        for (let i = 0; i < bytes.length; i += size) reader.push(bytes.subarray(i, i + size))
      }).toThrow(/byte limit/)
      expect(received).toHaveLength(0)
    }
  })
  it('bounds individual records, not the combined size of a pipe chunk', () => {
    const received: unknown[] = []
    const reader = new JsonLines(record => received.push(record), 32)
    reader.push(Buffer.from('{"type":"a"}\n'.repeat(20)))
    expect(received).toHaveLength(20)
  })
  it('preserves multibyte characters and Unicode separators across every byte boundary', () => {
    const expected = [
      { type: 'event', text: '数学 😀\u2028\u2029' },
      { type: 'response', success: true, id: '2' },
    ]
    const bytes = Buffer.from(expected.map((record) => JSON.stringify(record)).join('\r\n') + '\n')
    const actual: unknown[] = []
    const reader = new JsonLines((record) => actual.push(record))
    for (const byte of bytes) reader.push(Buffer.from([byte]))
    expect(actual).toEqual(expected)
  })
  it('does not parse until LF and rejects malformed complete records', () => {
    const actual: unknown[] = []
    const reader = new JsonLines((record) => actual.push(record))
    reader.push(Buffer.from('{"type":"event"}'))
    expect(actual).toHaveLength(0)
    reader.push(Buffer.from('\n\n'))
    expect(actual).toHaveLength(1)
    expect(() => reader.push(Buffer.from('not JSON\n'))).toThrow()
  })
})
