import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate } from 'react-router-dom'
import Icon from '../components/Icon'
import EmptyState from '../components/EmptyState'
import { useAuth } from '../context/AuthContext'
import { useVendors } from '../context/VendorContext'
import { supabase } from '../lib/supabase'
import { transitionOrder } from '../lib/api'
import './Admin.css'

// Nav tabs
const TABS = [
  { key: 'vendors', label: 'Vendors', icon: 'home', sub: 'Approve stores, assign owners, and edit store info.' },
  { key: 'reviews', label: 'Reviews', icon: 'star', sub: 'Moderate student reviews. Delete only, never edit.' },
  // [CHANGE] "Orders" tab → "Analytics" 
  //          The old subtitle about GCash verification moved into the store page's order history.
  {
    key: 'analytics',
    label: 'Analytics',
    icon: 'trendUp', // [CHANGE] was 'barChart'
    sub: 'See which stores sell best and are rated highest. Select a store to view its top products.',
  },
]

// Formatters
const PESO = (n) =>
  '₱' + Number(n || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// Peso amount with icon
const AdminPeso = ({ value }) => (
  <span className="admin-price">
    <Icon name="peso" className="admin-price__icon" />
    <span className="admin-price__num">
      {Number(value || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
    </span>
  </span>
)

const fmtDate = (iso) => {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })
}

// Short date, no year
const fmtShort = (iso) => {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? '—'
    : d.toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

// Avatar initials
const initials = (name) =>
  (name || '').split(' ').filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase()

// Readable status text
const statusLabel = (s) => {
  const t = String(s || '').replace(/_/g, ' ')
  return t.charAt(0).toUpperCase() + t.slice(1)
}

// PH phone: 10 local digits
const phoneDigits = (raw) => {
  let d = String(raw || '').replace(/\D/g, '')
  if (d.startsWith('63') && d.length > 10) d = d.slice(2)
  if (d.startsWith('0')) d = d.slice(1)
  return d.slice(0, 10)
}
const fmtPhone = (d) => [d.slice(0, 3), d.slice(3, 6), d.slice(6, 10)].filter(Boolean).join(' ')
// Time input format
const hhmm = (s) => String(s || '').slice(0, 5)

const ORDERS_PAGE_SIZE = 8

// Editable store fields
const EMPTY_STORE = {
  name: '',
  category: '',
  location_area: '',
  hours_open: '',
  hours_close: '',
  phone: '',
  logo_url: '',
  cover_url: '',
}

// Reject reasons
const VENDOR_REJECT_REASONS = ['Incomplete details', 'Does not meet requirements', 'Duplicate store', 'Other']
const PAYMENT_REJECT_REASONS = ['Amount does not match', 'Reference number does not match', 'Screenshot is unclear', 'Other']

// Shared confirm pop-up
function ConfirmModal({ title, text, select, children, confirmLabel, tone = 'primary', onConfirm, onClose }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <div className="admin-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="admin-modal" role="dialog" aria-modal="true" aria-labelledby="admin-modal-title">
        <h2 id="admin-modal-title" className="admin-modal__title">{title}</h2>
        {text && <p className="admin-modal__text">{text}</p>}
        {children}
        {select && (
          <label className="admin-modal__field">
            <span>{select.label}</span>
            <select
              className="admin-modal__select"
              value={select.value}
              onChange={(e) => select.onChange(e.target.value)}
            >
              {select.options.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </label>
        )}
        <div className="admin-modal__actions">
          <button type="button" className="admin-modal__btn" onClick={onClose}>Close</button>
          {onConfirm && (
            <button
              type="button"
              className={`admin-modal__btn admin-modal__btn--${tone}`}
              onClick={onConfirm}
            >
              {confirmLabel}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}

// Admin page root
export default function Admin() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const { categories, locationAreas, categoryName } = useVendors()

  // State
  const [tab, setTab] = useState('vendors')

  const [vendors, setVendors] = useState([])
  const [profiles, setProfiles] = useState([])
  const [reviews, setReviews] = useState([])
  const [itemReviews, setItemReviews] = useState([])
  const [orders, setOrders] = useState([])
  const [orderItems, setOrderItems] = useState([])
  const [storeId, setStoreId] = useState(null)
  const [reviewsPreset, setReviewsPreset] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // Load data (silent = no loading screen)
  const loadAll = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true)
    setError('')
    const [vRes, pRes, rRes, oRes, iRes, frRes] = await Promise.all([
      supabase.from('vendors').select('*').order('name'),
      supabase.from('profiles').select('id, full_name, email').order('full_name'),
      supabase
        .from('reviews')
        .select('id, vendor_id, author_name, ordered_summary, rating, text, created_at')
        .order('created_at', { ascending: false }),
      supabase
        .from('orders')
        .select('id, code, vendor_id, status, pickup_name, subtotal, total, placed_at, gcash_reference, payment_screenshot_path')
        .order('placed_at', { ascending: false }),
      supabase.from('order_items').select('*'),
      supabase.from('item_reviews').select('*').order('created_at', { ascending: false }),
    ])
    const firstErr = vRes.error || pRes.error || rRes.error || oRes.error
    if (firstErr) {
      console.error('Admin load failed:', firstErr)
      setError(firstErr.message || 'Could not load admin data.')
    }
    setVendors(vRes.data || [])
    setProfiles(pRes.data || [])
    setReviews(rRes.data || [])
    setOrders(oRes.data || [])
    if (iRes.error) console.warn('Admin: could not load order_items:', iRes.error.message)
    setOrderItems(iRes.data || [])
    if (frRes.error) console.warn('Admin: could not load item_reviews:', frRes.error.message)
    setItemReviews(frRes.data || [])
    setLoading(false)
  }, [])

  useEffect(() => {
    loadAll()
  }, [loadAll])

  // Reload after an action
  const refresh = useCallback(() => loadAll(), [loadAll])
  const refreshQuiet = useCallback(() => loadAll({ silent: true }), [loadAll])

  const vendorName = useCallback(
    (id) => vendors.find((v) => v.id === id)?.name ?? id,
    [vendors],
  )

  // Sign out, then leave the admin area
  const handleLogout = async () => {
    try {
      await logout()
    } catch (e) {
      setError(e.message || 'Could not log out.')
      return
    }
    navigate('/login')
  }

  if (loading) {
    return (
      <div className="container admin">
        <p className="admin-state">Loading admin console…</p>
      </div>
    )
  }

  // Header info
  const activeTab = TABS.find((x) => x.key === tab)
  const who = user?.full_name || user?.email || 'Admin'

  return (
    <div className="admin">
      {/* Top bar */}
      <header className="admin-top">
        <Link to="/" className="admin-top__brand" aria-label="Food Herons home">
          <span className="admin-top__logo" aria-hidden="true">
            <img src="/images/logo.jpg" alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%' }} />
          </span>
          <span className="admin-top__name">Food Herons</span>
        </Link>

        {/* Tab nav */}
        <nav className="admin-nav" role="tablist" aria-label="Admin sections">
          {TABS.map((x) => (
            <button
              key={x.key}
              type="button"
              role="tab"
              aria-selected={tab === x.key}
              className={`admin-nav__item${tab === x.key ? ' is-active' : ''}`}
              onClick={() => {
                setTab(x.key)
                setStoreId(null) 
                setReviewsPreset(null) 
              }}
            >
              <Icon name={x.icon} size={16} />
              <span className="admin-nav__label">{x.label}</span>
            </button>
          ))}
        </nav>

        {/* Refresh + avatar */}
        <div className="admin-top__tools">
          <button
            type="button"
            className="admin-iconbtn"
            onClick={refresh}
            aria-label="Refresh"
            title="Refresh"
          >
            <Icon name="history" size={16} />
          </button>
          <button
            type="button"
            className="admin-iconbtn"
            onClick={handleLogout}
            aria-label="Log out"
            title="Log out"
          >
            <Icon name="logout" size={16} />
          </button>
          <span className="admin-avatar" title={`Signed in as ${who}`}>
            {initials(who) || 'AD'}
          </span>
        </div>
      </header>

      {/* Page title */}
      <main className="container admin-main">
        {!(tab === 'analytics' && storeId) && (
          <div className="admin-head">
            <h1 className="admin-head__title">{activeTab.label}</h1>
            <p className="admin-head__sub">{activeTab.sub}</p>
          </div>
        )}

        {error && (
          <p className="admin-error" role="alert">
            {error}
          </p>
        )}

      {/* Active panel */}
      {tab === 'vendors' && (
        <VendorsPanel
          vendors={vendors}
          profiles={profiles}
          categories={categories}
          locationAreas={locationAreas}
          categoryName={categoryName}
          onChanged={refresh}
          setError={setError}
        />
      )}

      {tab === 'reviews' && (
        <ReviewsPanel
          key={reviewsPreset?.n ?? 'default'} 
          reviews={reviews}
          itemReviews={itemReviews} 
          orderItems={orderItems}
          vendors={vendors}
          vendorName={vendorName}
          preset={reviewsPreset} 
          onChanged={refreshQuiet} 
          setError={setError}
        />
      )}

      {/* [REMOVE] <OrdersPanel .../> */}
      {/* [ADD] Analytics panel */}
      {tab === 'analytics' && (
        <AnalyticsPanel
          vendors={vendors}
          orders={orders}
          reviews={reviews}
          itemReviews={itemReviews}
          orderItems={orderItems}
          categories={categories}
          locationAreas={locationAreas}
          categoryName={categoryName}
          storeId={storeId}
          onOpenStore={setStoreId}
          onBack={() => setStoreId(null)}
          // [CHANGE] "See reviews" now carries the store + period it was clicked from
          onSeeReviews={(vendorId, periodKey) => {
            setReviewsPreset({ storeId: vendorId, periodKey, n: Date.now() })
            setStoreId(null)
            setTab('reviews')
          }}
          onChanged={refreshQuiet}
          setError={setError}
        />
      )}
      </main>
    </div>
  )
}

// Vendor status filters
const APPROVAL_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'pending', label: 'Pending' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'suspended', label: 'Suspended' },
]

// Vendors tab
function VendorsPanel({ vendors, profiles, categories, locationAreas, categoryName, onChanged, setError }) {
  const [editingId, setEditingId] = useState(null)
  // Filters + paging state
  const [statusFilter, setStatusFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [menuId, setMenuId] = useState(null)

  useEffect(() => {
    if (!menuId) return
    const onDoc = (e) => {
      if (!e.target.closest?.('.admin-vmenu')) setMenuId(null)
    }
    const onKey = (e) => e.key === 'Escape' && setMenuId(null)
    const close = () => setMenuId(null)
    document.addEventListener('mousedown', onDoc)
    window.addEventListener('keydown', onKey)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [menuId])

  // Filtered list
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return vendors.filter((v) => {
      if (statusFilter !== 'all' && (v.approval_status || 'pending') !== statusFilter) return false
      if (!q) return true
      // Derived values
      const owner = profiles.find((p) => p.id === v.owner_id)
      return [v.name, owner?.full_name, owner?.email].some((s) => String(s || '').toLowerCase().includes(q))
    })
  }, [vendors, profiles, statusFilter, query])

  // Count by status
  const countBy = (key) => vendors.filter((v) => (v.approval_status || 'pending') === key).length
  const pendingCount = countBy('pending')

  if (!vendors.length) {
    return <EmptyState icon="store" title="No vendors yet" text="Stores that sign up will appear here for approval." />
  }

  return (
    <>
      {/* Stat cards */}
      <div className="admin-stats">
        {[
          { key: 'all', label: 'Total vendors', value: vendors.length, sub: 'On the platform', featured: true },
          { key: 'pending', label: 'Pending', value: countBy('pending'), sub: 'Waiting for approval' },
          { key: 'approved', label: 'Approved', value: countBy('approved'), sub: 'Live and ordering' },
          { key: 'suspended', label: 'Suspended', value: countBy('suspended'), sub: 'Hidden from students' },
        ].map((st) => (
          <div key={st.key} className={`admin-stat${st.featured ? ' admin-stat--featured' : ''}`}>
            <span className="admin-stat__label">{st.label}</span>
            <span className="admin-stat__value">{st.value}</span>
            <span className="admin-stat__sub">{st.sub}</span>
          </div>
        ))}
      </div>

      {/* Pending banner */}
      {pendingCount > 0 && (
        <div className="admin-banner" role="status">
          <span>
            <strong>{pendingCount}</strong> {pendingCount === 1 ? 'store is' : 'stores are'} waiting for approval.
          </span>
          <button type="button" className="admin-link-btn" onClick={() => setStatusFilter('pending')}>
            Review now
          </button>
        </div>
      )}

      {/* Filters + search */}
      <div className="admin-toolbar">
        <div className="admin-filter" role="group" aria-label="Filter vendors by approval status">
          {APPROVAL_FILTERS.map((f) => {
            const count = f.key === 'all' ? vendors.length : countBy(f.key)
            return (
              <button
                key={f.key}
                type="button"
                className={`chip${statusFilter === f.key ? ' chip--active' : ''}`}
                onClick={() => setStatusFilter(f.key)}
                aria-pressed={statusFilter === f.key}
              >
                {f.label} <span className="admin-filter__count">{count}</span>
              </button>
            )
          })}
        </div>
        <label className="admin-search">
          <Icon name="search" size={16} />
          <span className="visually-hidden">Search vendors</span>
          <input
            className="admin-search__input"
            type="search"
            placeholder="Search store or owner"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>

      {/* Vendor table */}
      {shown.length ? (
        <div className="admin-scroll">
        <div className="admin-vtable" role="table" aria-label="Vendors">
          <div className="admin-vtable__head" role="row">
            <span role="columnheader">Store</span>
            <span role="columnheader">Status</span>
            <span role="columnheader">Owner</span>
            <span role="columnheader">Pre-order</span>
            <span role="columnheader" className="admin-vtable__actions-h">Actions</span>
          </div>
          {shown.map((v) => (
            <VendorRow
              key={v.id}
              vendor={v}
              profiles={profiles}
              categories={categories}
              locationAreas={locationAreas}
              categoryName={categoryName}
              editing={editingId === v.id}
              onEdit={() => setEditingId(v.id)}
              onDone={() => setEditingId(null)}
              menuOpen={menuId === v.id}
              onMenu={() => setMenuId((cur) => (cur === v.id ? null : v.id))}
              closeMenu={() => setMenuId(null)}
              onChanged={onChanged}
              setError={setError}
            />
          ))}
        </div>
        </div>
      ) : (
        <EmptyState compact icon="store" title="No vendors with this status" text="Pick another status to see more stores." />
      )}
    </>
  )
}

// Open now? (handles overnight hours)
function isOpenNow(open, close) {
  if (!open || !close) return false
  const now = new Date()
  const mins = now.getHours() * 60 + now.getMinutes()
  const toMin = (s) => {
    const [h, m] = String(s).split(':').map(Number)
    return (h || 0) * 60 + (m || 0)
  }
  const o = toMin(open)
  const c = toMin(close)
  if (o === c) return false
  return o < c ? mins >= o && mins < c : mins >= o || mins < c
}

// Time picker input
function TimeField({ value, onChange, label }) {
  const ref = useRef(null)
  const openPicker = () => {
    const el = ref.current
    if (!el) return
    el.focus()
    try {
      el.showPicker?.()
    } catch {
    }
  }
  return (
    <span className="admin-time">
      <input
        ref={ref}
        className="admin-modal__input admin-time__input"
        type="time"
        value={value}
        onChange={onChange}
        aria-label={label}
      />
      <button type="button" className="admin-time__btn" onClick={openPicker} aria-label={`Pick ${label.toLowerCase()} time`}>
        <Icon name="clockOutline" size={20} />
      </button>
    </span>
  )
}

// Edit store form pop-up
function EditStoreModal({ vendorName, store, field, onPhone, phoneError, categories, locationAreas, busy, onSubmit, onClose }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <div className="admin-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="admin-modal admin-modal--form"
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-edit-title"
        onSubmit={onSubmit}
      >
        <h2 id="admin-edit-title" className="admin-modal__title">Edit store</h2>
        <p className="admin-modal__text">Update the details students see for {vendorName}.</p>

        <div className="admin-modal__grid">
          <label className="admin-modal__field">
            <span>Store name</span>
            <input className="admin-modal__input" value={store.name} onChange={field('name')} placeholder="e.g. Ate Len Noodle House" required />
          </label>

          <label className="admin-modal__field">
            <span>Category</span>
            <select className="admin-modal__select" value={store.category} onChange={field('category')}>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </label>

          <label className="admin-modal__field">
            <span>Location area</span>
            <select className="admin-modal__select" value={store.location_area} onChange={field('location_area')}>
              {locationAreas.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
          </label>

          <label className="admin-modal__field">
            <span>Contact number</span>
            <span className={`admin-phone${phoneError ? ' has-error' : ''}`}>
              <span className="admin-phone__prefix">+63</span>
              <input
                className="admin-phone__input"
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                placeholder="912 345 6789"
                maxLength={12}
                value={fmtPhone(store.phone)}
                onChange={onPhone}
                aria-invalid={!!phoneError}
              />
            </span>
            {phoneError && <small className="admin-modal__error" role="alert">{phoneError}</small>}
          </label>

          <label className="admin-modal__field">
            <span>Opens</span>
            <TimeField label="Opens" value={store.hours_open} onChange={field('hours_open')} />
          </label>

          <label className="admin-modal__field">
            <span>Closes</span>
            <TimeField label="Closes" value={store.hours_close} onChange={field('hours_close')} />
          </label>

          <label className="admin-modal__field admin-modal__field--wide">
            <span>Logo URL</span>
            <input className="admin-modal__input" value={store.logo_url} onChange={field('logo_url')} placeholder="https://example.com/logo.png" />
          </label>

          <label className="admin-modal__field admin-modal__field--wide">
            <span>Cover URL</span>
            <input className="admin-modal__input" value={store.cover_url} onChange={field('cover_url')} placeholder="https://example.com/cover.jpg" />
          </label>
        </div>

        <div className="admin-modal__actions">
          <button type="button" className="admin-modal__btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="admin-modal__btn admin-modal__btn--primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save store'}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  )
}

// One vendor row
function VendorRow({
  vendor,
  profiles,
  categories,
  locationAreas,
  categoryName,
  editing,
  onEdit,
  onDone,
  menuOpen,
  onMenu,
  closeMenu,
  onChanged,
  setError,
}) {
  // Row state
  const [busy, setBusy] = useState(false)
  const [ownerChoice, setOwnerChoice] = useState('')
  const [store, setStore] = useState(EMPTY_STORE)
  const [dialog, setDialog] = useState(null)
  const [rejectReason, setRejectReason] = useState(VENDOR_REJECT_REASONS[0])
  const [phoneError, setPhoneError] = useState('')
  const menuBtnRef = useRef(null)
  const [menuPos, setMenuPos] = useState(null)
  // Actions menu
  const toggleMenu = () => {
    const r = menuBtnRef.current?.getBoundingClientRect()
    if (r) {
      const right = Math.max(8, window.innerWidth - r.right)
      setMenuPos(
        r.bottom + 170 > window.innerHeight
          ? { top: 'auto', bottom: window.innerHeight - r.top + 8, right }
          : { top: r.bottom + 8, bottom: 'auto', right },
      )
    }
    onMenu()
  }

  useEffect(() => {
    if (!editing) return
    setPhoneError('')
    setStore({
      name: vendor.name ?? '',
      category: vendor.category ?? '',
      location_area: vendor.location_area ?? '',
      hours_open: hhmm(vendor.hours_open),
      hours_close: hhmm(vendor.hours_close),
      phone: phoneDigits(vendor.phone),
      logo_url: vendor.logo_url ?? '',
      cover_url: vendor.cover_url ?? '',
    })
  }, [editing, vendor])

  const owner = profiles.find((p) => p.id === vendor.owner_id)
  const open = isOpenNow(vendor.hours_open, vendor.hours_close)
  const status = vendor.approval_status || 'pending'
  const inactive = status === 'suspended' || status === 'rejected'
  const locationName = locationAreas?.find((a) => a.id === vendor.location_area)?.name ?? vendor.location_area
  const availability =
    status === 'suspended' ? 'Hidden from students' : status === 'rejected' ? 'Not listed' : open ? 'Open now' : 'Closed'

  // Run action, then refresh
  const run = async (fn) => {
    setBusy(true)
    setError('')
    const { error } = await fn()
    if (error) {
      console.error('Admin vendor write failed:', error)
      setError(error.message || 'Update failed.')
      setBusy(false)
      return false
    }
    await onChanged()
    setBusy(false)
    return true
  }

  // Assign owner
  const claimOwner = async () => {
    if (!ownerChoice) return
    const ok = await run(() =>
      supabase.from('vendors').update({ owner_id: ownerChoice }).eq('id', vendor.id),
    )
    if (ok) {
      setOwnerChoice('')
    }
  }

  const openClaim = () => {
    closeMenu()
    setOwnerChoice(vendor.owner_id || profiles[0]?.id || '')
    setDialog('claim')
  }
  const openReject = () => {
    setRejectReason(VENDOR_REJECT_REASONS[0])
    setDialog('reject')
  }

  // Pre-order switch
  const togglePreorder = () =>
    run(() =>
      supabase.from('vendors').update({ preorder_enabled: !vendor.preorder_enabled }).eq('id', vendor.id),
    )

  // Approve / reject / suspend
  const setApproval = (next) =>
    run(() => supabase.from('vendors').update({ approval_status: next }).eq('id', vendor.id))

  // Save store info
  const saveStore = async (e) => {
    e.preventDefault()
    if (store.phone && !/^9\d{9}$/.test(store.phone)) {
      setPhoneError('Enter a PH mobile number: 10 digits starting with 9 (e.g. 912 345 6789).')
      return
    }
    const patch = {
      name: store.name,
      category: store.category,
      location_area: store.location_area,
      hours_open: store.hours_open,
      hours_close: store.hours_close,
      phone: store.phone ? `+63${store.phone}` : null,
      logo_url: store.logo_url || null,
      cover_url: store.cover_url || null,
    }
    const ok = await run(() =>
      supabase.from('vendors').update(patch).eq('id', vendor.id),
    )
    if (ok) onDone()
  }

  // Form field helper
  const field = (key) => (e) => setStore((s) => ({ ...s, [key]: e.target.value }))
  // Phone input
  const onPhone = (e) => {
    setPhoneError('')
    setStore((s) => ({ ...s, phone: phoneDigits(e.target.value) }))
  }

  return (
    <div className={`admin-vtable__row${inactive ? ' is-dim' : ''}`} role="row">
      <div role="cell" data-label="Store" className="admin-vstore">
        <strong className="admin-vstore__name">{vendor.name}</strong>
        <span className="admin-vstore__sub">
          {categoryName(vendor.category)}
          {locationName ? ` · ${locationName}` : ''} · {availability}
        </span>
      </div>

      <div role="cell" data-label="Status">
        <span className={`admin-vpill admin-vpill--${status}`}>{statusLabel(status)}</span>
      </div>

      <div role="cell" data-label="Owner" className="admin-vowner">
        {owner ? (
          <>
            <strong className="admin-vowner__name">{owner.full_name || owner.email}</strong>
            {owner.full_name && <span className="admin-vowner__email">{owner.email}</span>}
          </>
        ) : (
          <>
            <span className="admin-vowner__none">Not assigned</span>
            <button type="button" className="admin-vowner__assign" onClick={openClaim} disabled={busy}>
              Assign owner
            </button>
          </>
        )}
      </div>

      <div role="cell" data-label="Pre-order">
        <button
          type="button"
          role="switch"
          aria-checked={!!vendor.preorder_enabled}
          aria-label={`Pre-order for ${vendor.name}`}
          className={`admin-switch${vendor.preorder_enabled ? ' is-on' : ''}`}
          onClick={togglePreorder}
          disabled={busy || inactive}
        >
          <span className="admin-switch__knob" />
        </button>
      </div>

      <div role="cell" data-label="Actions" className="admin-vactions">
        {status === 'pending' && (
          <>
            <button
              type="button"
              className="btn btn--primary admin-btn-sm"
              onClick={() => setDialog('approve')}
              disabled={busy}
            >
              Approve
            </button>
            <button
              type="button"
              className="admin-vactions__reject"
              onClick={openReject}
              disabled={busy}
            >
              Reject
            </button>
          </>
        )}

        {status === 'approved' && (
          <button type="button" className="btn btn--ghost admin-btn-sm" onClick={onEdit} disabled={busy}>
            Edit store
          </button>
        )}

        {inactive && (
          <button
            type="button"
            className="btn btn--primary admin-btn-sm"
            onClick={() => setApproval('approved')}
            disabled={busy}
          >
            Re-activate
          </button>
        )}

        <div className="admin-vmenu">
          <button
            type="button"
            ref={menuBtnRef}
            className="admin-vmenu__btn"
            onClick={toggleMenu}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={`More actions for ${vendor.name}`}
            disabled={busy}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="5" cy="12" r="1.8" />
              <circle cx="12" cy="12" r="1.8" />
              <circle cx="19" cy="12" r="1.8" />
            </svg>
          </button>
          {menuOpen && (
            <div className="admin-vmenu__list" role="menu" style={menuPos || undefined}>
              {status !== 'approved' && (
                <button
                  type="button"
                  role="menuitem"
                  className="admin-vmenu__item"
                  onClick={() => {
                    closeMenu()
                    onEdit()
                  }}
                >
                  Edit store
                </button>
              )}
              <button type="button" role="menuitem" className="admin-vmenu__item" onClick={openClaim}>
                {owner ? 'Change owner' : 'Assign owner'}
              </button>
              {status === 'approved' && (
                <>
                  <hr className="admin-vmenu__sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="admin-vmenu__item admin-vmenu__item--danger"
                    onClick={() => {
                      closeMenu()
                      setDialog('suspend')
                    }}
                  >
                    Suspend store
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Edit pop-up */}
      {editing && (
        <EditStoreModal
          vendorName={vendor.name}
          store={store}
          field={field}
          onPhone={onPhone}
          phoneError={phoneError}
          categories={categories}
          locationAreas={locationAreas}
          busy={busy}
          onSubmit={saveStore}
          onClose={onDone}
        />
      )}

      {/* Confirm pop-ups */}
      {dialog === 'claim' && (
        <ConfirmModal
          title={`${owner ? 'Change' : 'Assign'} owner for ${vendor.name}`}
          text="Choose the account that owns this store."
          select={{
            label: 'Owner account',
            value: ownerChoice,
            onChange: setOwnerChoice,
            options: profiles.map((p) => ({ value: p.id, label: p.full_name || p.email })),
          }}
          confirmLabel="Assign owner"
          onClose={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null)
            claimOwner()
          }}
        />
      )}
      {dialog === 'approve' && (
        <ConfirmModal
          title={`Approve ${vendor.name}?`}
          text="The store goes live and students can start ordering."
          confirmLabel="Approve"
          onClose={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null)
            setApproval('approved')
          }}
        />
      )}
      {dialog === 'reject' && (
        <ConfirmModal
          title={`Reject ${vendor.name}?`}
          text="The owner will be notified."
          select={{
            label: 'Reason',
            value: rejectReason,
            onChange: setRejectReason,
            options: VENDOR_REJECT_REASONS.map((r) => ({ value: r, label: r })),
          }}
          tone="danger"
          confirmLabel="Reject"
          onClose={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null)
            setApproval('rejected')
          }}
        />
      )}
      {dialog === 'suspend' && (
        <ConfirmModal
          title={`Suspend ${vendor.name}?`}
          text="The store is hidden from students until you restore it."
          tone="danger"
          confirmLabel="Suspend"
          onClose={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null)
            setApproval('suspended')
          }}
        />
      )}
    </div>
  )
}

// [CHANGE] Reviews tab — rewritten toolbar:
//   [REMOVE] the text search box and the All / Low ratings / High ratings chips
//   [ADD]    icon filters: Rating, Store, Period, Sort (+ "Clear filters" and a "Showing X of Y" count)
//   [ADD]    `preset` — when "See reviews" is clicked on a store page, this tab opens already filtered
//            to that store and to the same period the store page was showing.
// [CHANGE] Rating dropdown is now only: All ratings, Highest (4–5 stars), Lowest (1–2 stars)
const REVIEW_RATING_OPTIONS = [
  { value: 'all', label: 'All ratings' },
  { value: 'high', label: 'Highest' },
  { value: 'low', label: 'Lowest' },
]
// [ADD] Type filter: store reviews and food reviews (each with its comment)
const REVIEW_TYPE_OPTIONS = [
  { value: 'all', label: 'All reviews' },
  { value: 'store', label: 'Store reviews' },
  { value: 'food', label: 'Food reviews' },
]
// Food-review columns are read with fallbacks so a small naming difference in the database doesn't hide a comment.
const FOOD_TEXT_KEYS = ['text'] // item_reviews.text (max 200 chars)
const FOOD_NAME_KEYS = ['author_name'] // item_reviews.author_name
const firstString = (r, keys) => {
  for (const k of keys) if (typeof r[k] === 'string' && r[k].trim()) return r[k].trim()
  return ''
}
const REVIEW_SORT_OPTIONS = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'highest', label: 'Highest rating' },
  { value: 'lowest', label: 'Lowest rating' },
]

function ReviewsPanel({ reviews, itemReviews = [], orderItems = [], vendors, vendorName, preset, onChanged, setError }) {
  const [busyId, setBusyId] = useState(null)
  const [ratingF, setRatingF] = useState('all')
  const [storeF, setStoreF] = useState(preset?.storeId ?? 'all')
  const [periodF, setPeriodF] = useState(preset?.periodKey ?? 'all')
  const [sortF, setSortF] = useState('newest')
  const [typeF, setTypeF] = useState('all')
  const [confirmReview, setConfirmReview] = useState(null)

  // [ADD] One list of store reviews + food reviews. Food reviews show the food name and the student's comment.
  const itemName = useMemo(() => {
    const m = new Map()
    orderItems.map(normalizeItem).forEach((it) => it.itemId != null && m.set(`${it.vendorId}:${it.itemId}`, it.name))
    return m
  }, [orderItems])
  const allReviews = useMemo(() => {
    const store = reviews.map((r) => ({ ...r, kind: 'store', key: `store-${r.id}` }))
    const food = itemReviews.map((r) => ({
      ...r,
      kind: 'food',
      key: `food-${r.id}`,
      author_name: firstString(r, FOOD_NAME_KEYS) || 'Student',
      text: firstString(r, FOOD_TEXT_KEYS), // food review: only its own comment
      item: itemName.get(`${r.vendor_id}:${r.menu_item_id}`) || r.ordered_summary || 'Food item',
    }))
    return [...store, ...food]
  }, [reviews, itemReviews, itemName])

  const storeOptions = useMemo(
    () => [
      { value: 'all', label: 'All stores' },
      ...[...vendors]
        .sort((a, b) => String(a.name).localeCompare(String(b.name)))
        .map((v) => ({ value: v.id, label: v.name })),
    ],
    [vendors],
  )

  const shown = useMemo(() => {
    const win = periodWindow(periodF) // same date windows as the Analytics page
    const list = allReviews.filter(
      (r) =>
        (typeF === 'all' || r.kind === typeF) &&
        (ratingF === 'all' || (ratingF === 'high' ? Number(r.rating) >= 4 : Number(r.rating) <= 2)) &&
        (storeF === 'all' || r.vendor_id === storeF) &&
        inWindow(r.created_at, win.from, win.to),
    )
    const time = (r) => new Date(r.created_at).getTime() || 0
    const sorters = {
      newest: (a, b) => time(b) - time(a),
      oldest: (a, b) => time(a) - time(b),
      highest: (a, b) => b.rating - a.rating || time(b) - time(a),
      lowest: (a, b) => a.rating - b.rating || time(b) - time(a),
    }
    return list.sort(sorters[sortF])
  }, [allReviews, typeF, ratingF, storeF, periodF, sortF])

  const filtersActive = typeF !== 'all' || ratingF !== 'all' || storeF !== 'all' || periodF !== 'all' || sortF !== 'newest'
  const clearFilters = () => {
    setTypeF('all')
    setRatingF('all')
    setStoreF('all')
    setPeriodF('all')
    setSortF('newest')
  }

  if (!allReviews.length) {
    return <EmptyState icon="star" title="No reviews to moderate" text="Store and food reviews from students will appear here." />
  }

  // Delete review
  const remove = async (r) => {
    const id = r.key
    setBusyId(id)
    setError('')
    const { error } = await supabase.from(r.kind === 'food' ? 'item_reviews' : 'reviews').delete().eq('id', r.id)
    if (error) {
      console.error('Admin review delete failed:', error)
      setError(error.message || 'Delete failed.')
      setBusyId(null)
      return
    }
    await onChanged()
    setBusyId(null)
  }

  return (
    <div className="an">
      {/* [ADD] Icon filters (no text labels, no search) */}
      <div className="an-filters an-filters--reviews" role="group" aria-label="Review filters">
        <FilterMenu icon="star" label="Review type" options={REVIEW_TYPE_OPTIONS} value={typeF} onChange={setTypeF} />
        <FilterMenu icon="star" label="Rating" options={REVIEW_RATING_OPTIONS} value={ratingF} onChange={setRatingF} />
        <FilterMenu icon="store" label="Store" options={storeOptions} value={storeF} onChange={setStoreF} />
        <FilterMenu icon="calendar" label="Period" options={PERIOD_OPTIONS} value={periodF} onChange={setPeriodF} />
        <FilterMenu icon="sort" label="Sort" options={REVIEW_SORT_OPTIONS} value={sortF} onChange={setSortF} />
        <button type="button" className="admin-link-btn" onClick={clearFilters} disabled={!filtersActive}>
          Clear filters
        </button>
      </div>

      <p className="an-count">
        Showing {shown.length} of {allReviews.length} {allReviews.length === 1 ? 'review' : 'reviews'}
      </p>

      {!shown.length && (
        <EmptyState compact icon="star" title="No reviews match these filters" text="Try another store, period or review type."
          action={filtersActive ? { label: 'Clear filters', onClick: clearFilters } : undefined} />
      )}
      {/* Review cards (unchanged) */}
      <ul className="admin-list">
        {shown.map((r) => (
          <li key={r.key} className="admin-review card">
            <div className="admin-review__main">
              <div className="admin-review__head">
                <strong className="admin-review__vendor">{vendorName(r.vendor_id)}</strong>
                <span className="admin-review__type">{r.kind === 'food' ? `Food · ${r.item}` : 'Store'}</span>
                <span className="admin-review__rating">
                  <Icon name="starSolid" size={14} /> {r.rating}
                </span>
                <span className="admin-review__date">{fmtShort(r.created_at)}</span>
              </div>
              <p className="admin-review__author">{r.author_name}</p>
              {r.ordered_summary && <p className="admin-review__ordered">Ordered: {r.ordered_summary}</p>}
              {r.text && <p className="admin-review__text">{r.text}</p>}
            </div>
            <button
              type="button"
              className="btn btn--ghost admin-btn-sm admin-danger"
              onClick={() => setConfirmReview(r)}
              disabled={busyId === r.key}
            >
              {busyId === r.key ? 'Deleting…' : 'Delete'}
            </button>
          </li>
        ))}
      </ul>

      {/* Delete confirm (unchanged) */}
      {confirmReview && (
        <ConfirmModal
          title={`Delete ${confirmReview.author_name}'s review?`}
          text={`This review of ${vendorName(confirmReview.vendor_id)} is removed for everyone. This cannot be undone.`}
          tone="danger"
          confirmLabel="Delete review"
          onClose={() => setConfirmReview(null)}
          onConfirm={() => {
            const target = confirmReview
            setConfirmReview(null)
            remove(target)
          }}
        />
      )}
    </div>
  )
}

// ═════════════════════════════════════════════════════════════════════════════
// [REMOVE] OrdersPanel — the old "Orders" tab (global orders table, its filters and pager).
//          Nothing is lost: the GCash verify / reject flow now lives inside the store page
//          (Analytics → click a store → "Order history"), and a banner on the Analytics list
//          tells you when payments are waiting.
// [ADD]    Analytics tab: ranked store list (Top 3 / 5 / 10) + a page for each store.
// ═════════════════════════════════════════════════════════════════════════════

// [ADD] Analytics settings
const TOP_OPTIONS = [3, 5, 10]
const DEFAULT_TOP = 5
const DEFAULT_PERIOD = 'month'
// [CHANGE] Period options are now: Today, This week, This month, This year, All time
//          (removed "Last 7 days" and "Last 30 days"). Weeks start on Monday.
const PERIOD_OPTIONS = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This week' },
  { value: 'month', label: 'This month' },
  { value: 'year', label: 'This year' },
  { value: 'all', label: 'All time' },
]
const DAY_MS = 864e5
const BEST_SELLERS_SHOWN = 5 // [ADD] foods listed on each store page
// [ADD] Food ranking = mix of units sold and food rating (weights add up to 1). Ratings are smoothed toward the
//       average so one 5★ can't beat a proven seller; it takes ~BEST_FOOD_PRIOR ratings for a food's own average to count.
const BEST_FOOD_UNITS_WEIGHT = 0.6
const BEST_FOOD_RATING_WEIGHT = 0.4
const BEST_FOOD_PRIOR = 3
// [CHANGE] Store ranking = weighted mix of UNITS SOLD and store rating (weights add up to 1; tweak freely).
//       Ratings are "smoothed" toward the average so a store with 1–2 reviews can't jump the list:
//       it takes about RANK_PRIOR_REVIEWS reviews before a store's own average counts for most.
const RANK_UNITS_WEIGHT = 0.6
const RANK_RATING_WEIGHT = 0.4
const RANK_PRIOR_REVIEWS = 5
const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const ORDER_STATUS_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'payment_submitted', label: 'Needs verification' },
  { value: 'pending', label: 'Pending' },
  { value: 'preparing', label: 'Preparing' },
  { value: 'ready', label: 'Ready' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
]

// [ADD] Whole-peso format for analytics numbers (₱14,820)
const PESO0 = (n) => '₱' + Math.round(Number(n || 0)).toLocaleString('en-PH')
// [ADD] 3500 → "3.5k" (bar labels)
const compactNum = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(Math.round(n)))
// [ADD] Group an array into { [key]: [rows] }
const groupBy = (arr, key) =>
  arr.reduce((m, x) => {
    ;(m[x[key]] ||= []).push(x)
    return m
  }, {})

// [ADD] ASSUMPTION — order line items come from an `order_items` table. Edit the column names
//       here if yours differ (this is the only place that knows about them).
// [ADD] Only ratings of 1-5 count (a missing/0 rating used to drag averages down).
const validRating = (r) => { const n = Number(r); return Number.isFinite(n) && n >= 1 && n <= 5 }
const normalizeItem = (it) => {
  const qty = Number(it.quantity ?? it.qty ?? 1)
  const price = Number(it.unit_price ?? it.price ?? 0)
  return {
    orderId: it.order_id,
    itemId: it.menu_item_id ?? null, // links an order line to its food reviews (item_reviews.menu_item_id)
    vendorId: it.vendor_id ?? null, // menu item ids are only unique per store (menu_items PK = vendor_id + id)
    name: it.name ?? 'Item',
    category: it.category ?? it.product_category ?? '',
    qty,
    lineTotal: Number(it.line_total ?? qty * price),
  }
}

// [ADD] Date window for a period + the equally long window just before it (for "vs previous period").
//       "This month" compares against the same elapsed time last month, so the trend is fair.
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
    // [ADD] this week (Mon → now) vs the same stretch of last week
    const sinceMonday = (now.getDay() + 6) % 7
    from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - sinceMonday).getTime()
    prevFrom = new Date(now.getFullYear(), now.getMonth(), now.getDate() - sinceMonday - 7).getTime()
  } else if (key === 'year') {
    // [ADD] this year (Jan 1 → now) vs the same stretch of last year
    from = new Date(now.getFullYear(), 0, 1).getTime()
    prevFrom = new Date(now.getFullYear() - 1, 0, 1).getTime()
  } else if (key === 'month') {
    from = new Date(now.getFullYear(), now.getMonth(), 1).getTime()
    prevFrom = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime()
  }
  if (from === null) return { from: null, to: null, prevFrom: null, prevTo: null } // all time: no comparison
  return { from, to: null, prevFrom, prevTo: prevFrom + (nowMs - from) }
}

const inWindow = (iso, from, to) => {
  if (!iso) return false
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return false
  return (from == null || t >= from) && (to == null || t < to)
}

const pctChange = (cur, prev) => (prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null)


function summarize(orders, reviews, from, to, itemsByOrder = null) {
  const done = orders.filter((o) => o.status === 'completed' && inWindow(o.placed_at, from, to))
  const cancelled = orders.filter((o) => o.status === 'cancelled' && inWindow(o.placed_at, from, to))
  const rv = reviews.filter((r) => validRating(r.rating) && inWindow(r.created_at, from, to))
  const sales = done.reduce((s, o) => s + Number(o.total || 0), 0)
  // [ADD] units sold = total quantity of food on completed orders (falls back to the order count if no line items exist)
  const units = itemsByOrder
    ? done.reduce((s, o) => s + (itemsByOrder[o.id] || []).reduce((n, it) => n + it.qty, 0), 0)
    : done.length
  return {
    sales,
    units,
    orders: done.length,
    ratingCount: rv.length,
    ratingAvg: rv.length ? rv.reduce((s, r) => s + Number(r.rating), 0) / rv.length : null,
    completion: done.length + cancelled.length ? done.length / (done.length + cancelled.length) : null,
  }
}


function FilterMenu({ icon, label, options, value, onChange }) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef(null)
  const current = options.find((o) => o.value === value) ?? options[0]

  useEffect(() => {
    if (!open) return
    const onDoc = (e) => {
      if (!wrapRef.current?.contains(e.target)) setOpen(false)
    }
    const onKey = (e) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onDoc)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="an-menu" ref={wrapRef}>
      <button
        type="button"
        className={`an-filter${open ? ' is-open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}: ${current.label}`}
        title={label}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name={icon} size={16} />
        <span className="an-filter__value">{current.label}</span>
        <Icon name="chevronDown" size={14} />
      </button>
      {open && (
        <ul className="an-menu__list" role="listbox" aria-label={label}>
          {options.map((o) => (
            <li key={o.value} role="option" aria-selected={o.value === value}>
              <button
                type="button"
                className={`an-menu__item${o.value === value ? ' is-selected' : ''}`}
                onClick={() => {
                  onChange(o.value)
                  setOpen(false)
                }}
              >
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

// [ADD] Green / red trend pill. value = % change, null = nothing to compare.
function TrendPill({ value }) {
  if (value === null || value === undefined) return <span className="an-trend an-trend--flat">—</span>
  if (value === 0) return <span className="an-trend an-trend--flat">0%</span>
  const up = value > 0
  return (
    <span className={`an-trend an-trend--${up ? 'up' : 'down'}`}>
      <Icon name={up ? 'caretUp' : 'caretDown'} size={10} />
      {Math.abs(value)}%
    </span>
  )
}

// [ADD] "▲ 12% vs previous period" line under a stat card
function Delta({ value, unit = '%' }) {
  if (value === null || value === undefined) return <span className="admin-stat__sub">No previous data to compare</span>
  const up = value >= 0
  return (
    <span className="admin-stat__sub an-delta">
      <Icon name={up ? 'caretUp' : 'caretDown'} size={10} /> {Math.abs(value)}
      {unit} vs previous period
    </span>
  )
}

// [ADD] Analytics tab. Owns the filters (Top N / period / category) so the store page can reuse them.
function AnalyticsPanel({
  vendors,
  orders,
  reviews,
  itemReviews = [],
  orderItems,
  categories,
  locationAreas,
  categoryName,
  storeId,
  onOpenStore,
  onBack,
  onSeeReviews,
  onChanged,
  setError,
}) {
  const [topN, setTopN] = useState(DEFAULT_TOP)
  const [periodKey, setPeriodKey] = useState(DEFAULT_PERIOD)
  const [categoryKey, setCategoryKey] = useState('all')
  const [openStatus, setOpenStatus] = useState('all') // status filter the store page starts with

  const win = useMemo(() => periodWindow(periodKey), [periodKey, orders, reviews])
  const hasPrev = win.prevFrom !== null

  const approved = useMemo(() => vendors.filter((v) => (v.approval_status || 'pending') === 'approved'), [vendors])
  const stores = useMemo(
    () => approved.filter((v) => categoryKey === 'all' || v.category === categoryKey),
    [approved, categoryKey],
  )
  const ordersByVendor = useMemo(() => groupBy(orders, 'vendor_id'), [orders])
  // [ADD] order lines by order id, so each store's units sold can be counted
  const itemsByOrder = useMemo(
    () => (orderItems.length ? groupBy(orderItems.map(normalizeItem), 'orderId') : null),
    [orderItems],
  )
  const reviewsByVendor = useMemo(() => groupBy(reviews, 'vendor_id'), [reviews])

  // [CHANGE] Ranked by a score built from BOTH sales and ratings (was: sales first, rating only as tie-break)
  const ranked = useMemo(() => {
    const rows = stores.map((v) => {
      const o = ordersByVendor[v.id] || []
      const r = reviewsByVendor[v.id] || []
      const cur = summarize(o, r, win.from, win.to, itemsByOrder)
      const prev = hasPrev ? summarize(o, r, win.prevFrom, win.prevTo, itemsByOrder) : null
      return { vendor: v, ...cur, prev, trend: prev ? pctChange(cur.units, prev.units) : null }
    })
    const topUnits = Math.max(1, ...rows.map((r) => r.units))
    const reviewTotal = rows.reduce((s, r) => s + r.ratingCount, 0)
    const meanRating = reviewTotal ? rows.reduce((s, r) => s + (r.ratingAvg ?? 0) * r.ratingCount, 0) / reviewTotal : 3.5
    return rows
      .map((r) => {
        const n = r.ratingCount
        const smoothed =
          (n / (n + RANK_PRIOR_REVIEWS)) * (r.ratingAvg ?? meanRating) + (RANK_PRIOR_REVIEWS / (n + RANK_PRIOR_REVIEWS)) * meanRating
        const score = RANK_UNITS_WEIGHT * (r.units / topUnits) + RANK_RATING_WEIGHT * (smoothed / 5)
        return { ...r, score }
      })
      .sort((a, b) => b.score - a.score || b.units - a.units || b.sales - a.sales || String(a.vendor.name).localeCompare(String(b.vendor.name)))
      .map((row, i) => ({ ...row, rank: i + 1 }))
  }, [stores, ordersByVendor, reviewsByVendor, itemsByOrder, win, hasPrev])

  // Summary cards cover ALL stores in the category filter (not just the top N shown)
  const totals = useMemo(() => {
    const sales = ranked.reduce((s, r) => s + r.sales, 0)
    const ord = ranked.reduce((s, r) => s + r.orders, 0)
    const ratingCount = ranked.reduce((s, r) => s + r.ratingCount, 0)
    const ratingSum = ranked.reduce((s, r) => s + (r.ratingAvg ?? 0) * r.ratingCount, 0)
    const prevSales = hasPrev ? ranked.reduce((s, r) => s + r.prev.sales, 0) : null
    const prevOrders = hasPrev ? ranked.reduce((s, r) => s + r.prev.orders, 0) : null
    return {
      sales,
      orders: ord,
      ratingCount,
      ratingAvg: ratingCount ? ratingSum / ratingCount : null,
      active: ranked.filter((r) => r.orders > 0).length,
      salesTrend: hasPrev ? pctChange(sales, prevSales) : null,
      ordersTrend: hasPrev ? pctChange(ord, prevOrders) : null,
    }
  }, [ranked, hasPrev])

  const topRows = ranked.slice(0, topN)
  const maxSales = Math.max(1, ...topRows.map((r) => r.sales))

  const filtersActive = topN !== DEFAULT_TOP || periodKey !== DEFAULT_PERIOD || categoryKey !== 'all'
  const clearFilters = () => {
    setTopN(DEFAULT_TOP)
    setPeriodKey(DEFAULT_PERIOD)
    setCategoryKey('all')
  }

  const topOptions = TOP_OPTIONS.map((n) => ({ value: n, label: `Top ${n}` }))
  const categoryOptions = [
    { value: 'all', label: 'All categories' },
    ...categories.map((c) => ({ value: c.id, label: c.name })),
  ]

  const locationName = (v) => locationAreas?.find((a) => a.id === v.location_area)?.name ?? v.location_area

  // Payments waiting for the admin (these used to be handled in the Orders tab)
  const approvedIds = useMemo(() => new Set(approved.map((v) => v.id)), [approved])
  const pendingPayments = useMemo(
    () => orders.filter((o) => o.status === 'payment_submitted' && approvedIds.has(o.vendor_id)),
    [orders, approvedIds],
  )
  const openPending = () => {
    const oldest = pendingPayments[pendingPayments.length - 1] // orders are newest-first
    if (!oldest) return
    setCategoryKey('all')
    setPeriodKey('all') // make sure the waiting order is inside the window
    setOpenStatus('payment_submitted')
    onOpenStore(oldest.vendor_id)
  }
  const openStore = (id) => {
    setOpenStatus('all')
    onOpenStore(id)
  }

  // Store page
  const selected = storeId ? ranked.find((r) => r.vendor.id === storeId) : null
  if (selected) {
    return (
      <StoreDetail
        key={selected.vendor.id}
        row={selected}
        totalStores={ranked.length}
        orders={ordersByVendor[selected.vendor.id] || []}
        reviews={reviewsByVendor[selected.vendor.id] || []}
        itemReviews={itemReviews.filter((r) => r.vendor_id === selected.vendor.id)}
        orderItems={orderItems}
        periodKey={periodKey}
        setPeriodKey={setPeriodKey}
        win={win}
        categoryName={categoryName}
        locationName={locationName(selected.vendor)}
        initialStatus={openStatus}
        onBack={onBack}
        onSeeReviews={onSeeReviews}
        onChanged={onChanged}
        setError={setError}
      />
    )
  }

  if (!approved.length) {
    return <EmptyState icon="store" title="No approved stores yet" text="Analytics appear once a store is approved and receives orders." />
  }

  return (
    <div className="an">
      {/* Filters: icon + value, no text labels */}
      <div className="an-toolbar">
        <div className="an-filters" role="group" aria-label="Analytics filters">
          <FilterMenu icon="trophy" label="Show" options={topOptions} value={topN} onChange={setTopN} />
          <FilterMenu icon="calendar" label="Period" options={PERIOD_OPTIONS} value={periodKey} onChange={setPeriodKey} />
          <FilterMenu icon="tag" label="Category" options={categoryOptions} value={categoryKey} onChange={setCategoryKey} />
          <button type="button" className="admin-link-btn" onClick={clearFilters} disabled={!filtersActive}>
            Clear filters
          </button>
        </div>
        {/* Export uses the browser's print dialog → "Save as PDF" (print CSS hides the app chrome) */}
        <button type="button" className="an-export" onClick={() => window.print()}>
          <Icon name="download" size={14} /> Export PDF
        </button>
      </div>

      {pendingPayments.length > 0 && (
        <div className="admin-banner" role="status">
          <span>
            <strong>{pendingPayments.length}</strong> GCash {pendingPayments.length === 1 ? 'payment is' : 'payments are'} waiting for verification.
          </span>
          <button type="button" className="admin-link-btn" onClick={openPending}>
            Review now
          </button>
        </div>
      )}

      {/* Summary cards */}
      <div className="admin-stats an-kpis">
        <div className="admin-stat admin-stat--featured">
          <span className="admin-stat__label">Total sales</span>
          <span className="admin-stat__value">{PESO0(totals.sales)}</span>
          <Delta value={totals.salesTrend} />
        </div>
        <div className="admin-stat">
          <span className="admin-stat__label">Orders</span>
          <span className="admin-stat__value">{totals.orders.toLocaleString('en-PH')}</span>
          <Delta value={totals.ordersTrend} />
        </div>
        <div className="admin-stat">
          <span className="admin-stat__label">Average rating</span>
          <span className="admin-stat__value">{totals.ratingAvg === null ? '—' : totals.ratingAvg.toFixed(1)}</span>
          <span className="admin-stat__sub">From {totals.ratingCount} {totals.ratingCount === 1 ? 'rating' : 'ratings'}</span>
        </div>
        <div className="admin-stat">
          <span className="admin-stat__label">Active stores</span>
          <span className="admin-stat__value">{totals.active}</span>
          <span className="admin-stat__sub">with orders</span>
        </div>
      </div>

      <div className="admin-orders__meta">
        <span>
          Showing top {topRows.length} of {ranked.length} {ranked.length === 1 ? 'store' : 'stores'}
        </span>
        <span>Ranked by units sold and ratings</span>
      </div>

      {/* Ranked stores — every row opens that store's page */}
      {topRows.length ? (
        <div className="admin-scroll">
          <div className="an-table">
            <div className="an-table__head" aria-hidden="true">
              <span>#</span>
              <span>Store</span>
              <span>Rating</span>
              <span>Units sold</span>
              <span>Sales</span>
              <span>Trend (units)</span>
              <span />
            </div>
            <ul className="an-table__list" aria-label="Store ranking">
              {topRows.map((r) => (
                <li key={r.vendor.id}>
                  <button
                    type="button"
                    className="an-row"
                    onClick={() => openStore(r.vendor.id)}
                    aria-label={`View analytics for ${r.vendor.name}`}
                  >
                    <span className="an-row__rank">{r.rank}</span>
                    <span className="an-row__store">
                      <span className="an-avatar" aria-hidden="true">{initials(r.vendor.name)}</span>
                      <span className="an-row__text">
                        <strong>{r.vendor.name}</strong>
                        <small>
                          {categoryName(r.vendor.category)}
                          {locationName(r.vendor) ? ` · ${locationName(r.vendor)}` : ''}
                        </small>
                      </span>
                    </span>
                    <span className="an-row__rating">
                      {r.ratingAvg === null ? (
                        <span className="an-muted">—</span>
                      ) : (
                        <>
                          <Icon name="starSolid" size={13} className="an-star" />
                          <strong>{r.ratingAvg.toFixed(1)}</strong>
                          <span className="an-muted">({r.ratingCount})</span>
                        </>
                      )}
                    </span>
                    <span className="an-row__orders" title={`${r.orders} completed ${r.orders === 1 ? 'order' : 'orders'}`}>{r.units}</span>
                    <span className="an-row__sales">
                      <strong>{PESO0(r.sales)}</strong>
                      <span className="an-bar">
                        <span className="an-bar__fill" style={{ width: `${(r.sales / maxSales) * 100}%` }} />
                      </span>
                    </span>
                    <span className="an-row__trend"><TrendPill value={r.trend} /></span>
                    <span className="an-row__go"><Icon name="chevronRight" size={16} /></span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : (
        <EmptyState compact icon="store" title="No approved stores in this category" text="Choose another category to see more stores." />
      )}
    </div>
  )
}

// [ADD] One store's page. Uses the same Top N + period as the list, so "Top 3" stays "Top 3" here.
function StoreDetail({
  row,
  totalStores,
  orders,
  reviews,
  itemReviews = [],
  orderItems,
  periodKey,
  setPeriodKey,
  win,
  categoryName,
  locationName,
  initialStatus,
  onBack,
  onSeeReviews,
  onChanged,
  setError,
}) {
  const vendor = row.vendor
  const [statusF, setStatusF] = useState(initialStatus)
  const [foodTop, setFoodTop] = useState(BEST_SELLERS_SHOWN) // [ADD] how many foods to list: Top 3 / 5 / 10
  const [visible, setVisible] = useState(ORDERS_PAGE_SIZE)
  const [busyId, setBusyId] = useState(null)
  const [dialog, setDialog] = useState(null)
  const [payReason, setPayReason] = useState(PAYMENT_REJECT_REASONS[0])

  const open = isOpenNow(vendor.hours_open, vendor.hours_close)
  const itemsByOrder = useMemo(() => groupBy(orderItems.map(normalizeItem), 'orderId'), [orderItems])
  const inPeriod = useMemo(() => orders.filter((o) => inWindow(o.placed_at, win.from, win.to)), [orders, win])
  const completed = useMemo(() => inPeriod.filter((o) => o.status === 'completed'), [inPeriod])
  const revs = useMemo(() => reviews.filter((r) => validRating(r.rating) && inWindow(r.created_at, win.from, win.to)), [reviews, win])
  // [ADD] food ratings in the period, keyed by lower-case food name (id -> name comes from the order lines)
  const foodRatings = useMemo(() => {
    // keyed by menu_item_id (this store's reviews only), so a renamed or duplicate-named food is still matched correctly
    const byId = new Map()
    itemReviews.forEach((r) => {
      if (!validRating(r.rating) || !inWindow(r.created_at, win.from, win.to)) return
      const key = String(r.menu_item_id)
      const e = byId.get(key) || { sum: 0, count: 0 }
      e.sum += Number(r.rating)
      e.count += 1
      byId.set(key, e)
    })
    return byId
  }, [itemReviews, win])

  // Products: units + revenue from completed orders.
  // [CHANGE] Ratings = the food's own reviews (item_reviews); only if it has none, fall back to matching store
  // reviews by "ordered_summary". Ranked by sales AND ratings (BEST_FOOD_* weights below).
  const products = useMemo(() => {
    const map = new Map()
    completed.forEach((o) =>
      (itemsByOrder[o.id] || []).forEach((it) => {
        const key = it.itemId != null ? String(it.itemId) : `name:${it.name}`
        const p = map.get(key) || { key, id: it.itemId, name: it.name, category: it.category, sold: 0, revenue: 0 }
        p.sold += it.qty
        p.revenue += it.lineTotal // qty x unit_price paid on the order
        map.set(key, p)
      }),
    )
    const list = [...map.values()]
    const totalRev = list.reduce((s, p) => s + p.revenue, 0)
    const rated = list.map((p) => {
      // Only this food's own reviews count. A store review covers a whole order, so it is not a rating of one food.
      const food = p.id != null ? foodRatings.get(String(p.id)) : null
      return { ...p, ratingCount: food ? food.count : 0, ratingAvg: food ? food.sum / food.count : null }
    })
    const topSold = Math.max(1, ...rated.map((p) => p.sold))
    const ratingTotal = rated.reduce((s, p) => s + p.ratingCount, 0)
    const meanRating = ratingTotal ? rated.reduce((s, p) => s + (p.ratingAvg ?? 0) * p.ratingCount, 0) / ratingTotal : 3.5
    return rated
      .map((p) => {
        const n = p.ratingCount
        const smoothed = (n / (n + BEST_FOOD_PRIOR)) * (p.ratingAvg ?? meanRating) + (BEST_FOOD_PRIOR / (n + BEST_FOOD_PRIOR)) * meanRating
        return {
          ...p,
          share: totalRev ? Math.round((p.revenue / totalRev) * 100) : 0,
          score: BEST_FOOD_UNITS_WEIGHT * (p.sold / topSold) + BEST_FOOD_RATING_WEIGHT * (smoothed / 5),
        }
      })
      // [CHANGE] best sellers = score from units sold AND food ratings (ties → units, then revenue)
      .sort((a, b) => b.score - a.score || b.sold - a.sold || b.revenue - a.revenue)
  }, [completed, itemsByOrder, foodRatings])
  // [CHANGE] every store page shows its top 5 best-selling foods, whatever Top N the list uses
  const topProducts = products.slice(0, foodTop)
  const maxShare = Math.max(1, ...topProducts.map((p) => p.share))

  // Sales by weekday (Mon → Sun)
  const byDay = useMemo(() => {
    const days = Array(7).fill(0)
    completed.forEach((o) => {
      days[(new Date(o.placed_at).getDay() + 6) % 7] += Number(o.total || 0)
    })
    return days
  }, [completed])
  const maxDay = Math.max(...byDay)
  const peakIdx = maxDay > 0 ? byDay.indexOf(maxDay) : -1

  // Ratings 5★ → 1★
  const dist = [5, 4, 3, 2, 1].map((n) => ({ n, count: revs.filter((r) => Math.round(Number(r.rating)) === n).length }))
  const maxDist = Math.max(1, ...dist.map((d) => d.count))

  // Stat cards
  const ordersTrend = row.prev ? pctChange(row.orders, row.prev.orders) : null
  const completionPct = row.completion === null ? null : Math.round(row.completion * 100)
  const completionDelta =
    row.prev && row.prev.completion !== null && row.completion !== null
      ? Math.round((row.completion - row.prev.completion) * 100)
      : null

  // Order history (newest first, grouped by day)
  const history = useMemo(() => inPeriod.filter((o) => statusF === 'all' || o.status === statusF), [inPeriod, statusF])
  const shownOrders = history.slice(0, visible)
  const groups = useMemo(() => {
    const todayKey = new Date().toDateString()
    const out = []
    shownOrders.forEach((o) => {
      const d = new Date(o.placed_at)
      const key = d.toDateString()
      let g = out[out.length - 1]
      if (!g || g.key !== key) {
        const label = d.toLocaleDateString('en-PH', { weekday: 'short', month: 'short', day: 'numeric' })
        g = { key, label: key === todayKey ? `Today · ${label}` : label, rows: [] }
        out.push(g)
      }
      g.rows.push(o)
    })
    return out
  }, [shownOrders])
  const orderSummary = (o) => {
    const its = itemsByOrder[o.id] || []
    return its.length ? its.map((it) => `${it.qty}x ${it.name}`).join(', ') : '—'
  }

  // GCash verify / reject (moved here from the removed OrdersPanel — same logic)
  const run = async (uuid, fn) => {
    setBusyId(uuid)
    setError('')
    try {
      await fn()
      await onChanged()
    } catch (err) {
      console.error('Admin order transition failed:', err)
      setError(
        err?.code === 'ILLEGAL_TRANSITION'
          ? 'That order has already moved on — refresh to see its current status.'
          : err?.message || 'Could not update the order.',
      )
    } finally {
      setBusyId(null)
    }
  }
  const verify = (uuid) => run(uuid, () => transitionOrder(uuid, { to: 'pending' }))
  const reject = (uuid, reason) => run(uuid, () => transitionOrder(uuid, { to: 'awaiting_payment', reason }))
  const openVerify = async (o) => {
    const path = o.payment_screenshot_path
    setDialog({ kind: 'verify', order: o, url: null, loading: !!path })
    if (!path) return
    const { data, error } = await supabase.storage.from('payment-proofs').createSignedUrl(path, 300)
    setDialog((d) =>
      d && d.kind === 'verify' && d.order.id === o.id ? { ...d, url: error ? null : data?.signedUrl ?? null, loading: false } : d,
    )
  }

  return (
    <div className="an an-detail">
      <button type="button" className="an-back" onClick={onBack}>
        <Icon name="back" size={14} /> Analytics
      </button>

      {/* Store header */}
      <section className="an-card an-hero">
        <div className="an-hero__top">
          <span className="an-hero__logo" aria-hidden="true">{initials(vendor.name)}</span>
          <div className="an-hero__id">
            <h2 className="an-hero__name">{vendor.name}</h2>
            <div className="an-badges">
              <span className={`an-badge${open ? ' an-badge--open' : ''}`}>{open ? 'Open now' : 'Closed'}</span>
              <span className="an-badge">{categoryName(vendor.category)}</span>
              {locationName && <span className="an-badge">{locationName}</span>}
            </div>
            <p className="an-hero__rating">
              <Icon name="starSolid" size={13} className="an-star" />
              {row.ratingAvg === null ? 'No ratings yet' : `${row.ratingAvg.toFixed(1)} · ${row.ratingCount} ${row.ratingCount === 1 ? 'review' : 'reviews'}`}
            </p>
          </div>
          <div className="an-hero__tools">
            {/* [CHANGE] Top N for foods (best sellers) has its own filter again */}
            <FilterMenu icon="trophy" label="Best sellers" options={TOP_OPTIONS.map((n) => ({ value: n, label: `Top ${n}` }))} value={foodTop} onChange={setFoodTop} />
            <FilterMenu icon="calendar" label="Period" options={PERIOD_OPTIONS} value={periodKey} onChange={setPeriodKey} />
            <button type="button" className="an-export" onClick={() => window.print()}>
              <Icon name="download" size={14} /> Export PDF
            </button>
          </div>
        </div>
        <dl className="an-facts">
          <div>
            <dt>Rank</dt>
            <dd>#{row.rank} of {totalStores} stores</dd>
          </div>
          <div>
            <dt>Best seller</dt>
            <dd>{products[0]?.name ?? '—'}</dd>
          </div>
          <div>
            <dt>Peak day</dt>
            <dd>{peakIdx >= 0 ? `${DAY_NAMES[peakIdx]} · ${PESO0(maxDay)}` : '—'}</dd>
          </div>
        </dl>
      </section>

      {/* Stat cards */}
      <div className="admin-stats an-kpis">
        <div className="admin-stat admin-stat--featured">
          <span className="admin-stat__label">Sales</span>
          <span className="admin-stat__value">{PESO0(row.sales)}</span>
          <Delta value={row.trend} />
        </div>
        <div className="admin-stat">
          <span className="admin-stat__label">Orders</span>
          <span className="admin-stat__value">{row.orders}</span>
          <span className="admin-stat__sub">
            {row.orders ? `Average ${PESO0(row.sales / row.orders)} per order` : 'No completed orders'}
          </span>
          {ordersTrend !== null && <Delta value={ordersTrend} />}
        </div>
        <div className="admin-stat">
          <span className="admin-stat__label">Average rating</span>
          <span className="admin-stat__value">{row.ratingAvg === null ? '—' : row.ratingAvg.toFixed(1)}</span>
          <span className="admin-stat__sub">From {row.ratingCount} {row.ratingCount === 1 ? 'rating' : 'ratings'}</span>
        </div>
        <div className="admin-stat">
          <span className="admin-stat__label">Completion rate</span>
          <span className="admin-stat__value">{completionPct === null ? '—' : `${completionPct}%`}</span>
          <Delta value={completionDelta} />
        </div>
      </div>

      <div className="an-grid">
        {/* Top selling products — limited to the same Top N as the list */}
        <section className="an-card">
          <header className="an-card__head">
            <h3>Best sellers</h3>
            <span className="an-muted">Top {foodTop} · by units sold and ratings</span>
          </header>
          {topProducts.length ? (
            <div className="admin-scroll">
              <div className="an-products">
                <div className="an-products__head" aria-hidden="true">
                  <span>#</span><span>Product</span><span>Rating</span><span>Sold</span><span>Revenue</span><span>Sales share</span>
                </div>
                <ul className="an-products__list">
                  {topProducts.map((p, i) => (
                    <li key={p.key} className={`an-products__row${i === 0 ? ' is-best' : ''}`}>
                      <span className="an-products__rank">{i + 1}</span>
                      <span className="an-products__name">
                        <strong>{p.name}</strong>
                        {i === 0 && <span className="an-best">Best seller</span>}
                        {p.category && <small>{p.category}</small>}
                      </span>
                      <span>
                        {p.ratingAvg === null ? (
                          <span className="an-muted an-small">No ratings yet</span>
                        ) : (
                          <span className="an-pill">
                            <Icon name="starSolid" size={12} className="an-star" /> {p.ratingAvg.toFixed(1)} ({p.ratingCount})
                          </span>
                        )}
                      </span>
                      <span>{p.sold}</span>
                      <span>{PESO0(p.revenue)}</span>
                      <span className="an-products__share">
                        <span className="an-bar"><span className="an-bar__fill" style={{ width: `${(p.share / maxShare) * 100}%` }} /></span>
                        <small>{p.share}%</small>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : (
            <EmptyState compact icon="trophy" title="No best sellers yet"
              text={orderItems.length
                ? 'No completed orders with items in this period.'
                : 'No order item data found. Check the order_items table and columns in normalizeItem().'} />
          )}
        </section>

        {/* Side column: weekday chart + ratings */}
        <div className="an-side">
          <section className="an-card">
            <header className="an-card__head">
              <h3>Sales by day</h3>
              <span className="an-muted">{peakIdx >= 0 ? `Best: ${DAY_LABELS[peakIdx]}` : ''}</span>
            </header>
            {maxDay <= 0 ? (
              <EmptyState compact icon="history" title="No sales yet" text="Completed orders in this period will appear here." />
            ) : (
            <div className="an-days" role="img" aria-label="Sales by day of the week">
              {byDay.map((v, i) => (
                <div key={DAY_LABELS[i]} className={`an-days__col${i === peakIdx ? ' is-peak' : ''}`}>
                  <span className="an-days__val">{v > 0 ? compactNum(v) : ''}</span>
                  <span className="an-days__bar" style={{ height: `${maxDay ? Math.max(4, (v / maxDay) * 100) : 4}%` }} />
                  <span className="an-days__lbl">{DAY_LABELS[i]}</span>
                </div>
              ))}
            </div>
            )}
          </section>

          <section className="an-card">
            <header className="an-card__head">
              <h3>Ratings</h3>
              <button type="button" className="an-pill an-pill--btn" onClick={() => onSeeReviews(vendor.id, periodKey)}>
                {/* [CHANGE] passes this store + the current period so Reviews opens on exactly these reviews */}
                See reviews <Icon name="chevronRight" size={12} />
              </button>
            </header>
            {row.ratingCount === 0 ? (
              <EmptyState compact icon="star" title="No ratings yet" text="Student ratings for this store will show here." />
            ) : (
            <div className="an-ratings">
              <div className="an-ratings__score">
                <strong>{row.ratingAvg === null ? '—' : row.ratingAvg.toFixed(1)}</strong>
                <span className="an-stars" aria-hidden="true">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <Icon key={n} name={row.ratingAvg !== null && n <= Math.round(row.ratingAvg) ? 'starFilled' : 'star'} size={12} className="an-star" />
                  ))}
                </span>
                <small>{row.ratingCount} {row.ratingCount === 1 ? 'review' : 'reviews'}</small>
              </div>
              <ul className="an-dist">
                {dist.map((d) => (
                  <li key={d.n}>
                    <span>{d.n}</span>
                    <Icon name="starSolid" size={10} className="an-star" />
                    <span className="an-bar"><span className="an-bar__fill an-bar__fill--gold" style={{ width: `${(d.count / maxDist) * 100}%` }} /></span>
                    <span className="an-dist__n">{d.count}</span>
                  </li>
                ))}
              </ul>
            </div>
            )}
          </section>
        </div>
      </div>

      {/* Order history */}
      <section className="an-card">
        <header className="an-card__head">
          <div>
            <h3>Order history</h3>
            <span className="an-muted an-small">
              Showing {shownOrders.length} of {history.length} {history.length === 1 ? 'order' : 'orders'}, newest first
            </span>
          </div>
          <FilterMenu
            icon="filter"
            label="Status"
            options={ORDER_STATUS_OPTIONS}
            value={statusF}
            onChange={(v) => {
              setStatusF(v)
              setVisible(ORDERS_PAGE_SIZE)
            }}
          />
        </header>
        {groups.length ? (
          <div className="admin-scroll">
            <div className="an-history">
              {groups.map((g) => (
                <div key={g.key}>
                  <div className="an-history__day">{g.label}</div>
                  {g.rows.map((o) => {
                    const busy = busyId === o.id
                    return (
                      <div className="an-history__row" key={o.id}>
                        <div className="an-history__who">
                          <span className="an-history__code">{o.code}</span>
                          <strong>{o.pickup_name}</strong>
                        </div>
                        <div className="an-history__items">
                          {orderSummary(o)}
                          {o.status === 'payment_submitted' && <small>GCash ref: {o.gcash_reference || '—'}</small>}
                        </div>
                        <div className="an-history__total"><AdminPeso value={o.total} /></div>
                        <div className="an-history__status">
                          <span className={`admin-status admin-status--${o.status}`}>{statusLabel(o.status)}</span>
                          {o.status === 'payment_submitted' && (
                            <span className="an-history__actions">
                              <button type="button" className="btn btn--primary admin-btn-sm" onClick={() => openVerify(o)} disabled={busy}>
                                Verify
                              </button>
                              <button
                                type="button"
                                className="btn btn--ghost admin-btn-sm admin-danger"
                                onClick={() => {
                                  setPayReason(PAYMENT_REJECT_REASONS[0])
                                  setDialog({ kind: 'reject', order: o })
                                }}
                                disabled={busy}
                              >
                                Reject
                              </button>
                            </span>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <EmptyState compact icon="history" title="No orders match this filter" text="Try another status or a longer period." />
        )}
        {history.length > shownOrders.length && (
          <div className="an-more">
            <button type="button" className="btn btn--ghost admin-btn-sm" onClick={() => setVisible((v) => v + ORDERS_PAGE_SIZE)}>
              Show more orders
            </button>
          </div>
        )}
      </section>

      {/* Verify pop-up (unchanged copy from the old Orders tab) */}
      {dialog?.kind === 'verify' && (
        <ConfirmModal
          title="Verify this payment?"
          text={
            [dialog.order.code, vendor.name, PESO(dialog.order.total), `GCash ref ${dialog.order.gcash_reference || '—'}`].join(' · ') +
            ". The order will go into the vendor's queue."
          }
          confirmLabel="Verify payment"
          onClose={() => setDialog(null)}
          onConfirm={() => {
            const id = dialog.order.id
            setDialog(null)
            verify(id)
          }}
        >
          <div className="admin-modal__proof">
            {dialog.loading ? 'Loading…' : dialog.url ? <img src={dialog.url} alt="GCash payment screenshot" /> : 'GCash screenshot placeholder'}
          </div>
        </ConfirmModal>
      )}
      {/* Reject pop-up (unchanged copy from the old Orders tab) */}
      {dialog?.kind === 'reject' && (
        <ConfirmModal
          title="Reject this payment?"
          text={`${dialog.order.code} · ${PESO(dialog.order.total)}. The student will be told the payment was not accepted.`}
          select={{
            label: 'Reason',
            value: payReason,
            onChange: setPayReason,
            options: PAYMENT_REJECT_REASONS.map((r) => ({ value: r, label: r })),
          }}
          tone="danger"
          confirmLabel="Reject payment"
          onClose={() => setDialog(null)}
          onConfirm={() => {
            const id = dialog.order.id
            setDialog(null)
            reject(id, payReason)
          }}
        />
      )}
    </div>
  )
}