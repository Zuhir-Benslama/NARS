// ─── ROADS PLACEMENT RULES ────────────────────────────────────────────────────
// Urban road types (boulevard, avenue, street, …) may only be drawn inside a
// main or secondary urban area. The dispersed road types (motorway, national,
// wilaya, communal) may only be drawn outside those areas.
//
// Roads frequently start on the urban settlement boundary (snapped to an
// existing urban road end). A boundary vertex alone must NOT decide the road
// type: a road going from the boundary INTO the settlement is urban, while one
// going from the boundary OUTSIDE is dispersed. Classification therefore uses
// the road's interior vertices and ignores boundary/edge-snapped start points.

import type { FeatureData, LatLng } from "../types"
import { MAIN_SECONDARY_URBAN_AREA_TYPE_KEYS } from "../types/feature-types"
import { isDispersedRoadType } from "./road-turn"
import { pointInRing as pointInRingShared, pointOnRingEdge } from "./geo/point-in-ring"

interface PlacementFeature {
  data: FeatureData
  dbId?: string
  id?: string
}

function pointInRing(point: LatLng, ring: readonly LatLng[]): boolean {
  return pointInRingShared(point, ring)
}

export type UrbanAreaRelation = "inside" | "boundary" | "outside"

/** Position of a point relative to main/secondary urban areas (Mercator-aware). */
export function urbanAreaRelation(
  point: Partial<LatLng> | null | undefined,
  areas: readonly PlacementFeature[],
): UrbanAreaRelation {
  const lat = point?.lat
  const lng = point?.lng
  if (typeof lat !== "number" || typeof lng !== "number") return "outside"
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return "outside"

  const p = { lat, lng }
  let onBoundary = false
  for (const area of areas) {
    if (!MAIN_SECONDARY_URBAN_AREA_TYPE_KEYS.has(area.data.areaTypeKey ?? "")) continue
    const ring = (area.data.coordinates ?? []) as LatLng[]
    // Edge check must run first: pointInRing is edge-inclusive.
    if (pointOnRingEdge(p, ring)) {
      onBoundary = true
      continue
    }
    if (pointInRing(p, ring)) return "inside"
  }
  return onBoundary ? "boundary" : "outside"
}

/** True when the point lies inside or on the edge of a main/secondary urban area. */
export function pointInMainSecondaryUrbanArea(
  point: Partial<LatLng> | null | undefined,
  areas: readonly PlacementFeature[],
): boolean {
  return urbanAreaRelation(point, areas) !== "outside"
}

export type RoadLocation = "urban" | "dispersed" | "boundary" | "mixed"

/**
 * Classify a drawn road by which side of the urban settlement boundary its
 * interior lies on. Boundary-snapped points (start/end or a road following the
 * border) are ignored when deciding the side:
 *  - boundary start → inside: "urban"
 *  - boundary start → outside: "dispersed"
 *  - vertices on both sides: "mixed" (placement must reject it)
 *  - only boundary vertices: "boundary" (ambiguous, either type allowed)
 */
export function classifyRoadLocation(
  coords: readonly (Partial<LatLng> | null | undefined)[],
  areas: readonly PlacementFeature[],
): RoadLocation {
  let hasInside = false
  let hasOutside = false
  for (const point of coords) {
    const relation = urbanAreaRelation(point, areas)
    if (relation === "inside") hasInside = true
    else if (relation === "outside") hasOutside = true
  }
  if (hasInside && hasOutside) return "mixed"
  if (hasInside) return "urban"
  if (hasOutside) return "dispersed"
  return "boundary"
}

export type RoadPlacementError = "outside_urban_area" | "inside_urban_area"

/** Validate that a road's location agrees with its selected road type. */
export function classifyRoadGeometry(
  coords: readonly (Partial<LatLng> | null | undefined)[],
  roadTypeKey: string | undefined,
  areas: readonly PlacementFeature[],
): RoadPlacementError | null {
  const dispersed = isDispersedRoadType(roadTypeKey)
  const location = classifyRoadLocation(coords, areas)
  if (location === "boundary") return null
  if (dispersed && (location === "urban" || location === "mixed")) return "inside_urban_area"
  if (!dispersed && (location === "dispersed" || location === "mixed")) return "outside_urban_area"
  return null
}

/**
 * Location bucket for a road, used when editing an existing road to seed the
 * modal's road-type list. Skips boundary-snapped vertices (a road may start on
 * the urban edge but head outside) and uses the first vertex that is clearly
 * inside or outside a main/secondary urban area. Falls back to "urban" when
 * every point is on the boundary and "outside" when the list is empty.
 */
export function firstRoadPointInUrbanArea(
  points: readonly (Partial<LatLng> | null | undefined)[] | null | undefined,
  areas: readonly PlacementFeature[],
): boolean {
  let sawBoundary = false
  for (const p of points ?? []) {
    const lat = p?.lat
    const lng = p?.lng
    if (typeof lat !== "number" || typeof lng !== "number") continue
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
    const relation = urbanAreaRelation(p, areas)
    if (relation === "inside") return true
    if (relation === "outside") return false
    sawBoundary = true
  }
  // Ambiguous: all boundary points default to urban (matches legacy behavior).
  return sawBoundary
}
