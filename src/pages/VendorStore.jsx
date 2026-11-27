import { useEffect, useMemo, useState } from 'react'
import { Link, useParams, useNavigate } from 'react-router-dom'
import Icon from '../components/Icon'
import { supabase } from '../lib/supabase'
import { useVendors } from '../context/VendorContext'
import { useCart } from '../context/CartContext'
import NotFound from './NotFound'
import ReviewsModal from '../components/ReviewsModal'
import RateItemModal from '../components/RateItemModal'   
import { useAuth } from '../context/AuthContext'         
import './VendorStore.css'

const Peso = ({ value }) => (
  <span className="price">
    <Icon name="peso" className="price__icon" />
    <span className="price__num">{Number(value || 0).toLocaleString('en-PH')}</span>
  </span>
)


// [CHANGE] NEW: an item counts as "Popular" when its average rating and number of ratings reach these values
const POPULAR_MIN_RATING = 4   // average stars (out of 5)
const POPULAR_MIN_COUNT = 1    // minimum number of ratings; raise this once you have more reviews

// [CHANGE] NEW: turns the vendor's days-open list (Mon first, 7 booleans) into "Mon, Tue" / "Mon–Fri" / "Daily" for the Open badge.
// Returns '' when the vendor has no saved days, so the badge just says "Open Now" like before.
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const openDaysText = (days) => {
  if (!Array.isArray(days) || days.length !== 7) return ''
  const idx = days.flatMap((v, k) => (v ? [k] : []))
  if (idx.length === 7) return 'Daily'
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

export default function VendorStore() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { getVendor, categoryName } = useVendors()
  const vendor = getVendor(id)
  const { items, addItem, setQty, count, total, vendorId } = useCart()
  const { user: authUser } = useAuth() // [CHANGE] NEW: reviewer name (full_name)

 const [filter, setFilter] = useState('all')
  const [reviewsOpen, setReviewsOpen] = useState(false) // reviews pop-up
  const [reviews, setReviews] = useState([])            // real reviews from Supabase (read-only)

  // [CHANGE] NEW state for store rating + item ratings
  const [storeOrder, setStoreOrder] = useState(null)   
  const [rateStore, setRateStore] = useState(false)  
  const [rateStart, setRateStart] = useState(0)    
  const canRate = !!storeOrder                          
  const [rateItem, setRateItem] = useState(null)                         
  const [itemModal, setItemModal] = useState(null)                     
  const [itemReviews, setItemReviews] = useState({})                   
  const [orderedItemIds, setOrderedItemIds] = useState(() => new Map()) 

  // Load this vendor's reviews (newest first). The 'Ordered:' line uses the
  // ordered_summary snapshot column directly — no order_items join.
  useEffect(() => {
    let active = true
    supabase
      .from('reviews')
      .select('id, author_name, ordered_summary, rating, text, helpful_count, created_at')
      .eq('vendor_id', id)
      .order('created_at', { ascending: false })
      .then(({ data, error }) => {
        if (!active) return
        if (error) {
          console.error('Failed to load reviews:', error)
          setReviews([])
          return
        }
        setReviews(
          (data || []).map((r) => ({
            id: r.id,
            name: r.author_name,
            rating: r.rating,
            text: r.text,
            ordered: r.ordered_summary,
            helpful: r.helpful_count,
            createdAt: r.created_at,
          }))
        )
      })
    return () => {
      active = false
    }
  }, [id])

  // [CHANGE] CHANGED: can this customer rate the STORE? They need a picked-up order here that they haven't reviewed yet.
  useEffect(() => {
    let active = true
    setStoreOrder(null)
    ;(async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return // logged out -> no button
      const [ordersRes, reviewedRes] = await Promise.all([
        supabase
          .from('orders')
          .select('id, placed_at')
          .eq('vendor_id', id)
          .eq('student_id', user.id)
          .not('completed_at', 'is', null)
          .order('completed_at', { ascending: false }),
        supabase
          .from('reviews')
          .select('order_id')
          .eq('vendor_id', id)
          .eq('student_id', user.id),
      ])
      if (ordersRes.error || reviewedRes.error) {
        console.error('canRate check failed:', ordersRes.error || reviewedRes.error)
        return
      }
      const reviewed = new Set((reviewedRes.data || []).map((r) => r.order_id))
      const next = (ordersRes.data || []).find((o) => !reviewed.has(o.id))
      if (active) setStoreOrder(next ? { id: next.id, placedAt: next.placed_at } : null)
    })()
    return () => { active = false }
  }, [id])

  // [CHANGE] NEW: load all item reviews for this vendor, grouped by menu item
  // NOTE: `item_reviews` table and its columns are guesses; match your schema.
  useEffect(() => {
    let active = true
    supabase
      .from('item_reviews')
      .select('id, menu_item_id, author_name, ordered_summary, rating, text, helpful_count, created_at')
      .eq('vendor_id', id)
      .order('created_at', { ascending: false })
      .then(({ data, error }) => {
        if (!active) return
        if (error) { console.error('Failed to load item reviews:', error); setItemReviews({}); return }
        const by = {}
        ;(data || []).forEach((r) => {
          ;(by[r.menu_item_id] ||= []).push({
            id: r.id,
            name: r.author_name,
            rating: r.rating,
            text: r.text,
            ordered: r.ordered_summary,
            helpful: r.helpful_count,
            createdAt: r.created_at,
          })
        })
        setItemReviews(by)
      })
    return () => { active = false }
  }, [id])

  // [CHANGE] CHANGED: which items has the signed-in customer already had picked up at this store?
  // Keeps the most recent order per item (its id, qty and date) for the rating form.
  useEffect(() => {
    let active = true
    setOrderedItemIds(new Map())
    ;(async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      const { data, error } = await supabase
        .from('order_items')
        .select('menu_item_id, order_id, qty, orders!inner(student_id, completed_at, placed_at)')
        .eq('vendor_id', id)
        .eq('orders.student_id', user.id)
        .not('orders.completed_at', 'is', null)
      if (error) { console.error('ordered-items check failed:', error); return }
      if (!active) return
      const map = new Map()
      ;(data || []).forEach((r) => {
        const o = Array.isArray(r.orders) ? r.orders[0] : r.orders
        const prev = map.get(r.menu_item_id)
        if (!prev || new Date(o.placed_at) > new Date(prev.placedAt)) {
          map.set(r.menu_item_id, { orderId: r.order_id, qty: r.qty, placedAt: o.placed_at })
        }
      })
      setOrderedItemIds(map)
    })()
    return () => { active = false }
  }, [id])

  const grouped = useMemo(() => {
    if (!vendor) return {}
    return (vendor.menu || []).reduce((acc, item) => {
      ;(acc[item.category] ||= []).push(item)
      return acc
    }, {})
  }, [vendor])
  

  if (!vendor) return <NotFound />

  // [CHANGE] NEW helper: average + count for one menu item, computed from its loaded reviews
  const ratingOf = (itemId) => {
    const list = itemReviews[itemId] || []
    if (!list.length) return { avg: 0, n: 0 }
    const sum = list.reduce((a, r) => a + r.rating, 0)
    return { avg: Math.round((sum / list.length) * 10) / 10, n: list.length }
  }

  // [CHANGE] NEW: save a store rating for the customer's latest unrated picked-up order.
  // Your set_review_snapshot trigger fills the snapshot columns; sync_vendor_rating updates the vendor's average.
  const submitStoreRating = async ({ rating: stars, text }) => {
    if (!storeOrder) throw new Error('Only students who ordered here can rate this store.')
    const { data, error } = await supabase
      .from('reviews')
      .insert({
        vendor_id: vendor.id,
        order_id: storeOrder.id,
        author_name: authUser?.full_name || 'Student', // student_id is filled by its default (auth.uid())
        rating: stars,
        text: text || null,
      })
      .select('id, author_name, ordered_summary, created_at, helpful_count')
      .single()
    if (error) {
      console.error('Failed to save store rating:', error)
      if (error.code === '23505') throw new Error('You’ve already rated this order.')
      throw new Error('We couldn’t save your rating. Please try again.')
    }
    setReviews((prev) => [{
      id: data.id,
      name: data.author_name,
      rating: stars,
      text: text || '',
      ordered: data.ordered_summary,
      helpful: data.helpful_count || 0,
      createdAt: data.created_at,
    }, ...prev])
    setStoreOrder(null)     // this order is rated; the button hides until another order is picked up
    setRateStore(false)
    setReviewsOpen(true)    // back to the store reviews, new review on top
  }

  // [CHANGE] NEW: save an item rating from the separate pop-up, then reopen the item's reviews so the new one shows.
  // Throws a friendly Error if saving fails; the pop-up shows the message.
  const submitItemRating = async ({ rating: stars, text }) => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user || !rateItem) throw new Error('Sign in to rate this item.')
    const info = orderedItemIds.get(rateItem.id)
    if (!info) throw new Error('Only students who ordered this item can rate it.')
    const { data, error } = await supabase
      .from('item_reviews')
      .insert({
        menu_item_id: rateItem.id,
        vendor_id: vendor.id,
        order_id: info.orderId,
        student_id: user.id,
        author_name: authUser?.full_name || 'Student',
        ordered_summary: `${info.qty}x ${rateItem.name}`,
        rating: stars,
        text: text || null,
      })
      .select('id, created_at, helpful_count')
      .single()
    if (error) {
      console.error('Failed to save item rating:', error)
      if (error.code === '23505') throw new Error('You’ve already rated this item.')
      throw new Error('We couldn’t save your rating. Please try again.')
    }
    const added = {
      id: data.id,
      name: authUser?.full_name || 'Student',
      rating: stars,
      text: text || '',
      ordered: `${info.qty}x ${rateItem.name}`,
      helpful: data.helpful_count || 0,
      createdAt: data.created_at,
    }
    const done = rateItem
    setItemReviews((prev) => ({ ...prev, [done.id]: [added, ...(prev[done.id] || [])] }))
    setRateItem(null)
    setItemModal(done)
  }

  // [CHANGE] NEW: popular items = highest-rated first (average, then number of ratings)
  const popularItems = (vendor.menu || [])
    .map((item) => ({ item, ...ratingOf(item.id) }))
    .filter((r) => r.n >= POPULAR_MIN_COUNT && r.avg >= POPULAR_MIN_RATING)
    .sort((a, b) => b.avg - a.avg || b.n - a.n)
    .map((r) => r.item)

  // [CHANGE] CHANGED: 'popular' is a valid filter while there is at least one popular item
  const activeFilter =
    filter === 'all' || (filter === 'popular' && popularItems.length > 0) || grouped[filter] ? filter : 'all'
  // [CHANGE] CHANGED: the Popular filter shows one flat list instead of the category groups
  const shown = activeFilter === 'popular'
    ? [['popular', popularItems]]
    : Object.entries(grouped).filter(([cat]) => activeFilter === 'all' || cat === activeFilter)
  const {
    name,
    description,
    locationArea,
    hoursOpen,
    hoursClose,
    isOpen,
    rating,
    reviews: reviewCount,
    preorderEnabled,
    approvalStatus,
  } = vendor
  // A non-approved store (pending/rejected/suspended) is never orderable, even
  // if the owner reaches their own store page (getVendor resolves the full list).
  const isApproved = approvalStatus === 'approved'
  const canOrder = isApproved && preorderEnabled && isOpen

  // Cart lines belong to this vendor only.
  const cartIsThisVendor = vendorId === vendor.id
  const lineQty = (itemId) =>
    cartIsThisVendor && items[itemId] ? items[itemId].qty : 0

  return (
    <>
      <div className="container store__back">
        <Link to="/" className="backlink">
          <Icon name="back" size={18} /> All vendors
        </Link>
      </div>

      {/* ---------- Store header ---------- */}
      <div className="container">
       <div className="store-hero">
         <div className="store-hero__cover"
            style={vendor.cover ? { backgroundImage: `url("${vendor.cover}")` } : undefined}
            aria-hidden="true"
          />

        <div className="store-hero__row">
          <span className="store-hero__avatar" aria-hidden="true">
            {vendor.logo && (
                <img
                src={vendor.logo}
                alt=""
                onError={(e) => { e.currentTarget.style.display = 'none' }}
              />
             )}
          </span>

        <div className="store-hero__info">
        <div className="store-hero__title">
          <h1>{name}</h1>
          <span className={`badge ${isOpen ? 'badge--open' : 'badge--closed'}`}>
            {/* [CHANGE] CHANGED: open badge also shows the open days (e.g. "Open Now · Mon, Tue"). Closed badge stays just "Closed". Badge colors are unchanged. */}
            {isOpen ? `Open Now${openDaysText(vendor.daysOpen) ? ` · ${openDaysText(vendor.daysOpen)}` : ''}` : 'Closed'}
          </span>
          <span className="store-hero__preorder">
            {preorderEnabled ? 'Available Pre-Order' : 'Listing only'}
          </span>
        </div>
        <p className="store-head__desc">{description}</p>
        <ul className="store-head__facts">
          <li>
            {/* Clicking the rating opens the reviews pop-up */}
            <button
              type="button"
              className="fact-rating"
              onClick={() => setReviewsOpen(true)}
              aria-haspopup="dialog"
              aria-label={`${rating} stars from ${reviewCount} ratings. See reviews`}
            >
              <Icon name="star" size={16} className="fact-star" /> {rating} ({reviewCount})
            </button>
          </li>
          <li><Icon name="pin" size={16} /> {locationArea}</li>
          <li><Icon name="clock" size={16} /> {hoursOpen}–{hoursClose}</li>
          {vendor.phone && (
            <li><a href={`tel:${vendor.phone.replace(/\s/g, '')}`}>{vendor.phone}</a></li>
          )}
        </ul>
      </div>
    </div>
  </div>
</div>

      {/* ---------- Body ---------- */}
      <div className="container store-body">
        <section className="store-menu" aria-label="Menu">
          {!isApproved && (
           <p className="store-note store-note--closed">This vendor isn't available right now.</p>
         )}
          {isApproved && !preorderEnabled && (
           <p className="store-note">This vendor is not accepting pre-orders. Visit the stall to buy.</p>
         )}
          {isApproved && preorderEnabled && !isOpen && (
           <p className="store-note store-note--closed">
             This store is closed right now. Pre-orders open at {hoursOpen}.
           </p>
         )}

     <div className="store-filter" role="group" aria-label="Filter menu by category">
      <span className="store-filter__label">Filter:</span>
      <button
       type="button"
       className={`store-filter__chip ${activeFilter === 'all' ? 'store-filter__chip--active' : ''}`}
       onClick={() => setFilter('all')}
       >
        All
      </button>
      {/* [CHANGE] NEW: Popular filter chip (hidden until an item reaches the rating threshold) */}
      {popularItems.length > 0 && (
        <button
          type="button"
          className={`store-filter__chip store-filter__chip--popular ${activeFilter === 'popular' ? 'store-filter__chip--active' : ''}`}
          onClick={() => setFilter('popular')}
        >
          <Icon name="starFilled" size={12} /> Popular
        </button>
      )}
        {Object.keys(grouped).map((cat) => (
      <button
       key={cat}
       type="button"
       className={`store-filter__chip ${activeFilter === cat ? 'store-filter__chip--active' : ''}`}
       onClick={() => setFilter(cat)}
      >
       {categoryName(cat)}
     </button>
      ))}
     </div>
          {shown.map(([cat, menuItems]) =>  (
          <div key={cat} className="menu-group">
            <h3 className="menu-group__title">{cat === 'popular' ? 'Popular' : categoryName(cat)}</h3>  {/* [CHANGE] title for the Popular list */}
            <ul className="menu-list">
            {menuItems.map((item) => {
              const qty = lineQty(item.id)
              const disabled = !item.available
              const { avg, n } = ratingOf(item.id) // [CHANGE] NEW: this item's average rating + number of ratings
              return (
              <li key={item.id} className={`menu-item ${disabled ? 'menu-item--out' : ''}`}>
              <div className="menu-item__thumb" aria-hidden="true">
                  {item.image && (
                  <img
                  src={item.image}
                  alt=""
                  onError={(e) => { e.currentTarget.style.display = 'none' }}
                  />
                  )}
              </div>

            <div className="menu-item__info ">
              <p className="menu-item__name">
                {item.name}
                {disabled && <span className="menu-item__flag">Sold out</span>}
                {/* [CHANGE] NEW: clickable rating badge, opens this item's reviews pop-up */}
                <button
                  type="button"
                  className="menu-item__rating"
                  onClick={() => setItemModal(item)}
                  aria-haspopup="dialog"
                  aria-label={n ? `${avg} stars from ${n} ratings. See reviews of ${item.name}` : `No ratings yet for ${item.name}. See reviews`}
                >
                  <Icon name="starFilled" size={12} className="menu-item__rating-star" />
                  {n ? <>{avg.toFixed(1)} <span>({n})</span></> : <span>No ratings</span>}
                </button>
               </p>
               <p className="menu-item__desc">{item.desc ?? 'Campus food, found fast.'}</p>
               <p className="menu-item__price"><Peso value={item.price} /></p>
            </div>

          {canOrder && !disabled && (
            <div className="menu-item__action">
              {qty > 0 ? (
               <div className="stepper" role="group" aria-label={`Quantity of ${item.name}`}>
                 <button
                  type="button"
                  className="stepper__btn"
                  onClick={() => setQty(item.id, qty - 1)}
                  aria-label={qty === 1 ? `Remove ${item.name} from cart` : `Remove one ${item.name}`}
                >
                <Icon name={qty === 1 ? 'trash' : 'minus'} size={16} />
                </button>
                <span className="stepper__count" aria-live="polite">{qty}</span>
                <button type="button" className="stepper__btn"
                  onClick={() => addItem(vendor.id, item)}
                  aria-label={`Add one ${item.name}`}>
                <Icon name="plus" size={16} />
                </button>
           </div>
           ) : (
          <button type="button" className="menu-item__add"
                onClick={() => addItem(vendor.id, item)}>
          <Icon name="plus" size={14} /> Add
          </button>
          )}
         </div>
         )}
       </li>
         )
        })}
        </ul>
        </div>
        ))}
      </section>

      {/* ---------- Order summary (pre-order vendors only) ---------- */}
        {preorderEnabled && (
          <aside className="store-aside">
            <div className="order-box card">
              <h3 className="order-box__title">Your Pre-Order</h3>
              {cartIsThisVendor && count > 0 ? (
           <>
          <ul className="order-box__lines">
              {Object.values(items).map(({ item, qty }) => (
              <li key={item.id}>
               <span className="order-box__name">{qty}x {item.name}</span>
               <span className="order-box__amt"><Peso value={item.price * qty} /></span>
              </li>
             ))}
          </ul>
           <div className="order-box__total">
             <span>TOTAL</span>
             <span><Peso value={total} /></span>
           </div>
           <button type="button" className="order-box__btn" onClick={() => navigate('/cart')}>
              Review Pre-Order
           </button>
           <p className="order-box__note">Cash on Pickup · No Online Payment</p>
           </>
          ) : (
                <div className="order-box__empty">
                  <Icon name="cart" size={28} className="order-box__empty-icon" />
                  <p>Your cart is empty. Add items from the menu to start a pre-order.</p>
                </div>
              )}
            </div>

          </aside>
        )}
      </div>

      {/* ---------- Reviews pop-up (store) ---------- */}
      <ReviewsModal
        open={reviewsOpen}
        onClose={() => setReviewsOpen(false)}
        vendor={vendor}
        reviews={reviews}
        canRate={canRate}                                 
        orderedAt={storeOrder?.placedAt}                  
        orderedPrefix="You ordered here on"              
        emptyOrderedText="No one has reviewed this store yet. Tell other students how your order was." 
        onRate={(n) => { setRateStart(n || 0); setReviewsOpen(false); setRateStore(true) }} 
        onOrder={() =>
          document.querySelector('.store-menu')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }
      />

      {/* [CHANGE] NEW: Reviews pop-up for a single menu item (same design as the store pop-up) */}
      <ReviewsModal
        open={!!itemModal}
        onClose={() => setItemModal(null)}
        vendor={vendor}
        title={itemModal?.name}
        subtitle={`Reviews · ${vendor.name}`}
        reviews={itemModal ? itemReviews[itemModal.id] || [] : []}
        rating={itemModal ? ratingOf(itemModal.id).avg : 0}
        ratingCount={itemModal ? ratingOf(itemModal.id).n : 0}
        canRate={!!itemModal && orderedItemIds.has(itemModal.id)}  // only customers who ordered THIS item
        orderedAt={itemModal ? orderedItemIds.get(itemModal.id)?.placedAt : null}  // [CHANGE] NEW: date for the empty-state chip
        rateLabel="Rate this item"
        orderLabel="Order this item"
        emptyText="Be the first to rate this item. You can leave a rating once you have ordered it from this stall."
        onRate={(n) => { setRateStart(n || 0); setRateItem(itemModal); setItemModal(null) }}  // [CHANGE] CHANGED: close the reviews pop-up and open the rating pop-up
        onOrder={() =>
          document.querySelector('.store-menu')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }
      />

      {/* [CHANGE] NEW: "Rate this store" pop-up (same design as the item one) */}
      <RateItemModal
        open={rateStore}
        onClose={() => { setRateStore(false); setReviewsOpen(true) }}
        item={{ name: vendor.name }}
        vendorName={vendor.locationArea}
        orderedAt={storeOrder?.placedAt}
        onSubmit={submitStoreRating}
        initialRating={rateStart}   // [CHANGE] NEW
        question="How was your order?"
        placeholder="How was the food and pickup?"
        footnote="Only students who picked up an order here can rate this store."
      />

      {/* [CHANGE] NEW: separate "Rate this item" pop-up (opens from the item reviews pop-up's button) */}
      <RateItemModal
        open={!!rateItem}
        onClose={() => { setItemModal(rateItem); setRateItem(null) }}
        item={rateItem}
        vendorName={vendor.name}
        orderedAt={rateItem ? orderedItemIds.get(rateItem.id)?.placedAt : null}
        onSubmit={submitItemRating}
        initialRating={rateStart}   // [CHANGE] NEW
      />

      {canOrder && cartIsThisVendor && count > 0 && (
              <button
        type="button"
        className="mobile-cartbar"
        onClick={() => navigate('/cart')}
        aria-label={`Review pre-order, ${count} item${count === 1 ? '' : 's'}, ${total} pesos`}
      >
      <span className="mobile-cartbar__count">{count}</span>
      <span className="mobile-cartbar__label">
        <strong>Review Pre-Order</strong>
        <small>{locationArea}</small>
      </span>
      <span className="mobile-cartbar__price">
       <Peso value={total} />
      </span>
    </button>
      )}
    </>
  )
}