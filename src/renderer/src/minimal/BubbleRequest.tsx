import { useRef, useState } from 'react'
import type { BubbleAPI, BubbleChoice, BubbleSession } from '../../../../packages/shared/bubble'
import { useUiText } from './language'

export function BubbleRequest({ session, api }: { session: BubbleSession; api: Pick<BubbleAPI, 'answer' | 'restore'> }) {
  const t = useUiText(), request = session.request!
  const [sending, setSending] = useState(false), [error, fail] = useState('')
  const inFlight = useRef(false)
  const respond = async (choice: BubbleChoice['choice']) => {
    if (inFlight.current) return
    inFlight.current = true; setSending(true); fail('')
    try {
      await api.answer({ handle: session.handle, epoch: session.epoch, id: request.id, choice })
      // Keep the old request disabled until native state removes/replaces it.
    } catch (e) { inFlight.current = false; setSending(false); fail(String(e)) }
  }
  const direct = request.method === 'confirm' || request.method === 'select'
  return <div className="bubble-request" aria-busy={sending}>
    {request.title && <h3>{request.title}</h3>}
    {request.message && <div className="request-message">{request.message}</div>}
    <div className="request-actions">
      {direct ? <>
        <button disabled={sending} onClick={() => void respond('cancel')}>{t('Cancel')}</button>
        {request.method === 'confirm'
          ? <button className="request-confirm" disabled={sending} onClick={() => void respond('confirm')}>{t('Confirm')}</button>
          : request.options.map((option, index) => <button key={index} disabled={sending} onClick={() => void respond(index)}>{option}</button>)}
      </> : <button onClick={() => void api.restore(session.handle).catch(e => fail(String(e)))}>{t('Review in Studio')}</button>}
    </div>
    {error && <p className="request-error" role="alert">{error}</p>}
  </div>
}
