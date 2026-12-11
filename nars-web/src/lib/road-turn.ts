// ─── ROAD TURN ANGLE ──────────────────────────────────────────────────────────
// Urban road types must not turn 90° or more. Dispersed-settlement road types
// (motorway/national/wilaya/communal) link sparse settlements across the
// countryside, so they may turn freely — including over 90°.
//
// Shared by the draw flow, geometry edits and road-type edits so every path
// that changes a road applies the same rule.

import { ROAD_TYPES } from "../types/feature-types"

/** Maximum turn (per corner, accumulated, or overall) for urban roads. */
export const MAX_URBAN_ROAD_TURN_DEGREES = 90

export interface RoadTurnViolation {
  kind: "corner" | "accumulated" | "overall"
  angle: number
  /** Vertex index for a `corner` violation (0-based). */
  index?: number
}

export interface RoadPoint {
  lat: number
  lng: number
}

const DEG_TO_RAD = Math.PI / 180
/** Web-Mercator latitude limit; beyond it `tan` explodes. */
const MAX_MERCATOR_LAT = 85.05112878

/** True when the road sub-type belongs to the dispersed-settlement family. */
export function isDispersedRoadType(roadTypeKey?: string | null): boolean {
  return ROAD_TYPES.some((r) => r.key === roadTypeKey && r.category === "dispersed")
}

/**
 * Project a coordinate to Web-Mercator. MapLibre renders straight segments as
 * straight lines in this space, so the angle measured here is exactly the angle
 * the user sees on screen. Measuring in raw lon/lat degrees does not work: at
 * ~36° latitude a visually 90° corner can measure as little as ~79°, which let
 * sharp urban roads slip through the cap.
 */
function project(point: RoadPoint): { x: number; y: number } {
  const lat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, point.lat))
  return {
    x: point.lng * DEG_TO_RAD,
    y: Math.log(Math.tan(Math.PI / 4 + (lat * DEG_TO_RAD) / 2)),
  }
}

interface ProjectedPoint {
  x: number
  y: number
}

function angleBetween(a: ProjectedPoint, b: ProjectedPoint, c: ProjectedPoint): number {
  const v1x = b.x - a.x
  const v1y = b.y - a.y
  const v2x = c.x - b.x
  const v2y = c.y - b.y
  const len1 = Math.hypot(v1x, v1y)
  const len2 = Math.hypot(v2x, v2y)
  if (len1 < 1e-12 || len2 < 1e-12) return 0
  const dot = (v1x * v2x + v1y * v2y) / (len1 * len2)
  return (Math.acos(Math.min(1, Math.max(-1, dot))) * 180) / Math.PI
}

/** Below this projected length a segment has no direction (see `angleBetween`). */
const DEGENERATE_SEGMENT = 1e-12

function samePoint(a: ProjectedPoint, b: ProjectedPoint): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) < DEGENERATE_SEGMENT
}

/**
 * Projects the path and drops every vertex that repeats the one before it.
 * Snapping makes repeats common: clicking the same vertex twice, or the
 * double-click that finishes a line, puts identical coordinates side by side.
 * A zero-length segment has no direction, so every corner touching it measured
 * 0° — a repeated vertex at a 95° corner hid that corner from the per-corner,
 * accumulated and overall checks alike, and the road was saved. Skipping the
 * repeats measures the corner between the real segments on either side.
 */
function distinctProjectedPath(coordinates: ReadonlyArray<RoadPoint>): {
  points: ProjectedPoint[]
  indices: number[]
} {
  const points: ProjectedPoint[] = []
  const indices: number[] = []
  coordinates.forEach((coordinate, i) => {
    const p = project(coordinate)
    if (points.length > 0 && samePoint(points[points.length - 1], p)) return
    points.push(p)
    indices.push(i)
  })
  return { points, indices }
}

/**
 * Extracts the road path from a GeoJSON geometry. Mirrors `normalizeGeometry`
 * in draw-save: a road is a single line, so multi-part geometries use their
 * first part and polygons use their outer ring. This lets the cap run before a
 * Polygon/MultiLineString has been normalised into a LineString.
 */
export function roadLineCoordinates(geometry: GeoJSON.Geometry): RoadPoint[] {
  const toPoint = (c: GeoJSON.Position): RoadPoint => ({ lat: c[1], lng: c[0] })
  switch (geometry.type) {
    case "LineString":
      return geometry.coordinates.map(toPoint)
    case "MultiLineString":
      return (geometry.coordinates[0] ?? []).map(toPoint)
    case "Polygon":
      return (geometry.coordinates[0] ?? []).map(toPoint)
    case "MultiPolygon":
      return (geometry.coordinates[0]?.[0] ?? []).map(toPoint)
    default:
      return []
  }
}

/**
 * Returns the first turn-angle violation for an urban road, or `null` when the
 * geometry is acceptable. Dispersed road types are always acceptable.
 *
 * Three checks run, all against `maxDegrees`:
 *  - a single corner turning too sharply;
 *  - the accumulated turn of every corner (gentle corners that add up);
 *  - the overall first-segment → last-segment direction change.
 *
 * Closed rings (a road saved from a polygon) are treated cyclically so the
 * corner at the shared start/end vertex is checked too.
 */
export function roadTurnViolation(
  coordinates: ReadonlyArray<RoadPoint>,
  roadTypeKey?: string | null,
  maxDegrees: number = MAX_URBAN_ROAD_TURN_DEGREES,
): RoadTurnViolation | null {
  if (isDispersedRoadType(roadTypeKey)) return null

  // Every check below runs on the path without repeated vertices, so no
  // segment is zero-length and no corner can read as 0°.
  const distinct = distinctProjectedPath(coordinates)
  if (distinct.points.length < 3) return null

  const closed =
    distinct.points.length > 3 &&
    samePoint(distinct.points[0], distinct.points[distinct.points.length - 1])
  const points = closed ? distinct.points.slice(0, -1) : distinct.points
  const count = points.length
  if (count < 3) return null

  let accumulatedTurn = 0
  const cornerCount = closed ? count : count - 2
  for (let k = 0; k < cornerCount; k++) {
    const b = points[(k + 1) % count]
    const c = points[(k + 2) % count]
    const angle = angleBetween(points[k % count], b, c)
    if (angle >= maxDegrees) {
      return { kind: "corner", angle, index: distinct.indices[(k + 1) % count] }
    }
    accumulatedTurn += angle
  }
  if (accumulatedTurn >= maxDegrees) {
    return { kind: "accumulated", angle: accumulatedTurn }
  }

  const [first, second] = distinct.points
  const penultimate = distinct.points[distinct.points.length - 2]
  const last = distinct.points[distinct.points.length - 1]
  const v1x = second.x - first.x
  const v1y = second.y - first.y
  const v2x = last.x - penultimate.x
  const v2y = last.y - penultimate.y
  const len1 = Math.hypot(v1x, v1y)
  const len2 = Math.hypot(v2x, v2y)
  if (len1 > DEGENERATE_SEGMENT && len2 > DEGENERATE_SEGMENT) {
    const dot = (v1x * v2x + v1y * v2y) / (len1 * len2)
    const overall = (Math.acos(Math.min(1, Math.max(-1, dot))) * 180) / Math.PI
    if (overall >= maxDegrees) {
      return { kind: "overall", angle: overall }
    }
  }

  return null
}
