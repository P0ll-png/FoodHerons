import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Icon from '../components/Icon'
import EmptyState from '../components/EmptyState'
import { useVendors } from '../context/VendorContext'
import { useAuth } from '../context/AuthContext'
import { supabase } from '../lib/supabase'
import { transitionOrder } from '../lib/api'
import { aggregateByDay, buildRevenuePdf } from '../lib/revenuePdf'
import './Dashboard.css'

/* ------------------------------------------------------------------ */
/*  Orders are READ-ONLY from the client (status is read direct from   */
/*  Supabase under RLS). Status transitions (accept/ready/complete/     */
/*  reject) are WRITES that go only through the C# order service — the  */
/*  client never writes orders/order_items to Supabase.                 */
/* ------------------------------------------------------------------ */

// Order of an order's life. A status can only move forward.
const STATUS_ORDER = ['preparing', 'ready', 'completed'] // "pending" removed

// Choices in the "Location/Stall Area" drop-down (Profile tab). Edit this list to add or remove locations.
const LOCATION_AREAS = ['Main Gate', 'HPSB Building', 'Admin Lobby', 'Covered Court', 'Food Court', 'Back Gate', 'Unassigned']

const PILL_LABEL = {
  preparing: 'Preparing',
  ready: 'Ready',
  completed: 'Completed',
}

const ACTION = {
  preparing: { label: 'Mark Ready', next: 'ready' },
  ready: { label: 'Handed Over', next: 'completed' },
}
const EMPTY_TITLE = {
  preparing: 'Nothing is being prepared',
  ready: 'No orders waiting for pickup',
  completed: 'No completed orders yet',
}

const STATUS = {
  pending: { label: 'Pending' },
  preparing: { label: 'Preparing' },
  ready: { label: 'Ready for pickup' },
  completed: { label: 'Completed' },
  cancelled: { label: 'Canceled' },
}
const REJECT_REASONS = ['Out of stock', 'Closing soon', 'Too busy', 'Other']
// [CHANGE] Date filter is now: Today, This week, This month, This year, All time
//          (removed "Last 7 days" / "Last 30 days", and the `max` field — ranges are real calendar windows, see periodWindow)
const RANGES = [
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'This week' },
  { id: 'month', label: 'This month' },
  { id: 'year', label: 'This year' },
  { id: 'all', label: 'All time' },
]

/* Price display: peso icon + number on one line, vertically aligned (styles: .price in Dashboard.css) */
const Peso = ({ value }) => (
  <span className="price">
    <Icon name="peso" className="price__icon" />
    <span className="price__num">{Number(value).toLocaleString('en-PH')}</span>
  </span>
)

// ---------------------------------------------------------------------
// Time rules for the order cards.
// An order is flagged red ("late") once it has been in the same stage longer than its limit below.
// NOTE: we only have the time the order was PLACED (placed_at), not when each stage started, so
// "waiting" = minutes since the order was placed. Change the numbers here to tune the warnings.
// Completed orders are never flagged.
// ---------------------------------------------------------------------
const LATE_MINUTES = 20 // fallback limit for any status not listed below
const LATE_AFTER = {
  awaiting_payment: 15, // student has not paid yet (Awaiting payment)
  payment_submitted: 10, // GCash reference sent, vendor has not verified it yet (Needs review)
  preparing: 20, // verified, still being cooked
  ready: 15, // cooked, still not picked up
}

// Midnight (00:00) of the day a timestamp falls on. Used for "today only" checks.
const startOfDay = (ts) => {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

// Whole minutes between a timestamp and now.
// Returns null if the timestamp is missing/invalid, and never goes below 0
// (a placed_at slightly in the future, from clock differences between devices, shows as "Just now").
const minutesSince = (ts, now) => {
  const t = Number(ts)
  if (!Number.isFinite(t)) return null
  return Math.max(0, Math.floor((now - t) / 60000))
}

// ---------------------------------------------------------------------
// Auto-remove: an order that has sat in a stage longer than its limit below is HIDDEN from the Orders tab
// (Payments / Preparing / Ready), from the tab counts and from the bell/nav badge. Same clock as LATE_AFTER:
// minutes since the order was placed. Change the numbers (or delete a line to never hide that stage).
// IMPORTANT: this only hides the order in this dashboard. The order itself is NOT cancelled or refunded
// (orders can only be changed through the order service), so the student can still see it on their side.
// ---------------------------------------------------------------------
const EXPIRE_AFTER = {
  awaiting_payment: 30, // student never paid
  payment_submitted: 120, // paid but not verified
  preparing: 120, // verified but never marked ready
  ready: 180, // ready but never handed over
}
// True when an order is past its limit. Orders with a missing/invalid time are never hidden.
const isExpired = (order, now) => {
  const limit = EXPIRE_AFTER[order.status]
  if (!limit) return false // completed / cancelled / unknown statuses are not auto-removed
  if (order.refundPending) return false // rejected orders waiting for the student to confirm the refund stay visible
  const mins = minutesSince(order.placedAt, now)
  return mins !== null && mins >= limit
}

// "Just now" / "12 min ago" / "3 hrs ago" / "2 days ago"
function timeAgo(mins) {
  if (mins < 1) return 'Just now'
  if (mins < 60) return `${mins} min ago`
  if (mins < 1440) {
    const h = Math.floor(mins / 60)
    return `${h} hr${h > 1 ? 's' : ''} ago`
  }
  const d = Math.floor(mins / 1440)
  return `${d} day${d > 1 ? 's' : ''} ago`
}


function useNow(interval = 30000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), interval)
    return () => clearInterval(t)
  }, [interval])
  return now
}
const toMin = (t) => {
  const [h, m] = t.split(':').map(Number)
  return h * 60 + m
}
// Days the stall is open, Monday first (index 0 = Mon ... 6 = Sun). Older stores with no saved days count as open every day.
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const DAY_FULL = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const normalizeDays = (d) => (Array.isArray(d) && d.length === 7 ? d.map(Boolean) : Array(7).fill(true))

const isOpenNow = (open, close, days = Array(7).fill(true)) => {
  if (!open || !close) return false
  const now = new Date()
  const m = now.getHours() * 60 + now.getMinutes()
  const today = (now.getDay() + 6) % 7 // JS Sunday = 0 -> our Sunday = 6
  const yesterday = (today + 6) % 7
  const start = toMin(open)
  const end = toMin(close)
  // Hours that run past midnight (e.g. 22:00 to 02:00) wrap around: after midnight we are still in yesterday's shift.
  if (start <= end) return !!days[today] && m >= start && m < end
  return (!!days[today] && m >= start) || (!!days[yesterday] && m < end)
}

const readImage = (file, max = 900) =>
  new Promise((resolve) => {
    if (!file || !file.type.startsWith('image/')) return resolve(null) // not an image
    const reader = new FileReader()
    reader.onerror = () => resolve(null)
    reader.onload = () => {
      const img = new Image()
      img.onload = () => {
        const scale = Math.min(1, max / Math.max(img.width, img.height))
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(img.width * scale)
        canvas.height = Math.round(img.height * scale)
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#fff' 
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        resolve(canvas.toDataURL('image/jpeg', 0.85))
      }
      img.onerror = () => resolve(null) // e.g. HEIC or a broken file
      img.src = reader.result
    }
    reader.readAsDataURL(file)
  })

const PHOTO_ERROR = 'That file can’t be used as a photo. Please choose a JPG, PNG or WebP image.'

const initials = (name) =>
  (name || '').split(' ').filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase()

// Philippine mobile numbers: +63 followed by 10 digits starting with 9 (e.g. 917 123 4567).
// Accepts pasted values like 0917..., 63917... or +63 917... and keeps only the 10 digits.
const phDigits = (v = '') => {
  let d = String(v).replace(/\D/g, '')
  if (d.startsWith('63')) d = d.slice(2)
  else if (d.startsWith('0')) d = d.slice(1)
  return d.slice(0, 10)
}
const phFormat = (d) => [d.slice(0, 3), d.slice(3, 6), d.slice(6, 10)].filter(Boolean).join(' ')
const phValid = (d) => /^9\d{9}$/.test(d)

function dayLabel(daysAgo) {
  const d = new Date()
  d.setDate(d.getDate() - daysAgo)
  const full = d.toLocaleDateString('en-PH', { weekday: 'short', month: 'short', day: 'numeric' })
  if (daysAgo === 0) return `Today · ${full}`
  if (daysAgo === 1) return `Yesterday · ${full}`
  return full
}

/* ------------------------------------------------------------------ */
/*  Small shared pieces                                                */
/* ------------------------------------------------------------------ */
function Switch({ checked, onChange, label, large = false, disabled = false }) {
  return (
    <label className={`dashboard-switch ${large ? 'dashboard-switch--lg' : ''} ${disabled ? 'dashboard-switch--disabled' : ''}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-label={label} />
      <span className="dashboard-switch__track" aria-hidden="true"><span className="dashboard-switch__thumb" /></span>
    </label>
  )
}

function Pill({ active, count, tone, onClick, children }) {
  return (
    <button type="button" aria-pressed={active}
      className={`dashboard-pill ${tone ? `dashboard-pill--${tone}` : ''} ${active ? 'is-active' : ''}`}
      onClick={onClick}>
      {children}
      {count !== undefined && <span className="dashboard-pill__count">{count}</span>}
    </button>
  )
}

function SearchBox({ value, onChange, placeholder }) {
  return (
    <label className="dashboard-search">
      <Icon name="search" size={16} />
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder} aria-label={placeholder} />
      {value && (
        <button type="button" className="dashboard-search__clear" aria-label="Clear search"
          onClick={(e) => {
            onChange('')
            e.currentTarget.parentElement.querySelector('input')?.focus()
          }}>
          <Icon name="close" size={14} />
        </button>
      )}
    </label>
  )
}

function Modal({ title, onClose, children }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="dashboard-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dashboard-modal" role="dialog" aria-modal="true" aria-labelledby="dashboard-modal-title">
        <h2 id="dashboard-modal-title" className="dashboard-modal__title">{title}</h2>
        {children}
      </div>
    </div>
  )
}

function PageHead({ title, sub, children }) {
  return (
    <div className="dashboard-head">
      <div>
        <h1 className="dashboard-head__title">{title}</h1>
        {sub && <p className="dashboard-head__sub">{sub}</p>}
      </div>
      {children && <div className="dashboard-head__actions">{children}</div>}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  Incoming orders                                                    */
/* ------------------------------------------------------------------ */
// "2× Tapsilog, 1× Iced Tea" with the quantities in bold so cooks can't miss them.
function ItemList({ text }) {
  return text.split(', ').map((part, i, all) => {
    const m = part.match(/^(\d+)\s*[×x]\s*(.+)$/i)
    return (
      <span key={i}>
        {m ? <><strong className="dashboard-qty">{m[1]}×</strong> {m[2]}</> : part}
        {i < all.length - 1 && ', '}
      </span>
    )
  })
}

// Time shown on an order card.
// - Completed: the clock time the order was placed.
// - Anything else: how long it has been waiting, turning red once it passes the limit for its status (LATE_AFTER).
// - Missing/invalid time: shows "—" instead of "NaN min ago".
// Hovering shows the exact placed date/time, plus the limit when the order is late.
function OrderTime({ order, now }) {
  const mins = minutesSince(order.placedAt, now)
  const done = order.status === 'completed'
  const limit = LATE_AFTER[order.status] ?? LATE_MINUTES
  const late = !done && mins !== null && mins >= limit
  let label = '—'
  if (mins !== null) {
    label = done
      ? new Date(order.placedAt).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' })
      : timeAgo(mins)
  }
  const placed = mins === null ? '' : `Placed ${new Date(order.placedAt).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
  const title = late ? `Waiting longer than ${limit} min. ${placed}` : placed || undefined
  return (
    <span className={`dashboard-order__time ${late ? 'is-late' : ''}`} title={title}>
      {label}
    </span>
  )
}

// Photo of the first item in the order (falls back to the orange placeholder).
function OrderThumb({ order, menu }) {
  const first = order.items.split(', ')[0].replace(/^\d+\s*[×x]\s*/i, '').toLowerCase()
  const image = menu.find((m) => m.name.toLowerCase() === first)?.image
  return (
    <div className="dashboard-order__thumb" aria-hidden="true">
      {image && <img src={image} alt="" onError={(e) => { e.currentTarget.style.display = 'none' }} />}
    </div>
  )
}

// onReject removed (Pending is gone); payment props added
function OrdersTab({ orders, menu, preorder, onTurnOn, onStatus, payments, onVerify, onRejectPayment, onView }) {
  const [filter, setFilter] = useState('payments') // Payments is the first/default tab
  const now = useNow()
  // Orders to list in the tabs below. "Completed" only keeps orders from TODAY (older ones live in the
  // Dashboard page's order history). `now` is a dependency so the list also resets when midnight passes.
  const todayStart = startOfDay(now)
  const visible = useMemo(
    () => orders.filter((o) => o.status !== 'completed' || o.placedAt >= todayStart),
    [orders, todayStart]
  )
  // Number on each tab (Preparing / Ready / Completed); Completed counts today's orders only
  const counts = useMemo(
    () => Object.fromEntries(STATUS_ORDER.map((s) => [s, visible.filter((o) => o.status === s).length])),
    [visible]
  )
  // number shown on the Payments tab = payments waiting for review
  const paymentCount = payments.filter((o) => o.status === 'payment_submitted' && !o.refundPending).length
  const active = visible.filter((o) => o.status !== 'completed').length // orders still being handled
  const shown = visible.filter((o) => o.status === filter)

  if (!preorder) {
    return (
      <>
        <PageHead title="Incoming Orders" sub="Orders will show up here when pre-ordering is on." />
        <div className="dashboard-empty">
          <span className="dashboard-empty__icon"><Icon name="bellOff" size={34} /></span>
          <h2>Pre-ordering is off</h2>
          <p>Your store is listing-only. Students can view your menu but not pre-order. Turn it on to start receiving orders.</p>
          <button type="button" className="dashboard-btn dashboard-btn--primary" onClick={onTurnOn}>Turn on pre-ordering</button>
        </div>
      </>
    )
  }

  return (
    <>
      <PageHead
        title="Incoming Orders"
        sub={`${active} active ${active === 1 ? 'order' : 'orders'}. Accept new orders, then move each one forward as you prepare it.`}
      />

      {/* Orders panel: status tabs + order cards */}
      <section className="dashboard-panel" aria-label="Orders">
        {/* Status tabs: Payments / Preparing / Ready / Completed */}
        <div className="dashboard-pills" role="group" aria-label="Filter orders by status">
          {/* Payments filter (replaces Pending); the standalone Payments page no longer exists */}
          <Pill tone="pending" active={filter === 'payments'} count={paymentCount} onClick={() => setFilter('payments')}>
            Payments
          </Pill>
          {STATUS_ORDER.map((s) => (
            <Pill key={s} tone={s} active={filter === s} count={counts[s]} onClick={() => setFilter(s)}>
              {PILL_LABEL[s]}
            </Pill>
          ))}
        </div>

        {filter === 'payments' ? (
          // Payments list (see PaymentsList below)
          <PaymentsList payments={payments} menu={menu} onVerify={onVerify} onReject={onRejectPayment} onView={onView} />
        ) : shown.length === 0 ? (
          <div className="dashboard-empty dashboard-empty--small">
            <h2>{EMPTY_TITLE[filter]}</h2>
            <p>
              {filter === 'completed'
                ? 'Orders show up here once you mark them as handed over.'
                : 'New orders appear here the moment a student places them.'}
            </p>
          </div>
        ) : (
          <ul className="dashboard-list">
            {shown.map((o) => (
              <li key={o.id} className={`dashboard-order ${o.status === 'completed' ? 'dashboard-order--done' : ''}`}>
                <OrderThumb order={o} menu={menu} />
                <div className="dashboard-order__main">
                  <p className="dashboard-order__title">
                    <span className="dashboard-order__id">{o.id}</span>
                    <span>{o.name}</span>
                    <OrderTime order={o} now={now} />
                  </p>
                  <p className="dashboard-order__items"><ItemList text={o.items} /></p>
                </div>

                <span className="dashboard-order__total"><Peso value={o.total} /></span>

                {o.status === 'completed' ? (
                  <span className="dashboard-order__done">Completed</span>
                ) : (
                  <div className="dashboard-order__actions">
                    <button
                      type="button"
                      className={`dashboard-action dashboard-action--${o.status}`}
                      onClick={() => onStatus(o.uuid, ACTION[o.status].next)}
                    >
                      {ACTION[o.status].label}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}

function RejectDialog({ order, onCancel, onConfirm }) {
  const [reason, setReason] = useState(REJECT_REASONS[0])
  const [note, setNote] = useState('')
  const [refundRef, setRefundRef] = useState('') // GCash refund reference (required)
  const refundDigits = refundRef.replace(/\D/g, '')
  const refundOk = refundDigits.length === 13 // GCash reference numbers are 13 digits
  return (
    <Modal title={`Reject ${order.id}?`} onClose={onCancel}>
      <p className="dashboard-modal__text">{order.name} will see the reason you pick.</p>
      <fieldset className="dashboard-reasons">
        <legend className="visually-hidden">Reason</legend>
        {REJECT_REASONS.map((r) => (
          <label key={r} className={`dashboard-reason ${reason === r ? 'is-active' : ''}`}>
            <input type="radio" name="reason" checked={reason === r} onChange={() => setReason(r)} />
            {r}
          </label>
        ))}
      </fieldset>
      <div className="dashboard-field">
        <label htmlFor="reject-note">Note to student (optional)</label>
        <textarea id="reject-note" className="dashboard-input" rows={2} value={note}
          onChange={(e) => setNote(e.target.value)} placeholder="Tapsilog is sold out for today." />
      </div>
      {/* Refund is required: refund the student's GCash payment, then enter the reference number */}
      <div className="dashboard-field">
        <label htmlFor="reject-refund">GCash reference number of the refund (required)</label>
        <input id="reject-refund" className="dashboard-input" type="text" inputMode="numeric" value={refundRef} required
          onChange={(e) => setRefundRef(e.target.value.replace(/[^\d\s]/g, ''))} placeholder="e.g. 1234 567 890123" />
        {refundRef && !refundOk && (
          <p className="dashboard-modal__text" role="alert">A GCash reference number has 13 digits.</p>
        )}
        <p className="dashboard-modal__text">Refund {'\u20B1'}{Number(order.total || 0).toLocaleString('en-PH')} to the student’s GCash first, then enter the reference number.</p>
      </div>
      <div className="dashboard-modal__actions">
        <button type="button" className="dashboard-btn dashboard-btn--outline" onClick={onCancel}>Keep order</button>
        <button type="button" className="dashboard-btn dashboard-btn--danger" disabled={!refundOk}
          onClick={() => onConfirm(order.uuid, reason, refundDigits)}>Reject order</button>
      </div>
    </Modal>
  )
}

/* ------------------------------------------------------------------ */
/*  [CHANGE] Dashboard home — rewritten as a store analytics page:      */
/*  filters (date + best-seller count) → 4 stat cards → best sellers +  */
/*  sales by day + ratings → order history.                             */
/*  Old version: finance summary + status/date drop-downs + order list. */
/* ------------------------------------------------------------------ */

// [ADD] Date window for a range + the equally long window just before it (for "vs previous period").
//       "This month" is compared with the same elapsed time last month, so the trend is fair.
const DAY_MS = 864e5
function periodWindow(key) {
  const now = new Date()
  const nowMs = now.getTime()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  let from = null
  let prevFrom = null
  if (key === 'today') {
    from = startOfToday
    prevFrom = from - DAY_MS
  } else if (key === 'week') {
    const sinceMonday = (now.getDay() + 6) % 7 // weeks start on Monday
    from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - sinceMonday).getTime()
    prevFrom = new Date(now.getFullYear(), now.getMonth(), now.getDate() - sinceMonday - 7).getTime()
  } else if (key === 'month') {
    from = new Date(now.getFullYear(), now.getMonth(), 1).getTime()
    prevFrom = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime()
  } else if (key === 'year') {
    from = new Date(now.getFullYear(), 0, 1).getTime()
    prevFrom = new Date(now.getFullYear() - 1, 0, 1).getTime()
  }
  if (from === null) return { from: null, to: null, prevFrom: null, prevTo: null } // all time: nothing to compare
  return { from, to: null, prevFrom, prevTo: prevFrom + (nowMs - from) }
}
const inWindow = (ts, from, to) => {
  const t = typeof ts === 'number' ? ts : new Date(ts).getTime()
  if (Number.isNaN(t)) return false
  return (from == null || t >= from) && (to == null || t < to)
}
// % change, or null when there is nothing to compare with
const pctChange = (cur, prev) => (prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null)

const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const BEST_SELLER_OPTIONS = [
  { value: 3, label: 'Top 3' },
  { value: 5, label: 'Top 5' },
  { value: 10, label: 'Top 10' },
]
const HISTORY_PAGE = 8 // order-history rows per "Show more"
const ITEM_REVIEWS_TABLE = 'item_reviews' // [ADD] Supabase table holding food-item reviews (used by the Reviews page)
// [ADD] Best sellers are ranked by BOTH food sales (units sold) and food ratings (weights add up to 1).
//       Ratings are "smoothed" toward the menu's average so an item with one 5★ can't beat a proven seller:
//       it takes about BEST_PRIOR_RATINGS ratings before an item's own average counts for most.
const BEST_UNITS_WEIGHT = 0.6
const BEST_RATING_WEIGHT = 0.4
const BEST_PRIOR_RATINGS = 3
// [ADD] Only ratings of 1-5 count. A missing/0 rating used to be read as 0 and dragged averages down.
const validRating = (r) => { const n = Number(r); return Number.isFinite(n) && n >= 1 && n <= 5 }
const compactNum = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(Math.round(n)))

// [ADD] Icon-led drop-down (replaces the text-labelled "Date range" / "Status" selects).
//       The text label stays as aria-label + tooltip for screen readers.
function FilterMenu({ icon, label, options, value, onChange }) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef(null)
  const current = options.find((o) => o.value === value) ?? options[0]

  useEffect(() => {
    if (!open) return
    const onDoc = (e) => { if (!wrapRef.current?.contains(e.target)) setOpen(false) }
    const onKey = (e) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onDoc)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="dbx-menu" ref={wrapRef}>
      <button type="button" className={`dbx-filter${open ? ' is-open' : ''}`}
        aria-haspopup="listbox" aria-expanded={open}
        aria-label={`${label}: ${current.label}`} title={label}
        onClick={() => setOpen((o) => !o)}>
        <Icon name={icon} size={16} />
        <span>{current.label}</span>
        <Icon name="chevronDown" size={14} />
      </button>
      {open && (
        <ul className="dbx-menu__list" role="listbox" aria-label={label}>
          {options.map((o) => (
            <li key={o.value} role="option" aria-selected={o.value === value}>
              <button type="button" className={`dbx-menu__item${o.value === value ? ' is-selected' : ''}`}
                onClick={() => { onChange(o.value); setOpen(false) }}>
                <span>{o.label}</span>
                {o.value === value && <Icon name="check" size={14} />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// [ADD] "▲ 12% vs previous period" line under a stat card
function Delta({ value }) {
  if (value === null || value === undefined) return <p className="dashboard-stat__note">No previous data to compare</p>
  const up = value >= 0
  return (
    <p className="dashboard-stat__note dbx-delta">
      <Icon name={up ? 'caretUp' : 'caretDown'} size={10} /> {Math.abs(value)}% vs previous period
    </p>
  )
}

function DashboardTab({ history, storeName, flash, menu, reviews, itemReviews = [], onSeeReviews }) {
  // Filters: date range (defaults to Today), how many best sellers to list, order-history status.
  // [CHANGE] the old Date range / Status <select>s are now icon drop-downs; "Top 3 / Top 5" is new.
  const [range, setRange] = useState('today')
  const [topN, setTopN] = useState(5)
  const [status, setStatus] = useState('all')
  const [visible, setVisible] = useState(HISTORY_PAGE)

  const win = useMemo(() => periodWindow(range), [range, history])
  const hasPrev = win.prevFrom !== null

  // Orders / reviews inside the selected range, and inside the range right before it
  const inRange = useMemo(() => history.filter((o) => inWindow(o.placedAt, win.from, win.to)), [history, win])
  const revs = useMemo(() => reviews.filter((r) => validRating(r.rating) && inWindow(r.created_at, win.from, win.to)), [reviews, win])
  // [ADD] food reviews (item_reviews) inside the range, with the food name, rating and comment
  const foodReviews = useMemo(() => {
    const out = []
    itemReviews.forEach((r) => {
      if (!validRating(r.rating) || !inWindow(r.created_at, win.from, win.to)) return
      const m = menu.find((x) => String(x.id) === String(r.menu_item_id ?? r.item_id))
      out.push({
        id: r.id,
        itemId: String(r.menu_item_id),
        item: m?.name || r.ordered_summary || '',
        rating: Number(r.rating),
        createdAt: new Date(r.created_at).getTime(),
        name: pickString(r, REVIEW_NAME_KEYS) || 'Student',
        text: reviewText(r),
      })
    })
    return out.sort((a, b) => b.createdAt - a.createdAt)
  }, [itemReviews, menu, win])
  const foodRatings = useMemo(() => {
    const byName = new Map()
    foodReviews.forEach((r) => {
      const e = byName.get(r.itemId) ?? { sum: 0, count: 0 } // keyed by menu_item_id, not by name
      e.sum += r.rating
      e.count += 1
      byName.set(r.itemId, e)
    })
    return byName
  }, [foodReviews])
  const prevOrders = useMemo(
    () => (hasPrev ? history.filter((o) => inWindow(o.placedAt, win.prevFrom, win.prevTo)) : []),
    [history, win, hasPrev]
  )

  // Numbers for the four stat cards (sales/orders = completed orders only)
  const done = inRange.filter((o) => o.status === 'completed')
  const cancelled = inRange.filter((o) => o.status === 'cancelled')
  const sales = done.reduce((n, o) => n + o.total, 0)
  const ratingAvg = revs.length ? revs.reduce((n, r) => n + Number(r.rating || 0), 0) / revs.length : null
  const completion = done.length + cancelled.length ? done.length / (done.length + cancelled.length) : null
  const prevDone = prevOrders.filter((o) => o.status === 'completed')
  const prevCancelled = prevOrders.filter((o) => o.status === 'cancelled')
  const prevSales = prevDone.reduce((n, o) => n + o.total, 0)
  const prevCompletion = prevDone.length + prevCancelled.length ? prevDone.length / (prevDone.length + prevCancelled.length) : null
  const salesTrend = hasPrev ? pctChange(sales, prevSales) : null
  const completionPct = completion === null ? null : Math.round(completion * 100)
  const completionDelta = hasPrev && completion !== null && prevCompletion !== null ? Math.round((completion - prevCompletion) * 100) : null

  // Best sellers: units sold per item (parsed from "2× Tapsilog, 1× Iced Tea").
  // Revenue = units × the item's CURRENT menu price (order lines don't store a price here).
  // [CHANGE] Item ratings come from the food reviews (item_reviews). Only when an item has none do we fall back
  // to matching store reviews by their "ordered_summary" text. Ranking = sales + ratings (see BEST_*_WEIGHT).
  const products = useMemo(() => {
    const byId = new Map(menu.map((m) => [String(m.id), m]))
    const map = new Map()
    const add = (line) => {
      const qty = Number(line.qty)
      if (!(qty > 0)) return
      const id = line.id != null ? String(line.id) : null
      const key = id ?? `name:${String(line.name || '').trim().toLowerCase()}`
      const m = id ? byId.get(id) : null
      const name = m?.name || String(line.name || '').trim() // current menu name, else the name on the order
      if (!name) return
      const price = Number.isFinite(line.price) && line.price > 0 ? line.price : Number(m?.price ?? 0) // price paid on the order
      const p = map.get(key) ?? { key, id, name, sold: 0, revenue: 0 }
      p.sold += qty
      p.revenue += qty * price
      map.set(key, p)
    }
    done.forEach((o) => {
      if (o.lines?.length) { o.lines.forEach(add); return }
      String(o.items || '').split(/,\s*(?=\d+\s*[×x]\s*)/i).forEach((part) => {
        const mm = part.match(/^(\d+)\s*[×x]\s*(.+)$/i)
        if (mm) add({ name: mm[2].trim(), qty: Number(mm[1]) })
      })
    })
    const list = [...map.values()]
    const totalRev = list.reduce((n, p) => n + p.revenue, 0)
    const totalSold = list.reduce((n, p) => n + p.sold, 0)
    const rated = list.map((p) => {
      // Only this food's own reviews count. A store review covers a whole order, so it is not a rating of one food.
      const food = p.id != null ? foodRatings.get(String(p.id)) : null
      return { ...p, ratingCount: food ? food.count : 0, ratingAvg: food ? food.sum / food.count : null }
    })
    const topSold = Math.max(1, ...rated.map((p) => p.sold))
    const ratingTotal = rated.reduce((n, p) => n + p.ratingCount, 0)
    const meanRating = ratingTotal ? rated.reduce((n, p) => n + (p.ratingAvg ?? 0) * p.ratingCount, 0) / ratingTotal : 3.5
    return rated
      .map((p) => {
        const n = p.ratingCount
        const smoothed = (n / (n + BEST_PRIOR_RATINGS)) * (p.ratingAvg ?? meanRating) + (BEST_PRIOR_RATINGS / (n + BEST_PRIOR_RATINGS)) * meanRating
        return {
          ...p,
          share: totalRev ? Math.round((p.revenue / totalRev) * 100) : totalSold ? Math.round((p.sold / totalSold) * 100) : 0,
          score: BEST_UNITS_WEIGHT * (p.sold / topSold) + BEST_RATING_WEIGHT * (smoothed / 5),
        }
      })
      .sort((a, b) => b.score - a.score || b.sold - a.sold || b.revenue - a.revenue)
  }, [done, menu, foodRatings])
  const topProducts = products.slice(0, topN)
  // [REMOVE] maxShare — the share bar now uses the real % directly

  // Sales by weekday (Mon → Sun)
  const byDay = useMemo(() => {
    const days = Array(7).fill(0)
    done.forEach((o) => { days[(new Date(o.placedAt).getDay() + 6) % 7] += o.total })
    return days
  }, [done])
  const maxDay = Math.max(...byDay)
  const peakIdx = maxDay > 0 ? byDay.indexOf(maxDay) : -1

  // Ratings 5★ → 1★
  const dist = [5, 4, 3, 2, 1].map((n) => ({ n, count: revs.filter((r) => Math.round(Number(r.rating)) === n).length }))
  const maxDist = Math.max(1, ...dist.map((d) => d.count))

  // Export the in-range completed orders as a PDF revenue report (unchanged logic).
  const exportPdf = () => {
    try {
      const { days, grandTotal, orderCount } = aggregateByDay(done)
      const rangeLabel = RANGES.find((r) => r.id === range).label
      const doc = buildRevenuePdf({
        storeName,
        rangeLabel,
        generatedAt: new Date().toLocaleString('en-PH'),
        days,
        grandTotal,
        orderCount,
      })
      doc.save(`revenue-${range}.pdf`)
      flash('Revenue report downloaded')
    } catch (err) {
      console.error('Failed to build revenue PDF:', err)
      flash('Could not generate the PDF. Please try again.')
    }
  }

  // Order history rows: status filter, newest first, grouped by day
  const list = useMemo(
    () => inRange.filter((o) => status === 'all' || o.status === status).sort((a, b) => b.placedAt - a.placedAt),
    [inRange, status]
  )
  const shownRows = list.slice(0, visible)
  const groups = useMemo(() => {
    const map = new Map()
    shownRows.forEach((o) => map.set(o.daysAgo, [...(map.get(o.daysAgo) ?? []), o]))
    return [...map.entries()]
  }, [shownRows])

  const statusOptions = [
    { value: 'all', label: 'All' },
    { value: 'completed', label: 'Completed' },
    { value: 'cancelled', label: 'Canceled' },
  ]

  return (
    <>
      {/* Page heading */}
      <PageHead title="Welcome!" sub="This is your finance and order history report.">
        <button type="button" className="dashboard-btn dashboard-btn--outline" onClick={exportPdf}>
          <Icon name="download" size={16} />
          Export PDF
        </button>
      </PageHead>

      {/* [ADD] Filters: date + how many best sellers to show (icons only, no text labels) */}
      <div className="dbx-filters" role="group" aria-label="Dashboard filters">
        <FilterMenu icon="calendar" label="Date" options={RANGES.map((r) => ({ value: r.id, label: r.label }))} value={range}
          onChange={(v) => { setRange(v); setVisible(HISTORY_PAGE) }} />
        <FilterMenu icon="trophy" label="Best sellers" options={BEST_SELLER_OPTIONS} value={topN} onChange={setTopN} />
      </div>

      {/* Stat cards: sales, orders, average rating, completion rate */}
      <div className="dashboard-kpis">
        <div className="dashboard-kpi dashboard-kpi--revenue">
          <p className="dashboard-stat__label">Sales</p>
          <p className="dashboard-kpi__num"><Peso value={sales} /></p>
          <Delta value={salesTrend} />
        </div>
        <div className="dashboard-kpi">
          <p className="dashboard-stat__label">Orders</p>
          <p className="dashboard-kpi__num">{done.length}</p>
          <p className="dashboard-stat__note">
            {done.length ? <>Average <Peso value={Math.round(sales / done.length)} /> per order</> : 'No completed orders'}
          </p>
        </div>
        <div className="dashboard-kpi">
          <p className="dashboard-stat__label">Average rating</p>
          <p className="dashboard-kpi__num">{ratingAvg === null ? '—' : ratingAvg.toFixed(1)}</p>
          <p className="dashboard-stat__note">From {revs.length} {revs.length === 1 ? 'rating' : 'ratings'}</p>
        </div>
        <div className="dashboard-kpi">
          <p className="dashboard-stat__label">Completion rate</p>
          <p className="dashboard-kpi__num">{completionPct === null ? '—' : `${completionPct}%`}</p>
          <Delta value={completionDelta} />
        </div>
      </div>

      <div className="dbx-grid">
        {/* Best sellers */}
        <section className="dbx-card">
          <header className="dbx-card__head">
            <h2>Best sellers</h2>
            <span className="dbx-muted">Top {topN} · by units sold and ratings</span>
          </header>
          {topProducts.length ? (
            <div className="dbx-scroll">
              <div className="dbx-products">
                <div className="dbx-products__head" aria-hidden="true">
                  <span>#</span><span>Product</span><span>Rating</span><span>Sold</span><span>Revenue</span><span>Sales share</span>
                </div>
                <ul>
                  {/* [CHANGE] Rows restyled to the new design: numbered circle, "Best seller" tag under the name,
                      plain ★ rating, bold numbers, share bar with the % at the right end */}
                  {topProducts.map((p, i) => (
                    <li key={p.key} className={`dbx-products__row${i === 0 ? ' is-best' : ''}`}>
                      <span className={`dbx-products__rank${i === 0 ? ' is-first' : ''}`}>{i + 1}</span>
                      <span className="dbx-products__name">
                        <strong>{p.name}</strong>
                        {i === 0 && <span className="dbx-best">Best seller</span>}
                      </span>
                      <span className="dbx-products__rating">
                        {p.ratingAvg === null ? (
                          <span className="dbx-muted dbx-small">No ratings yet</span>
                        ) : (
                          <>
                            <Icon name="starSolid" size={13} className="dbx-star" />
                            <strong>{p.ratingAvg.toFixed(1)}</strong>
                            {/* [REMOVE] the "(count)" next to the rating, as in the new design */}
                          </>
                        )}
                      </span>
                      <strong>{p.sold}</strong>
                      <strong>{p.revenue ? <Peso value={p.revenue} /> : '—'}</strong>
                      <span className="dbx-products__share">
                        {/* [CHANGE] bar length is the item's real share (was scaled against the biggest share) */}
                        <span className="dbx-bar"><span className="dbx-bar__fill" style={{ width: `${p.share}%` }} /></span>
                        <b>{p.share}%</b>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : (
            <EmptyState compact icon="trophy" title="No best sellers yet" text="Best sellers show up once orders are completed in this date range." />
          )}
        </section>

        {/* Side column: sales by day + ratings */}
        <div className="dbx-side">
          <section className="dbx-card">
            <header className="dbx-card__head">
              <h2>Sales by day</h2>
              <span className="dbx-muted">{peakIdx >= 0 ? `Best: ${DAY_LABELS[peakIdx]}` : ''}</span>
            </header>
            {maxDay <= 0 ? (
              <EmptyState compact icon="history" title="No sales yet" text="Completed orders in this range will appear here." />
            ) : (
            <div className="dbx-days" role="img" aria-label="Sales by day of the week">
              {byDay.map((v, i) => (
                <div key={DAY_LABELS[i]} className={`dbx-days__col${i === peakIdx ? ' is-peak' : ''}`}>
                  <span className="dbx-days__val">{v > 0 ? compactNum(v) : ''}</span>
                  <span className="dbx-days__bar" style={{ height: `${maxDay ? Math.max(4, (v / maxDay) * 100) : 4}%` }} />
                  <span className="dbx-days__lbl">{DAY_LABELS[i]}</span>
                </div>
              ))}
            </div>
            )}
          </section>

          <section className="dbx-card">
            <header className="dbx-card__head">
              <h2>Ratings</h2>
              {/* [ADD] "See reviews" opens the new Reviews page (tab 'reviews') */}
              <button type="button" className="dbx-seeall" onClick={() => onSeeReviews(range)}>
                See reviews
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
              </button>
            </header>
            {revs.length === 0 && foodReviews.length === 0 ? (
              <EmptyState compact icon="star" title="No ratings yet" text="Student ratings and comments will show up here." />
            ) : (<>
            <div className="dbx-ratings">
              <div className="dbx-ratings__score">
                <strong>{ratingAvg === null ? '—' : ratingAvg.toFixed(1)}</strong>
                <span className="dbx-stars" aria-hidden="true">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <Icon key={n} name={ratingAvg !== null && n <= Math.round(ratingAvg) ? 'starFilled' : 'star'} size={12} className="dbx-star" />
                  ))}
                </span>
                <small>{revs.length} {revs.length === 1 ? 'store review' : 'store reviews'}</small>
                <small className="dbx-muted">{foodReviews.length} food {foodReviews.length === 1 ? 'rating' : 'ratings'}</small>
              </div>
              <ul className="dbx-dist">
                {dist.map((d) => (
                  <li key={d.n}>
                    <span>{d.n}</span>
                    <Icon name="starSolid" size={10} className="dbx-star" />
                    <span className="dbx-bar"><span className="dbx-bar__fill dbx-bar__fill--gold" style={{ width: `${(d.count / maxDist) * 100}%` }} /></span>
                    <span className="dbx-dist__n">{d.count}</span>
                  </li>
                ))}
              </ul>
            </div>
            </>)}
          </section>
        </div>
      </div>

      {/* Order history, grouped by day */}
      <section className="dbx-card">
        <header className="dbx-card__head">
          <div>
            <h2>Order history</h2>
            <span className="dbx-muted dbx-small">
              Showing {shownRows.length} of {list.length} {list.length === 1 ? 'order' : 'orders'}, newest first
            </span>
          </div>
          <FilterMenu icon="filter" label="Status" options={statusOptions} value={status}
            onChange={(v) => { setStatus(v); setVisible(HISTORY_PAGE) }} />
        </header>
        {groups.length === 0 ? (
          <EmptyState compact icon="history" title="No orders in this range" text="Try a longer date range or another status." />
        ) : (
          <div className="dashboard-table">
            {groups.map(([daysAgo, rows]) => (
              <section key={daysAgo} aria-label={dayLabel(daysAgo)}>
                <h3 className="dashboard-table__day">{dayLabel(daysAgo)}</h3>
                <ul>
                  {rows.map((o) => (
                    <li key={o.id} className="dashboard-row">
                      {/* Order number + student */}
                      <div className="dashboard-order__who">
                        <span className="dashboard-order__id">{o.id}</span>
                        <strong>{o.name}</strong>
                      </div>
                      {/* Items (and cancel reason, if any) */}
                      <p className="dashboard-order__items">
                        <ItemList text={o.items} />
                        {o.reason && <span className="dashboard-row__reason"> · {o.reason}</span>}
                      </p>
                      {/* Total + status badge */}
                      <span className="dashboard-order__total"><Peso value={o.total} /></span>
                      <span className={`dashboard-badge dashboard-badge--${o.status}`}>{STATUS[o.status].label}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
        {list.length > shownRows.length && (
          <div className="dbx-more">
            <button type="button" className="dashboard-btn dashboard-btn--outline" onClick={() => setVisible((v) => v + HISTORY_PAGE)}>
              Show more orders
            </button>
          </div>
        )}
      </section>
    </>
  )
}

/* ------------------------------------------------------------------ */
/*  [ADD] Reviews page (opened from "See reviews" in the Ratings card)  */
/*  Filters: date (Today / Last 7 days / Last 30 days / All time) and   */
/*  type (All / Store reviews / Food reviews). Read-only for vendors.   */
/* ------------------------------------------------------------------ */
const REVIEW_RANGES = RANGES.map((r) => ({ value: r.id, label: r.label })) // [CHANGE] same ranges as the dashboard, so counts match
const REVIEW_TYPES = [
  { value: 'all', label: 'All reviews' },
  { value: 'store', label: 'Store reviews' },
  { value: 'food', label: 'Food reviews' },
]
// [ADD] Order of the list. Only offered while "Food reviews" is selected.
const REVIEW_SORTS = [
  { value: 'newest', label: 'Newest' },
  { value: 'highest', label: 'Highest rating' },
  { value: 'lowest', label: 'Lowest rating' },
]
const REVIEWS_PAGE = 8 // review cards per "Show more"

// Start of the selected window: the same windows the dashboard uses (This week = since Monday, etc.)
const reviewFrom = (key) => periodWindow(key).from
const reviewAgo = (ts) => {
  const diff = Math.max(0, Date.now() - ts)
  const d = Math.floor(diff / DAY_MS)
  if (d < 1) {
    const h = Math.floor(diff / 3600000)
    return h < 1 ? 'Just now' : `${h} hour${h === 1 ? '' : 's'} ago`
  }
  if (d < 7) return `${d} day${d === 1 ? '' : 's'} ago`
  if (d < 30) { const w = Math.floor(d / 7); return `${w} week${w === 1 ? '' : 's'} ago` }
  if (d < 365) { const m = Math.floor(d / 30); return `${m} month${m === 1 ? '' : 's'} ago` }
  const y = Math.floor(d / 365)
  return `${y} year${y === 1 ? '' : 's'} ago`
}

// [ADD] Field readers for the Reviews page. They try several likely column names, so one wrong guess
// doesn't blank out a name or comment. Student name order: a name column on the review -> the name on the
// linked order (order_id, the same pickup name the Orders tab shows) -> "Student".
const REVIEW_NAME_KEYS = ['author_name', 'reviewer_name', 'student_name', 'customer_name', 'full_name'] // item_reviews: author_name
const REVIEW_TEXT_KEYS = ['text', 'comment'] // item_reviews.text (store reviews may use comment) // item_reviews: text (max 200 chars)
const pickString = (r, keys) => {
  for (const k of keys) {
    const v = r[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}
// Quick tags (Fresh / Fast Pickup / Great Taste) + the written comment, joined like the store reviews pop-up: "Great Taste, Fast Pickup · comment"
const reviewText = (r) => {
  const t = r.tags ?? r.quick_tags ?? r.tag_list
  const tags = Array.isArray(t) ? t.join(', ') : typeof t === 'string' ? t : ''
  return [tags, pickString(r, REVIEW_TEXT_KEYS)].filter(Boolean).join(' · ')
}

// Row of 5 stars (solid when filled, outline when empty), same look as the reviews pop-up.
function ReviewStars({ value, size = 13 }) {
  return (
    <span className="dbx-stars" role="img" aria-label={`${value} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Icon key={n} name={n <= Math.round(value) ? 'starFilled' : 'star'} size={size}
          className={n <= Math.round(value) ? 'dbx-star' : 'dbx-star dbx-star--off'} />
      ))}
    </span>
  )
}

function ReviewsTab({ reviews, itemReviews, menu, orderInfo, onBack, initialRange = 'all', initialType = 'all' }) {
  const [range, setRange] = useState(initialRange)
  const [type, setType] = useState(initialType)
  const [sort, setSort] = useState('newest') // only applies while type === 'food'
  const [visible, setVisible] = useState(REVIEWS_PAGE)
  const sortBy = type === 'food' ? sort : 'newest'

  // Open the page at the top (the dashboard page may have been scrolled down when "See reviews" was clicked).
  useEffect(() => {
    window.scrollTo?.(0, 0)
    document.querySelector('.dashboard')?.scrollTo?.(0, 0)
  }, [])

  // One common shape for both kinds of review.
  // NOTE: column names are read with fallbacks (reviewer_name / comment / item_name ...) so a small
  // naming difference in the database doesn't break the page. Adjust here if yours differ.
  const all = useMemo(() => {
    let warned = false
    const common = (r, kind) => {
      const order = orderInfo.get(String(r.order_id))
      const name = pickString(r, REVIEW_NAME_KEYS) || order?.name || ''
      if (!name && !warned) {
        warned = true
        console.warn('Reviews page: no student name found on a review. Its columns are:', Object.keys(r))
      }
      return {
        id: `${kind}-${r.id}`,
        kind,
        rating: Number(r.rating || 0),
        createdAt: new Date(r.created_at).getTime(),
        name: name || 'Student',
        text: reviewText(r),
        ordered: r.ordered_summary || order?.items || '',
      }
    }
    const store = reviews.map((r) => common(r, 'store'))
    const food = itemReviews.map((r) => {
      const itemId = r.menu_item_id ?? r.item_id
      return {
        ...common(r, 'food'), // food review: shows only its own comment (item_reviews.text)
        // item_reviews.menu_item_id is text and matches menu[].id; if that item was deleted, fall back to what the student ordered
        item: menu.find((m) => String(m.id) === String(itemId))?.name || r.ordered_summary || 'Menu item',
      }
    })
    return [...store, ...food].filter((r) => !Number.isNaN(r.createdAt) && validRating(r.rating))
  }, [reviews, itemReviews, menu, orderInfo])

  // Apply both filters, newest first
  const from = reviewFrom(range)
  const list = useMemo(
    () => all
      .filter((r) => (type === 'all' || r.kind === type) && (from === null || r.createdAt >= from))
      .sort((a, b) => {
        if (sortBy === 'highest') return b.rating - a.rating || b.createdAt - a.createdAt
        if (sortBy === 'lowest') return a.rating - b.rating || b.createdAt - a.createdAt
        return b.createdAt - a.createdAt
      }),
    [all, type, from, sortBy]
  )
  const shown = list.slice(0, visible)

  // Summary numbers for whatever is currently filtered
  const avg = list.length ? list.reduce((n, r) => n + r.rating, 0) / list.length : null
  const dist = [5, 4, 3, 2, 1].map((n) => ({ n, count: list.filter((r) => Math.round(r.rating) === n).length }))
  const maxDist = Math.max(1, ...dist.map((d) => d.count))
  // [ADD] Most rated food: the items with the most ratings in the current filters (ties: higher average first)
  const topFood = useMemo(() => {
    const map = new Map()
    list.filter((r) => r.kind === 'food').forEach((r) => {
      const p = map.get(r.item) ?? { name: r.item, count: 0, sum: 0 }
      p.count += 1
      p.sum += r.rating
      map.set(r.item, p)
    })
    return [...map.values()]
      .map((p) => ({ ...p, avg: p.sum / p.count }))
      .sort((a, b) => b.count - a.count || b.avg - a.avg)
      .slice(0, 3)
  }, [list])
  const showFoodStat = type !== 'store'
  const storeCount = list.filter((r) => r.kind === 'store').length
  const foodCount = list.length - storeCount

  const typeLabel = REVIEW_TYPES.find((t) => t.value === type).label.toLowerCase()

  return (
    <>
      <PageHead title="Reviews" sub="See what students say about your store and your food.">
        <button type="button" className="dashboard-btn dashboard-btn--outline" onClick={onBack}>
          <Icon name="back" size={16} />
          Back to dashboard
        </button>
      </PageHead>

      {/* Filters: date + review type (icon drop-downs, same as the dashboard) */}
      <div className="dbx-filters" role="group" aria-label="Review filters">
        <FilterMenu icon="calendar" label="Date" options={REVIEW_RANGES} value={range}
          onChange={(v) => { setRange(v); setVisible(REVIEWS_PAGE) }} />
        <FilterMenu icon="filter" label="Review type" options={REVIEW_TYPES} value={type}
          onChange={(v) => { setType(v); setSort('newest'); setVisible(REVIEWS_PAGE) }} />
        {/* [ADD] Appears only when "Food reviews" is selected */}
        {type === 'food' && (
          <FilterMenu icon="star" label="Sort food reviews" options={REVIEW_SORTS} value={sort}
            onChange={(v) => { setSort(v); setVisible(REVIEWS_PAGE) }} />
        )}
      </div>

      {/* Summary: average, star bars, store/food split */}
      <div className={showFoodStat ? 'dbx-grid dbx-grid--even' : undefined}>
      <section className="dbx-card" aria-label="Rating summary">
        <div className="dbx-ratings dbx-ratings--page">
          <div className="dbx-ratings__score">
            <strong>{avg === null ? '—' : avg.toFixed(1)}</strong>
            <ReviewStars value={avg ?? 0} size={16} />
            <small>{list.length} {list.length === 1 ? 'review' : 'reviews'}</small>
            <small className="dbx-muted">{storeCount} store · {foodCount} food</small>
          </div>
          <ul className="dbx-dist">
            {dist.map((d) => (
              <li key={d.n}>
                <span>{d.n}</span>
                <Icon name="starFilled" size={10} className="dbx-star" />
                <span className="dbx-bar"><span className="dbx-bar__fill dbx-bar__fill--gold" style={{ width: `${(d.count / maxDist) * 100}%` }} /></span>
                <span className="dbx-dist__n">{d.count}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* [ADD] Most rated food (hidden while "Store reviews" is selected) */}
      {showFoodStat && (
        <section className="dbx-card" aria-label="Most rated food">
          <header className="dbx-card__head">
            <h2>Most rated food</h2>
            <span className="dbx-muted dbx-small">By number of ratings</span>
          </header>
          {topFood.length === 0 ? (
            <EmptyState compact icon="star" title="No food reviews yet" text="Ratings and comments on your food will show here." />
          ) : (
            <ol className="dbx-topfood">
              {topFood.map((p, i) => (
                <li key={p.name} className={`dbx-topfood__row${i === 0 ? ' is-best' : ''}`}>
                  <span className="dbx-products__rank">{i + 1}</span>
                  <span className="dbx-topfood__name">
                    <strong>{p.name}</strong>
                    <small className="dbx-muted">{p.count} {p.count === 1 ? 'rating' : 'ratings'}</small>
                  </span>
                  <span className="dbx-pill">
                    <Icon name="starSolid" size={12} className="dbx-star" /> {p.avg.toFixed(1)}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
      </div>

      {/* Review list */}
      <section className="dbx-card">
        <header className="dbx-card__head">
          <div>
            <h2>Student reviews</h2>
            <span className="dbx-muted dbx-small">
              Showing {shown.length} of {list.length} {typeLabel}, {sortBy === 'highest' ? 'highest rated first' : sortBy === 'lowest' ? 'lowest rated first' : 'newest first'}
            </span>
          </div>
        </header>
        {list.length === 0 ? (
          <EmptyState compact icon="star" title="No reviews found" text="Try a longer date range or another review type." />
        ) : (
          <ul className="dbx-rvlist">
            {shown.map((r) => (
              <li key={r.id} className="dbx-rv">
                <div className="dbx-rv__top">
                  <p className="dbx-rv__name">{r.name}</p>
                  <span className={`dbx-rv__tag dbx-rv__tag--${r.kind}`}>
                    {r.kind === 'food' ? `Food · ${r.item}` : 'Store'}
                  </span>
                </div>
                <div className="dbx-rv__meta">
                  <ReviewStars value={r.rating} />
                  <span>{reviewAgo(r.createdAt)}</span>
                </div>
                {r.ordered && <p className="dbx-rv__ordered">Ordered: {r.ordered}</p>}
                {r.text && <p className="dbx-rv__text">{r.text}</p>}
              </li>
            ))}
          </ul>
        )}
        {list.length > shown.length && (
          <div className="dbx-more">
            <button type="button" className="dashboard-btn dashboard-btn--outline" onClick={() => setVisible((v) => v + REVIEWS_PAGE)}>
              Show more reviews
            </button>
          </div>
        )}
      </section>
    </>
  )
}

function HistoryUnavailable({ onTurnOn }) {
  return (
    <>
      <PageHead title="Welcome!" sub="Your finance and order history report is available while pre-ordering is on." />
      <div className="dashboard-empty">
        <span className="dashboard-empty__icon"><Icon name="lock" size={34} /></span>
        <h2>Order history is unavailable</h2>
        <p>Your store is listing-only, so there are no pre-orders to track. Turn on pre-ordering to see your past orders again.</p>
        <button type="button" className="dashboard-btn dashboard-btn--primary" onClick={onTurnOn}>Turn on pre-ordering</button>
      </div>
    </>
  )
}

/* ------------------------------------------------------------------ */
/*  Menu items                                                         */
/* ------------------------------------------------------------------ */
// Menu tab. All changes go to the shared store (VendorContext), so the
// store page and cart show them right away.
function MenuTab({ menu, categories, onToggle, onSave, onDelete, flash }) {
  const [filter, setFilter] = useState('all')
  const [dialog, setDialog] = useState(null) // null | { item? }

  const available = menu.filter((m) => m.available).length
  const shown = menu.filter((m) => filter === 'all' || (filter === 'available' ? m.available : !m.available))

  const toggle = (id, value) => onToggle(id, value) // sold out / available switch

  const save = (item) => {
    onSave(item) // add new item or update existing one
    setDialog(null)
    flash(dialog?.item ? 'Item updated' : 'Item added')
  }

  const remove = (id) => {
    onDelete(id)
    setDialog(null)
    flash('Item deleted')
  }

  return (
    <>
      <PageHead title="Menu Items" sub="Add, edit or switch items off when they sell out." />

      {/* Availability filter: All / Available / Unavailable */}
      <div className="dashboard-pills" role="group" aria-label="Filter items">
        <Pill active={filter === 'all'} count={menu.length} onClick={() => setFilter('all')}>All</Pill>
        <Pill active={filter === 'available'} count={available} onClick={() => setFilter('available')}>Available</Pill>
        <Pill active={filter === 'unavailable'} count={menu.length - available} onClick={() => setFilter('unavailable')}>Unavailable</Pill>
      </div>

      {/* Menu card grid */}
      <ul className="dashboard-menu">
        {shown.map((m, i) => (
          <li key={m.id} className={`dashboard-item ${m.available ? '' : 'is-off'}`}>
            <div className="dashboard-item__img">
              {m.image && <img src={m.image} alt="" onError={(e) => { e.currentTarget.style.display = 'none' }} />}
            </div>
            <div className="dashboard-item__body">
              <div className="dashboard-item__top">
                <h2>{m.name}</h2>
                <span className="dashboard-item__price"><Peso value={m.price} /></span>
              </div>
              <p className="dashboard-item__desc">{m.desc}</p>
              <div className="dashboard-item__foot">
                <span className="dashboard-item__avail">
                  <Switch checked={m.available} onChange={(v) => toggle(m.id, v)} label={`${m.name} available`} />
                  {m.available ? 'Available' : 'Sold out'}
                </span>
                <button type="button" className="dashboard-btn dashboard-btn--outline dashboard-btn--sm" onClick={() => setDialog({ item: m })}>Edit</button>
              </div>
            </div>
          </li>
        ))}
        {/* Dashed "add item" tile */}
        <li>
          <button type="button" className="dashboard-add" onClick={() => setDialog({})}>
            <Icon name="plus" size={26} />
            <span>Add a new menu item</span>
          </button>
        </li>
      </ul>


      {dialog && (
        <ItemDialog item={dialog.item} categories={categories} onClose={() => setDialog(null)} onSave={save} onDelete={remove} />
      )}
    </>
  )
}

function ItemDialog({ item, categories, onClose, onSave, onDelete }) {
  const editing = Boolean(item)
  const [form, setForm] = useState({
    name: item?.name ?? '',
    desc: item?.desc ?? '',
    price: item?.price ?? '',
    category: item?.category ?? categories[0]?.id ?? '',
    available: item?.available ?? true,
    dailyLimit: item?.dailyLimit ?? '',
    image: item?.image ?? '',
  })
  const [error, setError] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [photoMenu, setPhotoMenu] = useState(false)
  const photoWrap = useRef(null)
  const photoInput = useRef(null)
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

  // Close the photo options menu when clicking elsewhere.
  useEffect(() => {
    if (!photoMenu) return
    const onDoc = (e) => { if (!photoWrap.current?.contains(e.target)) setPhotoMenu(false) }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [photoMenu])

  const pickImage = (e) => {
    const file = e.target.files?.[0]
    e.target.value = '' 
    if (!file) return
    readImage(file).then((src) => {
      if (!src) return setError(PHOTO_ERROR)
      setError('')
      setForm((f) => ({ ...f, image: src }))
    })
  }

  const submit = (e) => {
    e.preventDefault()
    if (!form.name.trim()) return setError('Enter an item name.')
    if (!(Number(form.price) > 0)) return setError('Enter a price greater than zero.')
    onSave({
      ...item,
      id: item?.id ?? `m-${Date.now()}`,
      name: form.name.trim(),
      desc: form.desc.trim(),
      price: Number(form.price),
      category: form.category,
      available: form.available,
      dailyLimit: form.dailyLimit === '' ? null : Number(form.dailyLimit),
      image: form.image,
    })
  }

  return (
    <Modal title={editing ? 'Edit Menu Item' : 'Add Menu Item'} onClose={onClose}>
      <form onSubmit={submit} className="dashboard-form">
        <div className="dashboard-itemtop">
          <div className="dashboard-itemtop__preview">
            {form.image && <img src={form.image} alt="" />}
          </div>
          <div className="dashboard-itemtop__fields">
            <div className="dashboard-field">
              <label htmlFor="item-name">Item name</label>
              <input id="item-name" className="dashboard-input" value={form.name} onChange={set('name')} placeholder="e.g. Tapsilog" />
            </div>
            {/* Photo button: uploads right away when empty; once a photo is set it opens Change / Remove */}
            <div className="dashboard-itemtop__btns" ref={photoWrap}>
              <button type="button" className="dashboard-btn dashboard-btn--outline dashboard-btn--sm"
                aria-haspopup={form.image ? 'menu' : undefined}
                aria-expanded={form.image ? photoMenu : undefined}
                onClick={() => (form.image ? setPhotoMenu((o) => !o) : photoInput.current?.click())}>
                <Icon name="upload" size={14} />
                {form.image ? 'Change photo' : 'Upload a photo'}
              </button>
              <input ref={photoInput} type="file" accept="image/*" hidden onChange={pickImage} />
              {photoMenu && form.image && (
                <div className="dashboard-popover" role="menu">
                  <button type="button" role="menuitem" className="dashboard-popover__item"
                    onClick={() => { setPhotoMenu(false); photoInput.current?.click() }}>
                    Change photo
                  </button>
                  <button type="button" role="menuitem" className="dashboard-popover__item"
                    onClick={() => { setForm((f) => ({ ...f, image: '' })); setPhotoMenu(false) }}>
                    Remove photo
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="dashboard-field">
          <label htmlFor="item-desc">Description</label>
          <textarea id="item-desc" className="dashboard-input" rows={2} value={form.desc} onChange={set('desc')}
            placeholder="e.g. Beef tapa, garlic rice, egg." />
        </div>
        <div className="dashboard-grid2">
          <div className="dashboard-field">
            <label htmlFor="item-price">Price (<Icon name="peso" size={14} className="price__icon price__icon--label" />)</label>
            <input id="item-price" type="number" min="0" step="1" inputMode="numeric" className="dashboard-input" value={form.price} onChange={set('price')} placeholder="e.g. 75" />
          </div>
          <div className="dashboard-field">
            <label htmlFor="item-cat">Category</label>
            <select id="item-cat" className="dashboard-input" value={form.category} onChange={set('category')}>
              <option value="" disabled>Select a category</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
        </div>
        <div className="dashboard-grid2">
          <div className="dashboard-field">
            <label htmlFor="item-limit">Daily limit (optional)</label>
            <input id="item-limit" type="number" min="0" className="dashboard-input" value={form.dailyLimit}
              onChange={set('dailyLimit')} placeholder="No limit" />
          </div>
          <div className="dashboard-field">
            <span className="dashboard-field__label">Availability</span>
            <span className="dashboard-item__avail--form">
              <Switch large checked={form.available} onChange={(v) => setForm((f) => ({ ...f, available: v }))} label={form.available ? 'Available' : 'Sold out'} />
            </span>
          </div>
        </div>

        {error && <p className="dashboard-error" role="alert">{error}</p>}

        <div className="dashboard-modal__actions dashboard-modal__actions--split">
          {confirmDelete ? (
            <>
              <span className="dashboard-confirm">Delete this item?</span>
              <span className="dashboard-modal__pair">
                <button type="button" className="dashboard-btn dashboard-btn--danger" onClick={() => onDelete(item.id)}>Yes, Delete</button>
                <button type="button" className="dashboard-btn dashboard-btn--outline" onClick={() => setConfirmDelete(false)}>No, Keep</button>
              </span>
            </>
          ) : (
            <>
              {editing ? (
                <button type="button" className="dashboard-link-danger" onClick={() => setConfirmDelete(true)}>Delete item</button>
              ) : <span />}
              <span className="dashboard-modal__pair">
                <button type="button" className="dashboard-btn dashboard-btn--outline" onClick={onClose}>Discard</button>
                <button type="submit" className="dashboard-btn dashboard-btn--primary">{editing ? 'Save Changes' : 'Add Item'}</button>
              </span>
            </>
          )}
        </div>
      </form>
    </Modal>
  )
}

/* ------------------------------------------------------------------ */
/*  Store profile                                                      */
/* ------------------------------------------------------------------ */
function StoreAvatar({ logo, name }) {
  const [broken, setBroken] = useState(false)
  useEffect(() => setBroken(false), [logo])
  return logo && !broken
    ? <img src={logo} alt="" onError={() => setBroken(true)} />
    : <span>{initials(name) || '?'}</span>
}

/* ------------------------------------------------------------------ */
/*  Profile form pieces: dropdown, time picker, days-open circles      */
/* ------------------------------------------------------------------ */
const INFO_KEYS = ['name', 'description', 'category', 'phone', 'gcashNumber', 'gcashName'] // card 1: Store Identity & Info
const LOC_KEYS = ['locationArea', 'daysOpen', 'hoursOpen', 'hoursClose'] // card 2: Location & Hours
const FORM_KEYS = [...INFO_KEYS, ...LOC_KEYS]

const ChevronIcon = () => (
  <svg className="dashboard-dd__chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
)
const CheckIcon = ({ size = 18, strokeWidth = 2.5 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
)

// Dropdown (Category, Location). options: [{ value, label }]
function Dropdown({ id, value, options, onChange, placeholder = 'Select' }) {
  const [open, setOpen] = useState(false)
  const wrap = useRef(null)
  const list = useRef(null)
  const selected = options.find((o) => String(o.value) === String(value))

  // Close on outside click.
  useEffect(() => {
    if (!open) return
    const onDoc = (e) => { if (!wrap.current?.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  // On open: scroll the chosen option to the middle and focus it.
  useEffect(() => {
    if (!open || !list.current) return
    const ul = list.current
    const el = ul.querySelector('[aria-selected="true"]') || ul.querySelector('[role="option"]')
    if (!el) return
    ul.scrollTop = Math.max(0, el.offsetTop - ul.clientHeight / 2 + el.offsetHeight / 2)
    el.focus({ preventScroll: true })
  }, [open])

  const choose = (v) => {
    onChange(String(v)) // same as the old <select>: the value is always a string
    setOpen(false)
    wrap.current?.querySelector('button')?.focus()
  }

  const onListKey = (e) => {
    const items = [...list.current.querySelectorAll('[role="option"]')]
    const i = items.indexOf(document.activeElement)
    if (e.key === 'ArrowDown') { e.preventDefault(); items[Math.min(items.length - 1, i + 1)]?.focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[Math.max(0, i - 1)]?.focus() }
    else if (e.key === 'Home') { e.preventDefault(); items[0]?.focus() }
    else if (e.key === 'End') { e.preventDefault(); items[items.length - 1]?.focus() }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (i > -1) choose(options[i].value) }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); wrap.current?.querySelector('button')?.focus() }
    else if (e.key === 'Tab') setOpen(false)
  }

  return (
    <div className={`dashboard-dd ${open ? 'is-open' : ''}`} ref={wrap}>
      <button type="button" id={id} className="dashboard-input dashboard-dd__btn"
        aria-haspopup="listbox" aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOpen(true) } }}>
        <span className={selected ? '' : 'is-placeholder'}>{selected ? selected.label : placeholder}</span>
        <ChevronIcon />
      </button>
      {open && (
        <ul className="dashboard-dd__list" role="listbox" aria-labelledby={id} ref={list} onKeyDown={onListKey}>
          {options.map((o) => (
            <li key={o.value} role="option" tabIndex={-1} className="dashboard-dd__opt"
              aria-selected={String(o.value) === String(value)} onClick={() => choose(o.value)}>
              <span>{o.label}</span>
              <CheckIcon />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// Time picker: hour / minute / AM-PM columns. Value stays "HH:MM" (24-hour), same as before.
const pad2 = (n) => String(n).padStart(2, '0')
const to12 = (t) => {
  const [h, m] = (t || '00:00').split(':').map(Number)
  return { h: h % 12 || 12, m: m || 0, p: h >= 12 ? 'PM' : 'AM' }
}
const from12 = ({ h, m, p }) => `${pad2((h % 12) + (p === 'PM' ? 12 : 0))}:${pad2(m)}`
const fmt12 = (t) => { const { h, m, p } = to12(t); return `${pad2(h)}:${pad2(m)} ${p}` }
const TIME_COLS = [
  { key: 'h', title: 'Hour', items: Array.from({ length: 12 }, (_, i) => ({ v: i + 1, label: pad2(i + 1) })) },
  { key: 'm', title: 'Min', items: Array.from({ length: 60 }, (_, i) => ({ v: i, label: pad2(i) })) },
  { key: 'p', title: 'AM/PM', items: [{ v: 'AM', label: 'AM' }, { v: 'PM', label: 'PM' }] },
]

function TimePicker({ id, value, onChange, align = 'left' }) {
  const [open, setOpen] = useState(false)
  const wrap = useRef(null)
  const panel = useRef(null)
  const cur = to12(value)

  useEffect(() => {
    if (!open) return
    const onDoc = (e) => { if (!wrap.current?.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  // On open: centre each column on the current value and focus the hour.
  useEffect(() => {
    if (!open || !panel.current) return
    panel.current.querySelectorAll('.dashboard-tp__col').forEach((col) => {
      const el = col.querySelector('[aria-selected="true"]')
      if (el) col.scrollTop = Math.max(0, el.offsetTop - col.clientHeight / 2 + el.offsetHeight / 2)
    })
    panel.current.querySelector('[tabindex="0"]')?.focus({ preventScroll: true })
  }, [open])

  const update = (patch) => onChange(from12({ ...cur, ...patch }))
  const triggerBtn = () => wrap.current?.querySelector('.dashboard-dd__btn')

  const onPanelKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); setOpen(false); triggerBtn()?.focus(); return }
    const col = e.target.closest?.('.dashboard-tp__col')
    if (!col) return
    const items = [...col.querySelectorAll('[role="option"]')]
    const i = items.indexOf(e.target)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next = items[Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]
      next?.click()
      next?.focus()
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      const cols = [...panel.current.querySelectorAll('.dashboard-tp__col')]
      const n = cols[Math.max(0, Math.min(cols.length - 1, cols.indexOf(col) + (e.key === 'ArrowRight' ? 1 : -1)))]
      n?.querySelector('[tabindex="0"]')?.focus()
    }
  }

  return (
    <div className={`dashboard-dd ${open ? 'is-open' : ''}`} ref={wrap}>
      <button type="button" id={id} className="dashboard-input dashboard-dd__btn"
        aria-haspopup="dialog" aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOpen(true) } }}>
        <span className={value ? '' : 'is-placeholder'}>{value ? fmt12(value) : '--:-- --'}</span>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5" /><path d="M12 7v5h-3.5" /></svg>
      </button>
      {open && (
        <div className={`dashboard-tp ${align === 'right' ? 'dashboard-tp--right' : ''}`} role="dialog" aria-label="Choose a time" ref={panel} onKeyDown={onPanelKey}>
          <div className="dashboard-tp__cols">
            {TIME_COLS.map((col) => (
              <div key={col.key}>
                <div className="dashboard-tp__head">{col.title}</div>
                <div className="dashboard-tp__col" role="listbox" aria-label={col.title}>
                  {col.items.map((it, idx) => {
                    const on = !!value && cur[col.key] === it.v
                    return (
                      <button key={it.v} type="button" role="option" aria-selected={on}
                        tabIndex={value ? (on ? 0 : -1) : (idx === 0 ? 0 : -1)}
                        className="dashboard-tp__opt" onClick={() => update({ [col.key]: it.v })}>
                        {it.label}
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
          <div className="dashboard-tp__foot">
            <button type="button" className="dashboard-btn dashboard-btn--primary dashboard-btn--sm"
              onClick={() => { setOpen(false); triggerBtn()?.focus() }}>Done</button>
          </div>
        </div>
      )}
    </div>
  )
}

// "Mon–Fri" / "Mon, Wed, Fri" from a list of day indexes
const dayRanges = (idx) => {
  const out = []
  let i = 0
  while (i < idx.length) {
    let j = i
    while (j + 1 < idx.length && idx[j + 1] === idx[j] + 1) j++
    out.push(j - i >= 2 ? `${DAY_NAMES[idx[i]]}–${DAY_NAMES[idx[j]]}` : idx.slice(i, j + 1).map((k) => DAY_NAMES[k]).join(', '))
    i = j + 1
  }
  return out.join(', ')
}

// Days-open circles + one-line summary
function DaysPicker({ value, onChange, labelId }) {
  const openIdx = value.flatMap((v, k) => (v ? [k] : []))
  const closedIdx = value.flatMap((v, k) => (v ? [] : [k]))
  const toggle = (k) => onChange(value.map((v, i) => (i === k ? !v : v)))
  return (
    <>
      <div className="dashboard-days" role="group" aria-labelledby={labelId}>
        {DAY_NAMES.map((n, k) => (
          <button key={n} type="button" className={`dashboard-day ${value[k] ? 'is-on' : ''}`}
            aria-pressed={value[k]} aria-label={DAY_FULL[k]} onClick={() => toggle(k)}>
            <span className="dashboard-day__dot">
              <span className="dashboard-day__on"><CheckIcon size={20} strokeWidth={3} />{/* [CHANGE] was size 26 */}</span>
              <svg className="dashboard-day__off" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" /></svg>
            </span>
            <span className="dashboard-day__name">{n}</span>
          </button>
        ))}
      </div>
      <p className="dashboard-daysum" aria-live="polite">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="3" /><path d="M8 3v4M16 3v4M3.5 10h17" /></svg>
        {openIdx.length === 7 ? <span>Open <strong>every day</strong></span>
          : openIdx.length === 0 ? <span><strong>Closed all week</strong> · pick at least one day</span>
          : <span>Open <strong>{dayRanges(openIdx)}</strong> · Closed {dayRanges(closedIdx)}</span>}
      </p>
    </>
  )
}

function ProfileTab({ saved, onSave, preorder, flash, vendor, categories }) {

  const [draft, setDraft] = useState(saved)
  const coverInput = useRef(null)
  const logoInput = useRef(null)
  const logoWrap = useRef(null)
  const coverWrap = useRef(null)
  const [logoMenu, setLogoMenu] = useState(false)
  const [coverMenu, setCoverMenu] = useState(false)

  // When a card is saved the saved profile changes. Fields the vendor has not touched follow the new saved
  // values; fields they are still editing (e.g. in the other card) are kept.
  const prevSaved = useRef(saved)
  useEffect(() => {
    const prev = prevSaved.current
    if (prev === saved) return
    prevSaved.current = saved
    setDraft((d) => {
      const next = { ...d, cover: saved.cover, logo: saved.logo }
      FORM_KEYS.forEach((k) => { if (JSON.stringify(d[k]) === JSON.stringify(prev[k])) next[k] = saved[k] })
      return next
    })
  }, [saved])

  // Each card has its own Discard / Save changes.
  const formOf = (o, keys = FORM_KEYS) => Object.fromEntries(keys.map((k) => [k, o[k]]))
  const isDirty = (keys) => JSON.stringify(formOf(draft, keys)) !== JSON.stringify(formOf(saved, keys))
  const dirtyInfo = isDirty(INFO_KEYS)
  const dirtyLoc = isDirty(LOC_KEYS)
  const set = (k) => (e) => setDraft((d) => ({ ...d, [k]: e.target.value }))
  const setVal = (k) => (v) => setDraft((d) => ({ ...d, [k]: v }))
  const discard = (keys) => setDraft((d) => ({ ...d, ...formOf(saved, keys) }))
  const saveCard = (keys, msg) => { onSave({ ...saved, ...formOf(draft, keys) }); flash(msg) }
  const noDays = !draft.daysOpen.some(Boolean)
  const categoryOptions = categories.map((c) => ({ value: c.id, label: c.name }))
  // keeps an older, typed-in location selectable so it isn't lost
  const locationOptions = [
    ...(draft.locationArea && !LOCATION_AREAS.includes(draft.locationArea) ? [draft.locationArea] : []),
    ...LOCATION_AREAS,
  ].map((a) => ({ value: a, label: a }))

  // Photo picker for cover / logo (shrinks the image, stores a data URL).
  const pick = (key) => (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    readImage(file).then((src) => {
      if (!src) return flash(PHOTO_ERROR)
      onSave({ ...saved, [key]: src })
      flash(key === 'logo' ? 'Logo updated' : 'Cover updated')
    })
  }

  const open = isOpenNow(draft.hoursOpen, draft.hoursClose, draft.daysOpen)
  // [CHANGE] NEW: open days for the preview badge ("Mon, Tue", "Mon–Fri", or "Daily"). Reuses dayRanges above.
  const openDaysLabel = draft.daysOpen.every(Boolean)
    ? 'Daily'
    : dayRanges(draft.daysOpen.flatMap((v, k) => (v ? [k] : [])))

  // Philippine mobile number: shows 917 123 4567 after a fixed +63 prefix, saves as "+63 917 123 4567".
  const phoneDigits = phDigits(draft.phone)
  const phoneBad = phoneDigits.length > 0 && !phValid(phoneDigits)
  const onPhone = (e) => {
    const raw = e.target.value
    let d = phDigits(raw)
    // Backspacing over a space removes the digit before it instead of doing nothing.
    if (raw.length < phFormat(phoneDigits).length && d === phoneDigits) d = d.slice(0, -1)
    setDraft((x) => ({ ...x, phone: d ? `+63 ${phFormat(d)}` : '' }))
  }

  // Close the logo options popover on outside click or Escape.
  useEffect(() => {
    if (!logoMenu) return
    const onDoc = (e) => { if (!logoWrap.current?.contains(e.target)) setLogoMenu(false) }
    const onKey = (e) => e.key === 'Escape' && setLogoMenu(false)
    document.addEventListener('mousedown', onDoc)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      window.removeEventListener('keydown', onKey)
    }
  }, [logoMenu])

  // Same for the cover options menu.
  useEffect(() => {
    if (!coverMenu) return
    const onDoc = (e) => { if (!coverWrap.current?.contains(e.target)) setCoverMenu(false) }
    const onKey = (e) => e.key === 'Escape' && setCoverMenu(false)
    document.addEventListener('mousedown', onDoc)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      window.removeEventListener('keydown', onKey)
    }
  }, [coverMenu])

  return (
    <>
      {/* Page heading */}
      <PageHead title="Your Profile" sub="This is how students see your store. Change the photos right on the preview." />

      <div className="dashboard-profile">
        {/* LEFT COLUMN: edit forms + save bar */}
        <div className="dashboard-profile__forms">
          {/* Card 1: store identity & contact info */}
          <section className="dashboard-card">
            <h2 className="dashboard-card__title">Store Identity &amp; Info</h2>
            <div className="dashboard-field">
              <label htmlFor="p-name">Store name</label>
              <input id="p-name" className="dashboard-input" value={draft.name} onChange={set('name')} placeholder="e.g. Tita Nena’s Silog" />
            </div>
            <div className="dashboard-field">
              <label htmlFor="p-desc">Description</label>
              <textarea id="p-desc" className="dashboard-input" rows={3} value={draft.description} onChange={set('description')} placeholder="Tell students what you serve, e.g. Home-style silog plates served hot all day." />
            </div>
            <div className="dashboard-grid2 dashboard-grid2--phone">
              <div className="dashboard-field">
                <label htmlFor="p-cat">Category</label>
                <Dropdown id="p-cat" value={draft.category} onChange={setVal('category')} options={categoryOptions} placeholder="Select a category" />
              </div>
              <div className="dashboard-field">
                <label htmlFor="p-phone">Contact Number</label>
                {/* +63 prefix is fixed; the vendor types the 10-digit mobile number */}
                <div className={`dashboard-phone ${phoneBad ? 'is-invalid' : ''}`}>
                  <span className="dashboard-phone__prefix" aria-hidden="true">+63</span>
                  <input id="p-phone" type="tel" inputMode="numeric" autoComplete="tel-national"
                    value={phFormat(phoneDigits)} onChange={onPhone} placeholder="917 123 4567"
                    aria-label="Contact number, after +63" aria-invalid={phoneBad || undefined} aria-describedby={phoneBad ? 'p-phone-err' : undefined} />
                </div>
                {phoneBad && <p id="p-phone-err" className="dashboard-error dashboard-error--sm" role="alert">Enter a 10-digit mobile number starting with 9.</p>}
              </div>
            </div>
            <div className="dashboard-grid2">
              <div className="dashboard-field">
                <label htmlFor="p-gcash-number">GCash number</label>
                <input id="p-gcash-number" type="tel" inputMode="numeric" className="dashboard-input"
                  value={draft.gcashNumber} onChange={set('gcashNumber')} placeholder="e.g. 0917 123 4567" />
                <p className="dashboard-hint">Students send pre-order payments to this GCash number. Required to turn on pre-ordering.</p>
              </div>
              <div className="dashboard-field">
                <label htmlFor="p-gcash-name">GCash account name</label>
                <input id="p-gcash-name" className="dashboard-input"
                  value={draft.gcashName} onChange={set('gcashName')} placeholder="e.g. Elena Reyes" />
              </div>
            </div>
          </section>

          {/* Card 1 buttons: no card around them, aligned right */}
          {dirtyInfo && (
            <div className="dashboard-actions">
              <button type="button" className="dashboard-btn dashboard-btn--outline" onClick={() => discard(INFO_KEYS)}>
                Discard
              </button>
              <button type="button" className="dashboard-btn dashboard-btn--primary" disabled={phoneBad}
                onClick={() => saveCard(INFO_KEYS, 'Store info saved')}>
                Save changes
              </button>
            </div>
          )}

          {/* Card 2: location, days & opening hours */}
          <section className="dashboard-card">
            <h2 className="dashboard-card__title">Location &amp; Hours</h2>
            <div className="dashboard-field">
              <label htmlFor="p-loc">Location/Stall Area</label>
              <Dropdown id="p-loc" value={draft.locationArea} onChange={setVal('locationArea')} options={locationOptions} placeholder="Select a location" />
            </div>
            <div className="dashboard-field">
              <span className="dashboard-field__label" id="p-days-label">Days Open</span>
              <DaysPicker value={draft.daysOpen} onChange={setVal('daysOpen')} labelId="p-days-label" />
            </div>
            <div className="dashboard-grid2">
              <div className="dashboard-field">
                <label htmlFor="p-open">Open</label>
                <TimePicker id="p-open" value={draft.hoursOpen} onChange={setVal('hoursOpen')} />
              </div>
              <div className="dashboard-field">
                <label htmlFor="p-close">Closes</label>
                <TimePicker id="p-close" value={draft.hoursClose} onChange={setVal('hoursClose')} align="right" />
              </div>
            </div>
            <p className="dashboard-hint">These hours apply to all open days.</p>
          </section>

          {/* Card 2 buttons */}
          {dirtyLoc && (
            <div className="dashboard-actions">
              <button type="button" className="dashboard-btn dashboard-btn--outline" onClick={() => discard(LOC_KEYS)}>
                Discard
              </button>
              <button type="button" className="dashboard-btn dashboard-btn--primary" disabled={noDays}
                onClick={() => saveCard(LOC_KEYS, 'Location & hours saved')}>
                Save changes
              </button>
            </div>
          )}
        </div>

        {/* RIGHT COLUMN: live preview of the student-facing store card */}
        <section className="dashboard-preview" aria-label="Store preview">
          {/* Cover photo + change button */}
          <div className="dashboard-preview__cover" style={saved.cover ? { backgroundImage: `url("${saved.cover}")` } : undefined}>
            {/* Change cover: uploads right away when there is no cover; once a cover is set it opens Change / Remove */}
            <div className="dashboard-preview__coverbtn" ref={coverWrap}>
              <button type="button" className="dashboard-btn dashboard-btn--light dashboard-btn--sm"
                aria-haspopup={saved.cover ? 'menu' : undefined}
                aria-expanded={saved.cover ? coverMenu : undefined}
                onClick={() => (saved.cover ? setCoverMenu((o) => !o) : coverInput.current?.click())}>
                <Icon name="camera" size={15} /> Change cover
              </button>
              {coverMenu && saved.cover && (
                <div className="dashboard-popover dashboard-popover--right" role="menu">
                  <button type="button" role="menuitem" className="dashboard-popover__item"
                    onClick={() => { setCoverMenu(false); coverInput.current?.click() }}>
                    Change cover
                  </button>
                  <button type="button" role="menuitem" className="dashboard-popover__item"
                    onClick={() => { onSave({ ...saved, cover: '' }); flash('Cover removed'); setCoverMenu(false) }}>
                    Remove photo
                  </button>
                </div>
              )}
            </div>
            <input ref={coverInput} type="file" accept="image/*" hidden onChange={pick('cover')} />
          </div>

          <div className="dashboard-preview__row">
            {/* Logo / initials avatar with camera button + options popover */}
            <div className="dashboard-preview__avatar" ref={logoWrap}>
              <StoreAvatar logo={saved.logo} name={draft.name} />
              <button
                type="button"
                className="dashboard-preview__cam"
                aria-label={saved.logo ? 'Logo options' : 'Upload logo'}
                aria-haspopup={saved.logo ? 'menu' : undefined}
                aria-expanded={saved.logo ? logoMenu : undefined}
                onClick={() => (saved.logo ? setLogoMenu((o) => !o) : logoInput.current?.click())}
              >
                <Icon name="camera" size={14} />
              </button>
              <input ref={logoInput} type="file" accept="image/*" hidden onChange={pick('logo')} />

              {logoMenu && (
                <div className="dashboard-popover" role="menu">
                  <button type="button" role="menuitem" className="dashboard-popover__item"
                    onClick={() => { setLogoMenu(false); logoInput.current?.click() }}>
                    Change logo
                  </button>
                  <button type="button" role="menuitem" className="dashboard-popover__item"
                    onClick={() => { onSave({ ...saved, logo: '' }); flash('Logo removed'); setLogoMenu(false) }}>
                    Remove logo
                  </button>
                </div>
              )}
            </div>

            {/* Store name, open/closed badge, pre-order tag, description, quick facts */}
            <div className="dashboard-preview__info">
              <div className="dashboard-preview__title">
                <h2>{draft.name || 'Your store name'}</h2>
                <span className={`dashboard-badge dashboard-badge--sm ${open ? 'dashboard-badge--open' : 'dashboard-badge--cancelled'}`}>
                  {/* [CHANGE] CHANGED: open badge now also shows the open days (e.g. "Open · Mon, Tue"). Closed badge stays just "Closed". Badge colors are unchanged. */}
                  {open ? `Open · ${openDaysLabel}` : 'Closed'}
                </span>
                <span className="dashboard-preview__preorder">{preorder ? <><span className="dashboard-preview__avail">Available </span>Pre-order</> : 'Listing only'}</span>
              </div>
              <p className="dashboard-preview__desc">{draft.description}</p>
              <p className="dashboard-preview__facts">
                <span className="dashboard-fact dashboard-fact--rating">
                  <span>{vendor.rating}</span>
                  <Icon name="star" size={11} className="dashboard-preview__star" />
                  <span>({vendor.reviews})</span>
                </span>
                {draft.locationArea && (
                  <span className="dashboard-fact">
                    <Icon name="pin" size={13} className="dashboard-fact__icon" />
                    {draft.locationArea}
                  </span>
                )}
                <span className="dashboard-fact">
                  <svg className="dashboard-fact__icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
                  {draft.hoursOpen}–{draft.hoursClose}
                </span>
                {draft.phone && <span className="dashboard-fact dashboard-fact--phone">{draft.phone}</span>}
              </p>
            </div>
          </div>
        </section>
      </div>
    </>
  )
}

/* ------------------------------------------------------------------ */
/*  Account settings (login details, password, delete account)         */
/* ------------------------------------------------------------------ */
const pwRules = (p) => [
  { ok: p.length >= 8, text: 'At least 8 characters' },
  { ok: /[A-Z]/.test(p) && /\d/.test(p), text: 'One uppercase letter and one number' },
  { ok: /[^A-Za-z0-9]/.test(p), text: 'One special character (e.g. ! @ #)' },
]

function PasswordField({ id, label, value, onChange, show, onToggle, placeholder, autoComplete, onFocus, onBlur }) {
  return (
    <div className="dashboard-field">
      <label htmlFor={id}>{label}</label>
      <div className="dashboard-pass">
        <input id={id} className="dashboard-input" type={show ? 'text' : 'password'} value={value} onChange={onChange}
          placeholder={placeholder} autoComplete={autoComplete} onFocus={onFocus} onBlur={onBlur} />
        {onToggle && (
          <button type="button" className="dashboard-pass__eye" onClick={onToggle} aria-label={show ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {show
                ? <><path d="M17.9 17.9A10.6 10.6 0 0 1 12 20c-6 0-10-8-10-8a18 18 0 0 1 5.1-5.9M9.9 4.2A9.7 9.7 0 0 1 12 4c6 0 10 8 10 8a18 18 0 0 1-2.2 3.2M1 1l22 22" /><path d="M14.1 14.1A3 3 0 0 1 9.9 9.9" /></>
                : <><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12Z" /><circle cx="12" cy="12" r="3" /></>}
            </svg>
          </button>
        )}
      </div>
    </div>
  )
}

// Confirmation popup for deleting the vendor account: warns about open orders, offers the sales report,
// and asks for the password before the final button works.
function DeleteDialog({ openCount, onExport, onClose, onConfirm }) {
  const [pass, setPass] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const blocked = openCount > 0

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const submit = async (e) => {
    e.preventDefault()
    if (!pass || blocked) return
    setBusy(true)
    try {
      await onConfirm(pass)
    } catch (err) {
      setError(err?.message || 'Could not delete your account. Check your password and try again.')
      setBusy(false)
    }
  }

  return (
    <div className="dashboard-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dashboard-dialog" role="dialog" aria-modal="true" aria-labelledby="dashboard-del-title">
        <button type="button" className="dashboard-dialog__x" onClick={onClose} aria-label="Close">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
        <span className="dashboard-dialog__icon" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4M12 17h.01" /></svg>
        </span>
        <h2 id="dashboard-del-title" className="dashboard-dialog__title">Delete your vendor account?</h2>
        <p className="dashboard-dialog__text">This permanently deletes your store, menu items, reviews and sales history. This can’t be undone.</p>

        <div className="dashboard-notice" role={blocked ? 'alert' : undefined}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 8h.01M11 12h1v5h1" /></svg>
          <p>
            {blocked && <>You have <strong>{openCount} open {openCount === 1 ? 'order' : 'orders'}</strong>. Complete or cancel {openCount === 1 ? 'it' : 'them'} before deleting. </>}
            Want a copy of your records?{' '}
            <button type="button" className="dashboard-link" onClick={onExport}>Export sales report</button>
          </p>
        </div>

        <form onSubmit={submit}>
          <PasswordField id="del-pass" label="Enter your password to confirm" value={pass}
            onChange={(e) => { setPass(e.target.value); setError('') }}
            show={show} onToggle={() => setShow((s) => !s)} placeholder="Your password" autoComplete="current-password" />
          {error && <p className="dashboard-error dashboard-error--sm" role="alert">{error}</p>}
          <div className="dashboard-modal__actions">
            <button type="button" className="dashboard-btn dashboard-btn--outline" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="dashboard-btn dashboard-btn--deep" disabled={!pass || blocked || busy}>Delete account</button>
          </div>
        </form>
      </div>
    </div>
  )
}

function AccountTab({ history, openCount, flash, onDeleted }) {
  const auth = useAuth()
  const user = auth?.user || {}
  const saved = { name: user.full_name || '', email: user.email || '' }

  // [CHANGE] --- Connected accounts: reflect the real Supabase identities
  const [linked, setLinked] = useState({ facebook: false, google: false })
  useEffect(() => {
    auth?.getLinkedProviders?.()
      .then((list) => setLinked({ facebook: list.includes('facebook'), google: list.includes('google') }))
      .catch(() => {})
  }, [auth?.getLinkedProviders])
  const toggleProvider = async (provider) => {
    try {
      if (linked[provider]) {
        await auth.unlinkProvider(provider)
        setLinked((l) => ({ ...l, [provider]: false }))
      } else {
        await auth.linkProvider(provider, '/dashboard')
      }
    } catch (e) {
      flash(e?.message || 'Could not update the connected account.')
    }
  }

  // --- Account details (login name + email)
  const [details, setDetails] = useState(saved)
  const detailsDirty = details.name !== saved.name || details.email !== saved.email
  const emailBad = details.email.trim() !== '' && !/^\S+@\S+\.\S+$/.test(details.email.trim())
  const emailChanged = details.email.trim() !== saved.email

  const saveDetails = () => {
    // TODO: connect your API. If the email changed, send the confirmation link to the new address.
    auth?.updateUser?.({ name: details.name.trim(), email: details.email.trim() })
    flash(emailChanged ? 'Confirmation link sent to your new email' : 'Account details saved')
  }

  // --- Change password
  const blank = { current: '', next: '', confirm: '' }
  const [pw, setPw] = useState(blank)
  const [show, setShow] = useState({ current: false, next: false })
  const [others, setOthers] = useState(true)
  const [pwFocus, setPwFocus] = useState(false)
  const [pwErr, setPwErr] = useState('')
  const [busy, setBusy] = useState(false)
  const setP = (k) => (e) => { setPw((f) => ({ ...f, [k]: e.target.value })); setPwErr('') }

  const rules = pwRules(pw.next)
  const score = [pw.next.length >= 8, /[A-Z]/.test(pw.next) && /\d/.test(pw.next), /[^A-Za-z0-9]/.test(pw.next), pw.next.length >= 12].filter(Boolean).length
  // The strength bar + checklist only appear once the New password box is clicked (and stay while it has text).
  const showRules = pwFocus || pw.next.length > 0

  const pwDirty = Boolean(pw.current || pw.next || pw.confirm) || !others // anything changed?
  const discardPw = () => { setPw(blank); setShow({ current: false, next: false }); setOthers(true); setPwErr('') }

  const updatePw = async () => {
    if (!pw.current) return setPwErr('Enter your current password.')
    if (!rules[0].ok || !rules[1].ok) return setPwErr('Your new password does not meet the requirements.')
    if (pw.next === pw.current) return setPwErr('Choose a password you have not used before.')
    if (pw.next !== pw.confirm) return setPwErr('The new passwords do not match.')
    setBusy(true)
    try {
      // TODO: connect your API. Pass logoutOthers to sign out the other devices.
      if (auth?.changePassword) await auth.changePassword({ current: pw.current, next: pw.next, logoutOthers: others })
      discardPw()
      flash('Password updated')
    } catch (error) {
      setPwErr(error?.message || 'Could not update your password. Check your current password and try again.')
    } finally {
      setBusy(false)
    }
  }

  // --- Export the sales report (CSV) before deleting
  const exportReport = () => {
    // Quote every cell, and stop spreadsheet apps from running cells that start with = + - @
    const esc = (v) => {
      let s = String(v ?? '')
      if (/^[=+\-@]/.test(s)) s = `'${s}`
      return `"${s.replace(/"/g, '""')}"`
    }
    const rows = [['Order', 'Customer', 'Items', 'Total (PHP)', 'Status', 'Reason', 'Days ago']]
    history.forEach((o) => rows.push([o.id, o.name, o.items, o.total, o.status, o.reason || '', o.daysAgo ?? 0]))
    const blob = new Blob(['\uFEFF' + rows.map((r) => r.map(esc).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' }) // BOM keeps the × sign readable in Excel
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'sales-report.csv'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000) // revoking right away can cancel the download in some browsers
    flash('Sales report downloaded')
  }

  // --- Delete vendor account (confirmed in a popup)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const remove = async (password) => {
    // TODO: connect your API to delete the vendor account, store, menu and reviews permanently (check the password).
    if (auth?.deleteAccount) await auth.deleteAccount({ password })
    onDeleted()
  }

  return (
    <>
      <PageHead title="Account Settings" sub="Manage the login and security of your vendor account." />

      <div className="dashboard-settings">
        <div className="dashboard-settings__col">
          {/* Account details */}
          <section className="dashboard-card">
            <h2 className="dashboard-card__title">Account Details</h2>
            <p className="dashboard-card__sub">The name and email you use to sign in as a vendor.</p>
            <div className="dashboard-form">
              <div className="dashboard-field">
                <label htmlFor="a-name">Full name</label>
                <input id="a-name" className="dashboard-input" value={details.name} autoComplete="name"
                  onChange={(e) => setDetails((d) => ({ ...d, name: e.target.value }))} placeholder="e.g. Elena Reyes" />
              </div>
              <div className="dashboard-field">
                <label htmlFor="a-email">Email</label>
                <input id="a-email" type="email" className="dashboard-input" value={details.email} autoComplete="email"
                  onChange={(e) => setDetails((d) => ({ ...d, email: e.target.value }))} placeholder="e.g. owner@email.com"
                  aria-invalid={emailBad || undefined} />
                {emailBad
                  ? <p className="dashboard-error dashboard-error--sm" role="alert">Enter a valid email address.</p>
                  : <p className="dashboard-hint">If you change your email, we’ll send a confirmation link to the new address.</p>}
              </div>
              {detailsDirty && (
                <div className="dashboard-modal__actions">
                  <button type="button" className="dashboard-btn dashboard-btn--outline" onClick={() => setDetails(saved)}>Discard</button>
                  <button type="button" className="dashboard-btn dashboard-btn--primary" disabled={emailBad || !details.name.trim()} onClick={saveDetails}>Save Changes</button>
                </div>
              )}
            </div>
          </section>

          {/* Change password */}
          <section className="dashboard-card">
            <h2 className="dashboard-card__title">Change Password</h2>
            <p className="dashboard-card__sub">Use a strong password you don’t use anywhere else.</p>
            <div className="dashboard-form">
              <PasswordField id="pw-current" label="Current password" value={pw.current} onChange={setP('current')}
                show={show.current} onToggle={() => setShow((s) => ({ ...s, current: !s.current }))}
                placeholder="Enter current password" autoComplete="current-password" />

              <div className="dashboard-passgroup">
                <PasswordField id="pw-new" label="New password" value={pw.next} onChange={setP('next')}
                  show={show.next} onToggle={() => setShow((s) => ({ ...s, next: !s.next }))}
                  onFocus={() => setPwFocus(true)} onBlur={() => setPwFocus(false)}
                  placeholder="Enter new password" autoComplete="new-password" />
                {showRules && (
                  <>
                    <div className="dashboard-meter" aria-hidden="true">
                      {[0, 1, 2, 3].map((i) => <span key={i} className={i < score ? 'is-on' : ''} />)}
                    </div>
                    <ul className="dashboard-rules" aria-label="Password requirements">
                      {rules.map((rule) => (
                        <li key={rule.text} className={rule.ok ? 'is-ok' : ''}>
                          <span className="dashboard-rules__dot" aria-hidden="true">
                            {rule.ok && <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12 5 5 9-10" /></svg>}
                          </span>
                          {rule.text}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>

              <PasswordField id="pw-confirm" label="Confirm new password" value={pw.confirm} onChange={setP('confirm')}
                placeholder="Re-enter new password" autoComplete="new-password" />

              <label className="dashboard-check">
                <input type="checkbox" checked={others} onChange={(e) => setOthers(e.target.checked)} />
                Log me out of other devices
              </label>

              {pwErr && <p className="dashboard-error" role="alert">{pwErr}</p>}

              {pwDirty && (
                <div className="dashboard-modal__actions">
                  <button type="button" className="dashboard-btn dashboard-btn--outline" onClick={discardPw}>Discard</button>
                  <button type="button" className="dashboard-btn dashboard-btn--primary" disabled={busy} onClick={updatePw}>Update Password</button>
                </div>
              )}
            </div>
          </section>

          {/* [CHANGE] Connected accounts: same design as the student profile (title, then one pill row per account, no subtitle) */}
          <section className="dashboard-card dashboard-accounts">
            <h2 className="dashboard-card__title">Connected Accounts</h2>
            <div className="dashboard-connect">
              <span className="dashboard-connect__icon dashboard-connect__icon--fb"><Icon name="facebook" size={18} /></span>
              <span className="dashboard-connect__name">Facebook</span>
              <button type="button" className="dashboard-connect__link" onClick={() => toggleProvider('facebook')}>{linked.facebook ? 'Disconnect' : 'Connect'}</button>
            </div>
            <div className="dashboard-connect">
              <span className="dashboard-connect__icon dashboard-connect__icon--google"><Icon name="google" size={18} /></span>
              <span className="dashboard-connect__name">Google</span>
              <button type="button" className="dashboard-connect__link" onClick={() => toggleProvider('google')}>{linked.google ? 'Disconnect' : 'Connect'}</button>
            </div>
          </section>
        </div>

        {/* Delete account */}
        <div className="dashboard-settings__col">
          <section className="dashboard-card dashboard-card--danger">
            <h2 className="dashboard-card__title dashboard-card__title--danger">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4M12 17h.01" /></svg>
              Delete Vendor Account
            </h2>
            <p className="dashboard-card__sub">This permanently removes your store, menu items, reviews and account. This can’t be undone.</p>
            <ul className="dashboard-bullets">
              <li>
                Pending orders must be completed or cancelled first ({openCount} open now).
              </li>
              <li>
                Download your sales report before deleting.{' '}
                <button type="button" className="dashboard-link" onClick={exportReport}>Export report</button>
              </li>
            </ul>
            <button type="button" className="dashboard-btn dashboard-btn--dangerline" onClick={() => setDeleteOpen(true)}>
              Delete my account
            </button>
          </section>
        </div>
      </div>
      {deleteOpen && <DeleteDialog openCount={openCount} onExport={exportReport} onClose={() => setDeleteOpen(false)} onConfirm={remove} />}
    </>
  )
}

/* ------------------------------------------------------------------ */
/*  Payments (GCash pre-order verification)                            */
/* ------------------------------------------------------------------ */
// Payments list, shown ONLY inside Orders > Payments (the standalone Payments page was removed).
// - "Needs review" cards: Reject / Verify buttons.
// - "Awaiting payment" cards: no actions, the student still has to pay.
// Each card is a stacked layout (header / items / footer) so nothing gets squeezed on narrow widths.
// Status is shown by the section heading (no badges).
// All writes go through the C# order service (never a direct Supabase order write).
// CHANGE: now receives `menu` so each payment card can show the same item photo / orange placeholder as the other statuses.
function PaymentsList({ payments, menu, onVerify, onReject, onView }) {
  const now = useNow() // CHANGE: keeps the "54 min ago" label current, like the other cards
  // Split the pre-queue orders by payment status
  const submitted = payments.filter((o) => o.status === 'payment_submitted' && !o.refundPending)
  const awaiting = payments.filter((o) => o.status === 'awaiting_payment' && !o.refundPending)
  const refunding = payments.filter((o) => o.refundPending) // rejected + refunded, waiting for the student to confirm
  return (
    <>
      {/* Group 1: payments the vendor must check (own padded section, like Pending / Past Reviews) */}
      <section className="pay-group" aria-label="Payments that need review">
      <h2 className="dashboard-payments__group">
        Needs review
        <span className="dashboard-payments__count">{submitted.length}</span>
      </h2>
      {submitted.length === 0 ? (
        <div className="dashboard-empty dashboard-empty--small">
          <h2>No payments waiting</h2>
          <p>When a student submits their GCash reference, it shows up here for you to verify.</p>
        </div>
      ) : (
        <ul className="dashboard-list">
          {submitted.map((o) => (
            <li key={o.uuid} className="pay-card">
              {/* CHANGE: same layout as the order cards -> thumb | (id · name · time / items) | total */}
              <div className="pay-card__row">
                <OrderThumb order={o} menu={menu} />
                <div className="dashboard-order__main">
                  <p className="dashboard-order__title">
                    <span className="dashboard-order__id">{o.id}</span>
                    <span>{o.name}</span>
                    <OrderTime order={o} now={now} />
                  </p>
                  <p className="dashboard-order__items"><ItemList text={o.items} /></p>
                </div>
                <span className="dashboard-order__total"><Peso value={o.total} /></span>
              </div>

              {/* Footer: GCash reference + screenshot link, then the action buttons */}
              <div className="pay-card__foot">
                <p className="pay-card__ref">
                  <span className="pay-card__ref-label">GCash ref: </span>
                  <strong>{o.gcashReference || '—'}</strong>
                  <button type="button" className="dashboard-link pay-card__link" onClick={() => onView(o.screenshotPath)}>
                    View screenshot
                  </button>
                </p>
                {/* Reject opens the reason pop-up, Verify moves the order to Preparing */}
                <div className="pay-card__actions">
                  <button type="button" className="dashboard-action dashboard-action--reject" onClick={() => onReject(o)}>Reject</button>
                  <button type="button" className="dashboard-action dashboard-action--pending" onClick={() => onVerify(o.uuid)}>Verify payment</button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      </section>

      {/* Rejected orders: not canceled until the student confirms the refund */}
      {refunding.length > 0 && (
        <section className="pay-group" aria-label="Waiting for refund confirmation">
          <h2 className="dashboard-payments__group dashboard-payments__group--muted">
            Waiting for refund confirmation
            <span className="dashboard-payments__count">{refunding.length}</span>
          </h2>
          <ul className="dashboard-list">
            {refunding.map((o) => (
              <li key={o.uuid} className="pay-card pay-card--muted">
                <div className="pay-card__row">
                  <OrderThumb order={o} menu={menu} />
                  <div className="dashboard-order__main">
                    <p className="dashboard-order__title">
                      <span className="dashboard-order__id">{o.id}</span>
                      <span>{o.name}</span>
                    </p>
                    <p className="dashboard-order__items"><ItemList text={o.items} /></p>
                    <p className="dashboard-order__items">The order is canceled once {o.name} confirms receiving the refund.</p>
                  </div>
                  <span className="dashboard-order__total"><Peso value={o.total} /></span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Group 2: orders still waiting for the student to pay (only shown when there are any) */}
      {awaiting.length > 0 && (
        <section className="pay-group" aria-label="Orders awaiting payment">
          <h2 className="dashboard-payments__group dashboard-payments__group--muted">
            Awaiting payment
            <span className="dashboard-payments__count">{awaiting.length}</span>
          </h2>
          <ul className="dashboard-list">
            {awaiting.map((o) => (
              <li key={o.uuid} className="pay-card pay-card--muted">
                {/* CHANGE: same order-card layout for orders awaiting payment */}
                <div className="pay-card__row">
                  <OrderThumb order={o} menu={menu} />
                  <div className="dashboard-order__main">
                    <p className="dashboard-order__title">
                      <span className="dashboard-order__id">{o.id}</span>
                      <span>{o.name}</span>
                      <OrderTime order={o} now={now} />
                    </p>
                    <p className="dashboard-order__items"><ItemList text={o.items} /></p>
                  </div>
                  <span className="dashboard-order__total"><Peso value={o.total} /></span>
                </div>
                {/* No actions: just a hint that we're waiting on the student */}
                <div className="pay-card__foot">
                  <p className="pay-card__note">Waiting for the student to pay</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

/* ------------------------------------------------------------------ */
/*  Top bar (logo, nav pill, bell, avatar menu)                        */
/* ------------------------------------------------------------------ */

const NAV = [
  { id: 'dashboard', label: 'Dashboard', icon: 'home' },
  { id: 'orders', label: 'Orders', icon: 'cart' },
  { id: 'menu', label: 'Menu', icon: 'utensils' },
]

function TopBar({ tab, onTab, preorder, onPreorder, preorderLock, pendingCount, profile, onExit, onLogout }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const accountRef = useRef(null)

  // Close the avatar menu on outside click or Escape.
  useEffect(() => {
    if (!menuOpen) return
    const onDoc = (e) => { if (!accountRef.current?.contains(e.target)) setMenuOpen(false) }
    const onKey = (e) => e.key === 'Escape' && setMenuOpen(false)
    document.addEventListener('mousedown', onDoc)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  // Number of payments waiting; only used for the bell dot (the nav count badges were removed)
  const newOrders = preorder ? pendingCount : 0

  return (
    <header className="dashboard-top">
      {/* Brand: logo + app name, links to the home page */}
      <Link to="/" className="dashboard-top__brand" aria-label="Food Herons home">
        <span className="dashboard-top__logo" aria-hidden="true">
          <img src="/images/logo.jpg" alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%' }} />
        </span>
        <span className="dashboard-top__name">Food Herons</span>
      </Link>

      {/* Nav pill: Dashboard / Orders / Menu */}
      <nav className="dashboard-nav" aria-label="Dashboard">
        {NAV.map((n) => {
          const locked = n.id === 'dashboard' && !preorder // finance report needs pre-ordering
          return (
            <button key={n.id} type="button"
              className={`dashboard-nav__item ${tab === n.id ? 'is-active' : ''} ${locked ? 'is-locked' : ''}`}
              aria-current={tab === n.id ? 'page' : undefined}
              title={locked ? 'Unavailable while pre-ordering is off' : n.label}
              onClick={() => onTab(n.id)}>
               
              {/* Nav icon + label (count badges removed) */}
              <span className="dashboard-nav__icon">
                <Icon name={n.icon} size={16} />
                {/* CHANGED: payment-count badge on top of the cart icon (Orders tab). Shows number of payments waiting for verification (payment_submitted); hidden when 0 or pre-ordering is off. key={newOrders} replays the pop animation whenever the count changes. */}
                {n.id === 'orders' && newOrders > 0 && (
                  <span key={newOrders} className="dashboard-nav__badge" aria-label={`${newOrders} payments waiting`}>
                    {newOrders > 99 ? '99+' : newOrders}
                  </span>
                )}
              </span>
              <span className="dashboard-nav__label">{n.label}</span>
{locked && <span className="dashboard-nav__lock"><Icon name="lock" size={12} /><span className="visually-hidden">Unavailable</span></span>}
            </button>
          )
        })}
      </nav>

      {/* Right side: notification bell + avatar menu */}
      <div className="dashboard-top__tools">
        {/* Bell: jumps to Orders; dot shows when new orders are waiting */}
        <button type="button" className="dashboard-bell" onClick={() => onTab('orders')}
          aria-label={newOrders > 0 ? `${newOrders} new orders` : 'No new orders'}>
          <Icon name="bell" size={16} />
          {newOrders > 0 && <span className="dashboard-bell__dot" aria-hidden="true" />}
        </button>

        {/* Avatar: opens the account menu */}
        <div className="dashboard-account" ref={accountRef}>
          <button type="button" className="dashboard-avatar" onClick={() => setMenuOpen((o) => !o)}
            aria-haspopup="true" aria-expanded={menuOpen} aria-label="Account menu">
            <StoreAvatar logo={profile.logo} name={profile.name} />
          </button>

          {menuOpen && (
            <div className="dashboard-account__menu">
              {/* Store summary */}
              <div className="dashboard-account__store">
                <strong>{profile.name}</strong>
                <small>{profile.locationArea}</small>
                <small>{profile.hoursOpen} - {profile.hoursClose}</small>
              </div>

              {/* Go to the profile editor */}
              <button type="button" className="dashboard-account__item"
                onClick={() => { setMenuOpen(false); onTab('profile') }}>
                <Icon name="user" size={16} /> Store profile
              </button>
              <button type="button" className="dashboard-account__item"
                onClick={() => { setMenuOpen(false); onTab('settings') }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" /></svg>
                Account settings
              </button>

              {/* Pre-ordering switch (disabled while not approved or no GCash number) */}
              <div className="dashboard-account__preorder">
                <span className="dashboard-account__preorder-text">
                  <strong>Pre-ordering</strong>
                  <small>
                    {preorderLock?.disabled
                      ? preorderLock.hint
                      : preorder
                      ? 'Students can order ahead.'
                      : 'Listing-only. Students can’t order.'}
                  </small>
                </span>
                <Switch
                  checked={preorder}
                  onChange={onPreorder}
                  label="Pre-ordering"
                  disabled={preorderLock?.disabled}
                />
              </div>

              {/* Exit / log out */}
              <button type="button" className="dashboard-account__item" onClick={onExit}>
                <Icon name="back" size={16} /> Exit dashboard
              </button>
              <button type="button" className="dashboard-account__item" onClick={onLogout}>
                <Icon name="logout" size={16} /> Log out
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  )
}

/* ------------------------------------------------------------------ */
/*  Page shell                                                         */
/* ------------------------------------------------------------------ */
// Join an order's items into "2× Tapsilog, 1× Iced Tea".
const itemsText = (rows) =>
  (rows ?? []).map((oi) => `${oi.qty}× ${oi.name}`).join(', ')

// Whole days between a timestamp and now (0 = today).
const daysAgoFrom = (ts) => {
  if (!ts) return 0
  const then = new Date(ts)
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const diff = startOfDay(new Date()) - startOfDay(then)
  return Math.max(0, Math.round(diff / 86400000))
}

export default function Dashboard() {
  const navigate = useNavigate()
  const auth = useAuth()
  const [tab, setTab] = useState('dashboard') // dashboard | orders | menu | profile | settings | reviews
  const [orders, setOrders] = useState([]) // active orders (read-only from Supabase)
  const [history, setHistory] = useState([]) // completed/cancelled orders (read-only)
  const [payments, setPayments] = useState([]) // awaiting_payment + payment_submitted (pre-queue)
  const [reviews, setReviews] = useState([]) // [ADD] this store's reviews (for the Dashboard ratings + best-seller ratings)
  const [reviewsStart, setReviewsStart] = useState({ range: 'all', type: 'store' }) // [ADD] filters the Reviews page opens with (copied from the Ratings card)
  const [itemReviews, setItemReviews] = useState([]) // [ADD] reviews of individual food items (Reviews page)
  const [rejecting, setRejecting] = useState(null)
  const [toast, setToast] = useState('')

  // Store + menu data lives in the shared VendorContext (not in this page).
  const { currentVendorId, categories, getVendor, updateVendorInfo, setPreorderEnabled, saveMenuItem, setItemAvailable, deleteMenuItem } = useVendors()
  const vendor = getVendor(currentVendorId)
  const vid = vendor?.id
  const preorder = Boolean(vendor?.preorderEnabled)
  const approvalStatus = vendor?.approvalStatus ?? 'pending'
  const isApproved = approvalStatus === 'approved'
  const hasGcash = Boolean(vendor?.gcashNumber)
  // The pre-order Switch is gated two ways (FR1.6 + GCash gate): a store that
  // is not approved, or has no GCash number, cannot turn pre-ordering on.
  const preorderLock = !isApproved
    ? {
        disabled: true,
        hint:
          approvalStatus === 'suspended'
            ? 'Your store is suspended. Pre-ordering is unavailable.'
            : 'Your store is awaiting admin approval.',
      }
    : !hasGcash
    ? { disabled: true, hint: 'Add your GCash number in Store info to enable pre-ordering' }
    : { disabled: false, hint: '' }
  // Guard the setter so a forced-on toggle can never fire while locked.
  const setPreorder = (on) => {
    if (preorderLock.disabled) return
    setPreorderEnabled(vid, on)
  }
  const menu = vendor?.menu ?? []

  const handedOver = useRef(new Set())
  const loadOrders = useCallback(async () => {
    if (!currentVendorId) return
    const { data, error } = await supabase
      .from('orders')
      .select('id, code, pickup_name, status, total, placed_at, cancel_reason, gcash_reference, payment_screenshot_path, refund_requested_at, order_items(menu_item_id, name, qty, unit_price)')
      .eq('vendor_id', currentVendorId)
      .order('placed_at', { ascending: false })
    if (error) { console.error('Failed to load orders:', error); return }
    const rows = data ?? []
    const live = []
    const done = []
    const pay = []
    rows.forEach((o) => {
      const base = {
        uuid: o.id, // real order UUID — used for status transitions via the order service
        id: o.code, // display code (FH-000123) shown in the UI
        name: o.pickup_name,
        items: itemsText(o.order_items),
        lines: (o.order_items ?? []).map((oi) => ({ id: oi.menu_item_id, name: oi.name, qty: Number(oi.qty) || 0, price: Number(oi.unit_price) || 0 })), // [ADD] exact lines (id, qty, price paid) for Best sellers
        total: Number(o.total),
        status: o.status,
        // Vendor rejected + refunded, but the student has not confirmed the refund yet (order is NOT canceled until they do)
        refundPending: Boolean(o.refund_requested_at) && o.status !== 'cancelled',
      }
      // CHANGE: orders handed over TODAY are also kept in `live` so they appear in Orders > Completed.
      if (o.status === 'completed' && (daysAgoFrom(o.placed_at) === 0 || handedOver.current.has(o.id))) {
        live.push({ ...base, placedAt: Date.parse(o.placed_at) })
      } else if (o.status === 'completed' || o.status === 'cancelled') {
        done.push({ ...base, reason: o.cancel_reason || undefined, daysAgo: daysAgoFrom(o.placed_at), placedAt: Date.parse(o.placed_at) })
      } else if (o.status === 'awaiting_payment' || o.status === 'payment_submitted') {
        pay.push({ ...base, gcashReference: o.gcash_reference || undefined, screenshotPath: o.payment_screenshot_path || null, placedAt: Date.parse(o.placed_at) })
      } else {
        live.push({ ...base, placedAt: Date.parse(o.placed_at) })
      }
    })
    setOrders(live)
    setHistory(done)
    setPayments(pay)
  }, [currentVendorId])

  useEffect(() => { loadOrders() }, [loadOrders])

  // [ADD] Load this store's reviews. A failure only leaves the ratings empty; it never blocks the page.
  const loadReviews = useCallback(async () => {
    if (!currentVendorId) return
    const { data, error } = await supabase
      .from('reviews')
      .select('*') // [CHANGE] was a short column list; the Reviews page also needs the reviewer name + comment
      .eq('vendor_id', currentVendorId)
    if (error) { console.warn('Failed to load reviews:', error.message); return }
    setReviews(data ?? [])
  }, [currentVendorId])
  useEffect(() => { loadReviews() }, [loadReviews])

  // [ADD] Reviews of individual food items (shown under "Food reviews" on the Reviews page).
  // Table name is an assumption: change ITEM_REVIEWS_TABLE if yours is called something else.
  // A failure only leaves the food list empty; it never blocks the page.
  const loadItemReviews = useCallback(async () => {
    if (!currentVendorId) return
    const { data, error } = await supabase
      .from(ITEM_REVIEWS_TABLE)
      .select('*')
      .eq('vendor_id', currentVendorId)
    if (error) { console.warn('Failed to load food reviews:', error.message); return }
    setItemReviews(data ?? [])
  }, [currentVendorId])
  useEffect(() => { loadItemReviews() }, [loadItemReviews])

  const profile = useMemo(() => ({
    name: vendor?.name ?? '',
    description: vendor?.description ?? '',
    category: vendor?.category ?? '',
    locationArea: vendor?.locationArea ?? '',
    hoursOpen: vendor?.hoursOpen ?? '',
    hoursClose: vendor?.hoursClose ?? '',
    daysOpen: normalizeDays(vendor?.daysOpen),
    cover: vendor?.cover ?? '',
    logo: vendor?.logo ?? '',
    phone: vendor?.phone ?? '',
    gcashNumber: vendor?.gcashNumber ?? '',
    gcashName: vendor?.gcashName ?? '',
  }), [vendor])

  // Small "toast" message at the bottom of the screen.
  const toastTimer = useRef(null)
  const flash = (msg) => {
    setToast(msg)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 2200)
  }
  useEffect(() => () => clearTimeout(toastTimer.current), [])

  // Advance an order (accept->preparing, mark ready->ready, handed over->completed)
  // through the C# order service using the order UUID, then refresh from Supabase.
  const changeStatus = async (uuid, status) => {
    try {
      await transitionOrder(uuid, { to: status })
      if (status === 'completed') handedOver.current.add(uuid)
      if (status === 'completed') flash('Order marked as handed over')
      else if (status === 'preparing') flash('Order accepted')
      else if (status === 'ready') flash('Order marked ready for pickup')
    } catch (err) {
      flash(
        err?.code === 'ILLEGAL_TRANSITION'
          ? 'That order has already moved on — refreshing.'
          : err?.message || 'Could not update the order. Please try again.'
      )
      if (err?.code === 'ILLEGAL_TRANSITION') await loadOrders()
    }
  }

  // Orders picked up today count as completed in the dashboard history.
  const allHistory = useMemo(
    () => [...orders.filter((o) => o.status === 'completed').map((o) => ({ ...o, daysAgo: 0 })), ...history],
    [orders, history]
  )

  // Reject an order: cancel it (with a reason) through the order service using
  // the order UUID, then refresh from Supabase.
  // The order is NOT canceled here: it stays as it is and is marked "refund pending".
  // It only becomes Canceled once the student confirms they received the refund
  // (confirm_refund on the student's order page).
  const reject = async (uuid, reason, refundRef) => {
    try {
      const { error } = await supabase.rpc('reject_order', { p_order_id: uuid, p_reason: reason, p_refund_ref: refundRef })
      if (error) throw error
      await loadOrders()
      flash('Refund recorded — waiting for the student to confirm it')
    } catch (err) {
      flash(err?.message || 'Could not reject the order. Please try again.')
      await loadOrders()
    } finally {
      setRejecting(null)
    }
  }

  // Open a short-lived signed URL for a payment screenshot in a new tab.
  const viewScreenshot = async (path) => {
    if (!path) { flash('No screenshot provided'); return }
    const { data, error } = await supabase.storage.from('payment-proofs').createSignedUrl(path, 60)
    if (error || !data?.signedUrl) { flash('Couldn’t open the screenshot.'); return }
    window.open(data.signedUrl, '_blank', 'noopener,noreferrer')
  }

  // Payment verify/reject — go through the C# order service by the
  // order UUID, then refresh. Verify has no reason; reject asks for one in the pop-up.
  const runPayment = async (fn, okMsg) => {
    try {
      await fn()
      await loadOrders()
      flash(okMsg)
    } catch (err) {
      flash(
        err?.code === 'ILLEGAL_TRANSITION'
          ? 'That order has already moved on — refreshing.'
          : err?.message || 'Could not update the order. Please try again.'
      )
      if (err?.code === 'ILLEGAL_TRANSITION') await loadOrders()
    }
  }

  // Verify: chains pending -> preparing so orders skip the removed Pending stage
  const verifyPayment = (uuid) =>
    runPayment(async () => {
      await transitionOrder(uuid, { to: 'pending' })    // payment verified
      await transitionOrder(uuid, { to: 'preparing' })  // goes straight to Preparing
    }, 'Payment verified — order is now being prepared')

  // Open the SAME reason pop-up used before for Pending rejects (kind: 'payment' tells it which action to run)
  const openPaymentReject = (order) => setRejecting({ ...order, kind: 'payment' })

  // Called by RejectDialog after the vendor picks a reason (no more window.prompt)
  const rejectPayment = async (uuid, reason, refundRef) => {
    await reject(uuid, reason, refundRef) // closes the pop-up too
  }

  // cancelPayment removed (Cancel option removed from Payments)

  // Payments waiting for the vendor to verify
  // Auto-remove stale orders from what the vendor sees (see EXPIRE_AFTER). `now` ticks every 30 s, so orders
  // disappear on their own without a refresh. Everything below that the vendor SEES uses these live lists.
  const now = useNow()
  const liveOrders = useMemo(() => orders.filter((o) => !isExpired(o, now)), [orders, now])
  const livePayments = useMemo(() => payments.filter((o) => !isExpired(o, now)), [payments, now])
  const submittedCount = livePayments.filter((o) => o.status === 'payment_submitted' && !o.refundPending).length
  const pendingCount = submittedCount // Bell dot = payments waiting (Pending stage no longer exists); payments are handled inside Orders > Payments
  // [ADD] order UUID -> pickup name + items, so the Reviews page can show who ordered (reviews link to an order via order_id)
  const orderInfo = useMemo(() => {
    const m = new Map()
    ;[...orders, ...history, ...payments].forEach((o) => m.set(String(o.uuid), { name: o.name, items: o.items }))
    return m
  }, [orders, history, payments])
  // NOTE: openCount deliberately uses ALL orders (including hidden stale ones): it blocks deleting the account
  // while any order is still open in the database.
  const openCount = orders.filter((o) => o.status !== 'completed').length // orders still being handled

  // No store linked to this account yet: show a message instead of crashing
  if (!vendor) {
    return (
      <div className="dashboard">
        <section className="dashboard-main">
          <div className="dashboard-empty">
            <h2>Store not found</h2>
            <p>We couldn’t find a store for this account.</p>
            <Link to="/" className="dashboard-btn dashboard-btn--primary">Back to home</Link>
          </div>
        </section>
      </div>
    )
  }

  return (
    <div className="dashboard">
      {/* Top bar */}
      <TopBar
        tab={tab}
        onTab={setTab}
        preorder={preorder}
        onPreorder={setPreorder}
        preorderLock={preorderLock}
        pendingCount={pendingCount}
        profile={profile}
        onExit={() => navigate('/')}
        onLogout={() => { auth?.logout?.(); navigate('/login') }}
      />

      {/* Active page */}
      <section className="dashboard-main">
        {!isApproved && (
          <div className="dashboard-empty dashboard-empty--banner" role="status">
            <span className="dashboard-empty__icon"><Icon name="lock" size={34} /></span>
            <h2>{approvalStatus === 'suspended' ? 'Your store is suspended' : 'Your store is awaiting approval'}</h2>
            <p>
              {approvalStatus === 'suspended'
                ? 'An admin has suspended your store, so it is hidden from students and pre-ordering is turned off. You can still edit your store and menu while it is suspended.'
                : approvalStatus === 'rejected'
                ? 'Your store was not approved. Update your store details — an admin can re-activate it. It stays hidden from students and pre-ordering is unavailable for now.'
                : 'An admin needs to approve your store before students can see it or pre-order. You can set up your store and menu in the meantime.'}
            </p>
          </div>
        )}
        {tab === 'dashboard' && (preorder
          ? <DashboardTab history={allHistory} storeName={vendor?.name ?? 'Store'} flash={flash} menu={menu} reviews={reviews} itemReviews={itemReviews} onSeeReviews={(r) => { setReviewsStart({ range: r, type: 'store' }); setTab('reviews') }} />
          : <HistoryUnavailable onTurnOn={() => setPreorder(true)} />)}
        {/* [ADD] Reviews page (opened from "See reviews" in the Ratings card) */}
        {tab === 'reviews' && (
          <ReviewsTab key={`${reviewsStart.range}-${reviewsStart.type}`} reviews={reviews} itemReviews={itemReviews} menu={menu} orderInfo={orderInfo}
            initialRange={reviewsStart.range} initialType={reviewsStart.type} onBack={() => setTab('dashboard')} />
        )}
        {/* Orders page (includes the Payments filter tab) */}
        {tab === 'orders' && (
          <OrdersTab orders={liveOrders} menu={menu} preorder={preorder} onTurnOn={() => setPreorder(true)}
            onStatus={changeStatus} payments={livePayments} onVerify={verifyPayment}
            onRejectPayment={openPaymentReject} onView={viewScreenshot} />
        )}
        {tab === 'menu' && (
          <MenuTab menu={menu} categories={categories} flash={flash}
            onToggle={(itemId, on) => setItemAvailable(vid, itemId, on)}
            onSave={(item) => saveMenuItem(vid, item)}
            onDelete={(itemId) => deleteMenuItem(vid, itemId)} />
        )}
        {tab === 'settings' && (
          <AccountTab history={allHistory} openCount={openCount} flash={flash} onDeleted={() => { auth?.logout?.(); navigate('/') }} />
        )}
        {tab === 'profile' && (
          <ProfileTab key={vid} saved={profile}
            onSave={(info) => updateVendorInfo(vid, info)}
            preorder={preorder} flash={flash} vendor={vendor} categories={categories} />
        )}
      </section>

      {/* Reject dialog + toast */}
      {rejecting && (
        <RejectDialog
          order={rejecting}
          onCancel={() => setRejecting(null)}
          onConfirm={rejecting.kind === 'payment' ? rejectPayment : reject} 
        />
      )}
      {toast && <div className="dashboard-toast" role="status">{toast}</div>}
    </div>
  )
}