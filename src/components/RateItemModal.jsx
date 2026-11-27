import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Icon from '../components/Icon'
import './RateItemModal.css'

const WORDS = ['Poor', 'Fair', 'Okay', 'Good', 'Great']
const MAX = 200

export default function RateItemModal({
  open,
  onClose,
  item,
  vendorName,
  orderedAt,
  onSubmit,
  initialText = '',                                            
  initialRating = 0,                                          
  question = 'How was it?',                                    
  placeholder = 'What did you like about it?',                   
  footnote = 'Only students who ordered this item can rate it.', 
}) {
  const [rating, setRating] = useState(0)
  const [text, setText] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const closeRef = useRef(null)
  const dialogRef = useRef(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose }, [onClose])

  
  useEffect(() => {
    if (!open) return undefined
    setRating(initialRating || 0)   /
    setText(initialText || '')   
    setError('')
    setSubmitting(false)
    const prevFocus = document.activeElement
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()

    const onKey = (e) => {
      if (e.key === 'Escape') { onCloseRef.current(); return }
      if (e.key !== 'Tab' || !dialogRef.current) return
      const f = dialogRef.current.querySelectorAll('button:not([disabled]), textarea, [tabindex]:not([tabindex="-1"])')
      if (!f.length) return
      const first = f[0]
      const last = f[f.length - 1]
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
      prevFocus?.focus?.()
    }
  }, [open])

  if (!open || !item) return null

  const orderedLabel = orderedAt
    ? new Date(orderedAt).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' })
    : ''
  const meta = [vendorName, orderedLabel && `Ordered ${orderedLabel}`].filter(Boolean).join(' · ')

  const submit = async () => {
    if (submitting) return
    if (!rating) { setError('Pick a star rating first.'); return }
    setSubmitting(true)
    setError('')
    try {
      await onSubmit({ rating, text: text.trim() })
    } catch (err) {
      setError(err?.message || 'We couldn’t save your rating. Please try again.')
      setSubmitting(false)
    }
  }

  return createPortal(
    <div className="ri-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="ri-modal" role="dialog" aria-modal="true" aria-labelledby="ri-title" ref={dialogRef}>
        {/* ---------- Header ---------- */}
        <header className="ri-head">
          <div className="ri-head__text">
            <h2 id="ri-title">{item.name}</h2>   
            <p>{meta}</p>  
          </div>
          <button ref={closeRef} type="button" className="ri-close" onClick={onClose} aria-label="Close">
            <Icon name="close" size={18} />
          </button>
        </header>

        <div className="ri-body">


          {/* ---------- Stars ---------- */}
          <p className="ri-q" id="ri-q">{question}</p>
          <div className="ri-stars" role="radiogroup" aria-labelledby="ri-q">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={rating === n}
                aria-label={`${n} star${n === 1 ? '' : 's'}`}
                className={`ri-star ${n <= rating ? 'ri-star--on' : ''}`}
                onClick={() => { setRating(n); setError('') }}
              >
                <Icon name="starFilled" size={34} />
              </button>
            ))}
          </div>
          <p className="ri-word" aria-live="polite">{rating ? WORDS[rating - 1] : ''}</p>

          {/* ---------- Comment ---------- */}
          <label className="ri-label" htmlFor="ri-comment">
            Add a comment <span>(optional)</span>
          </label>
          <textarea
            id="ri-comment"
            className="ri-text"
            value={text}
            maxLength={MAX}
            onChange={(e) => setText(e.target.value)}
            placeholder={placeholder}
            rows={4}
          />
          <p className="ri-count">{text.length}/{MAX}</p>

          {error && <p className="ri-error" role="alert">{error}</p>}

          {/* ---------- Actions ---------- */}
          <div className="ri-actions">
            <button type="button" className="ri-btn ri-btn--ghost" onClick={onClose}>Cancel</button>
            <button type="button" className="ri-btn ri-btn--primary" onClick={submit} disabled={submitting}>
              {submitting ? 'Submitting…' : 'Submit rating'}
            </button>
          </div>
          <p className="ri-foot">{footnote}</p>
        </div>
      </div>
    </div>,
    document.body,
  )
}