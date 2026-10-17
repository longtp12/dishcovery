import { formatCuisine, formatKind, type PlaceInfo } from './places'

// Nominatim (OpenStreetMap's geocoder) is free but asks for at most 1 request/second
// and no search-as-you-type, so every call goes through this queue and search runs on submit.
const NOMINATIM = 'https://nominatim.openstreetmap.org'
let nextSlot = 0

async function nominatim<T>(path: string, params: Record<string, string>, signal?: AbortSignal): Promise<T> {
  const wait = Math.max(0, nextSlot - Date.now())
  nextSlot = Date.now() + wait + 1100
  if (wait) await new Promise((r) => setTimeout(r, wait))
  signal?.throwIfAborted()
  const url = `${NOMINATIM}/${path}?${new URLSearchParams({
    format: 'jsonv2',
    'accept-language': 'vi,en',
    ...params,
  })}`
  const res = await fetch(url, { signal })
  if (!res.ok) throw new Error(`Nominatim ${res.status}`)
  return res.json() as Promise<T>
}

interface NominatimResult {
  osm_type: 'node' | 'way' | 'relation'
  osm_id: number
  lat: string
  lon: string
  category?: string
  type?: string
  name?: string
  display_name: string
  address?: Record<string, string>
  extratags?: Record<string, string>
}

const FOOD_TYPES = new Set([
  'restaurant', 'fast_food', 'cafe', 'bar', 'pub', 'biergarten', 'ice_cream', 'food_court', 'bakery',
])

/** Street-level address from Nominatim's address parts, e.g. "13 Phố Lò Đúc, Hai Bà Trưng". */
function shortAddress(r: NominatimResult): string {
  const a = r.address ?? {}
  const street = [a.house_number, a.road ?? a.pedestrian ?? a.footway].filter(Boolean).join(' ')
  const area = a.suburb ?? a.quarter ?? a.city_district ?? a.neighbourhood
  const city = a.city ?? a.town ?? a.village ?? a.state
  const parts = [street, area, city].filter(Boolean)
  if (parts.length) return [...new Set(parts)].join(', ')
  return r.display_name.split(', ').slice(1, 4).join(', ')
}

function toPlaceInfo(r: NominatimResult, source: PlaceInfo['source']): PlaceInfo {
  const type = r.type ?? ''
  return {
    name: r.name || r.display_name.split(', ')[0],
    lat: Number(r.lat),
    lng: Number(r.lon),
    osmId: `${r.osm_type}/${r.osm_id}`,
    kind: FOOD_TYPES.has(type) ? formatKind(type) : formatKind(type || r.category),
    cuisine: formatCuisine(r.extratags?.cuisine),
    address: shortAddress(r),
    openingHours: r.extratags?.opening_hours,
    source,
  }
}

export interface SearchResult extends PlaceInfo {
  isFood: boolean
}

/** Search places by name or address, biased towards the current view. */
export async function searchPlaces(
  query: string,
  view: { west: number; south: number; east: number; north: number },
  signal?: AbortSignal,
  /** Only return results inside `view`. */
  bounded = false,
): Promise<SearchResult[]> {
  const results = await nominatim<NominatimResult[]>(
    'search',
    {
      q: query,
      limit: '8',
      addressdetails: '1',
      extratags: '1',
      viewbox: [view.west, view.north, view.east, view.south].join(','),
      ...(bounded ? { bounded: '1' } : {}),
    },
    signal,
  )
  return results.map((r) => ({ ...toPlaceInfo(r, 'search'), isFood: FOOD_TYPES.has(r.type ?? '') }))
}

/**
 * Coordinates for a street address ("13 P. Lò Đúc, Hai Bà Trưng, Hà Nội"). Uses Nominatim, and Photon
 * (another free OpenStreetMap geocoder) if Nominatim is unreachable or finds nothing.
 */
export async function geocode(
  address: string,
  near: { lat: number; lng: number } | null,
  signal?: AbortSignal,
): Promise<{ lat: number; lng: number } | null> {
  try {
    const [r] = await nominatim<NominatimResult[]>('search', { q: address, limit: '1' }, signal)
    if (r) return { lat: Number(r.lat), lng: Number(r.lon) }
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err
  }
  const params = new URLSearchParams({ q: address, limit: '1' })
  if (near) {
    params.set('lat', String(near.lat))
    params.set('lon', String(near.lng))
  }
  const res = await fetch(`https://photon.komoot.io/api/?${params}`, { signal })
  if (!res.ok) return null
  const data = (await res.json()) as { features?: { geometry?: { coordinates?: [number, number] } }[] }
  const c = data.features?.[0]?.geometry?.coordinates
  return c ? { lat: c[1], lng: c[0] } : null
}

/** Full details (cuisine, address, hours) for an OSM object like "node/123". */
export async function lookupPlace(osmId: string, signal?: AbortSignal): Promise<PlaceInfo | null> {
  const [type, id] = osmId.split('/')
  const code = { node: 'N', way: 'W', relation: 'R' }[type]
  if (!code) return null
  const [r] = await nominatim<NominatimResult[]>(
    'lookup',
    { osm_ids: `${code}${id}`, addressdetails: '1', extratags: '1' },
    signal,
  )
  return r ? toPlaceInfo(r, 'map') : null
}

/** Address for an arbitrary point (used when dropping a custom pin). */
export async function reverseGeocode(lat: number, lng: number, signal?: AbortSignal): Promise<string | undefined> {
  const r = await nominatim<NominatimResult & { error?: string }>(
    'reverse',
    { lat: String(lat), lon: String(lng), zoom: '18', addressdetails: '1' },
    signal,
  )
  return r.error ? undefined : shortAddress(r)
}

/** Google Maps link (no API key needed): searches by name + address, or exact coordinates. */
export function googleMapsUrl(p: Pick<PlaceInfo, 'name' | 'lat' | 'lng' | 'address' | 'googleUrl'>) {
  if (p.googleUrl) return p.googleUrl
  const query = p.name && p.address ? `${p.name}, ${p.address}` : `${p.lat},${p.lng}`
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`
}
