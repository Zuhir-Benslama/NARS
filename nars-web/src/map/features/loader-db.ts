// ─── LOADER DB ────────────────────────────────────────────────────────────────
// loadFromDatabase: fetches features from API, maps to layers, and populates
// the feature store with a single setData call for performance.

import { apiFetch } from "../../api"
import { PHASES, getApiLayerToPhase } from "../../phases"
import { useAppStore } from "../../stores/appStore"
import { useLayerStore, LAYER_KEYS } from "../../stores/layerStore"
import type { LayerState } from "../../stores/layerStore"
import { type MaplibreFeature } from "../core/state"
import { useFeaturesStore } from "../../stores/featuresStore"
import { addDispersedArea, clearDispersedAreas } from "../rendering/geometry"
import { refreshLayerVisibility } from "../rendering/labels"
import { getFeatureType } from "../house-numbering"
import { debugError, debugLog } from "../../utils/debug"
import { updateEndpointMarkers } from "../roads/road-directions"
import { loadPhase } from "../../phases-nav/storage"
import type {
  FeatureData,
  FeatureDataByType,
  FeatureTypeKey,
  LayerEntry,
  DbFeature,
} from "../../types"
import { buildGeoJsonFeature } from "./loader-build"
import { namingPanelDisplayLabel } from "./feature-labels"

// ─── PER-FEATURE PROCESSING ──────────────────────────────────────

const TYPE_TO_LAYER: Record<string, string> = {
  area: "central_urban",
  road: "street",
  district: "district",
  house_entrance: "main_entrance",
  public_building: "public_building",
  public_space: "garden",
  roundabouts: "roundabouts",
  naming_panel: "naming_panel",
}

function resolvePhaseKey(feature: DbFeature): FeatureTypeKey | undefined {
  const apiLayerToPhase = getApiLayerToPhase()
  let key = apiLayerToPhase[feature.layer]
  if (!key && feature.feature_type) key = apiLayerToPhase[feature.feature_type]
  if (!key) {
    const inferred = TYPE_TO_LAYER[feature.feature_type || ""]
    if (inferred) key = getApiLayerToPhase()[inferred]
  }
  return key
}

function processFeature(
  feature: DbFeature,
  layerStore: ReturnType<typeof useLayerStore>,
  maplibreFeatures: MaplibreFeature[],
): "ok" | "dispersed" {
  try {
    const rawData: FeatureData =
      typeof feature.data === "string" ? JSON.parse(feature.data) : feature.data

    if (feature.layer === "dispersed" || feature.layer === "scattered") {
      if (rawData.geometry) addDispersedArea(rawData.geometry)
      return "dispersed"
    }

    const phaseKey = resolvePhaseKey(feature)
    const phase = PHASES.find((p) => p.key === phaseKey)
    if (!phaseKey || !phase) {
      debugError(
        "[LOAD] Skipped feature",
        feature.id,
        "- unknown layer/type:",
        feature.layer,
        rawData?.type,
      )
      return "ok"
    }

    // Normalize data.type to the resolved phase key. The producers that
    // materialize features write this field inconsistently — DraftGeometry
    // emits "road" for roads but "districts"/"houseEntrances" for the others,
    // and toApiSaveShape's canonical wire form is singular ("area", "road",
    // "district") — while nothing server-side ever reads it: the phase is
    // authoritative from the layer/feature_type columns resolved above.
    // Consumers match on entry.data.type === phaseKey (context-menu edit,
    // geometry commits, layerStore.updateFeature), so without this a reloaded
    // generated road kept type "road", matched no phase, and every action on it
    // failed with "unknown feature type".
    let data = { ...rawData, type: phaseKey } as FeatureDataByType

    // Back-compat: legacy naming panels may have no source metadata and a
    // label that includes name/subtype. Normalize them to show only parent type.
    if (phaseKey === "namingPanels") {
      const np = data as FeatureDataByType & {
        sourcePhaseKey?: string
        sourceSubtypeKey?: string
        label?: string
      }
      if (!np.sourcePhaseKey && np.sourceSubtypeKey) {
        const bySubtype: Record<string, string> = {
          district: "districts",
          trad_activities_zone: "districts",
          industry_zone: "districts",
          street: "roads",
          avenue: "roads",
          boulevard: "roads",
          alley: "roads",
          passage: "roads",
          square: "publicSpaces",
          garden: "publicSpaces",
          park: "publicSpaces",
          place: "publicSpaces",
          public_building: "publicBuildings",
        }
        np.sourcePhaseKey = bySubtype[np.sourceSubtypeKey]
      }
      data = np as FeatureDataByType
    }

    // Old rows stored the roundabouts subtype under `cityCenterTypeKey`.
    if (phaseKey === "roundabouts") {
      const roundaboutsData = data as FeatureDataByType & {
        cityCenterTypeKey?: string
        roundaboutsTypeKey?: string
      }
      roundaboutsData.roundaboutsTypeKey ??= roundaboutsData.cityCenterTypeKey
      delete roundaboutsData.cityCenterTypeKey
    }

    // Area rows always carry their settlement subtype in the DB layer column;
    // fall back to it for old rows whose JSON predates `areaTypeKey`, so the
    // dispersed-settlement phase filter can still classify them correctly.
    if (phaseKey === "areas") {
      const areaData = data as FeatureDataByType & { areaTypeKey?: string }
      areaData.areaTypeKey ??= feature.layer
    }

    const layerEntry: LayerEntry = {
      id: `feat_${feature.id}`,
      dbId: feature.id,
      data,
      type: getFeatureType(phase.drawType),
    }
    layerStore.addFeature(phaseKey as keyof LayerState, layerEntry)

    const geojsonFeature = buildGeoJsonFeature(feature.id, data, phase)
    if (geojsonFeature) {
      maplibreFeatures.push({
        id: `feat_${feature.id}`,
        geometry: geojsonFeature.geometry,
        properties: geojsonFeature.properties as MaplibreFeature["properties"],
      })
    }
  } catch (err) {
    debugError("[LOAD] Error loading feature", feature.id, ":", err)
  }
  return "ok"
}

function normalizeLegacyNamingPanels(
  layerStore: ReturnType<typeof useLayerStore>,
  maplibreFeatures: MaplibreFeature[],
): void {
  const panels = layerStore.$state.namingPanels || []
  if (panels.length === 0) return
  const byId = new Map(maplibreFeatures.map((f) => [String(f.properties.dbId ?? ""), f]))
  const sources = collectNamingPanelSources(layerStore)
  const labelIndex = buildNamingPanelSourceLabelIndex(sources)

  for (const panel of panels) {
    const data = panel.data as FeatureDataByType & {
      sourcePhaseKey?: FeatureTypeKey
      sourceSubtypeKey?: string
      label?: string
      lat?: number
      lng?: number
    }
    let srcKey = data.sourcePhaseKey
    if (!srcKey) {
      srcKey = inferNamingPanelSource(data, sources, labelIndex)
      if (!srcKey) continue
      data.sourcePhaseKey = srcKey
    }

    ;(panel.data as unknown as { sourcePhaseKey?: string }).sourcePhaseKey = srcKey
    const label = namingPanelDisplayLabel(panel.data as FeatureData)
    ;(panel.data as unknown as { label?: string }).label = label
    const mf = byId.get(String(panel.dbId))
    if (mf) {
      mf.properties = { ...mf.properties, label, phaseKey: "namingPanels" }
    }
  }
}

type NamingPanelSourceKey = "districts" | "roads" | "publicBuildings" | "publicSpaces"

interface NamingPanelSource {
  key: NamingPanelSourceKey
  entry: LayerEntry
}

const NAMING_PANEL_SOURCE_KEYS: NamingPanelSourceKey[] = [
  "districts",
  "roads",
  "publicBuildings",
  "publicSpaces",
]

// Lower wins when two sources are equally close to a legacy panel. More
// specific features beat the area that contains them.
const NAMING_PANEL_SOURCE_PRIORITY: Record<NamingPanelSourceKey, number> = {
  publicBuildings: 0,
  publicSpaces: 1,
  roads: 2,
  districts: 3,
}

const LEGACY_SOURCE_SNAP_METERS = 3

function collectNamingPanelSources(
  layerStore: ReturnType<typeof useLayerStore>,
): NamingPanelSource[] {
  const out: NamingPanelSource[] = []
  for (const key of NAMING_PANEL_SOURCE_KEYS) {
    for (const entry of layerStore.$state[key] || []) {
      out.push({ key, entry })
    }
  }
  return out
}

function normalizedLabel(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : ""
}

function labelsForSource(data: FeatureData): string[] {
  const labels = new Set<string>()
  for (const value of [data.label, data.labelAr, data.labelFr, data.labelEn, data.labelLatin]) {
    const normalized = normalizedLabel(value)
    if (normalized) labels.add(normalized)
  }
  // Legacy panels generated before source metadata existed may already show
  // the display form ("District D1") rather than the raw source name ("D1").
  const display = normalizedLabel(namingPanelDisplayLabel(data))
  if (display) labels.add(display)
  return [...labels]
}

function buildNamingPanelSourceLabelIndex(
  sources: NamingPanelSource[],
): Map<string, NamingPanelSource[]> {
  const index = new Map<string, NamingPanelSource[]>()
  for (const source of sources) {
    for (const label of labelsForSource(source.entry.data)) {
      const list = index.get(label)
      if (list) list.push(source)
      else index.set(label, [source])
    }
  }
  return index
}

function distanceToSourceMeters(lat: number, lng: number, source: NamingPanelSource): number {
  const data = source.entry.data
  const point = data as { lat?: unknown; lng?: unknown }
  if (typeof point.lat === "number" && typeof point.lng === "number") {
    return distPointToSegmentMeters(lat, lng, point.lat, point.lng, point.lat, point.lng)
  }

  const coords = data.coordinates
  if (!coords || coords.length === 0) return Infinity
  if (coords.length === 1) {
    return distPointToSegmentMeters(
      lat,
      lng,
      coords[0].lat,
      coords[0].lng,
      coords[0].lat,
      coords[0].lng,
    )
  }

  let best = Infinity
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i]
    const b = coords[i + 1]
    best = Math.min(best, distPointToSegmentMeters(lat, lng, a.lat, a.lng, b.lat, b.lng))
  }

  if (source.key !== "roads" && coords.length >= 3) {
    const ring = coords.map((c) => [c.lng, c.lat] as [number, number])
    if (pointInRing([lng, lat], ring)) return 0
    const first = coords[0]
    const last = coords[coords.length - 1]
    if (first.lat !== last.lat || first.lng !== last.lng) {
      best = Math.min(
        best,
        distPointToSegmentMeters(lat, lng, last.lat, last.lng, first.lat, first.lng),
      )
    }
  }

  return best
}

function pickNamingPanelSource(
  sources: NamingPanelSource[],
  lat: number,
  lng: number,
  maxDistance = Infinity,
): NamingPanelSource | undefined {
  let best: NamingPanelSource | undefined
  let bestDist = maxDistance
  let bestPriority = Infinity

  for (const source of sources) {
    const dist = distanceToSourceMeters(lat, lng, source)
    if (dist > maxDistance + 1e-9) continue
    const priority = NAMING_PANEL_SOURCE_PRIORITY[source.key]
    if (dist < bestDist - 1e-6 || (Math.abs(dist - bestDist) <= 1e-6 && priority < bestPriority)) {
      best = source
      bestDist = dist
      bestPriority = priority
    }
  }
  return best
}

function inferNamingPanelSource(
  data: FeatureData & { lat?: number; lng?: number },
  sources: NamingPanelSource[],
  labelIndex: Map<string, NamingPanelSource[]>,
): FeatureTypeKey | undefined {
  const lat = data.lat
  const lng = data.lng
  if (typeof lat !== "number" || typeof lng !== "number") return undefined

  const matched = new Set<NamingPanelSource>()
  for (const label of labelsForSource(data)) {
    for (const source of labelIndex.get(label) ?? []) matched.add(source)
  }
  if (matched.size > 0) {
    return pickNamingPanelSource([...matched], lat, lng)?.key
  }

  // No label match: only accept a source that is essentially on top of the
  // panel. Legacy panels were placed exactly on their source geometry, so this
  // avoids guessing a distant feature after a rename.
  return pickNamingPanelSource(sources, lat, lng, LEGACY_SOURCE_SNAP_METERS)?.key
}

function pointInRing(pt: [number, number], ring: [number, number][]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0],
      yi = ring[i][1]
    const xj = ring[j][0],
      yj = ring[j][1]
    const intersect =
      yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi || 1e-12) + xi
    if (intersect) inside = !inside
  }
  return inside
}

function distPointToSegmentMeters(
  plat: number,
  plng: number,
  alat: number,
  alng: number,
  blat: number,
  blng: number,
): number {
  // Equirectangular approximation is sufficient for small distances.
  const mx = Math.cos((((plat + alat + blat) / 3) * Math.PI) / 180)
  const ax = alng * mx,
    ay = alat
  const bx = blng * mx,
    by = blat
  const px = plng * mx,
    py = plat
  const dx = bx - ax,
    dy = by - ay
  const len2 = dx * dx + dy * dy
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0
  t = Math.max(0, Math.min(1, t))
  const cx = ax + t * dx,
    cy = ay + t * dy
  const dlat = (py - cy) * 111320
  const dlng = (px - cx) * 111320
  return Math.sqrt(dlat * dlat + dlng * dlng)
}
// The API caps every page at Pagination.MaxTake (500). The first request uses
// the endpoint defaults so existing callers/mocks keep working; follow-up pages
// are requested explicitly until the response's total count is reached.
async function fetchAllFeatures(): Promise<DbFeature[]> {
  const all: DbFeature[] = []
  const take = 500
  let skip = 0
  let firstPage = true

  for (;;) {
    const url = firstPage ? "/api/features" : `/api/features?skip=${skip}&take=${take}`
    firstPage = false
    debugLog("[LOAD] Fetching", url, "...")
    const response = await apiFetch(url)
    debugLog("[LOAD] Response status:", response.status)
    const json = (await response.json()) as { features?: DbFeature[]; count?: number } | DbFeature[]

    // Legacy/array responses are already the full payload.
    if (Array.isArray(json)) {
      all.push(...json)
      break
    }

    const page = json.features ?? []
    all.push(...page)
    const total = typeof json.count === "number" ? json.count : all.length
    debugLog("[LOAD] Fetched page", skip, page.length, "of", total)

    if (page.length === 0 || page.length < take || all.length >= total) break
    skip += take
  }

  return all
}

export async function loadFromDatabase(): Promise<void> {
  const featuresStore = useFeaturesStore()
  const appStore = useAppStore()
  debugLog("[LOAD] Starting...")
  appStore.setLoading(true)
  try {
    const features = await fetchAllFeatures()
    debugLog("[LOAD] API returned", features.length, "features")

    if (!features.length) {
      debugLog("[LOAD] No saved features in database.")
      return
    }

    const layerStore = useLayerStore()
    for (const key of LAYER_KEYS) {
      layerStore.clearLayer(key)
    }
    featuresStore.clear()
    // Reset hit-testing state once for the whole load; each dispersed feature
    // below APPENDS via processFeature. (The previous per-feature reset made
    // multiple dispersed features clobber each other — only the last survived.)
    clearDispersedAreas()

    const maplibreFeatures: MaplibreFeature[] = []

    for (const feature of features) {
      const result = processFeature(feature, layerStore, maplibreFeatures)
      if (result === "dispersed") continue
    }

    normalizeLegacyNamingPanels(layerStore, maplibreFeatures)

    featuresStore.batchAdd(maplibreFeatures)
    debugLog("[LOAD] batchAdd", maplibreFeatures.length, "features into features source")

    const communeId = appStore.user?.commune?.id ?? null
    const persistedPhase = loadPhase(communeId)

    if (
      typeof persistedPhase === "number" &&
      persistedPhase >= 0 &&
      persistedPhase < PHASES.length
    ) {
      appStore.setCurrentPhase(persistedPhase)
    } else {
      appStore.setCurrentPhase(0)
    }

    refreshLayerVisibility()
    updateEndpointMarkers()
    debugLog("[LOAD] Loading complete")
  } catch (err) {
    debugError("Load error:", err)
    appStore.setLoadError(true)
  } finally {
    appStore.setLoading(false)
  }
}
