// ─── NAMING PANELS GENERATOR ────────────────────────────────────────────────
// Keeps naming panel markers in sync with the features they are derived from.
// Rules:
//  - Districts: every vertex
//  - Roads: start, end, and every 100 meters along the polyline
//  - Public Buildings: first drawn vertex of the polygon
//  - Public Spaces: first drawn vertex of the polygon
//  - Within one source feature, drop candidates within 3 meters of each other
//  - Panels from different source features are kept (different names)
//  - Re-running updates/moves existing generated panels and removes panels whose
//    source feature disappeared. Panels without a sourceDbId are left untouched
//    because they may have been placed manually.
//  - Labels show the source subtype (or parent type) plus the source name

import distance from "@turf/distance"
import { useLayerStore } from "../stores/layerStore"
import type { LayerState } from "../stores/layerStore"
import { useFeaturesStore } from "../stores/featuresStore"
import { debugError, debugWarn } from "../utils/debug"
import {
  deleteFromDatabase,
  saveToDatabase,
  updateInDatabase,
} from "./features/feature-persistence"
import { namingPanelDisplayLabel } from "./features/feature-labels"
import type {
  FeatureData,
  FeatureTypeKey,
  NamingPanelFeatureData,
  LayerEntry,
  LatLng,
} from "../types"
import type { MaplibreFeature } from "./core/state"
import { PHASES } from "../phases"

const DEDUPE_METERS = 3
const ROAD_STEP_METERS = 100
// Avoid firing thousands of simultaneous POST/PUT/DELETE requests.
const WRITE_CONCURRENCY = 8
// Spatial-hash cell size. Larger than DEDUPE_METERS in both axes at Algerian
// latitudes, so checking the neighbouring cells is enough.
const CELL_DEGREES = 0.0002

const PANEL_COLORS: Record<string, string> = {}
for (const p of PHASES) {
  if (["districts", "roads", "publicBuildings", "publicSpaces"].includes(p.key)) {
    PANEL_COLORS[p.key] = p.color
  }
}

interface PanelCandidate {
  source: FeatureData & { label: string }
  sourceDbId: string
  sourcePhaseKey: FeatureTypeKey
  sourceSubtypeKey?: string
  lat: number
  lng: number
  color: string
}

interface PanelOperation {
  candidate: PanelCandidate
  existing?: LayerEntry
}

interface PanelWriteResult {
  entry: LayerEntry
  color: string
  created: boolean
  changed: boolean
  persisted: boolean
  error?: string
}

function pointOf(data: unknown): LatLng | null {
  const candidate = data as { lat?: unknown; lng?: unknown }
  return typeof candidate.lat === "number" && typeof candidate.lng === "number"
    ? { lat: candidate.lat, lng: candidate.lng }
    : null
}

function metersBetween(a: LatLng, b: LatLng): number {
  return distance([a.lng, a.lat], [b.lng, b.lat], { units: "meters" })
}

/** Cheap squared distance in degrees for nearest-match ordering only. */
function approxDistSq(a: LatLng, b: LatLng): number {
  const dLat = a.lat - b.lat
  const dLng = (a.lng - b.lng) * Math.cos((a.lat * Math.PI) / 180)
  return dLat * dLat + dLng * dLng
}

function cellKey(lat: number, lng: number): string {
  return `${Math.floor(lat / CELL_DEGREES)}:${Math.floor(lng / CELL_DEGREES)}`
}

class PointGrid {
  private cells = new Map<string, LatLng[]>()

  hasWithin(point: LatLng, meters: number): boolean {
    const latCell = Math.floor(point.lat / CELL_DEGREES)
    const lngCell = Math.floor(point.lng / CELL_DEGREES)
    for (let dLat = -1; dLat <= 1; dLat++) {
      for (let dLng = -1; dLng <= 1; dLng++) {
        const points = this.cells.get(`${latCell + dLat}:${lngCell + dLng}`)
        if (!points) continue
        for (const p of points) {
          if (metersBetween(point, p) < meters) return true
        }
      }
    }
    return false
  }

  add(point: LatLng): void {
    const key = cellKey(point.lat, point.lng)
    const points = this.cells.get(key)
    if (points) points.push(point)
    else this.cells.set(key, [point])
  }
}

function polygonVertices(coords: LatLng[]): LatLng[] {
  if (!coords?.length) return []
  const res: LatLng[] = []
  for (let i = 0; i < coords.length; i++) {
    if (i === coords.length - 1) {
      const first = coords[0]
      const last = coords[coords.length - 1]
      if (first && last && first.lat === last.lat && first.lng === last.lng) break
    }
    res.push(coords[i])
  }
  return res
}

function firstVertex(coords: LatLng[]): LatLng | null {
  return coords?.length ? coords[0] : null
}

function roadStations(coords: LatLng[]): LatLng[] {
  if (!coords || coords.length < 2) return []
  const out: LatLng[] = []

  out.push(coords[0])

  let nextAt = ROAD_STEP_METERS
  let acc = 0
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i]
    const b = coords[i + 1]
    const segLen = distance([a.lng, a.lat], [b.lng, b.lat], {
      units: "meters",
    })
    if (segLen <= 0) continue

    while (acc + segLen >= nextAt) {
      const remain = nextAt - acc
      const t = remain / segLen
      const lat = a.lat + (b.lat - a.lat) * t
      const lng = a.lng + (b.lng - a.lng) * t
      out.push({ lat, lng })
      nextAt += ROAD_STEP_METERS
    }
    acc += segLen
  }

  out.push(coords[coords.length - 1])
  return out
}

function sourceSubtypeKey(source: FeatureData): string | undefined {
  switch (source.type) {
    case "districts":
      return source.districtTypeKey
    case "roads":
      return source.roadTypeKey
    case "publicBuildings":
      return source.buildingTypeKey
    case "publicSpaces":
      return source.spaceTypeKey
    default:
      return undefined
  }
}

function buildPanelData(candidate: PanelCandidate): NamingPanelFeatureData {
  const source = candidate.source
  const data: NamingPanelFeatureData = {
    type: "namingPanels",
    label: source.label,
    labelAr: source.labelAr,
    labelFr: source.labelFr,
    labelEn: source.labelEn,
    labelLatin: source.labelLatin,
    lat: candidate.lat,
    lng: candidate.lng,
    sourcePhaseKey: candidate.sourcePhaseKey,
    sourceSubtypeKey: candidate.sourceSubtypeKey,
    sourceDbId: candidate.sourceDbId,
  }
  // Show the source name together with its type/subtype (e.g. "District D1").
  data.label = namingPanelDisplayLabel(data)
  return data
}

function panelDataEquals(a: FeatureData, b: NamingPanelFeatureData): boolean {
  return (
    a.label === b.label &&
    a.labelAr === b.labelAr &&
    a.labelFr === b.labelFr &&
    a.labelEn === b.labelEn &&
    a.labelLatin === b.labelLatin &&
    a.lat === b.lat &&
    a.lng === b.lng &&
    (a as NamingPanelFeatureData).sourcePhaseKey === b.sourcePhaseKey &&
    (a as NamingPanelFeatureData).sourceSubtypeKey === b.sourceSubtypeKey &&
    (a as NamingPanelFeatureData).sourceDbId === b.sourceDbId
  )
}

function panelFeature(entry: LayerEntry, color: string): MaplibreFeature {
  const data = entry.data as NamingPanelFeatureData
  return {
    id: entry.id,
    geometry: {
      type: "Point",
      coordinates: [data.lng ?? 0, data.lat ?? 0],
    },
    properties: {
      dbId: entry.dbId,
      phaseKey: "namingPanels",
      label: data.label,
      geomType: "Point",
      circleColor: color,
      circleRadius: 9,
      textColor: "#2d3436",
    },
  }
}

async function runLimited<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++
      if (index >= items.length) return
      results[index] = await fn(items[index])
    }
  })
  await Promise.all(workers)
  return results
}

/** Collect desired panels, deduped per source feature. */
function collectCandidates(state: LayerState): Map<string, PanelCandidate[]> {
  const bySource = new Map<string, PanelCandidate[]>()
  const grids = new Map<string, PointGrid>()

  const add = (entry: LayerEntry, lat: number, lng: number, color: string): void => {
    const source = entry.data
    const sourceDbId = entry.dbId
    if (!sourceDbId) return

    let grid = grids.get(sourceDbId)
    if (!grid) {
      grid = new PointGrid()
      grids.set(sourceDbId, grid)
    }
    if (grid.hasWithin({ lat, lng }, DEDUPE_METERS)) return
    grid.add({ lat, lng })

    const candidate: PanelCandidate = {
      source,
      sourceDbId,
      sourcePhaseKey: source.type,
      sourceSubtypeKey: sourceSubtypeKey(source),
      lat,
      lng,
      color,
    }
    const list = bySource.get(sourceDbId)
    if (list) list.push(candidate)
    else bySource.set(sourceDbId, [candidate])
  }

  for (const e of state.districts || []) {
    if (e.data.coordinates) {
      for (const v of polygonVertices(e.data.coordinates)) {
        add(e, v.lat, v.lng, PANEL_COLORS.districts)
      }
    }
  }

  for (const e of state.roads || []) {
    if (e.data.coordinates && e.data.coordinates.length >= 2) {
      for (const v of roadStations(e.data.coordinates)) {
        add(e, v.lat, v.lng, PANEL_COLORS.roads)
      }
    }
  }

  for (const e of state.publicBuildings || []) {
    if (e.data.coordinates && e.data.coordinates.length > 0) {
      const v = firstVertex(e.data.coordinates)
      if (v) add(e, v.lat, v.lng, PANEL_COLORS.publicBuildings)
    }
  }

  for (const e of state.publicSpaces || []) {
    if (e.data.coordinates && e.data.coordinates.length > 0) {
      const v = firstVertex(e.data.coordinates)
      if (v) add(e, v.lat, v.lng, PANEL_COLORS.publicSpaces)
    }
  }

  return bySource
}

function normalizeLabel(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : ""
}

function panelLabelSet(data: FeatureData): Set<string> {
  const labels = new Set<string>()
  for (const value of [data.label, data.labelAr, data.labelFr, data.labelEn, data.labelLatin]) {
    const normalized = normalizeLabel(value)
    if (normalized) labels.add(normalized)
  }
  return labels
}

/** True when a pre-sourceDbId panel looks like it was generated from this candidate. */
function isLegacyMatch(panel: LayerEntry, candidate: PanelCandidate): boolean {
  const panelPoint = pointOf(panel.data)
  if (!panelPoint) return false
  if (metersBetween(panelPoint, candidate) >= DEDUPE_METERS) return false

  const sourceLabels = panelLabelSet(candidate.source)
  const display = normalizeLabel(namingPanelDisplayLabel(candidate.source))
  if (display) sourceLabels.add(display)

  for (const label of panelLabelSet(panel.data)) {
    if (sourceLabels.has(label)) return true
  }

  // Generated panels always carry the source phase key, even when the stored
  // display label was localized at generation time. Same source type + same
  // point is enough to adopt it instead of creating a duplicate.
  const knownSourcePhaseKey = (panel.data as NamingPanelFeatureData).sourcePhaseKey
  return !!knownSourcePhaseKey && knownSourcePhaseKey === candidate.sourcePhaseKey
}

function takeNearest(
  pool: LayerEntry[],
  used: Set<string>,
  candidate: PanelCandidate,
): LayerEntry | undefined {
  let best: LayerEntry | undefined
  let bestDist = Infinity
  for (const panel of pool) {
    if (used.has(panel.dbId)) continue
    const point = pointOf(panel.data)
    if (!point) continue
    const dist = approxDistSq(point, candidate)
    if (dist < bestDist) {
      best = panel
      bestDist = dist
    }
  }
  return best
}

function takeLegacy(
  pool: LayerEntry[],
  used: Set<string>,
  candidate: PanelCandidate,
): LayerEntry | undefined {
  let best: LayerEntry | undefined
  let bestDist = Infinity
  for (const panel of pool) {
    if (used.has(panel.dbId)) continue
    if (!isLegacyMatch(panel, candidate)) continue
    const point = pointOf(panel.data)
    if (!point) continue
    const dist = approxDistSq(point, candidate)
    if (dist < bestDist) {
      best = panel
      bestDist = dist
    }
  }
  return best
}

async function writePanel(operation: PanelOperation): Promise<PanelWriteResult> {
  const data = buildPanelData(operation.candidate)
  const color = operation.candidate.color

  if (operation.existing) {
    const existing = operation.existing
    const isLocal = String(existing.dbId).startsWith("local_")
    if (!isLocal && panelDataEquals(existing.data, data)) {
      return { entry: existing, color, created: false, changed: false, persisted: true }
    }

    const result = await updateInDatabase(existing.dbId, data)
    if (result.ok && result.data?.id) {
      existing.dbId = result.data.id
      existing.data = data
      return { entry: existing, color, created: false, changed: true, persisted: true }
    }
    return {
      entry: existing,
      color,
      created: false,
      changed: false,
      persisted: false,
      error: result.error,
    }
  }

  const result = await saveToDatabase(data)
  const persisted = result.ok && !!result.data?.id
  const entry: LayerEntry = {
    id: `panel_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
    dbId: persisted ? result.data!.id : `local_${crypto.randomUUID().slice(0, 8)}`,
    data,
    type: "marker",
  }
  return {
    entry,
    color,
    created: true,
    changed: true,
    persisted,
    error: result.error,
  }
}

export async function generateNamingPanels(): Promise<void> {
  const layerStore = useLayerStore()
  const featuresStore = useFeaturesStore()
  const state = layerStore.$state

  const bySource = collectCandidates(state)

  // Split existing panels into ones we manage (have a sourceDbId) and legacy /
  // manual ones. Only managed panels may be removed automatically.
  const managedBySource = new Map<string, LayerEntry[]>()
  const unmanaged: LayerEntry[] = []
  for (const panel of state.namingPanels || []) {
    const sourceDbId = (panel.data as NamingPanelFeatureData).sourceDbId
    if (typeof sourceDbId === "string" && sourceDbId.length > 0) {
      const list = managedBySource.get(sourceDbId)
      if (list) list.push(panel)
      else managedBySource.set(sourceDbId, [panel])
    } else {
      unmanaged.push(panel)
    }
  }

  const usedPanels = new Set<string>()
  const operations: PanelOperation[] = []

  for (const [sourceDbId, candidates] of bySource) {
    const managed = managedBySource.get(sourceDbId) ?? []
    for (const candidate of candidates) {
      const existing =
        takeNearest(managed, usedPanels, candidate) ?? takeLegacy(unmanaged, usedPanels, candidate)
      if (existing) usedPanels.add(existing.dbId)
      operations.push({ candidate, existing })
    }
  }

  // Managed panels that no longer correspond to a desired candidate are stale.
  const stale: LayerEntry[] = []
  for (const pool of managedBySource.values()) {
    for (const panel of pool) {
      if (!usedPanels.has(panel.dbId)) stale.push(panel)
    }
  }

  const writes = await runLimited(operations, WRITE_CONCURRENCY, writePanel)

  const createdFeatures: MaplibreFeature[] = []
  const updatedFeatures: MaplibreFeature[] = []
  for (const write of writes) {
    const { entry, color, created, changed, persisted, error } = write
    if (created) {
      layerStore.addFeature("namingPanels", entry)
      createdFeatures.push(panelFeature(entry, color))
      if (!persisted) {
        debugWarn(
          `[PANELS] Panel "${(entry.data as NamingPanelFeatureData).label}" not persisted (${error}) — kept local-only.`,
        )
      }
    } else if (changed && persisted) {
      layerStore.updateFeature("namingPanels", entry.dbId, entry.data)
      updatedFeatures.push(panelFeature(entry, color))
    } else if (changed && !persisted) {
      debugWarn(
        `[PANELS] Panel "${(entry.data as NamingPanelFeatureData).label}" update failed (${error}) — keeping previous version.`,
      )
    }
  }

  if (createdFeatures.length > 0) featuresStore.batchAdd(createdFeatures)
  if (updatedFeatures.length > 0) featuresStore.batchUpdate(updatedFeatures)

  if (stale.length > 0) {
    const deletes = await runLimited(stale, WRITE_CONCURRENCY, async (panel) => {
      const result = await deleteFromDatabase(panel.dbId)
      return { panel, result }
    })

    const removedIds: string[] = []
    const removedDbIds: string[] = []
    for (const { panel, result } of deletes) {
      if (result.ok) {
        removedIds.push(panel.id)
        removedDbIds.push(panel.dbId)
      } else {
        debugWarn(
          `[PANELS] Stale panel "${panel.data.label}" could not be removed (${result.error}) — keeping it.`,
        )
      }
    }

    for (const dbId of removedDbIds) layerStore.removeFeature("namingPanels", dbId)
    if (removedIds.length > 0) featuresStore.batchRemove(removedIds)
  }
}

if (import.meta.env.DEV) {
  const devFn = async () => {
    try {
      await generateNamingPanels()
    } catch (err) {
      debugError("Generate naming panels error:", err)
    }
  }
  ;(window as unknown as Record<string, unknown>).__narsSetNamingPanels = devFn
}
