// ─── SNAP SOURCE COLLECTORS ───────────────────────────────────────────────────
// Collect snap geometry from all relevant sources.
// Each accepts an optional excludeId; if omitted falls back to the shared
// snapExclude managed by snapping.ts.

import { getCtx } from "../core/state"
import { useAppStore } from "../../stores/appStore"
import { useLayerStore } from "../../stores/layerStore"
import { useSnapStore } from "../../stores/snapStore"
import { DISPERSED_AREA_TYPE_KEYS } from "../../types/feature-types"
import { PHASES, hidesDispersedSettlements } from "../../phases"
import type { FeatureData } from "../../types"
import type { LayerState } from "../../stores/layerStore"
import type { TraceRingSource } from "./polygon-trace"

/** Called by snapping.ts when the exclude target changes. */
export function setSnapSourceExclude(id: string | null): void {
  useSnapStore().setSnapExclude(id)
}

function resolveExclude(excludeId?: string | null): string | null {
  return excludeId ?? useSnapStore().snapExclude
}

function isSnapHiddenDispersedArea(phaseKey: string, entry: { data: FeatureData }): boolean {
  if (phaseKey !== "areas") return false
  const currentPhaseKey = PHASES[useAppStore().currentPhase]?.key ?? ""
  if (!hidesDispersedSettlements(currentPhaseKey)) return false
  const areaTypeKey = entry.data.areaTypeKey
  return typeof areaTypeKey === "string" && DISPERSED_AREA_TYPE_KEYS.has(areaTypeKey)
}

/** Commune boundary rings, tagged with synthetic ids for boundary tracing. */
function collectBoundaryRings(): TraceRingSource[] {
  const out: TraceRingSource[] = []
  const boundariesGeoJson = getCtx().boundariesGeoJson
  if (!boundariesGeoJson) return out

  let ringIndex = 0
  const extractRings = (coords: unknown): void => {
    if (!Array.isArray(coords) || coords.length === 0) return
    const head = (coords as unknown[])[0]
    const isLinearRing =
      Array.isArray(head) &&
      head.length >= 2 &&
      typeof head[0] === "number" &&
      typeof head[1] === "number"
    if (isLinearRing) {
      const ring = (coords as [number, number][]).map(([lng, lat]) => ({
        lat,
        lng,
      }))
      if (ring.length >= 3) {
        out.push({ id: `commune-boundary:${ringIndex++}`, ring })
      }
      return
    }
    for (const part of coords as unknown[]) extractRings(part)
  }

  for (const feature of boundariesGeoJson.features) {
    const geom = feature.geometry
    if (geom.type === "Polygon") {
      geom.coordinates.forEach((ring: unknown) => extractRings(ring))
    } else if (geom.type === "MultiPolygon") {
      geom.coordinates.forEach((poly: unknown) =>
        (poly as unknown[]).forEach((ring: unknown) => extractRings(ring)),
      )
    }
  }
  return out
}

/** Rings from polygon feature layers (areas, districts, publicBuildings, publicSpaces) */
export function getSnapRings(
  phaseKeys: string[],
  excludeId?: string | null,
): Array<{ lat: number; lng: number }[]> {
  const exclude = resolveExclude(excludeId)
  const rings: Array<{ lat: number; lng: number }[]> = []
  const layerStore = useLayerStore()
  const state = layerStore.$state
  for (const key of phaseKeys) {
    const entries = state[key as keyof LayerState]
    if (!entries) continue
    for (const entry of entries) {
      if (entry.id === exclude) continue
      if (entry.type !== "polygon") continue
      if (isSnapHiddenDispersedArea(key, entry)) continue
      const coords = entry.data.coordinates
      if (!coords || coords.length < 3) continue
      rings.push(coords)
    }
  }

  // Commune boundary rings (matching reference: boundariesLayer)
  for (const source of collectBoundaryRings()) rings.push(source.ring)

  return rings
}

/**
 * Polygon rings usable as boundary-trace sources, tagged with their origin id.
 *
 * Includes polygon feature layers for the given phase keys AND every commune
 * boundary ring (boundaries are always valid trace targets regardless of the
 * current phase's snap targets). `excludeId` only excludes layer entries.
 */
export function getTraceRings(phaseKeys: string[], excludeId?: string | null): TraceRingSource[] {
  const exclude = resolveExclude(excludeId)
  const sources: TraceRingSource[] = []
  const layerStore = useLayerStore()
  const state = layerStore.$state
  for (const key of phaseKeys) {
    const entries = state[key as keyof LayerState]
    if (!entries) continue
    for (const entry of entries) {
      if (entry.id === exclude) continue
      if (entry.type !== "polygon") continue
      if (isSnapHiddenDispersedArea(key, entry)) continue
      const coords = entry.data.coordinates
      if (!coords || coords.length < 3) continue
      sources.push({ id: String(entry.id), ring: coords })
    }
  }

  sources.push(...collectBoundaryRings())
  return sources
}

/** Road chains from roads layer */
export function getRoadChains(
  phaseKeys: string[],
  excludeId?: string | null,
): Array<{ lat: number; lng: number }[]> {
  const exclude = resolveExclude(excludeId)
  const chains: Array<{ lat: number; lng: number }>[] = []
  if (!phaseKeys.includes("roads")) return chains
  const layerStore = useLayerStore()
  const state = layerStore.$state
  const entries = state.roads
  if (!entries) return chains
  for (const entry of entries) {
    if (entry.id === exclude) continue
    if (entry.type !== "line") continue
    const coords = entry.data.coordinates
    if (!coords || coords.length < 2) continue
    chains.push(coords)
  }
  return chains
}

/** Roundabouts circles with radius info */
export function getRoundaboutsCircles(
  phaseKeys: string[],
  excludeId?: string | null,
): Array<{ lat: number; lng: number; radius: number }> {
  const exclude = resolveExclude(excludeId)
  const circles: Array<{ lat: number; lng: number; radius: number }> = []
  if (!phaseKeys.includes("roundabouts")) return circles
  const layerStore = useLayerStore()
  const state = layerStore.$state
  const entries = state.roundabouts
  if (!entries) return circles
  for (const entry of entries) {
    if (entry.id === exclude) continue
    const d = entry.data
    if (d.lat != null && d.lng != null && d.radius != null && d.radius > 0) {
      circles.push({ lat: d.lat, lng: d.lng, radius: d.radius })
    }
  }
  return circles
}

/** Point features (roundabouts, etc.) */
export function getSnapPoints(
  phaseKeys: string[],
  excludeId?: string | null,
): Array<{ lat: number; lng: number }> {
  const exclude = resolveExclude(excludeId)
  const points: Array<{ lat: number; lng: number }> = []
  const layerStore = useLayerStore()
  const state = layerStore.$state
  for (const key of phaseKeys) {
    const entries = state[key as keyof LayerState]
    if (!entries) continue
    for (const entry of entries) {
      if (entry.id === exclude) continue
      const d = entry.data as { lat?: number; lng?: number; radius?: number }
      // A roundabout with a radius is a circle: its centre is not a snap
      // target, only its perimeter is (see getRoundaboutsCircles).
      if (key === "roundabouts" && d.radius != null && d.radius > 0) continue
      if (d.lat != null && d.lng != null) {
        points.push({ lat: d.lat, lng: d.lng })
      }
    }
  }
  return points
}
