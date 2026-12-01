// ─── EDIT GEOMETRY SANITIZE ───────────────────────────────────────────────────
// Small helpers used before edited geometry is stored or saved. Geoman happily
// accepts repeated vertices; a snapped vertex that lands on a coordinate the
// ring already uses creates zero-length edges and stacked edge handles, which
// then turn into more duplicate vertices on the next click.

import type { LatLng } from "../../types"

const COORD_EPSILON = 1e-9

function sameCoordinate(a: LatLng, b: LatLng): boolean {
  return Math.abs(a.lat - b.lat) < COORD_EPSILON && Math.abs(a.lng - b.lng) < COORD_EPSILON
}

/**
 * Remove repeated vertices from a polygon ring while preserving its closed
 * shape. The first occurrence wins; the closing coordinate is added back for
 * open input rings that were originally closed.
 */
export function dedupePolygonRing(coords: LatLng[]): LatLng[] {
  if (coords.length === 0) return coords

  const wasClosed = coords.length > 1 && sameCoordinate(coords[0], coords[coords.length - 1])
  const source = wasClosed ? coords.slice(0, -1) : coords
  const unique: LatLng[] = []

  for (const coord of source) {
    if (unique.some((existing) => sameCoordinate(existing, coord))) continue
    unique.push(coord)
  }

  // Keep the old shape for degenerate rings; callers already reject them when
  // they need a real polygon.
  if (unique.length < 3) return coords

  return wasClosed ? [...unique, unique[0]] : unique
}
