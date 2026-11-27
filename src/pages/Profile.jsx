
import { useEffect, useRef, useState } from 'react'
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import Icon from '../components/Icon'
import EmptyState from '../components/EmptyState'
import VendorCard from '../components/VendorCard'
import RateItemModal from '../components/RateItemModal' // [ADD] pop-up to rate & comment on a single food item
import { useAuth } from '../context/AuthContext'
import { useVendors } from '../context/VendorContext'
import { supabase } from '../lib/supabase'
import './Profile.css'

// TODO: set these to your real logo image and routes
const LOGO_SRC = '/images/logo.jpg'

const phDigits = (v = '') => {
  let d = String(v).replace(/\D/g, '')
  if (d.startsWith('63')) d = d.slice(2)
  else if (d.startsWith('0')) d = d.slice(1)
  return d.slice(0, 10)
}
const phFormat = (d) => [d.slice(0, 3), d.slice(3, 6), d.slice(6, 10)].filter(Boolean).join(' ')
const phValid = (d) => /^9\d{9}$/.test(d)

const initials = (name) => (name || 'Student').trim().split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase() || 'S'

// [ADD] Find a vendor's menu items however the vendor object stores them (`menu`, `items`, `menuItems` or `menu_items`;
// either a flat list or a list of categories that each hold `items`). Returns a flat array of { id, name, image, ... }.
const menuOf = (vendor) => {
  const raw = vendor?.menu ?? vendor?.items ?? vendor?.menuItems ?? vendor?.menu_items ?? []
  return (Array.isArray(raw) ? raw : Object.values(raw)).flatMap((x) => (Array.isArray(x?.items) ? x.items : [x]))
}
// [ADD] compare names ignoring case and extra spaces, so "Java Rice " still matches "Java rice"
const sameName = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase()

/* ---------- small pieces ---------- */

// Photo with an orange placeholder (used for avatars, order/review thumbnails and favorite covers)
function Photo({ src, className = '' }) {
  return src
    ? <img className={`pf-photo ${className}`} src={src} alt="" />
    : <span className={`pf-photo ${className}`} aria-hidden="true" />
}

function Heading({ title, text }) {
  return (
    <header className="pf-head">
      <h1>{title}</h1>
      <p>{text}</p>
    </header>
  )
}

function Stars({ value, onChange, size = 16 }) {
  return (
    <span className="pf-stars" role={onChange ? 'radiogroup' : 'img'} aria-label={`${value} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((n) => {
        const icon = <Icon name={n <= value ? 'starFilled' : 'star'} size={size} />   // [CHANGE] was starSolid / starOutline
        return onChange ? (
          <button key={n} type="button" role="radio" aria-checked={n === value} aria-label={`${n} star${n > 1 ? 's' : ''}`} onClick={() => onChange(n)}>{icon}</button>
        ) : (
          <span key={n}>{icon}</span>
        )
      })}
    </span>
  )
}

function Field({ label, children }) {
  return <label className="pf-field"><span>{label}</span>{children}</label>
}

/* ---------- Header (logo, pill nav, avatar) ---------- */

function Header({ user, view, onOpen, onProfile, onGo }) {
  const inActivity = ['orders', 'favorites', 'reviews'].includes(view)
  const items = [
    { key: 'orders', icon: 'cart', label: 'Orders', on: view === 'orders', go: () => onOpen('orders') },
    { key: 'favorites', icon: 'heart', label: 'Favorites', on: view === 'favorites', go: () => onOpen('favorites') },
    { key: 'reviews', icon: 'review', label: 'Reviews', on: view === 'reviews', go: () => onOpen('reviews') },
  ]

  return (
    <header className="pf-header">
      <button type="button" className="pf-logo" onClick={() => onGo('/')} aria-label="Food Herons home">
        {LOGO_SRC ? <img className="pf-logo__mark" src={LOGO_SRC} alt="" /> : <span className="pf-logo__mark" aria-hidden="true" />}
        <span className="pf-logo__text">Food Herons</span>
      </button>

      <nav className="pf-nav" aria-label="Student">
        {items.map((it) => (
          <button key={it.key} type="button" className={`pf-nav__item ${it.on ? 'is-on' : ''}`} aria-current={it.on ? 'page' : undefined} onClick={it.go}>
            <Icon name={it.icon} size={16} />
            <span className="pf-nav__label">{it.label}</span>
          </button>
        ))}
      </nav>

      <button type="button" className={`pf-me ${inActivity ? '' : 'is-on'}`} onClick={onProfile} aria-label="Your profile">
        {user.avatar_url ? <img src={user.avatar_url} alt="" /> : initials(user.full_name)}
      </button>
    </header>
  )
}

/* ---------- Profile overview ---------- */

function Overview({ user, onEdit, onSettings, onLogout }) {
  return (
    <>
      <Heading title="Your Profile" text="Manage your student account." />
      <div className="pf-profile">
        <section className="pf-card pf-identity">
          <Photo src={user.avatar_url} className="pf-photo--avatar" />
          <h2 className="pf-identity__name">{user.full_name || 'Student'}</h2>
          <p className="pf-identity__mail">
            <span>{user.email}</span>
            <span className="pf-badge">{user.role || 'student'}</span>
          </p>
          <button type="button" className="pf-btn pf-btn--soft pf-btn--wide" onClick={onEdit}>Edit Profile</button>
        </section>

        <div className="pf-side">
          <section className="pf-card">
            <h2 className="pf-card__title">Account Details</h2>
            <dl className="pf-details">
              <div><dt>Email</dt><dd>{user.email || '—'}</dd></div>
              <div><dt>Contact Number</dt><dd>{user.mobile || '—'}</dd></div>
            </dl>
          </section>

          <section className="pf-card pf-menu">
            <button type="button" className="pf-menu__row" onClick={onSettings}>
              <span className="pf-menu__icon">
                <Icon name="settings" size={20} />
              </span>
              Account Settings
            </button>
            <button type="button" className="pf-menu__row" onClick={onLogout}>
              <span className="pf-menu__icon"><Icon name="logout" size={20} /></span>
              Log out
            </button>
          </section>
        </div>
      </div>
    </>
  )
}

/* ---------- Edit profile ---------- */

function EditProfile({ user, updateUser, onBack }) {
  const fileRef = useRef(null)
  const [form, setForm] = useState({ name: user.full_name || '', email: user.email || '', mobile: user.mobile || '' })
  const [photo, setPhoto] = useState(null) 
  const [err, setErr] = useState('')
  const [photoMenu, setPhotoMenu] = useState(false)
  const photoWrap = useRef(null)
  // [CHANGE] connected accounts reflect the real Supabase identities
  const { getLinkedProviders, linkProvider, unlinkProvider } = useAuth()
  const [linked, setLinked] = useState({ facebook: false, google: false })
  useEffect(() => {
    getLinkedProviders()
      .then((list) => setLinked({ facebook: list.includes('facebook'), google: list.includes('google') }))
      .catch(() => {})
  }, [getLinkedProviders])
  const toggleProvider = async (provider) => {
    setErr('')
    try {
      if (linked[provider]) {
        await unlinkProvider(provider)
        setLinked((l) => ({ ...l, [provider]: false }))
      } else {
        await linkProvider(provider, '/profile')
      }
    } catch (e) {
      setErr(e?.message || 'Could not update the connected account.')
    }
  }
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

  // Mobile number: fixed +63 prefix, the student types the 10-digit number (saved as "+63 917 123 4567").
  const phoneDigits = phDigits(form.mobile)
  const phoneBad = phoneDigits.length > 0 && !phValid(phoneDigits)
  const onPhone = (e) => {
    const raw = e.target.value
    let d = phDigits(raw)

    if (raw.length < phFormat(phoneDigits).length && d === phoneDigits) d = d.slice(0, -1)
    setForm((f) => ({ ...f, mobile: d ? `+63 ${phFormat(d)}` : '' }))
  }


  const original = useRef({ name: user.full_name, email: user.email, mobile: user.mobile, avatar: user.avatar_url })
  const firstRun = useRef(true)
  const initialForm = useRef(form)
  const dirty = JSON.stringify(form) !== JSON.stringify(initialForm.current) || photo !== null
  const committed = useRef(false) 
  useEffect(() => () => { if (!committed.current) updateUser(original.current) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (firstRun.current) { firstRun.current = false; return }
    const patch = { mobile: form.mobile.trim() }
    if (form.name.trim()) patch.name = form.name.trim()
    if (/^\S+@\S+\.\S+$/.test(form.email.trim())) patch.email = form.email.trim()
    if (photo !== null) patch.avatar = photo // '' means the photo was removed
    updateUser(patch) // TODO: call your API here (e.g. on Save) if you also want to persist
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, photo])

  // Close the photo menu on outside click or Escape.
  useEffect(() => {
    if (!photoMenu) return
    const onDoc = (e) => { if (!photoWrap.current?.contains(e.target)) setPhotoMenu(false) }
    const onKey = (e) => e.key === 'Escape' && setPhotoMenu(false)
    document.addEventListener('mousedown', onDoc)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      window.removeEventListener('keydown', onKey)
    }
  }, [photoMenu])

  const shownPhoto = photo !== null ? photo : user.avatar_url
  const discard = () => { updateUser(original.current); onBack() }

  const onPhoto = (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!file.type.startsWith('image/')) return setErr('Choose an image file.')
    if (file.size > 2 * 1024 * 1024) return setErr('Photo must be under 2 MB.')
    setErr('')
    const reader = new FileReader()
    reader.onload = () => { setPhoto(reader.result); setPhotoMenu(false) } // TODO: upload to your storage instead of a data URL
    reader.readAsDataURL(file)
  }

  const save = (e) => {
    e.preventDefault()
    if (!form.name.trim()) return setErr('Enter your full name.')
    if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) return setErr('Enter a valid email address.')
    if (phoneBad) return setErr('Enter a 10-digit mobile number starting with 9.')
    committed.current = true
    updateUser({ name: form.name.trim(), email: form.email.trim(), mobile: form.mobile.trim(), ...(photo !== null && { avatar: photo }) }) // TODO: call your API here
    onBack()
  }

  return (
    <>
      <button type="button" className="pf-back" onClick={onBack}>
        <Icon name="arrowLeft" size={18} /> Back to profile
      </button>
      <Heading title="Edit Profile" text="Update your photo and personal details." />

      <form className="pf-card pf-edit" onSubmit={save} noValidate>
        <div className="pf-edit__photo">
          <Photo src={shownPhoto} className="pf-photo--avatar" />
          {/* No photo yet: uploads right away. With a photo: opens Change / Remove. */}
          <div className="pf-photobtn" ref={photoWrap}>
            <button type="button" className="pf-btn pf-btn--soft"
              aria-haspopup={shownPhoto ? 'menu' : undefined}
              aria-expanded={shownPhoto ? photoMenu : undefined}
              onClick={() => (shownPhoto ? setPhotoMenu((o) => !o) : fileRef.current?.click())}>
              <Icon name="upload" size={16} /> {shownPhoto ? 'Change photo' : 'Upload a photo'}
            </button>
            {photoMenu && shownPhoto && (
              <div className="pf-popover" role="menu">
                <button type="button" role="menuitem" className="pf-popover__item"
                  onClick={() => { setPhotoMenu(false); fileRef.current?.click() }}>
                  Change photo
                </button>
                <button type="button" role="menuitem" className="pf-popover__item"
                  onClick={() => { setPhoto(''); setPhotoMenu(false); setErr('') }}>
                  Remove photo
                </button>
              </div>
            )}
          </div>
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={onPhoto} />
        </div>

        <div className="pf-edit__fields">
          <h2 className="pf-card__title">Personal Details</h2>
          <Field label="Full Name">
            <input value={form.name} onChange={set('name')} placeholder="e.g. Juan Dela Cruz" autoComplete="name" />
          </Field>
          <div className="pf-row">
            <Field label="Email">
              <input type="email" value={form.email} onChange={set('email')} placeholder="e.g. juan@school.edu" autoComplete="email" />
            </Field>
            <Field label="Mobile number">
              {/* +63 is fixed; the student types the 10-digit mobile number */}
              <div className={`pf-phone ${phoneBad ? 'is-invalid' : ''}`}>
                <span className="pf-phone__prefix" aria-hidden="true">+63</span>
                <input type="tel" inputMode="numeric" autoComplete="tel-national" value={phFormat(phoneDigits)} onChange={onPhone}
                  placeholder="917 123 4567" aria-label="Mobile number, after +63" aria-invalid={phoneBad || undefined} />
              </div>
            </Field>
          </div>
          {phoneBad && !err && <p className="pf-msg" role="alert">Enter a 10-digit mobile number starting with 9.</p>}
          {err && <p className="pf-msg" role="alert">{err}</p>}
          {dirty && (
            <div className="pf-actions">
              <button type="button" className="pf-btn pf-btn--ghost" onClick={discard}>Discard</button>
              <button type="submit" className="pf-btn pf-btn--primary">Save Changes</button>
            </div>
          )}
        </div>
      </form>

      <section className="pf-card pf-accounts">
        <h2 className="pf-card__title">Connected Accounts</h2>
        <div className="pf-connect">
          <span className="pf-connect__icon"><Icon name="facebook" size={18} /></span>
          <span className="pf-connect__name">Facebook</span>
          <button type="button" className="pf-link" onClick={() => toggleProvider('facebook')}>{linked.facebook ? 'Disconnect' : 'Connect'}</button>
        </div>

        {/* [ADD] Google: same row layout as Facebook (icon, name, Connect / Disconnect) */}
        <div className="pf-connect">
          <span className="pf-connect__icon pf-connect__icon--google"><Icon name="google" size={18} /></span>
          <span className="pf-connect__name">Google</span>
          <button type="button" className="pf-link" onClick={() => toggleProvider('google')}>{linked.google ? 'Disconnect' : 'Connect'}</button>
        </div>
      </section>
    </>
  )
}

/* ---------- Orders ---------- */
// [CHANGE] 'Pending' removed; 'Payment submitted' added (same orange as Awaiting payment)
const STATUS_PILL = {
  'Awaiting payment': 'payment',
  'Payment submitted': 'payment',
  Accepted: 'accepted',
  Preparing: 'accepted',
  Ready: 'ready',
  'Ready for pickup': 'ready',
  Completed: 'completed',
}

function Orders({ active, past, onReorder, onOpen }) {
  const [tab, setTab] = useState('past')
  const list = tab === 'active' ? active : past
  return (
    <>
      <Heading title="My Orders" text="Track active deliveries, view past meals, and quickly reorder your favorites." />
      <div className="pf-panel">
        <div className="pf-tabs" role="tablist">
          {[['active', 'Active'], ['past', 'Past Orders']].map(([k, label]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={`pf-tab ${tab === k ? 'is-on' : ''}`} onClick={() => setTab(k)}>{label}</button>
          ))}
        </div>
        {list.length === 0 ? (
          <EmptyState
            icon="receipt"
            title={tab === 'active' ? 'No active orders' : 'No past orders yet'}
            text={tab === 'active' ? 'Orders you’re waiting on will show up here with live status.' : 'Once you’ve picked up an order, it’s saved here so you can reorder in a tap.'}
            action={{ label: 'Find something to eat', to: '/' }}
          />
        ) : (
          <ul className="pf-list">
            {list.map((o) => {
              const isActive = tab === 'active'
              return (
                <li
                  key={o.id}
                  className="pf-row-card pf-order"
                  role="link"
                  tabIndex={0}
                  style={{ cursor: 'pointer' }}
                  onClick={() => onOpen(o.uuid)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      onOpen(o.uuid)
                    }
                  }}
                >
                <Photo src={o.image} className="pf-photo--thumb" />
                <div className="pf-order__main">
                  <h3>{o.vendor}</h3>
                  <p className="pf-muted">{o.id} &nbsp;•&nbsp; {o.date}</p>
                  <p className="pf-order__items">
                    {o.items.map((it, i) => <span key={i}><b>{it.qty}×</b> {it.name}{i < o.items.length - 1 ? ', ' : ''}</span>)}
                  </p>
                  {/* Vendor rejected the order: show the reason and the GCash refund reference */}
                  {o.rawStatus === 'cancelled' && (() => {
                    const [why, refund] = (o.cancelReason || '').split(' · Refund ref: ')
                    return (
                      <p className="pf-order__reject">
                        Rejected by the vendor{why ? `: ${why}` : ''}.
                        {refund ? ` Refunded to your GCash (ref. ${refund}).` : ''}
                      </p>
                    )
                  })()}
                </div>
                <strong className="pf-order__total">₱{o.total}</strong>
                <div className="pf-order__actions">
                  <span className={`pf-pill pf-pill--${STATUS_PILL[o.status] || 'bad'}`}>{o.status}</span>
                  {!isActive && (
                    <button type="button" className="pf-btn pf-btn--reorder" onClick={(e) => { e.stopPropagation(); onReorder(o.vendorId) }}>Reorder</button>
                  )}
                </div>
              </li>
              )
            })}
          </ul>
        )}
      </div>
    </>
  )
}

/* ---------- Favorites ---------- */

// Uses the same VendorCard as the browse pages. The heart is filled; clicking it removes the favorite.
function Favorites({ items, onRemove }) {
  const { getVendor } = useVendors()
  // items is a list of vendor_id strings; resolve each to a vendor row for the card.
  const resolved = items.map((vid) => getVendor(vid)).filter(Boolean)
  return (
    <>
      <Heading title="My Favorites" text="Your go-to meals and favorite campus stalls, ready to order in one tap." />
      {!resolved.length ? (
        <EmptyState icon="heart" title="No favorites yet" text="Tap the heart on a stall to keep it close for next time." action={{ label: 'Discover stalls', to: '/' }} />
      ) : (
        <ul className="pf-grid">
          {resolved.map((v) => (
            <li key={v.id}>
              <VendorCard vendor={v} showLogo={false} isFavorite onToggleFavorite={(id, next) => { if (!next) onRemove(id) }} />
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

/* ---------- Reviews ---------- */

// [CHANGE] "Rate Store" pop-up, used for BOTH "Write a review" (new) and "Edit" (pre-filled), so they look identical.
// Shows: title, one question + 5 stars with a word label, optional quick tags (store reviews), food item rows (clickable to open RateItemModal),
// an optional comment and the buttons. Icons used are only ones already in icons.jsx (star / starFilled via Stars).
const QUICK_TAGS = ['Fresh', 'Fast Pickup', 'Great Taste']   // tap-to-add phrases; they are saved at the start of the comment
const RATE_WORDS = ['Poor', 'Fair', 'Okay', 'Good', 'Great']  // label under the stars

// Split a saved store comment back into its quick tags and the free-text part, e.g. "Fresh, Fast Pickup · Loved it"
const splitTags = (text = '') => {
  const [first, ...rest] = text.split(' · ')
  const parts = first ? first.split(', ') : []
  return parts.length && parts.every((t) => QUICK_TAGS.includes(t)) ? { tags: parts, comment: rest.join(' · ') } : { tags: [], comment: text }
}

function RateExperienceModal({
  title,                                   // header, e.g. "Rate Chicken Pastil House"
  subtitle,                                // line under the header, e.g. "Order FH-000031"
  vendorName,                              // [ADD] store name passed to RateItemModal when an item is clicked
  orderedAt,                               // [ADD] optional order date passed to RateItemModal
  question = 'How was the meal and experience?',
  items = [],                              // food items: [{ menuItemId, name, qty?, image, rating?, reviewId? }]; rating/reviewId = already rated
  initial = null,                          // { rating, text } when editing
  showTags = true,                         // quick tags (store reviews only)
  submitLabel = 'Submit review',   // [CHANGE] was 'Submit All Ratings'
  cancelLabel = 'Cancel',          // [CHANGE] was 'Maybe Later'
  onClose,
  onSubmit,
  onRateItem,                              // [ADD] callback when a student submits rating + comment for a single food item
}) {
  // when editing, restore the saved quick tags and the comment text
  const start = showTags ? splitTags(initial?.text || '') : { tags: [], comment: initial?.text || '' }
  const [storeRating, setStoreRating] = useState(initial?.rating || 0)   // main stars (required)
  const [tags, setTags] = useState(start.tags)                           // selected quick tags
  // { [menuItemId]: stars }, starts with the stars of items that were already rated (edit mode)
  const [itemRatings, setItemRatings] = useState(() => Object.fromEntries(items.filter((it) => it.rating).map((it) => [it.menuItemId, it.rating])))
  const [text, setText] = useState(start.comment)                        // comment (optional)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [activeItem, setActiveItem] = useState(null)                     // [ADD] food item currently open in RateItemModal
  // [CHANGE] NEW: comment written for each food item, shown under the item here ({ [menuItemId]: text }); starts with saved comments
  const [itemComments, setItemComments] = useState(() => Object.fromEntries(items.filter((it) => it.text).map((it) => [it.menuItemId, it.text])))

  // Esc closes the pop-up (not while saving or when RateItemModal is open on top)
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && !busy && !activeItem && onClose() // [CHANGE] don't close parent if RateItemModal is open
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, activeItem, onClose])

  const toggleTag = (t) => setTags((l) => (l.includes(t) ? l.filter((x) => x !== t) : [...l, t]))

  // Submit: main rating + comment (tags first) + only the items that got stars
  const submit = async () => {
    if (!storeRating || busy) return
    setBusy(true)
    setError('')
    try {
      await onSubmit({
        rating: storeRating,
        text: [tags.join(', '), text.trim()].filter(Boolean).join(' · '),   // e.g. "Fresh, Fast Pickup · Loved it"
        itemRatings: items.filter((it) => itemRatings[it.menuItemId]).map((it) => ({ ...it, rating: itemRatings[it.menuItemId] })),
      })
      // the parent closes this pop-up when the save succeeds
    } catch (err) {
      setError(err?.message || 'Could not submit your ratings. Please try again.')
      setBusy(false)
    }
  }

  return (
    <div className="pf-overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="pf-modal pf-rx ri-rx" role="dialog" aria-modal="true" aria-labelledby="pf-rx-title">
        {/* ---------- Header (left-aligned via .pf-rx__head in Profile.css) ---------- */}
        <header className="pf-rx__head">
          <h2 id="pf-rx-title">{title}</h2>
          {subtitle && <p>{subtitle}</p>}
        </header>

        {/* ---------- Scrollable body: question + stars, then food items ---------- */}
        <div className="pf-rx__body">
          <section className="pf-rx__store ri-rx__store">
            <p className="pf-rx__q">{question}</p>
            <div className="pf-rx__stars"><Stars value={storeRating} onChange={setStoreRating} size={40} /> {/* [CHANGE] bigger stars (was 34) */}</div>
            <p className="pf-rx__word ri-rx__word" aria-live="polite">{storeRating ? RATE_WORDS[storeRating - 1] : ''}</p>
            {/* [CHANGE] tick on selected tags so state is not shown by colour alone */}
            {showTags && (
            <div className="pf-rx__chips ri-rx__chips" role="group" aria-label="Quick feedback">
                {QUICK_TAGS.map((t) => (
                  <button key={t} type="button" aria-pressed={tags.includes(t)} className={`pf-rx__chip ri-rx__chip ${tags.includes(t) ? 'is-on' : ''}`} onClick={() => toggleTag(t)}>{tags.includes(t) && <span aria-hidden="true">✓ </span>}{t}</button>
                ))}
              </div>
            )}
          </section>

          {items.length > 0 && (
            <>
            {/* [CHANGE] NEW: small heading so it is clear each item can be rated separately */}
            <p className="ri-rx__section">Rate each item</p>
            <ul className="pf-rx__items">
              {items.map((it) => (
                <li key={it.menuItemId} className="pf-rx__item">
                  <Photo src={it.image} className="pf-photo--thumb" />
                  {/* [CHANGE] clickable food item button that opens RateItemModal to rate & leave a comment */}
                  <button
                    type="button"
                    className="pf-rx__name pf-rx__item-link ri-rx__item-link"
                    aria-expanded={activeItem?.menuItemId === it.menuItemId}
                    onClick={() => setActiveItem(it)}
                  >
                    <span>{it.name}</span>
                    {it.qty && <span className="pf-rx__qty">×{it.qty}</span>}
                    <span className="pf-rx__item-hint ri-rx__item-hint">{itemComments[it.menuItemId] ? 'Edit comment' : 'Add a comment'}</span> {/* [CHANGE] was "Leave comment"; says "Edit comment" once one is written */}
                    {/* [CHANGE] NEW: the comment you wrote for this item is shown here */}
                    {itemComments[it.menuItemId] && <span className="ri-rx__item-comment">{itemComments[it.menuItemId]}</span>}
                  </button>
                  <Stars value={itemRatings[it.menuItemId] || 0} onChange={(n) => setItemRatings((r) => ({ ...r, [it.menuItemId]: n }))} size={22} />
                </li>
              ))}
            </ul>
            </>
          )}

          {/* [CHANGE] the comment box now scrolls with the body; only the buttons below are sticky */}
          <div className="ri-rx__comment">
            {/* [CHANGE] visible label "Anything else?" + clearer placeholder (was only an aria-label and "Any additional thoughts? (optional)") */}
            <label className="ri-rx__label" htmlFor="pf-rx-comment">Anything else? <span>(optional)</span></label>
            <textarea id="pf-rx-comment" rows={3} value={text} onChange={(e) => setText(e.target.value)} maxLength={200} placeholder="Tell other students what stood out…" />
          </div>
        </div>

        {/* ---------- Footer: error + actions (the only sticky part) ---------- */}
        <footer className="pf-rx__foot ri-rx__foot">
          {error && <p className="pf-msg" role="alert">{error}</p>}
          {/* [CHANGE] Cancel now comes first, the main action last (primary is on the right) */}
          <div className="pf-rx__actions ri-rx__actions">
            <button type="button" className="pf-btn pf-btn--ghost" onClick={onClose} disabled={busy}>{cancelLabel}</button>
            <button type="button" className="pf-btn pf-btn--primary" onClick={submit} disabled={!storeRating || busy}>{busy ? 'Saving…' : submitLabel}</button>
          </div>
        </footer>
      </div>

      {/* [ADD] Single food item rating + comment pop-up */}
      {activeItem && (
        <RateItemModal
          open={Boolean(activeItem)}
          onClose={() => setActiveItem(null)}
          item={{ id: activeItem.menuItemId, name: activeItem.name }}
          vendorName={vendorName || title.replace(/^Rate\s+/i, '')}
          orderedAt={orderedAt}
          initialRating={itemRatings[activeItem.menuItemId] || activeItem.rating || 0}
          initialText={itemComments[activeItem.menuItemId] || ''} // [CHANGE] NEW: reopen with the comment already written
          onSubmit={async ({ rating, text: itemComment }) => {
            setItemRatings((r) => ({ ...r, [activeItem.menuItemId]: rating }))
            await onRateItem?.(activeItem, { rating, text: itemComment })
            setItemComments((c) => ({ ...c, [activeItem.menuItemId]: itemComment })) // [CHANGE] NEW: show it under the item
            setActiveItem(null)
          }}
        />
      )}
    </div>
  )
}

// [CHANGE] One filter shown ABOVE the Pending and Past Reviews sections: All / Store reviews / Food item reviews.
// 'all' shows every review; 'store' and 'item' match the `kind` field on each review.
const REVIEW_KINDS = [['all', 'All'], ['store', 'Store reviews'], ['item', 'Food item reviews']]
function ReviewFilterTabs({ value, onChange, label }) {
  return (
    <div className="pf-tabs pf-tabs--filter" role="tablist" aria-label={label}>
      {REVIEW_KINDS.map(([k, text]) => (
        <button key={k} type="button" role="tab" aria-selected={value === k} className={`pf-tab ${value === k ? 'is-on' : ''}`} onClick={() => onChange(k)}>{text}</button>
      ))}
    </div>
  )
}

function Reviews({ pending, past, orderItems = {}, onSubmitReview, onUpdateReview, onRateSingleItem }) { // [CHANGE] added onRateSingleItem
  const [editing, setEditing] = useState(null)
  const [error, setError] = useState('')
  const [editingPast, setEditingPast] = useState(null)
  const [ratingItemCard, setRatingItemCard] = useState(null)      // [ADD] past item review opened directly in RateItemModal
  const [kind, setKind] = useState('all')   // [CHANGE] one filter for both sections: 'all' | 'store' | 'item'
  // [CHANGE] 'all' keeps everything; otherwise only reviews whose kind matches
  const matches = (x) => kind === 'all' || (x.kind || 'store') === kind
  const shownPending = pending.filter(matches)
  const shownPast = past.filter(matches)
  const editingReview = past.find((r) => r.id === editingPast)
  // [CHANGE] food items shown in the Edit pop-up:
  //  - editing an ITEM review: none (the pop-up only edits that item)
  //  - editing a STORE review: every item of that order; ones already rated show their stars, the others start empty
  const editItems = (() => {
    if (!editingReview || editingReview.kind === 'item') return []
    const ratedFor = (menuItemId) => past.find((x) => x.kind === 'item' && x.menuItemId === menuItemId)   // existing item rating (one per item)
    const fromOrder = (orderItems[editingReview.orderId] ?? []).map((it) => {
      const done = ratedFor(it.menuItemId)
      return { ...it, rating: done?.rating, reviewId: done?.id, text: done?.text }   // [CHANGE] text = saved item comment
    })
    // also keep items rated for this order that could not be matched to a menu item above
    const extra = past
      .filter((x) => x.kind === 'item' && x.orderId === editingReview.orderId && !fromOrder.some((it) => it.menuItemId === x.menuItemId))
      .map((x) => ({ menuItemId: x.menuItemId, reviewId: x.id, name: x.itemName, image: x.image, rating: x.rating, text: x.text })) // [CHANGE] + text
    return [...fromOrder, ...extra]
  })()
  const writing = pending.find((p) => p.id === editing) // the order whose "Write a review" popup is open

  // Submit a review for a completed order: insert {vendor_id, order_id, rating, text} only.
  const savePending = async (p, data) => {
    setError('')
    try {
      await onSubmitReview(p, data)
      setEditing(null)
    } catch (err) {
      setEditing(null)   // [CHANGE] the pending card may already be gone if only the item ratings failed, so close and show the error on the page
      setError(err?.message || 'Could not submit your review. Please try again.')
    }
  }
    // [ADD] save changes to an existing review
  const savePast = async (r, data) => {
    setError('')
    try {
      await onUpdateReview(r, data)
      setEditingPast(null)
    } catch (err) {
      setError(err?.message || 'Could not update your review. Please try again.')
    }
  }

  return (
    <>
      <Heading title="My Reviews" text="Share your dining experiences and help fellow students find the best meals on campus." />

      {error && <p className="pf-msg" role="alert">{error}</p>}

      {/* [CHANGE] filter moved here, above both Pending and Past Reviews */}
      <ReviewFilterTabs value={kind} onChange={setKind} label="Filter reviews" />

      {/* [CHANGE] no Pending section under "Food item reviews" (food items are rated together with the order, inside Rate Your Experience) */}
      {kind !== 'item' && (
      <div className="pf-panel">
        {/* [CHANGE] "Pending" renamed and given a count badge */}
        <h2 className="pf-sub pf-sub--count">Waiting for your review{shownPending.length > 0 && <span className="pf-count">{shownPending.length} {shownPending.length === 1 ? 'order' : 'orders'}</span>}</h2>
        {shownPending.length === 0 ? (
          <EmptyState compact icon="check" title="You’re all caught up" text={kind === 'store' ? 'Completed orders waiting for a store rating will appear here.' : kind === 'item' ? 'Food items waiting for a rating will appear here.' : 'Completed orders waiting for a rating will appear here.'} />
        ) : (
          <ul className="pf-list">
            {shownPending.map((p) => (
              <li key={p.id} className="pf-row-card pf-review pf-review--pending">
                <Photo src={p.image} className="pf-photo--thumb" />
                <div className="pf-review__main">
                  <h3>How was {p.vendor}?</h3>
                  <p className="pf-muted">Order {p.id} is ready to rate.</p>
                </div>
                {/* [CHANGE] NEW: faint stars hint that you rate here; button is now solid (primary) so it is the clear action */}
                <span className="pf-review__hint" aria-hidden="true">★★★★★</span>
                <button type="button" className="pf-btn pf-btn--primary pf-btn--sm" onClick={() => setEditing(p.id)}>Write a review</button>
              </li>
            ))}
          </ul>
        )}
      </div>
      )}

      <div className="pf-panel">
        <h2 className="pf-sub">Past reviews</h2> {/* [CHANGE] sentence case */}
        {shownPast.length === 0 ? (
          <EmptyState compact icon="review" title={kind === 'store' ? 'No store reviews yet' : kind === 'item' ? 'No food item reviews yet' : 'No reviews yet'} text="Your ratings help other students pick where to eat." />
        ) : (
          <ul className="pf-list">
            {shownPast.map((r) => {
              // [CHANGE] NEW: split saved quick tags from the comment so tags show as chips (food item reviews have no tags)
              const { tags: savedTags, comment: savedComment } = r.kind === 'item' ? { tags: [], comment: r.text } : splitTags(r.text)
              return (
              <li key={r.id} className="pf-row-card pf-review">
                <Photo src={r.image} className="pf-photo--thumb" />
                <div className="pf-review__main">
                  <div className="pf-review__head">
                    {/* [CHANGE] Food item titles in Past Reviews are clickable and open RateItemModal */}
                    {r.kind === 'item' ? (
                      <h3>
                        <button
                          type="button"
                          className="pf-review__item-link"
                          aria-expanded={ratingItemCard?.id === r.id}
                          onClick={() => setRatingItemCard(r)}
                        >
                          {r.itemName}
                        </button>
                      </h3>
                    ) : (
                      <h3>{r.vendor}</h3>
                    )}
                    <span className="pf-review__meta">
                      <span className="pf-muted">{r.date}</span>
                      {/* [ADD] edit button */}
                      <button
                        type="button"
                        className="pf-btn pf-btn--outline pf-btn--sm"
                        onClick={() => (r.kind === 'item' ? setRatingItemCard(r) : setEditingPast(r.id))} // [CHANGE] item reviews open RateItemModal
                      >
                        Edit review {/* [CHANGE] was "Edit" */}
                      </button>
                    </span>
                  </div>
                  {r.kind === 'item' && <p className="pf-muted">{r.vendor}</p>}   {/* [ADD] which store the item is from */}
                  {/* [CHANGE] stars + quick-tag chips on one row, then the comment */}
                  <div className="pf-review__rating">
                    <Stars value={r.rating} />
                    {savedTags.map((t) => <span key={t} className="pf-chip">{t}</span>)}
                  </div>
                  {savedComment && <p>{savedComment}</p>}
                </div>
              </li>
              )
            })}
          </ul>
        )}
      </div>

      {/* [CHANGE] "Write a review" now opens the Rate Your Experience pop-up (store + food items) */}
      {writing && (
        <RateExperienceModal
          title={`Rate ${writing.vendor}`}
          subtitle={`Order ${writing.id}`}
          vendorName={writing.vendor}
          orderedAt={writing.placedAt}
          items={writing.items}
          onClose={() => setEditing(null)}
          onSubmit={(d) => savePending(writing, d)}
          onRateItem={(item, payload) =>
            onRateSingleItem?.(item, payload, {
              vendorId: writing.vendorId,
              orderId: writing.orderId,
              vendor: writing.vendor,
              image: writing.image,
            })
          }
        />
      )}
      {/* [CHANGE] Edit uses the same pop-up as "Write a review", pre-filled with the saved rating and comment */}
      {editingReview && (
        <RateExperienceModal
          title={`Rate ${editingReview.kind === 'item' ? editingReview.itemName : editingReview.vendor}`}
          subtitle={editingReview.kind === 'item' ? editingReview.vendor : 'Update your rating or comment.'}
          vendorName={editingReview.vendor}
          orderedAt={editingReview.createdAt}
          question={editingReview.kind === 'item' ? 'How was it?' : 'How was the meal and experience?'}
          showTags={editingReview.kind !== 'item'}
          items={editItems}
          initial={editingReview}
          submitLabel="Save changes" // [CHANGE] sentence case
          cancelLabel="Cancel"
          onClose={() => setEditingPast(null)}
          onSubmit={(d) => savePast(editingReview, d)}
          onRateItem={(item, payload) =>
            onRateSingleItem?.(item, payload, {
              vendorId: editingReview.vendorId,
              orderId: editingReview.orderId,
              vendor: editingReview.vendor,
              image: editingReview.image,
            })
          }
        />
      )}

      {/* [ADD] Opens RateItemModal directly when clicking a food item in Past Reviews */}
      {ratingItemCard && (
        <RateItemModal
          open={Boolean(ratingItemCard)}
          onClose={() => setRatingItemCard(null)}
          item={{ id: ratingItemCard.menuItemId, name: ratingItemCard.itemName }}
          vendorName={ratingItemCard.vendor}
          orderedAt={ratingItemCard.createdAt}
          initialRating={ratingItemCard.rating || 0}
          onSubmit={async ({ rating, text }) => {
            await onUpdateReview(ratingItemCard, { rating, text })
            setRatingItemCard(null)
          }}
        />
      )}
    </>
  )
}

/* ---------- Account settings (change password, security tips, delete account) ---------- */

const pwRules = (p) => [
  { ok: p.length >= 8, text: 'At least 8 characters' },
  { ok: /[A-Z]/.test(p) && /\d/.test(p), text: 'One uppercase letter and one number' },
  { ok: /[^A-Za-z0-9]/.test(p), text: 'One special character (e.g. ! @ #)', optional: true },
]

function PasswordField({ id, label, value, onChange, show, onToggle, placeholder, autoComplete, onFocus, onBlur }) {
  return (
    <div className="pf-field">
      <label htmlFor={id}>{label}</label>
      <div className="pf-pass">
        <input id={id} type={show ? 'text' : 'password'} value={value} onChange={onChange} placeholder={placeholder} autoComplete={autoComplete} onFocus={onFocus} onBlur={onBlur} />
        {onToggle && (
          <button type="button" className="pf-pass__eye" onClick={onToggle} aria-label={show ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}>
            <Icon name={show ? 'passEyeOff' : 'passEye'} size={18} />
          </button>
        )}
      </div>
    </div>
  )
}

// Confirmation popup for deleting the account: the student re-enters their password first.
function DeleteDialog({ onClose, onConfirm }) {
  const [pass, setPass] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const submit = async (e) => {
    e.preventDefault()
    if (!pass) return
    setBusy(true)
    try {
      await onConfirm(pass)
    } catch (err) {
      setError(err?.message || 'Could not delete your account. Check your password and try again.')
      setBusy(false)
    }
  }

  return (
    <div className="pf-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pf-modal pf-modal--white" role="dialog" aria-modal="true" aria-labelledby="pf-del-title">
        <button type="button" className="pf-dialog__x" onClick={onClose} aria-label="Close">
          <Icon name="close" size={16} />
        </button>
        <span className="pf-dialog__icon" aria-hidden="true">
          <Icon name="warning" size={22} />
        </span>
        <h2 id="pf-del-title" className="pf-dialog__title">Delete your account?</h2>
        <p className="pf-dialog__text">This permanently deletes your profile, order history, favorites and reviews. This can’t be undone.</p>
        <form onSubmit={submit}>
          <PasswordField id="del-pass" label="Enter your password to confirm" value={pass} onChange={(e) => { setPass(e.target.value); setError('') }}
            show={show} onToggle={() => setShow((s) => !s)} placeholder="Your password" autoComplete="current-password" />
          {error && <p className="pf-msg" role="alert">{error}</p>}
          <div className="pf-actions pf-dialog__actions">
            <button type="button" className="pf-btn pf-btn--ghost" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="pf-btn pf-btn--danger" disabled={!pass || busy}>Delete account</button>
          </div>
        </form>
      </div>
    </div>
  )
}

function AccountSettings({ onBack, onDeleted, changePassword, deleteAccount }) {
  const blank = { current: '', next: '', confirm: '' }
  const [form, setForm] = useState(blank)
  const [show, setShow] = useState({ current: false, next: false })
  const [others, setOthers] = useState(true)
  const [err, setErr] = useState('')
  const [ok, setOk] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [newFocus, setNewFocus] = useState(false)
  const set = (k) => (e) => { setForm((f) => ({ ...f, [k]: e.target.value })); setErr(''); setOk('') }

  const rules = pwRules(form.next)
  const score = [form.next.length >= 8, /[A-Z]/.test(form.next) && /\d/.test(form.next), /[^A-Za-z0-9]/.test(form.next), form.next.length >= 12].filter(Boolean).length

  // The strength bar + checklist only appear once the New password box is clicked (and stay while it has text).
  const showRules = newFocus || form.next.length > 0

  const pwDirty = Boolean(form.current || form.next || form.confirm) || !others // anything changed?
  const discard = () => { setForm(blank); setShow({ current: false, next: false }); setOthers(true); setErr(''); setOk('') }

  const submit = async (e) => {
    e.preventDefault()
    if (!form.current) return setErr('Enter your current password.')
    if (!rules[0].ok || !rules[1].ok) return setErr('Your new password does not meet the requirements.')
    if (form.next === form.current) return setErr('Choose a password you have not used before.')
    if (form.next !== form.confirm) return setErr('The new passwords do not match.')
    setBusy(true)
    try {
      // Supabase updateUser only needs the new password; the current-password field stays
      // in the UI as a confirmation prompt. (logoutOthers isn't supported by the client SDK.)
      if (changePassword) await changePassword({ next: form.next })
      setForm(blank)
      setOk('Password updated.')
    } catch (error) {
      setErr(error?.message || 'Could not update your password. Check your current password and try again.')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (password) => {
    // TODO: connect your API to delete the account permanently (it should check the password).
    if (deleteAccount) await deleteAccount({ password })
    onDeleted()
  }

  return (
    <>
      <button type="button" className="pf-back" onClick={onBack}>
        <Icon name="arrowLeft" size={16} /> Back to profile
      </button>
      <Heading title="Account Settings" text="Keep your student account secure." />

      <div className="pf-settings">
        <form className="pf-card pf-pwform" onSubmit={submit} noValidate>
          <div>
            <h2 className="pf-card__title">Change Password</h2>
            <p className="pf-muted">Use a strong password you don’t use anywhere else.</p>
          </div>

          <PasswordField id="pw-current" label="Current password" value={form.current} onChange={set('current')}
            show={show.current} onToggle={() => setShow((s) => ({ ...s, current: !s.current }))}
            placeholder="Enter current password" autoComplete="current-password" />

          <div className="pf-field-group">
            <PasswordField id="pw-new" label="New password" value={form.next} onChange={set('next')}
              show={show.next} onToggle={() => setShow((s) => ({ ...s, next: !s.next }))}
              onFocus={() => setNewFocus(true)} onBlur={() => setNewFocus(false)}
              placeholder="Enter new password" autoComplete="new-password" />
            {showRules && <>
            <div className="pf-meter" aria-hidden="true">
              {[0, 1, 2, 3].map((i) => <span key={i} className={i < score ? 'is-on' : ''} />)}
            </div>
            <ul className="pf-rules" aria-label="Password requirements">
              {rules.map((rule) => (
                <li key={rule.text} className={rule.ok ? 'is-ok' : ''}>
                  <span className="pf-rules__dot" aria-hidden="true">
                    {rule.ok && <Icon name="checkBold" size={10} />}
                  </span>
                  {rule.text}
                </li>
              ))}
            </ul>
            </>}
          </div>

          <PasswordField id="pw-confirm" label="Confirm new password" value={form.confirm} onChange={set('confirm')}
            placeholder="Re-enter new password" autoComplete="new-password" />

          <label className="pf-check">
            <input type="checkbox" checked={others} onChange={(e) => setOthers(e.target.checked)} />
            Log me out of other devices
          </label>

          {err && <p className="pf-msg" role="alert">{err}</p>}
          {ok && <p className="pf-msg pf-msg--ok" role="status">{ok}</p>}

          {pwDirty && (
            <div className="pf-actions">
              <button type="button" className="pf-btn pf-btn--ghost" onClick={discard}>Discard</button>
              <button type="submit" className="pf-btn pf-btn--primary" disabled={busy}>Update Password</button>
            </div>
          )}
        </form>

        <div className="pf-side">
          <section className="pf-card pf-danger">
            <h2 className="pf-card__title">
              <Icon name="warning" size={18} />
              Delete Account
            </h2>
            <p className="pf-muted">Permanently delete your account along with your order history, favorites and reviews. This action can’t be undone.</p>
            <button type="button" className="pf-btn pf-btn--dangerline" onClick={() => setDeleteOpen(true)}>Delete my account</button>
          </section>
        </div>
      </div>
      {deleteOpen && <DeleteDialog onClose={() => setDeleteOpen(false)} onConfirm={remove} />}
    </>
  )
}

/* ---------- Page ---------- */

// DB status -> the pill label the Orders list renders (STATUS_PILL keys).
const DB_STATUS_LABEL = {
  awaiting_payment: 'Awaiting payment',
  payment_submitted: 'Payment submitted', // [CHANGE] was missing, so these orders showed a raw DB value
  // [CHANGE] pending: 'Pending' removed
  preparing: 'Preparing', // the OrderStatus page shows this as "Accepted"
  ready: 'Ready',
  completed: 'Completed',
  cancelled: 'Canceled',
}
const ACTIVE_STATUSES = ['awaiting_payment','payment_submitted', 'preparing', 'ready']

export default function Profile() {
  const auth = useAuth()
  const user = auth.user
  const { updateUser, logout } = auth
  const navigate = useNavigate()
  const { getVendor, setFavorite } = useVendors()
  const [params, setParams] = useSearchParams()
  const [orders, setOrders] = useState([]) // adapted order rows (both active + past)
  const [favorites, setFavorites] = useState([]) // list of vendor_id strings
  const [pending, setPending] = useState([]) // completed orders with no review yet
  const [past, setPast] = useState([]) // submitted reviews
  const [orderItems, setOrderItems] = useState({}) // [ADD] { [order uuid]: [{ menuItemId, name, qty, image }] } every item of every order

  const userId = user?.id

  // Load this student's orders, favorites and reviews (all RLS-scoped to auth.uid()).
  useEffect(() => {
    if (!userId) return
    let active = true

    const vendorLabel = (vid) => getVendor(vid)?.name ?? 'Vendor'
    // CHANGED: thumbnails now use the store's logo (undefined -> the orange placeholder still shows if the store has no logo)
    const vendorLogo = (vid) => getVendor(vid)?.logo || undefined
    // [ADD] name of the food item for an item review: try the vendor's menu first, then the saved ordered_summary
    // (assumes the vendor object keeps its menu in `menu` or `items`, adjust if yours is named differently)
    const itemLabel = (vid, menuItemId, summary) => {
      return menuOf(getVendor(vid)).find((m) => String(m.id) === String(menuItemId))?.name ?? summary ?? 'Food item'
    }

    ;(async () => {
      // [CHANGE] item_reviews is fetched together with orders, favorites and store reviews
      const [ordersRes, favRes, reviewsRes, itemReviewsRes] = await Promise.all([
        supabase
          .from('orders')
          .select('id, code, vendor_id, status, total, placed_at, cancel_reason, order_items(name, qty, unit_price)')
          .eq('student_id', userId)
          .order('placed_at', { ascending: false }),
        supabase.from('favorites').select('vendor_id').eq('student_id', userId),
        supabase.from('reviews').select('id, order_id, vendor_id, rating, text, created_at, ordered_summary').eq('student_id', userId),
        // [ADD] this student's food item reviews (the "Food item reviews" filter shows these)
        supabase.from('item_reviews').select('id, menu_item_id, vendor_id, order_id, rating, text, created_at, ordered_summary').eq('student_id', userId),
      ])
      if (!active) return

      if (ordersRes.error) console.error('Failed to load orders:', ordersRes.error)
      if (favRes.error) console.error('Failed to load favorites:', favRes.error)
      if (reviewsRes.error) console.error('Failed to load reviews:', reviewsRes.error)
      if (itemReviewsRes.error) console.error('Failed to load item reviews:', itemReviewsRes.error)   // [ADD]

      const orderRows = ordersRes.data ?? []
      const adapted = orderRows.map((o) => ({
        id: o.code,
        uuid: o.id,
        vendorId: o.vendor_id,
        vendor: vendorLabel(o.vendor_id),
        status: DB_STATUS_LABEL[o.status] ?? o.status,
        rawStatus: o.status,
        // Set when the vendor rejects the order: "<reason> · Refund ref: <number>"
        cancelReason: o.cancel_reason || undefined,
        total: o.total,
        date: o.placed_at ? new Date(o.placed_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '',
        items: (o.order_items ?? []).map((oi) => ({ qty: oi.qty, name: oi.name })),
        image: vendorLogo(o.vendor_id),
      }))
      setOrders(adapted)

      setFavorites((favRes.data ?? []).map((f) => f.vendor_id))

      const reviews = reviewsRes.data ?? []
      const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '')
      // store reviews (kind 'store')
      const storePast = reviews.map((r) => ({
        id: r.id,
        orderId: r.order_id,   // [ADD] lets Edit find the food items of the same order
        vendorId: r.vendor_id, // [ADD] needed to save new item ratings from the Edit pop-up
        vendor: vendorLabel(r.vendor_id),
        date: fmtDate(r.created_at),
        createdAt: r.created_at,
        rating: r.rating,
        text: r.text,
        image: vendorLogo(r.vendor_id),
        kind: 'store',
      }))
      // [ADD] food item reviews (kind 'item'), read from item_reviews
      const itemPast = (itemReviewsRes.data ?? []).map((r) => ({
        id: r.id,
        orderId: r.order_id,          // [ADD]
        menuItemId: String(r.menu_item_id),   // [ADD]
        vendor: vendorLabel(r.vendor_id),
        itemName: itemLabel(r.vendor_id, r.menu_item_id, r.ordered_summary),
        date: fmtDate(r.created_at),
        createdAt: r.created_at,
        rating: r.rating,
        text: r.text,
        image: vendorLogo(r.vendor_id),
        kind: 'item',
      }))
      // [CHANGE] one list, newest first, so "All" mixes both kinds in date order
      setPast([...storePast, ...itemPast].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)))

      // Pending = completed orders that don't yet have a matching review row.
      const reviewedOrderIds = new Set(reviews.map((r) => r.order_id).filter(Boolean))
      // [ADD] food items this student already rated (one rating per item, enforced by item_reviews)
      const reviewedItemIds = new Set((itemReviewsRes.data ?? []).map((r) => String(r.menu_item_id)))
      // [ADD] turn ALL lines of an order into items: match each line to the vendor's menu by name to get its id (and photo)
      // (assumes vendor menu items look like { id, name, image }; adjust if yours differ)
      const orderLines = (o) => {
        const menu = menuOf(getVendor(o.vendor_id))
        return (o.order_items ?? [])
          .map((oi) => {
            const m = menu.find((x) => sameName(x.name, oi.name))
            // no match = no menu id to save the rating under, so the item can't be shown (check the console to see which one)
            if (!m) console.warn(`Rate pop-up: no menu item matches "${oi.name}" for vendor ${o.vendor_id}`)
            return m ? { menuItemId: String(m.id), name: oi.name, qty: oi.qty, image: m.image || undefined } : null
          })
          .filter(Boolean)
      }
      // [ADD] keep every order's items so the Edit pop-up can show them too (not only the ones still unrated)
      setOrderItems(Object.fromEntries(orderRows.map((o) => [o.id, orderLines(o)])))
      // items still waiting for a rating (used by "Write a review")
      const rateableItems = (o) => orderLines(o).filter((it) => !reviewedItemIds.has(it.menuItemId))
      setPending(
        orderRows
          .filter((o) => o.status === 'completed' && !reviewedOrderIds.has(o.id))
          .map((o) => ({
            id: o.code,
            orderId: o.id,
            vendorId: o.vendor_id,
            vendor: vendorLabel(o.vendor_id),
            image: vendorLogo(o.vendor_id),
            placedAt: o.placed_at,     // [ADD] passed to RateItemModal for "Ordered <date>"
            items: rateableItems(o),   // [ADD] food items shown in the Rate Your Experience pop-up
            kind: 'store',             // [ADD]
          }))
      )
    })()

    return () => { active = false }
  }, [userId, getVendor])

  // Redirect to login when signed out (wait for the auth check to finish to avoid flicker).
  if (!auth.loading && !auth.user) return <Navigate to="/login" replace />
  if (user?.role === 'vendor') return <Navigate to="/dashboard" replace />
  if (!user) return null

  const activeOrders = orders.filter((o) => ACTIVE_STATUSES.includes(o.rawStatus))
  const pastOrders = orders.filter((o) => o.rawStatus === 'completed' || o.rawStatus === 'cancelled')

  // Remove a favorite in Supabase (shared context keeps the hearts elsewhere in sync), then drop it from local state.
  const removeFavorite = async (vendorId) => {
    if (!(await setFavorite(vendorId, false))) return
    setFavorites((l) => l.filter((id) => id !== vendorId))
  }

  // Insert a review (only {vendor_id, order_id, rating, text}); on success move pending -> past.
  const submitReview = async (p, { rating, text, itemRatings = [] }) => {
    const { data, error } = await supabase          
      .from('reviews')
      .insert({ vendor_id: p.vendorId, order_id: p.orderId, rating, text })
      .select('id')                                 
      .single()                                     
    if (error) throw error
    const today = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    const nowIso = new Date().toISOString()
    setPast((l) => [{ id: data.id, orderId: p.orderId, vendor: p.vendor, image: p.image, date: today, createdAt: nowIso, rating, text, kind: p.kind || 'store' }, ...l])
    setPending((l) => l.filter((x) => x.id !== p.id))

    // [ADD] save the food item ratings (only the items that got stars and weren't already saved via RateItemModal)
    const unsavedItems = itemRatings.filter(
      (i) => !past.some((x) => x.kind === 'item' && x.menuItemId === i.menuItemId)
    )
    if (unsavedItems.length) {
      const { data: saved, error: itemErr } = await supabase
        .from('item_reviews')
        .insert(unsavedItems.map((i) => ({
          menu_item_id: i.menuItemId,
          vendor_id: p.vendorId,
          order_id: p.orderId,
          student_id: user.id,
          author_name: user.full_name || 'Student',
          ordered_summary: i.name,
          rating: i.rating,
        })))
        .select('id, menu_item_id')
      if (itemErr) throw new Error('Your store review was saved, but we couldn’t save the food item ratings.')
      // show the new item reviews in Past Reviews right away
      setPast((l) => [
        ...(saved ?? []).map((row) => {
          const i = unsavedItems.find((x) => x.menuItemId === String(row.menu_item_id))
          return { id: row.id, orderId: p.orderId, menuItemId: String(row.menu_item_id), vendor: p.vendor, itemName: i?.name, image: p.image, date: today, createdAt: nowIso, rating: i?.rating, text: '', kind: 'item' }
        }),
        ...l,
      ])
    }
  }

  // [CHANGE] update an existing review's rating and text, and any already-rated food items whose stars were changed
  const updateReview = async (r, { rating, text, itemRatings = [] }) => {
    // item reviews live in item_reviews, store reviews in reviews
    const table = r.kind === 'item' ? 'item_reviews' : 'reviews'
    const { error } = await supabase.from(table).update({ rating, text }).eq('id', r.id)
    if (error) throw error
    setPast((l) => l.map((x) => (x.id === r.id ? { ...x, rating, text } : x)))

    // [ADD] items shown in the edit pop-up that already had a rating: save only the ones that changed
    const changed = itemRatings.filter((i) => i.reviewId && past.find((x) => x.id === i.reviewId)?.rating !== i.rating)
    for (const i of changed) {
      const { error: itemErr } = await supabase.from('item_reviews').update({ rating: i.rating }).eq('id', i.reviewId)
      if (itemErr) throw new Error('Your review was updated, but we couldn’t update some food item ratings.')
      setPast((l) => l.map((x) => (x.id === i.reviewId ? { ...x, rating: i.rating } : x)))
    }

    // [ADD] items of this order that had no rating yet and got stars now: insert them as new item reviews
    const added = itemRatings.filter((i) => !i.reviewId)
    if (added.length) {
      const { data: saved, error: addErr } = await supabase
        .from('item_reviews')
        .insert(added.map((i) => ({
          menu_item_id: i.menuItemId,
          vendor_id: r.vendorId,
          order_id: r.orderId,
          student_id: user.id,
          author_name: user.full_name || 'Student',
          ordered_summary: i.name,
          rating: i.rating,
        })))
        .select('id, menu_item_id')
      if (addErr) throw new Error('Your review was updated, but we couldn’t save the new food item ratings.')
      const nowIso = new Date().toISOString()
      const today = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
      // show them in Past Reviews right away
      setPast((l) => [
        ...(saved ?? []).map((row) => {
          const i = added.find((x) => x.menuItemId === String(row.menu_item_id))
          return { id: row.id, orderId: r.orderId, menuItemId: String(row.menu_item_id), vendor: r.vendor, itemName: i?.name, image: r.image, date: today, createdAt: nowIso, rating: i?.rating, text: '', kind: 'item' }
        }),
        ...l,
      ])
    }
  }

  // [ADD] Save rating + comment for a single food item opened from RateItemModal
  const rateSingleItem = async (item, { rating, text }, contextMeta) => {
    const today = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    const nowIso = new Date().toISOString()
    const existing = past.find((x) => x.kind === 'item' && (x.id === item.reviewId || x.menuItemId === item.menuItemId))

    if (existing) {
      const { error } = await supabase
        .from('item_reviews')
        .update({ rating, text })
        .eq('id', existing.id)
      if (error) throw error
      setPast((l) => l.map((x) => (x.id === existing.id ? { ...x, rating, text } : x)))
      return
    }

    const { data: saved, error } = await supabase
      .from('item_reviews')
      .insert({
        menu_item_id: item.menuItemId,
        vendor_id: contextMeta.vendorId,
        order_id: contextMeta.orderId,
        student_id: user.id,
        author_name: user.full_name || 'Student',
        ordered_summary: item.name,
        rating,
        text,
      })
      .select('id, menu_item_id')
      .single()

    if (error) throw error

    setPast((l) => [
      {
        id: saved.id,
        orderId: contextMeta.orderId,
        menuItemId: String(saved.menu_item_id),
        vendor: contextMeta.vendor,
        itemName: item.name,
        date: today,
        createdAt: nowIso,
        rating,
        text,
        image: contextMeta.image,
        kind: 'item',
      },
      ...l,
    ])
  }

  const view = params.get('view')
  const open = (v) => setParams({ view: v })
  const close = () => setParams({})
  const leave = () => { logout(); navigate('/') }

  const views = {
    edit: <EditProfile user={user} updateUser={updateUser} onBack={close} />,
    settings: <AccountSettings onBack={close} onDeleted={leave} changePassword={auth.changePassword} deleteAccount={auth.deleteAccount} />,
    orders: <Orders active={activeOrders} past={pastOrders} onReorder={(id) => navigate(`/vendor/${id}`)} onOpen={(uuid) => navigate(`/order/${uuid}`)}/>,
    favorites: <Favorites items={favorites} onRemove={removeFavorite} />,
    reviews: (
      <Reviews
        pending={pending}
        past={past}
        orderItems={orderItems}
        onSubmitReview={submitReview}
        onUpdateReview={updateReview}
        onRateSingleItem={rateSingleItem} // [ADD] wire single-item rating + comment handler
      />
    ),
  }

  return (
    <div className="pf">
      {/* No top bar on the focused pages (Edit Profile, Account Settings): they have their own Back link */}
      {view !== 'edit' && view !== 'settings' && (
        <Header user={user} view={view} onOpen={open} onProfile={close} onGo={(to) => navigate(to)} />
      )}
      <div className="pf-page">
        {views[view] || <Overview user={user} onEdit={() => open('edit')} onSettings={() => open('settings')} onLogout={leave} />}
      </div>
    </div>
  )
}