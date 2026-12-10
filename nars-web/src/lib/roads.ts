// ─── ROADS PLACEMENT RULES ────────────────────────────────────────────────────
// Urban road types (boulevard, avenue, street, …) may only be drawn inside a
// main or secondary urban area. The dispersed road types (motorway, national,
// wilaya, communal) may only be drawn outside those areas. The modal's option
// list and the draw-time placement check both derive from these predicates so
// the UI and the validation can never disagree.

import type { FeatureData, LatLng } from "../types"
import { MAIN_SECONDARY_URBAN_AREA_TYPE_KEYS } from "../types/feature-types"

interface PlacementFeature {
  data: FeatureData
  dbId?: string
  id?: string
}

function pointInRing(point: LatLng, ring: readonly LatLng[]): boolean {
  if (ring.length < 3) return false
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const yi = ring[i].lat
    const yj = ring[j].lat
    if (yi > point.lat !== yj > point.lat) {
      const edgeLng =
        ring[i].lng + ((ring[j].lng - ring[i].lng) * (point.lat - yi)) / (ring[j].lat - yi)
      if (point.lng < edgeLng) inside = !inside
    }
  }
  return inside
}

/** True when the point lies inside a main (central) or secondary urban area. */
export function pointInMainSecondaryUrbanArea(
  point: Partial<LatLng> | null | undefined,
  areas: readonly PlacementFeature[],
): boolean {
  const lat = point?.lat
  const lng = point?.lng
  if (typeof lat !== "number" || typeof lng !== "number") return false
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false

  const p = { lat, lng }
  return areas.some(
    (area) =>
      MAIN_SECONDARY_URBAN_AREA_TYPE_KEYS.has(area.data.areaTypeKey ?? "") &&
      pointInRing(p, (area.data.coordinates ?? []) as LatLng[]),
  )
}

/**
 * Location bucket for a road, based on its first valid vertex. Used to seed the
 * modal's road-type list; the draw-time check re-tests every vertex.
 */
export function firstRoadPointInUrbanArea(
  points: readonly (Partial<LatLng> | null | undefined)[] | null | undefined,
  areas: readonly PlacementFeature[],
): boolean {
  const first = points?.find(
    (p): p is LatLng =>
      typeof p?.lat === "number" &&
      typeof p?.lng === "number" &&
      Number.isFinite(p.lat) &&
      Number.isFinite(p.lng),
  )
  return first ? pointInMainSecondaryUrbanArea(first, areas) : false
}
