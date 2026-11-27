import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from './AuthContext'

/* ------------------------------------------------------------------ */
/*  VendorContext: the ONE shared source of truth for stores + menus.  */
/*  Data is read from Supabase (vendors + menu_items + categories +    */
/*  location_areas). The DB uses snake_case; the UI uses camelCase, so  */
/*  this file is the ONE place that maps between the two.               */
/* ------------------------------------------------------------------ */

const VendorContext = createContext()

// "HH:MM" -> minutes since midnight (used to compare opening hours).
const toMin = (t) => {
  const [h, m] = String(t || '0:0').split(':').map(Number)
  return h * 60 + m
}

// [CHANGE] CHANGED: added an optional 4th argument `days` (7 booleans, Mon first). Old calls that pass only (open, close, date) still work and count as open every day.
// Same rules as the dashboard's isOpenNow: after midnight, an overnight shift (e.g. 22:00 to 02:00) still belongs to yesterday's day.
export const isOpenNow = (open, close, date = new Date(), days = null) => {
  const m = date.getHours() * 60 + date.getMinutes()
  const start = toMin(open)
  const end = toMin(close)
  const ok = (i) => !Array.isArray(days) || days.length !== 7 || !!days[i]
  const today = (date.getDay() + 6) % 7 // JS Sunday = 0 -> our Sunday = 6
  const yesterday = (today + 6) % 7
  if (start <= end) return ok(today) && m >= start && m < end
  return (ok(today) && m >= start) || (ok(yesterday) && m < end)
}

// snake_case menu_items row -> camelCase UI menu item.
const mapMenuItem = (r) => ({
  id: r.id,
  name: r.name,
  price: r.price,
  category: r.category,
  available: r.available,
  desc: r.description,
  image: r.image_url,
})

// snake_case vendors row (+ its grouped menu) -> camelCase UI vendor.
const mapVendor = (r, menu) => ({
  id: r.id,
  name: r.name,
  category: r.category,
  locationArea: r.location_area,
  description: r.description,
  hoursOpen: r.hours_open,
  hoursClose: r.hours_close,
  daysOpen: r.days_open, // [CHANGE] NEW: days the store is open (boolean[7], Mon first) read from the new days_open column; null for older stores
  rating: r.rating,
  reviews: r.review_count,
  phone: r.phone,
  gcashNumber: r.gcash_number,
  gcashName: r.gcash_name,
  approvalStatus: r.approval_status,
  preorderEnabled: r.preorder_enabled,
  coverTint: r.cover_tint,
  logo: r.logo_url,
  cover: r.cover_url,
  ownerId: r.owner_id,
  menu,
})

export function VendorProvider({ children }) {
  const { user } = useAuth()

  const [rawVendors, setRawVendors] = useState([]) // mapped vendors, WITHOUT the live isOpen
  const [categories, setCategories] = useState([])
  const [locationAreas, setLocationAreas] = useState([])
  const [loading, setLoading] = useState(true)

  // Fetch vendors + menu_items (both public SELECT), group items under their
  // vendor, and map snake->camel to the UI shape.
  const loadVendors = useCallback(async () => {
    const [vendorsRes, itemsRes] = await Promise.all([
      supabase.from('vendors').select('*'),
      supabase.from('menu_items').select('*'),
    ])
    if (vendorsRes.error) {
      console.error('Failed to load vendors:', vendorsRes.error)
      return
    }
    if (itemsRes.error) {
      console.error('Failed to load menu items:', itemsRes.error)
      return
    }
    const itemsByVendor = {}
    for (const row of itemsRes.data || []) {
      ;(itemsByVendor[row.vendor_id] ||= []).push(mapMenuItem(row))
    }
    const mapped = (vendorsRes.data || []).map((v) => mapVendor(v, itemsByVendor[v.id] || []))
    setRawVendors(mapped)
  }, [])

  // Fetch the category + location-area lookup tables.
  const loadLookups = useCallback(async () => {
    const [catsRes, areasRes] = await Promise.all([
      supabase.from('categories').select('*').order('sort_order'),
      supabase.from('location_areas').select('*').order('sort_order'),
    ])
    if (catsRes.error) console.error('Failed to load categories:', catsRes.error)
    else setCategories((catsRes.data || []).map((c) => ({ id: c.id, name: c.name, image: c.image })))

    if (areasRes.error) console.error('Failed to load location areas:', areasRes.error)
    else setLocationAreas((areasRes.data || []).map((a) => ({ id: a.id, name: a.name })))
  }, [])

  useEffect(() => {
    let active = true
    setLoading(true)
    Promise.all([loadVendors(), loadLookups()]).finally(() => {
      if (active) setLoading(false)
    })
    return () => {
      active = false
    }
  }, [loadVendors, loadLookups])

  // Which vendor the dashboard is editing: the store owned by the logged-in
  // vendor. Null when no owned store is found (Dashboard shows "Store not found").
  const currentVendorId = useMemo(
    () => rawVendors.find((v) => v.ownerId && v.ownerId === user?.id)?.id ?? null,
    [rawVendors, user?.id]
  )

  // Vendor ids the logged-in user has favourited (RLS scopes the rows to them).
  const [favoriteIds, setFavoriteIds] = useState([])
  useEffect(() => {
    if (!user?.id) {
      setFavoriteIds([])
      return
    }
    let active = true
    supabase
      .from('favorites')
      .select('vendor_id')
      .eq('student_id', user.id)
      .then(({ data, error }) => {
        if (!active) return
        if (error) console.error('Failed to load favorites:', error)
        else setFavoriteIds((data || []).map((f) => f.vendor_id))
      })
    return () => {
      active = false
    }
  }, [user?.id])

  // Add or remove a favourite in Supabase, then update local state.
  // Returns true on success so callers can react to a failed write.
  const setFavorite = useCallback(
    async (vendorId, on) => {
      if (!user?.id) return false
      const { error } = on
        ? await supabase.from('favorites').insert({ student_id: user.id, vendor_id: vendorId })
        : await supabase.from('favorites').delete().eq('student_id', user.id).eq('vendor_id', vendorId)
      // 23505 = already a favourite; the end state is what the user asked for.
      if (error && error.code !== '23505') {
        console.error('Failed to update favorite:', error)
        return false
      }
      setFavoriteIds((ids) => (on ? (ids.includes(vendorId) ? ids : [...ids, vendorId]) : ids.filter((i) => i !== vendorId)))
      return true
    },
    [user?.id]
  )

  // Re-check "open / closed" every minute so the status stays correct.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000)
    return () => clearInterval(t)
  }, [])

  // Vendors with a live `isOpen`, worked out from their opening hours.
  const vendors = useMemo(
    () =>
      rawVendors.map((v) => ({
        ...v,
        isOpen: isOpenNow(v.hoursOpen, v.hoursClose, new Date(now), v.daysOpen), // [CHANGE] CHANGED: pass the days open so a store is closed on its closed days
      })),
    [rawVendors, now]
  )

  // Student-facing list: only approved stores. Admin/owner reads return
  // non-approved rows too, so the public surfaces (directory, search, store
  // page) consume this filtered list instead of `vendors`.
  const publicVendors = useMemo(
    () => vendors.filter((v) => v.approvalStatus === 'approved'),
    [vendors]
  )

  // Find one vendor by id. PINNED INVARIANT (§2.5): bound to the FULL `vendors`
  // list, never `publicVendors`. The in-flight payment step resolves the
  // vendor's GCash details via getVendor even for a store suspended mid-flow.
  const getVendor = useCallback((id) => vendors.find((v) => v.id === id), [vendors])

  // Category id -> display name (falls back to the id).
  const categoryName = useCallback(
    (id) => categories.find((c) => c.id === id)?.name ?? id,
    [categories]
  )

  /* ---------- Edit functions (called by the vendor dashboard) ---------- */
  /* Each issues a Supabase write (camel->snake) then re-fetches the rows.   */
  /* owner_id / rating / review_count are NEVER sent from the client.        */

  // Store info: name, description, category, location, hours, phone, logo, cover.
  const updateVendorInfo = useCallback(
    async (id, info) => {
      const patch = {}
      if (info.name !== undefined) patch.name = info.name
      if (info.description !== undefined) patch.description = info.description
      if (info.category !== undefined) patch.category = info.category
      if (info.locationArea !== undefined) patch.location_area = info.locationArea
      if (info.hoursOpen !== undefined) patch.hours_open = info.hoursOpen
      if (info.hoursClose !== undefined) patch.hours_close = info.hoursClose
      if (info.daysOpen !== undefined) patch.days_open = info.daysOpen // [CHANGE] NEW: save the days open (this was missing, so days reset on refresh)
      if (info.phone !== undefined) patch.phone = info.phone
      if (info.gcashNumber !== undefined) patch.gcash_number = info.gcashNumber
      if (info.gcashName !== undefined) patch.gcash_name = info.gcashName
      if (info.logo !== undefined) patch.logo_url = info.logo
      if (info.cover !== undefined) patch.cover_url = info.cover

      const { error } = await supabase.from('vendors').update(patch).eq('id', id)
      if (error) {
        console.error('Failed to update vendor info:', error)
        return
      }
      await loadVendors()
    },
    [loadVendors]
  )

  // Pre-ordering on/off.
  const setPreorderEnabled = useCallback(
    async (id, on) => {
      const { error } = await supabase.from('vendors').update({ preorder_enabled: on }).eq('id', id)
      if (error) {
        console.error('Failed to update pre-order flag:', error)
        return
      }
      await loadVendors()
    },
    [loadVendors]
  )

  // Add a new menu item, or update it if the (vendor_id, id) already exists.
  const saveMenuItem = useCallback(
    async (id, item) => {
      const { error } = await supabase.from('menu_items').upsert({
        vendor_id: id,
        id: item.id,
        name: item.name,
        price: item.price,
        category: item.category,
        available: item.available,
        description: item.desc,
        image_url: item.image,
      })
      if (error) {
        console.error('Failed to save menu item:', error)
        return
      }
      await loadVendors()
    },
    [loadVendors]
  )

  // Sold out / available switch.
  const setItemAvailable = useCallback(
    async (id, itemId, available) => {
      const { error } = await supabase
        .from('menu_items')
        .update({ available })
        .eq('vendor_id', id)
        .eq('id', itemId)
      if (error) {
        console.error('Failed to update item availability:', error)
        return
      }
      await loadVendors()
    },
    [loadVendors]
  )

  // Remove a menu item.
  const deleteMenuItem = useCallback(
    async (id, itemId) => {
      const { error } = await supabase
        .from('menu_items')
        .delete()
        .eq('vendor_id', id)
        .eq('id', itemId)
      if (error) {
        console.error('Failed to delete menu item:', error)
        return
      }
      await loadVendors()
    },
    [loadVendors]
  )

  const value = useMemo(
    () => ({
      vendors,
      publicVendors,
      categories,
      locationAreas,
      categoryName,
      loading,
      currentVendorId,
      getVendor,
      favoriteIds,
      setFavorite,
      updateVendorInfo,
      setPreorderEnabled,
      saveMenuItem,
      setItemAvailable,
      deleteMenuItem,
    }),
    [
      vendors,
      publicVendors,
      categories,
      locationAreas,
      categoryName,
      loading,
      currentVendorId,
      getVendor,
      favoriteIds,
      setFavorite,
      updateVendorInfo,
      setPreorderEnabled,
      saveMenuItem,
      setItemAvailable,
      deleteMenuItem,
    ]
  )

  return (
    <VendorContext.Provider value={value}>
      {children}
    </VendorContext.Provider>
  )
}

export function useVendors() {
  const ctx = useContext(VendorContext)
  if (!ctx) throw new Error('useVendors must be used within VendorProvider')
  return ctx
}