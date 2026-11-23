import { lazy, Suspense, useCallback, useEffect, useMemo, useRef } from 'react'
import { MapContainer, Marker, Polyline, useMap, useMapEvents } from 'react-leaflet'
import L, { type LatLngTuple, type Map as LeafletMap } from 'leaflet'
import type { Map as GLMap } from 'maplibre-gl'
import { FOOD_LAYER_IDS } from '../mapStyle'
import { featureToPlace } from '../mapFeatures'
import type { Place, PlaceInfo, SharedPlace } from '../places'
import type { ThemeConfig } from '../themes'

// MapLibre is large, so load it in its own chunk after the app shell renders.
const VectorBasemap = lazy(() => import('./VectorBasemap'))

// Used until (or if) the browser shares a location: Hanoi centre (Hoàn Kiếm Lake).
const FALLBACK_CENTER: LatLngTuple = [21.0285, 105.8542]
const FALLBACK_ZOOM = 15 // restaurant data starts at this zoom
const LOCATED_ZOOM = 16

const meIcon = L.divIcon({
  className: 'me-marker',
  html: '<span class="me-pulse"></span><span class="me-dot"></span>',
  iconSize: [44, 44],
  iconAnchor: [22, 22],
})

const PIN_SVG = {
  wishlist:
    '<path d="M8 4.5h8v15l-4-2.7-4 2.7z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/>',
  visited:
    '<path d="m6.5 12.5 3.6 3.6 7.4-8.2" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
  new: '<path d="M12 7v10M7 12h10" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>',
  community:
    '<g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="9" cy="9" r="3"/><path d="M3.8 18.5c.4-2.8 2.4-4.4 5.2-4.4s4.8 1.6 5.2 4.4"/><circle cx="16.6" cy="9.4" r="2.3"/><path d="M16 14.2c2.4.1 4 1.5 4.3 4"/></g>',
}

function pinIcon(kind: keyof typeof PIN_SVG, selected: boolean) {
  return L.divIcon({
    className: `pin pin-${kind}${selected ? ' is-selected' : ''}`,
    html: `<span class="pin-body"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">${PIN_SVG[kind]}</svg></span>`,
    iconSize: [36, 44],
    iconAnchor: [18, 42],
  })
}

/** A food tour stop on the map: a numbered pin. */
export interface TourPin {
  placeId: string
  lat: number
  lng: number
  n: number
  status: 'pending' | 'done' | 'skipped'
  /** The stop you're heading to. */
  next: boolean
}

function tourIcon(pin: TourPin) {
  const label = pin.status === 'done' ? '✓' : pin.status === 'skipped' ? '–' : String(pin.n)
  return L.divIcon({
    className: `tour-pin tour-${pin.status}${pin.next ? ' is-next' : ''}`,
    html: `<span class="tour-pin-body">${label}</span>`,
    iconSize: [34, 34],
    iconAnchor: [17, 17],
  })
}

/** Shows every stop of a tour whenever `fitKey` changes (opening the planner or the tour). */
function FitTour({ pins, fitKey }: { pins: TourPin[]; fitKey: string }) {
  const map = useMap()
  const pinsRef = useRef(pins)
  pinsRef.current = pins
  useEffect(() => {
    const pts: LatLngTuple[] = pinsRef.current.map((p) => [p.lat, p.lng])
    if (!pts.length) return
    if (pts.length === 1) {
      map.flyTo(pts[0], Math.max(map.getZoom(), 16), { duration: 0.8 })
      return
    }
    // Leave room for the tour panel at the bottom of the screen.
    const panel = Math.round(map.getSize().y * 0.6)
    map.flyToBounds(L.latLngBounds(pts), { paddingTopLeft: [40, 110], paddingBottomRight: [40, panel], maxZoom: 17, duration: 0.8 })
    // Only when asked (fitKey), not on every check-in: the pins are read from a ref.
  }, [map, fitKey])
  return null
}

export interface FocusRequest {
  lat: number
  lng: number
  zoom?: number
  /** Changes whenever a new fly-to is requested, even to the same spot. */
  key: number
}

function Interactions({
  glRef,
  onPickFeature,
  onLongPress,
  onBackgroundClick,
}: {
  glRef: React.RefObject<GLMap | null>
  onPickFeature: (place: PlaceInfo) => void
  onLongPress: (lat: number, lng: number) => void
  onBackgroundClick: () => void
}) {
  useMapEvents({
    click(e) {
      const gl = glRef.current
      if (gl) {
        const p = gl.project([e.latlng.lng, e.latlng.lat])
        const pad = 14
        const layers = FOOD_LAYER_IDS.filter((id) => gl.getLayer(id))
        const hits = layers.length
          ? gl.queryRenderedFeatures(
              [
                [p.x - pad, p.y - pad],
                [p.x + pad, p.y + pad],
              ],
              { layers },
            )
          : []
        // Closest named feature to the tap.
        const best = hits
          .map(featureToPlace)
          .filter((x): x is PlaceInfo => x !== null)
          .sort(
            (a, b) =>
              e.latlng.distanceTo([a.lat, a.lng]) - e.latlng.distanceTo([b.lat, b.lng]),
          )[0]
        if (best) {
          onPickFeature(best)
          return
        }
      }
      onBackgroundClick()
    },
    contextmenu(e) {
      e.originalEvent.preventDefault()
      onLongPress(e.latlng.lat, e.latlng.lng)
    },
  })
  return null
}

function FlyTo({ position, focus }: { position: LatLngTuple | null; focus: FocusRequest | null }) {
  const map = useMap()
  const last = useRef<LatLngTuple | null>(null)
  useEffect(() => {
    if (position && position !== last.current) {
      last.current = position
      map.flyTo(position, Math.max(map.getZoom(), LOCATED_ZOOM), { duration: 1.1, easeLinearity: 0.2 })
    }
  }, [map, position])
  useEffect(() => {
    if (!focus) return
    map.flyTo([focus.lat, focus.lng], Math.max(map.getZoom(), focus.zoom ?? 17), { duration: 0.9 })
  }, [map, focus])
  return null
}

function Ready({ onMap }: { onMap: (map: LeafletMap) => void }) {
  const map = useMap()
  useEffect(() => {
    onMap(map)
  }, [map, onMap])
  return null
}

interface Props {
  theme: ThemeConfig
  showFood: boolean
  position: LatLngTuple | null
  places: Place[]
  selectedId: string | null
  /** An unsaved place being looked at (tapped restaurant, search result, dropped pin). */
  candidate: PlaceInfo | null
  /** Places other people added from Google Maps links (not already in your places). */
  community: SharedPlace[]
  selectedCommunityId: string | null
  focus: FocusRequest | null
  onSelectPlace: (id: string) => void
  onSelectCommunity: (id: string) => void
  onPickFeature: (place: PlaceInfo) => void
  onLongPress: (lat: number, lng: number) => void
  onBackgroundClick: () => void
  onMap: (map: LeafletMap) => void
  onGL?: (gl: GLMap | null) => void
  /** A food tour being planned or run: numbered pins joined in order (the other pins are hidden). */
  tour?: { pins: TourPin[]; fitKey: string; onSelect?: (placeId: string) => void } | null
}

export default function MapView({
  theme,
  showFood,
  position,
  places,
  selectedId,
  candidate,
  community,
  selectedCommunityId,
  focus,
  onSelectPlace,
  onSelectCommunity,
  onPickFeature,
  onLongPress,
  onBackgroundClick,
  onMap,
  onGL,
  tour,
}: Props) {
  const glRef = useRef<GLMap | null>(null)
  const onGLReady = useCallback((gl: GLMap | null) => {
    glRef.current = gl
    onGL?.(gl)
  }, [onGL])

  const icons = useMemo(
    () => ({
      wishlist: pinIcon('wishlist', false),
      visited: pinIcon('visited', false),
      wishlistSel: pinIcon('wishlist', true),
      visitedSel: pinIcon('visited', true),
      new: pinIcon('new', true),
      community: pinIcon('community', false),
      communitySel: pinIcon('community', true),
    }),
    [],
  )

  return (
    <MapContainer
      className="map"
      center={position ?? FALLBACK_CENTER}
      zoom={position ? LOCATED_ZOOM : FALLBACK_ZOOM}
      zoomControl={false}
      zoomSnap={0.25}
      zoomDelta={0.5}
      wheelPxPerZoomLevel={90}
      maxZoom={19}
      minZoom={3}
      tapHold
      attributionControl
    >
      <Suspense fallback={null}>
        <VectorBasemap theme={theme} showFood={showFood} onReady={onGLReady} />
      </Suspense>
      {places.map((p) => (
        <Marker
          key={p.id}
          position={[p.lat, p.lng]}
          icon={p.id === selectedId ? icons[`${p.status}Sel`] : icons[p.status]}
          zIndexOffset={p.id === selectedId ? 1000 : 0}
          title={p.name}
          eventHandlers={{ click: () => onSelectPlace(p.id) }}
        />
      ))}
      {community.map((s) => (
        <Marker
          key={`c-${s.id}`}
          position={[s.lat, s.lng]}
          icon={s.id === selectedCommunityId ? icons.communitySel : icons.community}
          zIndexOffset={s.id === selectedCommunityId ? 1000 : -100}
          title={`${s.name} · added by ${s.addedByName}`}
          eventHandlers={{ click: () => onSelectCommunity(s.id) }}
        />
      ))}
      {tour && tour.pins.length > 1 && (
        <Polyline
          positions={tour.pins.map((p) => [p.lat, p.lng] as LatLngTuple)}
          pathOptions={{ className: 'tour-line', weight: 3, dashArray: '6 8', interactive: false }}
        />
      )}
      {tour?.pins.map((p) => (
        <Marker
          key={`t-${p.placeId}`}
          position={[p.lat, p.lng]}
          icon={tourIcon(p)}
          zIndexOffset={p.next ? 1500 : p.status === 'pending' ? 1200 : 1100}
          interactive={Boolean(tour.onSelect)}
          eventHandlers={tour.onSelect ? { click: () => tour.onSelect?.(p.placeId) } : undefined}
        />
      ))}
      {tour && <FitTour pins={tour.pins} fitKey={tour.fitKey} />}
      {candidate && (
        <Marker position={[candidate.lat, candidate.lng]} icon={icons.new} zIndexOffset={2000} interactive={false} />
      )}
      {position && <Marker position={position} icon={meIcon} interactive={false} keyboard={false} />}
      <Interactions
        glRef={glRef}
        onPickFeature={onPickFeature}
        onLongPress={onLongPress}
        onBackgroundClick={onBackgroundClick}
      />
      <FlyTo position={position} focus={focus} />
      <Ready onMap={onMap} />
    </MapContainer>
  )
}
