// ─── LIVE POLYGON BOUNDARY TRACE ──────────────────────────────────────────────
// Geoman's polygon drawer routes every click through
// `LineDrawer.getAddedLngLats()`. We wrap that method so a drawn edge that
// starts and ends on an existing boundary is replaced, live, by the boundary's
// own vertices. This is the same insertion point Geoman's Pro `autoTrace`
// helper uses.
//
// The final closing edge (last drawn vertex → first) is appended by Geoman
// when the shape finishes, so it is handled by `tracePolygonGeometry()` in the
// gm:create handler instead.

import { getCtx } from "../core/state"
import { SNAP_CONFIG } from "../../config"
import { getActiveSnapPhases } from "../snapping/snapping"
import { getTraceRings } from "../snapping/snap-sources"
import { projectTraceRings, traceEdge, tracePolygonClosingEdge } from "../snapping/polygon-trace"
import type { TraceEdgeOptions, TraceLngLat } from "../snapping/polygon-trace"
import { isSnappingEnabled } from "./draw-state"
import { debugWarn } from "../../utils/debug"
import type { ActionInstances, GeomanInstance, GeomanLineDrawer } from "../core/geoman-types"

type LngLat = [number, number]

const TRACE_OPTIONS: TraceEdgeOptions = SNAP_CONFIG.trace

interface TraceableLineDrawerPrototype {
  getAddedLngLats?: (this: GeomanLineDrawer, newLngLat: LngLat, markerInfo: unknown) => LngLat[]
  __narsTracePatched?: boolean
}

/** True only for the instance used by the polygon draw mode (not line/cut). */
function isPolygonDrawer(drawer: GeomanLineDrawer): boolean {
  const geoman = drawer.gm as unknown as GeomanInstance | null | undefined
  const instances = geoman?.actionInstances as ActionInstances | undefined
  return instances?.draw__polygon?.lineDrawer === drawer
}

/**
 * Move the previous vertex (already pushed to `shapeLngLats`) onto the source
 * boundary. The temporary geometry is rebuilt by Geoman right after
 * `getAddedLngLats` returns, so mutating the array here is enough for the path;
 * the matching draw marker is moved best-effort for visual consistency.
 */
function moveLastVertex(drawer: GeomanLineDrawer, lngLat: TraceLngLat): void {
  const coords = drawer.shapeLngLats
  if (!coords || coords.length === 0) return
  const previous = coords[coords.length - 1]
  if (previous[0] === lngLat[0] && previous[1] === lngLat[1]) return

  coords[coords.length - 1] = [lngLat[0], lngLat[1]]

  const markers = drawer.featureData?.markers
  if (!markers) return
  for (const entry of markers.values()) {
    const coordinate = entry.position?.coordinate
    if (!coordinate) continue
    if (coordinate[0] !== previous[0] || coordinate[1] !== previous[1]) continue
    if (entry.position) entry.position.coordinate = [lngLat[0], lngLat[1]]
    entry.instance?.setLngLat?.([lngLat[0], lngLat[1]])
    break
  }
}

/**
 * Apply a live trace to the points Geoman is about to append. Returns the
 * (possibly extended) list of points to add.
 */
function applyLiveTrace(drawer: GeomanLineDrawer, added: LngLat[]): LngLat[] {
  if (!isSnappingEnabled()) return added
  if (!isPolygonDrawer(drawer)) return added
  // Only trace a plain click. If Geoman/Pro already inserted auto-trace points,
  // leave them untouched.
  if (added.length !== 1) return added

  const coords = drawer.shapeLngLats
  if (!coords || coords.length === 0) return added
  const previous = coords[coords.length - 1]
  const next = added[0]

  const sources = getTraceRings(getActiveSnapPhases())
  if (sources.length === 0) return added

  const { map } = getCtx()
  const project = (ll: [number, number]) => map.project(ll)
  const unproject = (pt: [number, number]) => map.unproject(pt)

  const projectedRings = projectTraceRings(sources, project)
  const result = traceEdge(previous, next, projectedRings, project, unproject, TRACE_OPTIONS)
  if (!result) return added

  moveLastVertex(drawer, result.snappedPrev)
  return [...result.intermediates, result.snappedNext]
}

/**
 * Install the live-trace wrapper on `LineDrawer.prototype`. Idempotent, and a
 * failure to patch only disables tracing — it never breaks drawing.
 */
export function installPolygonTracePatch(prototype: object): void {
  const proto = prototype as TraceableLineDrawerPrototype
  if (proto.__narsTracePatched) return
  const original = proto.getAddedLngLats
  if (typeof original !== "function") {
    debugWarn("[TRACE] LineDrawer.getAddedLngLats not found — boundary tracing disabled")
    return
  }

  proto.getAddedLngLats = function (this: GeomanLineDrawer, newLngLat, markerInfo) {
    const added = original.call(this, newLngLat, markerInfo)
    try {
      return applyLiveTrace(this, added)
    } catch (err) {
      debugWarn("[TRACE] Live boundary trace failed:", err)
      return added
    }
  }
  proto.__narsTracePatched = true
}

/**
 * Final safety net for a finished polygon: trace the implicit closing edge
 * (last drawn vertex → first drawn vertex) onto a source boundary. All other
 * edges were already handled live while drawing.
 *
 * Returns the input geometry unchanged when tracing does not apply.
 */
export function tracePolygonGeometry(geometry: GeoJSON.Geometry): GeoJSON.Geometry {
  try {
    if (!isSnappingEnabled()) return geometry
    if (geometry.type !== "Polygon") return geometry
    const coordinates = geometry.coordinates
    if (!coordinates || coordinates.length === 0) return geometry

    const sources = getTraceRings(getActiveSnapPhases())
    if (sources.length === 0) return geometry

    const { map } = getCtx()
    const project = (ll: [number, number]) => map.project(ll)
    const unproject = (pt: [number, number]) => map.unproject(pt)

    const outer = coordinates[0] as TraceLngLat[]
    const traced = tracePolygonClosingEdge(outer, sources, project, unproject, TRACE_OPTIONS)
    if (traced === outer) return geometry

    return { ...geometry, coordinates: [traced, ...coordinates.slice(1)] }
  } catch (err) {
    debugWarn("[TRACE] Closing-edge trace failed:", err)
    return geometry
  }
}
