import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { LatLngTuple, Map as LeafletMap } from 'leaflet'
import type { Map as GLMap } from 'maplibre-gl'
import MapView, { type FocusRequest, type TourPin } from './components/MapView'
import PlaceSheet from './components/PlaceSheet'
import SearchBox from './components/SearchBox'
import AppMenu from './components/AppMenu'
import ListManager from './components/ListManager'
import ListSwitcher from './components/ListSwitcher'
import PlacesView from './components/PlacesView'
import ToursView from './components/ToursView'
import TourPlanner from './components/TourPlanner'
import TourRunner from './components/TourRunner'
import TourSummary from './components/TourSummary'
import { BookmarkIcon, ImportIcon, LocateIcon, MapIcon, RouteIcon } from './components/Icons'
import { googlePlaceInfo, matchGooglePlace, resolveGoogleLink, type GoogleLink } from './gmaps'
import { searchLoadedFood } from './mapFeatures'
import { geocode, lookupPlace, reverseGeocode } from './osm'
import {
  MINE,
  SUGGESTED_TAGS,
  displayName,
  newId,
  infoOf,
  normalizeTag,
  isSharedCopy,
  samePlace,
  usePlaces,
  type Place,
  type PlaceInfo,
  type PlaceStatus,
  type Scope,
  type SharedPlace,
} from './places'
import { THEMES, isThemeId, loadTheme, saveTheme, type ThemeId } from './themes'
import { defaultTourName, nextStop, optimizeStops, type Tour, type TourStop } from './tour'

type Filter = 'all' | 'wishlist' | 'visited'

type Selection =
  /** `pending` is shown until the just-saved place arrives from storage, so the sheet doesn't blink. */
  | { type: 'saved'; id: string; pending?: Place }
  | { type: 'candidate'; info: PlaceInfo; custom: boolean }
  | { type: 'community'; id: string }
  | null

/** A venue kind suggests a broad tag. */
const KIND_TAGS: Record<string, string> = {
  restaurant: 'food',
  'fast food': 'food',
  'food court': 'food',
  café: 'coffee',
  bar: 'drinks',
  pub: 'drinks',
  beer: 'drinks',
  'beer garden': 'drinks',
  'ice cream': 'dessert',
  bakery: 'dessert',
}

/** The plain place details of a community place, linked to it, ready to save. */
function sharedInfo(s: SharedPlace): PlaceInfo {
  const { name, lat, lng, osmId, kind, cuisine, address, openingHours, googleUrl, googleId } = s
  return { name, lat, lng, osmId, kind, cuisine, address, openingHours, googleUrl, googleId, sharedId: s.id, source: 'google' }
}

export default function App() {
  const [themeId, setThemeId] = useState<ThemeId>(loadTheme)
  const [filter, setFilter] = useState<Filter>('all')
  const [position, setPosition] = useState<LatLngTuple | null>(null)
  const [locating, setLocating] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [selection, setSelection] = useState<Selection>(null)
  const [loadingDetails, setLoadingDetails] = useState(false)
  const [focus, setFocus] = useState<FocusRequest | null>(null)
  const mapRef = useRef<LeafletMap | null>(null)
  const glRef = useRef<GLMap | null>(null)
  const detailsAbort = useRef<AbortController | null>(null)
  const {
    places,
    placesIn,
    scope,
    setScope,
    lists,
    createList,
    updateList,
    inviteToList,
    leaveList,
    deleteList,
    save,
    update,
    remove,
    setReview,
    setTags,
    allTags,
    prefs,
    savePrefs,
    community,
    renameShared,
    removeShared,
    toursIn,
    putTour,
    patchStop,
    deleteTour,
    cloud,
    message,
    clearMessage,
  } = usePlaces()
  // Signed in, the theme follows your account: use the saved one, or save this device's if there's none yet.
  useEffect(() => {
    if (prefs === undefined) return
    if (prefs && isThemeId(prefs.theme)) setThemeId(prefs.theme)
    else savePrefs({ theme: themeId })
    // Only when the account's settings arrive or change, not on every local theme change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefs])

  const pickTheme = (id: ThemeId) => {
    setThemeId(id)
    if (cloud.user) savePrefs({ theme: id })
  }

  /** Bottom tabs: the map, or the "My Places" list. */
  const [view, setView] = useState<'map' | 'list'>('map')
  /** The list manager dialog: 'new', a list id, or closed. */
  const [managing, setManaging] = useState<string | null>(null)
  const theme = THEMES[themeId]

  useEffect(() => {
    document.documentElement.dataset.theme = themeId
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.themeColor)
    saveTheme(themeId)
  }, [themeId, theme.themeColor])

  const locate = useCallback((quiet = false) => {
    if (!('geolocation' in navigator)) {
      if (!quiet) setNotice('Location isn’t available in this browser.')
      return
    }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setPosition([pos.coords.latitude, pos.coords.longitude])
        setLocating(false)
        setNotice(null)
      },
      (err) => {
        setLocating(false)
        if (!quiet || err.code !== err.PERMISSION_DENIED) {
          setNotice(
            err.code === err.PERMISSION_DENIED
              ? 'Location permission is off. Enable it in your browser to center the map on you.'
              : 'Couldn’t find your location. Try again in a moment.',
          )
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    )
  }, [])

  useEffect(() => locate(true), [locate])

  // Messages from the places store (sync, migration, errors) show as toasts.
  useEffect(() => {
    if (!message) return
    setNotice(message)
    clearMessage()
  }, [message, clearMessage])

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 4500)
    return () => clearTimeout(t)
  }, [notice])

  const counts = useMemo(
    () => ({
      all: places.length,
      wishlist: places.filter((p) => p.status === 'wishlist').length,
      visited: places.filter((p) => p.status === 'visited').length,
    }),
    [places],
  )
  const visiblePlaces = useMemo(
    () => (filter === 'all' ? places : places.filter((p) => p.status === filter)),
    [places, filter],
  )

  // Community places you already have are shown as your own pins instead.
  const visibleCommunity = useMemo(
    () => (filter === 'all' ? community.filter((s) => !places.some((p) => isSharedCopy(p, s))) : []),
    [community, places, filter],
  )

  const selectedPlace =
    selection?.type === 'saved' ? (places.find((p) => p.id === selection.id) ?? selection.pending) : undefined
  const candidate = selection?.type === 'candidate' ? selection.info : null
  useEffect(() => {
    if (selection?.type === 'saved' && selection.pending && places.some((p) => p.id === selection.id)) {
      setSelection({ type: 'saved', id: selection.id })
    }
  }, [selection, places])
  const selectedShared = selection?.type === 'community' ? community.find((s) => s.id === selection.id) : undefined
  // The community place behind whatever is shown, for "added by" and the adder's controls.
  const sheetShared =
    selectedShared ??
    (selectedPlace?.sharedId ? community.find((s) => s.id === selectedPlace.sharedId) : undefined)

  /** Show an unsaved place; fill in cuisine/address/hours in the background. */
  const showCandidate = useCallback(
    (info: PlaceInfo, custom = false) => {
      detailsAbort.current?.abort()
      const already = places.find((p) => samePlace(info, p))
      if (already) {
        setSelection({ type: 'saved', id: already.id })
        return
      }
      const shared = community.find((s) => samePlace(info, s))
      if (shared) {
        setSelection({ type: 'community', id: shared.id })
        return
      }
      setSelection({ type: 'candidate', info, custom })
      const needsDetails = custom ? !info.address : info.osmId && !(info.cuisine || info.address)
      if (!needsDetails) {
        setLoadingDetails(false)
        return
      }
      const ctrl = new AbortController()
      detailsAbort.current = ctrl
      setLoadingDetails(true)
      const fetchDetails: Promise<Partial<PlaceInfo> | null> = custom
        ? reverseGeocode(info.lat, info.lng, ctrl.signal).then((address) => (address ? { address } : null))
        : lookupPlace(info.osmId!, ctrl.signal).then((d) =>
            d ? { cuisine: d.cuisine, address: d.address, openingHours: d.openingHours, kind: info.kind ?? d.kind } : null,
          )
      fetchDetails
        .then((extra) => {
          if (!extra || ctrl.signal.aborted) return
          setSelection((sel) =>
            sel?.type === 'candidate' && sel.info === info ? { ...sel, info: { ...info, ...extra } } : sel,
          )
        })
        .catch(() => {})
        .finally(() => {
          if (detailsAbort.current === ctrl) setLoadingDetails(false)
        })
    },
    [places, community],
  )

  const closeSheet = useCallback(() => {
    detailsAbort.current?.abort()
    setLoadingDetails(false)
    setSelection(null)
  }, [])

  const listLabel = (s: Scope) => (s === MINE ? 'My places' : (lists.find((l) => l.id === s)?.name ?? 'Shared list'))

  // Where the card saves to: the list on screen unless you pick another one ("Save to…").
  const [target, setTarget] = useState<Scope>(scope)
  const selKey =
    selection?.type === 'candidate' ? `c:${selection.info.lat},${selection.info.lng}` : `${selection?.type}:${selection?.id}`
  useEffect(() => setTarget(scope), [selKey, scope])

  const sheetInfo: PlaceInfo | null = selectedPlace ?? candidate ?? (selectedShared ? sharedInfo(selectedShared) : null)
  // The place as saved in the target, if it's there.
  const targetSaved: Place | undefined =
    !sheetInfo
      ? undefined
      : target === scope && selectedPlace
        ? selectedPlace
        : placesIn(target).find(
            (p) => samePlace(sheetInfo, p) || (sheetInfo.sharedId !== undefined && p.sharedId === sheetInfo.sharedId),
          )

  const handleSave = (status: PlaceStatus, name: string) => {
    if (!sheetInfo) return
    const info = { ...infoOf(sheetInfo), name: name || sheetInfo.name }
    const inList = target === MINE ? '' : ` in “${listLabel(target)}”`
    if (targetSaved) {
      save(target, info, status, targetSaved.id)
      setNotice(status === 'visited' ? `Marked ${info.name} as visited${inList}` : `Moved ${info.name} to the wishlist${inList}`)
      return
    }
    const saved = save(target, info, status)
    if (target === scope) {
      setSelection({ type: 'saved', id: saved.id, pending: saved })
      if (filter !== 'all' && filter !== status) setFilter('all')
    }
    const done = status === 'visited' ? `Saved ${info.name} as visited` : `Added ${info.name} to ${inList ? 'the' : 'your'} wishlist`
    setNotice(
      target === MINE && cloud.enabled && !cloud.user
        ? `${done} on this device. Sign in from the menu ↗ to keep it in your account.`
        : done + inList,
    )
  }

  const handleRemove = () => {
    if (!targetSaved) return
    remove(target, targetSaved.id)
    setNotice(`Removed ${targetSaved.name}${target === MINE ? '' : ` from “${listLabel(target)}”`}`)
    // Keep it on screen as an unsaved place so a mis-tap is easy to undo.
    if (target === scope && selectedPlace) setSelection({ type: 'candidate', info: infoOf(selectedPlace), custom: false })
  }

  // Saved places from search/map get details filled in lazily if they were saved before details loaded.
  useEffect(() => {
    if (!selectedPlace?.osmId || selectedPlace.cuisine || selectedPlace.address) return
    const ctrl = new AbortController()
    lookupPlace(selectedPlace.osmId, ctrl.signal)
      .then((d) => d && update(scope, selectedPlace.id, { cuisine: d.cuisine, address: d.address, openingHours: d.openingHours }))
      .catch(() => {})
    return () => ctrl.abort()
  }, [selectedPlace, update, scope])

  const getView = useCallback(() => {
    const b = mapRef.current?.getBounds()
    return b ? { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() } : null
  }, [])

  const onMap = useCallback((m: LeafletMap) => {
    mapRef.current = m
  }, [])

  const onGL = useCallback((gl: GLMap | null) => {
    glRef.current = gl
    if (import.meta.env.DEV) Object.assign(window, { __gl: gl }) // handy for debugging in the console
  }, [])

  const searchNearby = useCallback(
    (query: string) => (glRef.current ? searchLoadedFood(glRef.current, query) : []),
    [],
  )

  const flyTo = (lat: number, lng: number) => setFocus({ lat, lng, zoom: 17, key: Date.now() })

  const linkAbort = useRef<AbortController | null>(null)
  const selectionRef = useRef(selection)
  selectionRef.current = selection

  /** Paste a Google Maps link -> pin on the map + save card, matched to OSM when possible. */
  const openGoogleLink = async (pasted: GoogleLink) => {
    linkAbort.current?.abort()
    const ctrl = new AbortController()
    linkAbort.current = ctrl
    const view = getView() ?? { west: 105.78, south: 20.98, east: 105.9, north: 21.07 } // Hanoi
    try {
      if (pasted.kind === 'short') setNotice('Opening Google Maps link…')
      const link = await resolveGoogleLink(pasted, ctrl.signal)
      if (ctrl.signal.aborted) return
      let pin = link.kind === 'full' ? googlePlaceInfo(link) : null

      // Links shared from the Google Maps app usually carry "Name, Address" but no coordinates:
      // find the address, then look for the restaurant there.
      if (!pin && link.kind === 'full' && link.address) {
        setNotice(`Looking up “${link.name ?? link.address}”…`)
        const center = mapRef.current?.getCenter()
        const spot = await geocode(link.address, center ? { lat: center.lat, lng: center.lng } : null, ctrl.signal)
        if (ctrl.signal.aborted) return
        if (spot) {
          pin = {
            name: link.name ?? '',
            lat: spot.lat,
            lng: spot.lng,
            address: link.address,
            source: 'google',
            googleUrl: link.url,
            googleId: link.googleId,
          }
        }
      }

      if (pin) {
        // Show the pin straight away; upgrade to the OpenStreetMap place if we find it.
        setNotice(null)
        showCandidate(pin, true)
        flyTo(pin.lat, pin.lng)
        if (!pin.name) return
        // The pin is already usable; finding the OpenStreetMap place (for hours etc.) is a bonus.
        const match = await matchGooglePlace(pin.name, pin, view, ctrl.signal).catch(() => null)
        const sel = selectionRef.current
        const stillShowing = sel?.type === 'candidate' && sel.info.googleUrl === pin.googleUrl
        if (match && stillShowing && !ctrl.signal.aborted) {
          showCandidate({ ...match, name: pin.name, source: 'google', googleUrl: pin.googleUrl, googleId: pin.googleId })
        }
        return
      }

      const name = link.name
      if (!name) {
        setNotice('Couldn’t open that link. Paste the whole text from Google Maps’ Share button, or open the link and copy the full address.')
        return
      }
      setNotice(`Looking up “${name}”…`)
      const match = await matchGooglePlace(name, null, view, ctrl.signal)
      if (ctrl.signal.aborted) return
      if (!match) {
        setNotice(`Couldn’t find “${name}” on the map. Long-press its spot to add it yourself.`)
        return
      }
      setNotice(null)
      showCandidate({ ...match, source: 'google', googleUrl: link.url, googleId: link.kind === 'full' ? link.googleId : undefined })
      flyTo(match.lat, match.lng)
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setNotice('Couldn’t look up that place. Check your connection and try again.')
    }
  }

  const sheetPlace = targetSaved ?? (sheetInfo && (sheetInfo === candidate ? candidate : infoOf(sheetInfo)))
  // Your rating/review: private in your places; in a shared list, yours plus the other members'.
  const uid = cloud.user?.uid
  const myListReview = uid && target !== MINE ? targetSaved?.reviews?.[uid] : undefined
  const sheetReview =
    targetSaved && (target === MINE || uid)
      ? {
          mine:
            target === MINE
              ? { rating: targetSaved.rating, text: targetSaved.review }
              : { rating: myListReview?.rating, text: myListReview?.text },
          others:
            target === MINE
              ? undefined
              : Object.entries(targetSaved.reviews ?? {})
                  .filter(([id]) => id !== uid)
                  .sort(([, a], [, b]) => b.at - a.at)
                  .map(([, r]) => ({ name: r.name ?? 'Someone', rating: r.rating, text: r.text })),
          onChange: (r: { rating: number; text?: string } | null) => setReview(target, targetSaved.id, r),
        }
      : undefined
  const switcher = cloud.user && (
    <ListSwitcher
      lists={lists}
      scope={scope}
      uid={cloud.user.uid}
      onScope={(s) => {
        setScope(s)
        closeSheet()
      }}
      onNew={() => setManaging('new')}
      onManage={setManaging}
    />
  )

  const openFromList = (id: string) => {
    const p = places.find((x) => x.id === id)
    if (!p) return
    setView('map')
    if (filter !== 'all' && filter !== p.status) setFilter('all')
    setSelection({ type: 'saved', id })
    flyTo(p.lat, p.lng)
  }

  // Tag suggestions: from the place's cuisine and kind first, then the tags you use, then defaults.
  const tagSuggestions = useMemo(() => {
    const fromPlace = [
      ...(targetSaved?.cuisine ?? '').split(/[·,;]/),
      KIND_TAGS[(targetSaved?.kind ?? '').toLowerCase()] ?? '',
    ].map(normalizeTag)
    return [...new Set([...fromPlace, ...allTags, ...SUGGESTED_TAGS].filter(Boolean))]
  }, [targetSaved?.cuisine, targetSaved?.kind, allTags])
  const sheetTagging =
    targetSaved && (target === MINE || uid)
      ? {
          suggestions: tagSuggestions,
          shared: target !== MINE,
          onChange: (tags: string[]) => setTags(target, targetSaved.id, tags),
        }
      : undefined

  const managedList = managing && managing !== 'new' ? lists.find((l) => l.id === managing) : undefined

  // ---------- Food tours (each belongs to the list on screen) ----------
  const [toursOpen, setToursOpen] = useState(false)
  /** The tour being planned (not saved until Save or Start). */
  const [plan, setPlan] = useState<Tour | null>(null)
  /** The tour shown in tour mode on the map. */
  const [runningId, setRunningId] = useState<string | null>(null)
  const [summaryId, setSummaryId] = useState<string | null>(null)
  const [tourUndo, setTourUndo] = useState<{ text: string; onUndo: () => void } | null>(null)
  const tours = toursIn(scope)
  const placeIds = useMemo(() => new Set(places.map((p) => p.id)), [places])
  const exists = useCallback((id: string) => placeIds.has(id), [placeIds])
  const running = runningId ? tours.find((t) => t.id === runningId) : undefined
  const activeTour = tours.find((t) => t.status === 'active')
  const summaryTour = summaryId ? tours.find((t) => t.id === summaryId) : undefined
  const here = position ? { lat: position[0], lng: position[1] } : null
  const tourOnMap = view === 'map' ? (plan ?? running ?? null) : null
  // Undo runs a few seconds later: it needs the newest places (a rating added meanwhile must stay).
  const latest = useRef({ save, places })
  latest.current = { save, places }

  // Tours belong to a list: switching lists leaves tour mode.
  useEffect(() => {
    setPlan(null)
    setRunningId(null)
    setSummaryId(null)
    setToursOpen(false)
  }, [scope])

  useEffect(() => {
    if (!tourUndo) return
    const t = setTimeout(() => setTourUndo(null), 5000)
    return () => clearTimeout(t)
  }, [tourUndo])

  const me = cloud.user ? { doneBy: cloud.user.uid, doneByName: displayName(cloud.user) } : {}

  const newTour = (ids: string[] = []): Tour => ({
    id: newId(),
    name: defaultTourName(),
    status: 'planned',
    mode: 'motorbike',
    stops: ids.map((placeId) => ({ placeId, status: 'pending' })),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...(cloud.user && scope !== MINE ? { createdBy: cloud.user.uid, createdByName: displayName(cloud.user) } : {}),
  })

  const openPlanner = (t: Tour) => {
    closeSheet()
    setToursOpen(false)
    setSummaryId(null)
    setRunningId(null)
    setView('map')
    setPlan(t)
  }

  const showTour = (id: string) => {
    closeSheet()
    setToursOpen(false)
    setPlan(null)
    setView('map')
    setRunningId(id)
  }

  const startTour = (t: Tour) => {
    const other = tours.find((x) => x.status === 'active' && x.id !== t.id)
    if (other) {
      if (!confirm(`“${other.name}” is still in progress. End it and start “${t.name}”?`)) return
      putTour(scope, { ...other, status: 'done', endedAt: Date.now() })
    }
    putTour(scope, { ...t, status: 'active', startedAt: Date.now(), ...(here ? { start: here } : {}) })
    showTour(t.id)
  }

  const openTour = (t: Tour) => {
    if (t.status === 'planned') openPlanner(t)
    else if (t.status === 'active') showTour(t.id)
    else setSummaryId(t.id)
  }

  /** Finishing the last stop that's left ends the tour. */
  const endIfLast = (t: Tour, placeId: string) =>
    t.stops.some((s) => s.placeId !== placeId && s.status === 'pending' && exists(s.placeId))
      ? undefined
      : { status: 'done' as const, endedAt: Date.now() }

  const reopen = (t: Tour, placeId: string, ended: boolean) =>
    patchStop(scope, t, { placeId, status: 'pending' }, ended ? { status: 'active', endedAt: undefined } : undefined)

  const checkIn = (t: Tour, stop: TourStop) => {
    const place = places.find((p) => p.id === stop.placeId)
    if (!place) return
    const end = endIfLast(t, stop.placeId)
    patchStop(scope, t, { ...stop, status: 'done', doneAt: Date.now(), ...me }, end)
    const wasWishlist = place.status === 'wishlist'
    if (wasWishlist) save(scope, infoOf(place), 'visited', place.id)
    const s = scope
    setTourUndo({
      text: `Ate at ${place.name}`,
      onUndo: () => {
        reopen(t, stop.placeId, Boolean(end))
        const now = latest.current.places.find((p) => p.id === place.id)
        if (wasWishlist && now) latest.current.save(s, infoOf(now), 'wishlist', now.id)
        setTourUndo(null)
      },
    })
    // Rate it while it's fresh: the place card has the stars.
    setSelection({ type: 'saved', id: place.id })
  }

  const skipStop = (t: Tour, stop: TourStop) => {
    const name = places.find((p) => p.id === stop.placeId)?.name ?? 'that place'
    const end = endIfLast(t, stop.placeId)
    patchStop(scope, t, { ...stop, status: 'skipped', doneAt: Date.now(), ...me }, end)
    setTourUndo({
      text: `Skipped ${name}`,
      onUndo: () => {
        reopen(t, stop.placeId, Boolean(end))
        setTourUndo(null)
      },
    })
  }

  const tourPins: TourPin[] = (() => {
    if (!tourOnMap) return []
    const byId = new Map(places.map((p) => [p.id, p]))
    const next = tourOnMap === running ? nextStop(running, exists) : undefined
    return tourOnMap.stops
      .filter((s) => byId.has(s.placeId))
      .map((s, i) => {
        const p = byId.get(s.placeId)!
        return { placeId: s.placeId, lat: p.lat, lng: p.lng, n: i + 1, status: plan ? 'pending' : s.status, next: s === next }
      })
  })()
  const tourMap = tourOnMap
    ? {
        pins: tourPins,
        fitKey: `${tourOnMap.id}:${plan ? `plan:${tourPins.length}` : 'run'}`,
        onSelect: plan ? undefined : (id: string) => setSelection({ type: 'saved', id }),
      }
    : null

  return (
    <div className="app">
      <main className="map-area">
        <div className="map-layer" inert={view !== 'map'}>
          <MapView
            theme={theme}
            showFood={filter === 'all' && !tourMap}
            position={position}
            places={tourMap ? [] : visiblePlaces}
            selectedId={selectedPlace?.id ?? null}
            candidate={candidate}
            community={tourMap ? [] : visibleCommunity}
            selectedCommunityId={selectedShared?.id ?? null}
            focus={focus}
            onSelectPlace={(id) => setSelection({ type: 'saved', id })}
            onSelectCommunity={(id) => setSelection({ type: 'community', id })}
            onPickFeature={(info) => !tourMap && showCandidate(info)}
            onLongPress={(lat, lng) => {
              if (!tourMap) showCandidate({ name: '', lat, lng, source: 'custom' }, true)
            }}
            onBackgroundClick={closeSheet}
            onMap={onMap}
            onGL={onGL}
            tour={tourMap}
          />
        </div>

        {view === 'map' && !tourMap && (
          <>

            <div className="top-overlay">
              <div className="top-row">
                <SearchBox
                  places={places}
                  getView={getView}
                  searchNearby={searchNearby}
                  onPickSaved={(id) => {
                    const p = places.find((x) => x.id === id)
                    if (!p) return
                    if (filter !== 'all' && filter !== p.status) setFilter('all')
                    setSelection({ type: 'saved', id })
                    flyTo(p.lat, p.lng)
                  }}
                  onPickResult={(r) => {
                    showCandidate(r)
                    flyTo(r.lat, r.lng)
                  }}
                  onGoogleLink={openGoogleLink}
                />
                <AppMenu theme={themeId} onTheme={pickTheme} cloud={cloud} placeCount={places.length} />
              </div>
              <div className="filter-row">
                {switcher}
                <div className="chips" role="tablist" aria-label="Filter places">
                  {(['all', 'wishlist', 'visited'] as const).map((f) => (
                    <button
                      key={f}
                      role="tab"
                      aria-selected={filter === f}
                      className={`chip chip-${f}`}
                      onClick={() => setFilter(f)}
                    >
                      {f !== 'all' && <span className="dot" aria-hidden />}
                      {{ all: 'All', wishlist: 'Wishlist', visited: 'Visited' }[f]}
                      {f !== 'all' && counts[f] > 0 && <span className="chip-count">{counts[f]}</span>}
                    </button>
                  ))}
                </div>
              </div>
              {activeTour && (
                <button className="tour-resume" onClick={() => showTour(activeTour.id)}>
                  <RouteIcon size={16} />
                  <span>
                    Tour in progress: <strong>{activeTour.name}</strong>
                  </span>
                  <span className="tour-resume-go">Resume</span>
                </button>
              )}
            </div>

            {!sheetPlace && (
              <button
                className={`icon-btn locate-btn${locating ? ' is-locating' : ''}`}
                aria-label="Show my location"
                onClick={() => locate()}
              >
                <LocateIcon />
              </button>
            )}

            {!sheetPlace && places.length === 0 && !notice && (
              <div className="hint" role="note">
                {scope === MINE
                  ? 'Tap a restaurant dot to save it, or long-press anywhere to add your own spot.'
                  : `Nothing in “${listLabel(scope)}” yet. Tap a restaurant dot to add it for everyone in the list.`}
              </div>
            )}
          </>
        )}

        {plan && view === 'map' && (
          <TourPlanner
            draft={plan}
            places={places}
            position={here}
            onChange={setPlan}
            onSave={(t) => {
              putTour(scope, t)
              setPlan(null)
              setView('list')
              setToursOpen(true)
              setNotice(`Saved “${t.name}”`)
            }}
            onStart={startTour}
            onClose={() => {
              setPlan(null)
              setView('list')
              setToursOpen(true)
            }}
          />
        )}

        {running && !plan && view === 'map' && !sheetPlace && (
          <TourRunner
            tour={running}
            places={places}
            position={here}
            onCheckIn={(stop) => checkIn(running, stop)}
            onSkip={(stop) => skipStop(running, stop)}
            onOptimize={() =>
              putTour(scope, {
                ...running,
                stops: optimizeStops(running.stops, (id) => places.find((p) => p.id === id), here ?? undefined),
              })
            }
            onOpenPlace={(id) => {
              setSelection({ type: 'saved', id })
              const p = places.find((x) => x.id === id)
              if (p) flyTo(p.lat, p.lng)
            }}
            onEnd={() => {
              putTour(scope, { ...running, status: 'done', endedAt: Date.now() })
              setSummaryId(running.id)
            }}
            onSummary={() => setSummaryId(running.id)}
            onExit={() => setRunningId(null)}
          />
        )}

        {sheetPlace && (
          <PlaceSheet
            place={sheetPlace}
            custom={selection?.type === 'candidate' && selection.custom}
            loadingDetails={loadingDetails}
            community={
              sheetShared && {
                addedByName: sheetShared.addedByName,
                mine: sheetShared.addedBy === cloud.user?.uid,
                onRename: (name) => renameShared(sheetShared.id, name),
                onRemove: () => {
                  removeShared(sheetShared.id)
                  setNotice(`Removed ${sheetShared.name} from community places`)
                  if (selection?.type === 'community') setSelection(null)
                },
              }
            }
            targets={cloud.user && lists.length ? [MINE, ...lists.map((l) => l.id)].map((id) => ({ id, label: listLabel(id) })) : undefined}
            target={target}
            onTarget={setTarget}
            review={sheetReview}
            tagging={sheetTagging}
            onSave={handleSave}
            onRemove={handleRemove}
            onClose={closeSheet}
          />
        )}

        {view === 'list' && (
          <PlacesView
            title={listLabel(scope)}
            places={places}
            shared={scope !== MINE}
            filter={filter}
            onFilter={setFilter}
            switcher={switcher}
            onOpen={openFromList}
            extra={
              (scope === MINE || cloud.user) && (
                <button className="chip tours-chip" onClick={() => setToursOpen(true)}>
                  <RouteIcon size={16} />
                  Food tours
                  {activeTour ? <span className="chip-count">1 in progress</span> : tours.length > 0 && <span className="chip-count">{tours.length}</span>}
                </button>
              )
            }
          />
        )}

        {toursOpen && view === 'list' && (
          <ToursView
            title={listLabel(scope)}
            tours={tours}
            exists={exists}
            canPlan={places.length > 0}
            onNew={() => openPlanner(newTour())}
            onOpen={openTour}
            onDelete={(t) => {
              deleteTour(scope, t.id)
              if (runningId === t.id) setRunningId(null)
            }}
            onClose={() => setToursOpen(false)}
          />
        )}

        {summaryTour && (
          <TourSummary
            tour={summaryTour}
            places={places}
            uid={cloud.user?.uid}
            shared={scope !== MINE}
            onPlanAgain={(ids) => {
              setSummaryId(null)
              openPlanner(newTour(ids))
            }}
            onClose={() => setSummaryId(null)}
          />
        )}

        {managing && cloud.user && (managing === 'new' || managedList) && (
          <ListManager
            list={managedList ?? null}
            user={cloud.user}
            onCreate={(name, emails, membersCanInvite) => {
              createList(name, emails, membersCanInvite)
              setNotice(`Created “${name}”. Places you save now go to this list.`)
            }}
            onSave={updateList}
            onInvite={(id, emails) => {
              inviteToList(id, emails)
              setNotice(`Invited ${emails.length === 1 ? emails[0] : `${emails.length} people`} to “${listLabel(id)}”`)
            }}
            onLeave={(id) => {
              leaveList(id)
              setNotice(`Left “${listLabel(id)}”`)
            }}
            onDelete={(id) => {
              deleteList(id)
              setNotice(`Deleted “${listLabel(id)}”`)
            }}
            onClose={() => setManaging(null)}
          />
        )}

        {tourUndo && view === 'map' && (
          <div className="toast tour-undo above-sheet" role="status">
            <span>{tourUndo.text}</span>
            <button onClick={tourUndo.onUndo}>Undo</button>
          </div>
        )}

        {notice && !tourUndo && (
          <div className={`toast${sheetPlace || tourMap ? ' above-sheet' : ''}`} role="status">
            {notice}
          </div>
        )}
      </main>

      <nav className="tabbar" aria-label="Main">
        <button
          className={`tab${view === 'map' ? ' is-active' : ''}`}
          aria-current={view === 'map' ? 'page' : undefined}
          onClick={() => setView('map')}
        >
          <MapIcon />
          <span>Map</span>
        </button>
        <button
          className={`tab${view === 'list' ? ' is-active' : ''}`}
          aria-current={view === 'list' ? 'page' : undefined}
          onClick={() => {
            closeSheet()
            setView('list')
          }}
        >
          <BookmarkIcon />
          <span>My Places</span>
        </button>
        <button className="tab" disabled title="Coming soon">
          <ImportIcon />
          <span>Import</span>
        </button>
      </nav>
    </div>
  )
}
