// Shared point-in-ring / boundary checks.
//
// Screen snapping (Geoman/MapLibre) works in Web Mercator, so a snapped point can
// lie on the projected segment but miss a lat/lng-straight edge check. Both the
// edge test and the ray-casting test therefore run in Mercator space, matching
// what the user sees and snaps to on the map.

export type LngLatTuple = readonly [number, number] // [lng, lat]
export interface LngLatObj {
  lat: number
  lng: number
}

export type LngLatLike = LngLatTuple | LngLatObj

const EARTH_RADIUS_M = 6378137

function toLngLat(p: LngLatLike): { lat: number; lng: number } {
  if ("lat" in p && "lng" in p) return { lat: p.lat, lng: p.lng }
  return { lng: p[0], lat: p[1] }
}

function mercX(lngDeg: number): number {
  return (lngDeg * Math.PI) / 180
}

function mercY(latDeg: number): number {
  const clamped = Math.max(-85.051129, Math.min(85.051129, latDeg))
  const lat = (clamped * Math.PI) / 180
  return Math.log(Math.tan(Math.PI / 4 + lat / 2))
}

function toMerc(p: LngLatLike): { x: number; y: number } {
  const { lat, lng } = toLngLat(p)
  return { x: mercX(lng), y: mercY(lat) }
}

/**
 * True when `point` lies on/near any ring edge (or vertex) within `epsilonM`.
 * Uses Web Mercator space to match screen-space snapping.
 */
export function pointOnRingEdge(
  point: LngLatLike,
  ring: readonly LngLatLike[],
  epsilonM = 25,
): boolean {
  if (ring.length < 2) return false
  const { x, y } = toMerc(point)
  const epsilon = epsilonM / EARTH_RADIUS_M // radians on the unit sphere

  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = toMerc(ring[i])
    const b = toMerc(ring[j])
    const xi = a.x
    const yi = a.y
    const xj = b.x
    const yj = b.y

    if (
      x < Math.min(xi, xj) - epsilon ||
      x > Math.max(xi, xj) + epsilon ||
      y < Math.min(yi, yj) - epsilon ||
      y > Math.max(yi, yj) + epsilon
    ) {
      continue
    }

    const dx = xj - xi
    const dy = yj - yi
    const lenSq = dx * dx + dy * dy
    if (lenSq === 0) {
      if ((x - xi) * (x - xi) + (y - yi) * (y - yi) <= epsilon * epsilon) return true
      continue
    }

    const cross = (x - xi) * dy - (y - yi) * dx
    if (cross * cross > epsilon * epsilon * lenSq) continue

    const t = ((x - xi) * dx + (y - yi) * dy) / lenSq
    const tMargin = epsilon / Math.sqrt(lenSq)
    if (t >= -tMargin && t <= 1 + tMargin) return true
  }

  return false
}

/**
 * Ray-casting point-in-ring test in Web Mercator space. Boundary points are
 * treated as inside. Ring coordinates may be [lng,lat] tuples or {lat,lng} objects.
 */
export function pointInRing(point: LngLatLike, ring: readonly LngLatLike[]): boolean {
  if (ring.length < 3) return false
  if (pointOnRingEdge(point, ring)) return true

  const { x, y } = toMerc(point)
  let inside = false

  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const pi = toMerc(ring[i])
    const pj = toMerc(ring[j])
    // Compare against the Mercator-projected straight segment (what MapLibre
    // renders and Geoman snaps to), not a lat/lng chord.
    if (pi.y > y !== pj.y > y && x < ((pj.x - pi.x) * (y - pi.y)) / (pj.y - pi.y) + pi.x) {
      inside = !inside
    }
  }

  return inside
}

/** True when point is inside outer ring and not inside any hole ring. */
export function pointInPolygon(
  point: LngLatLike,
  outer: readonly LngLatLike[],
  holes: readonly (readonly LngLatLike[])[] = [],
): boolean {
  if (!pointInRing(point, outer)) return false
  return !holes.some((hole) => pointInRing(point, hole))
}
