// ─── POLYGON BOUNDARY TRACE ───────────────────────────────────────────────────
// Pure geometry for "polyline snapping": when a drawn polygon edge starts and
// ends on the boundary of an existing polygon (or the commune boundary), replace
// the straight chord with the existing boundary path so both shapes share the
// exact same vertices.
//
// No stores or map context are touched here — callers pass `project` /
// `unproject` functions. All distance math is done in pixel space so the
// tolerances behave consistently at any zoom level.

export type TraceLngLat = [number, number]

export interface TraceRingSource {
  /** Stable id of the source ring (layer entry id or synthetic boundary id). */
  id: string
  /** Ring as `{ lat, lng }` pairs; may be open or closed. */
  ring: { lat: number; lng: number }[]
}

export interface ProjectedTraceRing {
  id: string
  /** Ring vertices as `[lng, lat]`, open form (no duplicate closing point). */
  lngLats: TraceLngLat[]
  /** Projected ring vertices (pixel space). */
  pts: { x: number; y: number }[]
  /** Arc position (px) where each vertex starts its segment. */
  cumulative: number[]
  /** Length (px) of each segment. */
  segmentLengths: number[]
  /** Total perimeter in px. */
  perimeter: number
}

export interface TraceEdgeOptions {
  /**
   * A source ring is eligible when its farthest hit from either endpoint is
   * within this fraction of the drawn edge's length. There is intentionally no
   * fixed pixel cap, so long edges can trace even when the clicked points are
   * some distance off the boundary.
   */
  maxEndpointDistanceRatio: number
  /** The traced path must be at least this fraction of the edge length. */
  minPathRatio?: number
  /** Edges shorter than this (px) are left alone. */
  minEdgePx: number
  /** Endpoints within this of a source vertex reuse that exact coordinate. */
  vertexTolerancePx?: number
}

export interface TraceEdgeResult {
  sourceId: string
  snappedPrev: TraceLngLat
  snappedNext: TraceLngLat
  /** Source vertices strictly between the endpoints, in travel order. */
  intermediates: TraceLngLat[]
  pathLengthPx: number
}

export type TraceProjectFn = (ll: [number, number]) => { x: number; y: number }
export type TraceUnprojectFn = (pt: [number, number]) => { lng: number; lat: number }

const DEFAULT_VERTEX_TOLERANCE_PX = 3
const DEFAULT_MIN_PATH_RATIO = 0.5
const EPS = 1e-9

interface RingHit {
  segIndex: number
  t: number
  x: number
  y: number
  dist: number
}

interface EdgeCandidate extends TraceEdgeResult {
  maxEndpointDist: number
}

// ─── HELPERS ──────────────────────────────────────────────────────────────────

function sameLngLat(a: TraceLngLat, b: TraceLngLat): boolean {
  return Math.abs(a[0] - b[0]) < EPS && Math.abs(a[1] - b[1]) < EPS
}

function modPositive(value: number, modulus: number): number {
  if (modulus <= 0) return 0
  return ((value % modulus) + modulus) % modulus
}

/**
 * Normalize a ring to open form: drop a duplicated closing point and collapse
 * consecutive duplicates while preserving vertex order.
 */
export function normalizeOpenRing(ring: TraceLngLat[]): TraceLngLat[] {
  const out: TraceLngLat[] = []
  for (const point of ring) {
    const next: TraceLngLat = [Number(point[0]), Number(point[1])]
    if (!Number.isFinite(next[0]) || !Number.isFinite(next[1])) continue
    if (out.length > 0 && sameLngLat(out[out.length - 1], next)) continue
    out.push(next)
  }
  if (out.length > 1 && sameLngLat(out[0], out[out.length - 1])) out.pop()
  return out
}

function nearestOnSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { x: number; y: number; t: number; dist: number } {
  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy
  if (lenSq === 0) {
    return { x: ax, y: ay, t: 0, dist: Math.hypot(px - ax, py - ay) }
  }
  const rawT = ((px - ax) * dx + (py - ay) * dy) / lenSq
  const t = Math.max(0, Math.min(1, rawT))
  const x = ax + t * dx
  const y = ay + t * dy
  return { x, y, t, dist: Math.hypot(px - x, py - y) }
}

function nearestOnRing(px: number, py: number, ring: ProjectedTraceRing): RingHit | null {
  let best: RingHit | null = null
  const n = ring.pts.length
  for (let i = 0; i < n; i++) {
    const a = ring.pts[i]
    const b = ring.pts[(i + 1) % n]
    const hit = nearestOnSegment(px, py, a.x, a.y, b.x, b.y)
    if (!best || hit.dist < best.dist) {
      best = { segIndex: i, t: hit.t, x: hit.x, y: hit.y, dist: hit.dist }
    }
  }
  return best
}

function arcPosition(ring: ProjectedTraceRing, hit: RingHit): number {
  const arc = ring.cumulative[hit.segIndex] + hit.t * ring.segmentLengths[hit.segIndex]
  if (arc >= ring.perimeter - EPS) return 0
  return arc
}

/**
 * Vertices strictly between `startArc` and `endArc` travelling in the
 * increasing-arc direction, ordered by travel distance.
 */
function verticesBetween(
  ring: ProjectedTraceRing,
  startArc: number,
  endArc: number,
): TraceLngLat[] {
  const forwardLen = modPositive(endArc - startArc, ring.perimeter)
  if (forwardLen <= EPS) return []
  const found: Array<{ delta: number; lngLat: TraceLngLat }> = []
  for (let i = 0; i < ring.lngLats.length; i++) {
    const delta = modPositive(ring.cumulative[i] - startArc, ring.perimeter)
    if (delta > EPS && delta < forwardLen - EPS) {
      found.push({ delta, lngLat: ring.lngLats[i] })
    }
  }
  found.sort((a, b) => a.delta - b.delta)
  return found.map((entry) => entry.lngLat)
}

function resolveSnappedEndpoint(
  ring: ProjectedTraceRing,
  px: number,
  py: number,
  hit: RingHit,
  unproject: TraceUnprojectFn,
  vertexTolerancePx: number,
): TraceLngLat {
  const n = ring.pts.length
  const startIndex = hit.segIndex
  const endIndex = (hit.segIndex + 1) % n
  const start = ring.pts[startIndex]
  const end = ring.pts[endIndex]
  const startDist = Math.hypot(px - start.x, py - start.y)
  const endDist = Math.hypot(px - end.x, py - end.y)

  if (startDist <= vertexTolerancePx && startDist <= endDist) {
    return [...ring.lngLats[startIndex]]
  }
  if (endDist <= vertexTolerancePx) {
    return [...ring.lngLats[endIndex]]
  }

  try {
    const ll = unproject([hit.x, hit.y])
    return [ll.lng, ll.lat]
  } catch {
    // Circular import / projection failure: fall back to the nearest vertex.
    return startDist <= endDist ? [...ring.lngLats[startIndex]] : [...ring.lngLats[endIndex]]
  }
}

// ─── PROJECTION ───────────────────────────────────────────────────────────────

export function projectTraceRings(
  sources: TraceRingSource[],
  project: TraceProjectFn,
): ProjectedTraceRing[] {
  const projected: ProjectedTraceRing[] = []
  for (const source of sources) {
    const lngLats = normalizeOpenRing(source.ring.map(({ lng, lat }) => [lng, lat] as TraceLngLat))
    if (lngLats.length < 3) continue

    const pts: { x: number; y: number }[] = []
    let projectFailed = false
    for (const lngLat of lngLats) {
      try {
        const point = project(lngLat)
        if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
          projectFailed = true
          break
        }
        pts.push({ x: point.x, y: point.y })
      } catch {
        projectFailed = true
        break
      }
    }
    if (projectFailed) continue

    const segmentLengths: number[] = []
    const cumulative: number[] = []
    let perimeter = 0
    const count = pts.length
    for (let i = 0; i < count; i++) {
      cumulative.push(perimeter)
      const next = pts[(i + 1) % count]
      const length = Math.hypot(next.x - pts[i].x, next.y - pts[i].y)
      segmentLengths.push(length)
      perimeter += length
    }
    if (perimeter <= EPS) continue

    projected.push({ id: source.id, lngLats, pts, cumulative, segmentLengths, perimeter })
  }
  return projected
}

// ─── EDGE TRACE ───────────────────────────────────────────────────────────────

/**
 * Trace the straight edge `prev → next` onto the closest source ring matched by
 * both endpoints. Returns null when no single ring is close enough to both.
 */
export function traceEdge(
  prev: TraceLngLat,
  next: TraceLngLat,
  projectedRings: ProjectedTraceRing[],
  project: TraceProjectFn,
  unproject: TraceUnprojectFn,
  options: TraceEdgeOptions,
): TraceEdgeResult | null {
  if (projectedRings.length === 0) return null

  let prevPx: { x: number; y: number }
  let nextPx: { x: number; y: number }
  try {
    prevPx = project(prev)
    nextPx = project(next)
  } catch {
    return null
  }
  if (!Number.isFinite(prevPx.x) || !Number.isFinite(prevPx.y)) return null
  if (!Number.isFinite(nextPx.x) || !Number.isFinite(nextPx.y)) return null

  const chordPx = Math.hypot(nextPx.x - prevPx.x, nextPx.y - prevPx.y)
  if (chordPx < options.minEdgePx) return null

  // Scale the endpoint allowance with the edge length instead of a fixed pixel
  // cap: drawing a long shared boundary should still trace when the clicked
  // endpoints are not exactly on it, while a tiny shape far from every boundary
  // is not pulled onto one.
  const maxEndpointDist = chordPx * options.maxEndpointDistanceRatio
  const minPathPx = chordPx * (options.minPathRatio ?? DEFAULT_MIN_PATH_RATIO)
  const vertexTolerancePx = options.vertexTolerancePx ?? DEFAULT_VERTEX_TOLERANCE_PX
  let best: EdgeCandidate | null = null

  for (const ring of projectedRings) {
    const prevHit = nearestOnRing(prevPx.x, prevPx.y, ring)
    if (!prevHit) continue
    const nextHit = nearestOnRing(nextPx.x, nextPx.y, ring)
    if (!nextHit) continue
    const endpointDist = Math.max(prevHit.dist, nextHit.dist)
    if (endpointDist > maxEndpointDist) continue

    const arcA = arcPosition(ring, prevHit)
    const arcB = arcPosition(ring, nextHit)
    const forwardLen = modPositive(arcB - arcA, ring.perimeter)
    const backwardLen = ring.perimeter - forwardLen

    let intermediates: TraceLngLat[]
    let pathLengthPx: number
    if (forwardLen <= backwardLen) {
      intermediates = verticesBetween(ring, arcA, arcB)
      pathLengthPx = forwardLen
    } else {
      intermediates = verticesBetween(ring, arcB, arcA).reverse()
      pathLengthPx = backwardLen
    }

    if (pathLengthPx < minPathPx - EPS) continue

    const snappedPrev = resolveSnappedEndpoint(
      ring,
      prevPx.x,
      prevPx.y,
      prevHit,
      unproject,
      vertexTolerancePx,
    )
    const snappedNext = resolveSnappedEndpoint(
      ring,
      nextPx.x,
      nextPx.y,
      nextHit,
      unproject,
      vertexTolerancePx,
    )

    const candidate: EdgeCandidate = {
      sourceId: ring.id,
      snappedPrev,
      snappedNext,
      intermediates,
      pathLengthPx,
      maxEndpointDist: endpointDist,
    }

    if (
      !best ||
      candidate.maxEndpointDist < best.maxEndpointDist - EPS ||
      (Math.abs(candidate.maxEndpointDist - best.maxEndpointDist) <= EPS &&
        candidate.pathLengthPx < best.pathLengthPx - EPS)
    ) {
      best = candidate
    }
  }

  if (!best) return null
  return {
    sourceId: best.sourceId,
    snappedPrev: best.snappedPrev,
    snappedNext: best.snappedNext,
    intermediates: best.intermediates,
    pathLengthPx: best.pathLengthPx,
  }
}

// ─── CLOSING EDGE ─────────────────────────────────────────────────────────────

/**
 * Trace the implicit closing edge (`last → first`) of a polygon ring onto a
 * source boundary. Existing vertices between the endpoints are preserved and
 * the source vertices are inserted, then the ring is re-closed.
 *
 * Returns the original ring when no source boundary matches both endpoints.
 */
export function tracePolygonClosingEdge(
  ring: TraceLngLat[],
  sources: TraceRingSource[],
  project: TraceProjectFn,
  unproject: TraceUnprojectFn,
  options: TraceEdgeOptions,
): TraceLngLat[] {
  const open = normalizeOpenRing(ring)
  if (open.length < 3) return ring

  const projectedRings = projectTraceRings(sources, project)
  if (projectedRings.length === 0) return ring

  const first = open[0]
  const last = open[open.length - 1]
  const result = traceEdge(last, first, projectedRings, project, unproject, options)
  if (!result) return ring

  const rebuilt: TraceLngLat[] = open.slice()
  rebuilt[0] = result.snappedNext
  rebuilt[rebuilt.length - 1] = result.snappedPrev
  for (const intermediate of result.intermediates) rebuilt.push(intermediate)

  const deduped = normalizeOpenRing(rebuilt)
  if (deduped.length < 3) return ring
  deduped.push([deduped[0][0], deduped[0][1]])
  return deduped
}
