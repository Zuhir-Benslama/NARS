// ─── PHASE PIPELINE ───────────────────────────────────────────────────
// Defines the 8 mapping phases and the API-layer → phase-key lookup table.
//
// Feature sub-type data (AREA_TYPES, DISTRICT_TYPES, ROAD_TYPES, etc.) has been
// moved to types/feature-types.ts. They are re-exported here for backward compatibility
// so existing imports don't need updating.

import type { Phase } from "./types"
import type { FeatureTypeKey } from "./types/features"

import {
  AREA_TYPES,
  DISPERSED_AREA_TYPE_KEYS,
  DISTRICT_TYPES,
  ROAD_TYPES,
  PUBLIC_SPACE_TYPES,
  PUBLIC_BUILDING_SECTORS,
  ROUNDABOUTS_SUBTYPES,
  URBAN_AREA_TYPE_KEYS,
} from "./types/feature-types"

export type {
  AreaType,
  DistrictType,
  RoadType,
  PublicSpaceType,
  RoundaboutsSubtype,
} from "./types/feature-types"
export {
  AREA_TYPES,
  DISPERSED_AREA_TYPE_KEYS,
  DISTRICT_TYPES,
  ROAD_TYPES,
  PUBLIC_SPACE_TYPES,
  PUBLIC_BUILDING_SECTORS,
  ROUNDABOUTS_SUBTYPES,
  URBAN_AREA_TYPE_KEYS,
}

// ─── PHASES ───────────────────────────────────────────────────────────

export const PHASES: Phase[] = [
  {
    index: 0,
    key: "areas",
    label: "phase_areas_label",
    drawType: "polygon",
    color: "#8e44ad",
    hint: "phase_areas_hint",
    geometryType: "Polygon",
  },
  {
    index: 1,
    key: "districts",
    label: "phase_districts_label",
    drawType: "polygon",
    color: "#f39c12",
    hint: "phase_districts_hint",
    geometryType: "Polygon",
  },
  {
    index: 2,
    key: "roundabouts",
    label: "phase_roundabouts_label",
    drawType: "circle",
    color: "#e74c3c",
    hint: "phase_roundabouts_hint",
    geometryType: "Point",
  },
  {
    index: 3,
    key: "roads",
    label: "phase_roads_label",
    drawType: "polyline",
    color: "#3498db",
    hint: "phase_roads_hint",
    geometryType: "LineString",
  },
  {
    index: 4,
    key: "publicBuildings",
    label: "phase_publicBuildings_label",
    drawType: "polygon",
    color: "#e67e22",
    hint: "phase_publicBuildings_hint",
    geometryType: "Polygon",
  },
  {
    index: 5,
    key: "publicSpaces",
    label: "phase_publicSpaces_label",
    drawType: "polygon",
    color: "#2ecc71",
    hint: "phase_publicSpaces_hint",
    geometryType: "Polygon",
  },
  {
    index: 6,
    key: "houseEntrances",
    label: "phase_houseEntrances_label",
    drawType: "marker",
    color: "#27ae60",
    hint: "phase_houseEntrances_hint",
    geometryType: "Point",
  },
  {
    index: 7,
    key: "namingPanels",
    label: "phase_namingPanels_label",
    drawType: "marker",
    color: "#9b59b6",
    hint: "phase_namingPanels_hint",
    geometryType: "Point",
  },
]

/**
 * Single source for the roundabouts stroke color. The phase table owns the
 * color; feature styling (loader, draw-save, context-menu) must reference
 * this constant instead of hardcoding "#e74c3c" again.
 */
export const ROUNDABOUTS_COLOR = PHASES.find((p) => p.key === "roundabouts")?.color ?? "#e74c3c"

// ─── PHASE VISIBILITY ─────────────────────────────────────────────────
// Which phases are rendered while a given phase is active (Matrix-driven from
// Phases.xlsx). Shared by rendering (map filters in rendering/labels.ts) and
// snapping so snap targets never include features the user cannot see.
export const PHASE_VISIBILITY: Record<string, string[]> = {
  areas: ["areas"],
  districts: ["areas", "districts"],
  roundabouts: ["areas", "roundabouts"],
  roads: ["areas", "roundabouts", "roads"],
  houseEntrances: ["areas", "roundabouts", "roads", "houseEntrances"],
  publicBuildings: ["areas", "publicBuildings"],
  publicSpaces: ["areas", "publicSpaces"],
  // Keep naming-panel source context visible, but rendering dims it so panels
  // remain the primary focus (see rendering/labels.ts).
  namingPanels: ["areas", "districts", "roads", "publicBuildings", "publicSpaces", "namingPanels"],
}

/** Phase keys whose features are visible while `currentPhaseKey` is active. */
export function getVisiblePhaseKeys(currentPhaseKey: string): string[] {
  return PHASE_VISIBILITY[currentPhaseKey] ?? [currentPhaseKey]
}

// ─── DISPERSED SETTLEMENT VISIBILITY ──────────────────────────────────
// Dispersed settlements (isolated dwelling, hamlet, village, large village,
// small town) stay visible as context in most phases, but are hidden while
// editing phases that only operate inside urban settlements (districts,
// roundabouts, roads). They remain visible in the areas phase and in the
// public buildings/spaces, house entrances and naming panels phases.
export const DISPERSED_SETTLEMENT_HIDDEN_PHASES: ReadonlySet<string> = new Set([
  "districts",
  "roundabouts",
  "roads",
])

/** True when dispersed settlements must be hidden while `phaseKey` is active. */
export function hidesDispersedSettlements(phaseKey: string): boolean {
  return DISPERSED_SETTLEMENT_HIDDEN_PHASES.has(phaseKey)
}

// ─── getApiLayerToPhase ───────────────────────────────────────────────
// Auto-generated from feature-types.ts — no manual sync needed when
// adding new sub-types. Maps every DB layer value to its phase key.

let _apiLayerToPhase: Record<string, FeatureTypeKey> | null = null

export function getApiLayerToPhase(): Record<string, FeatureTypeKey> {
  if (_apiLayerToPhase) return _apiLayerToPhase

  const map: Record<string, FeatureTypeKey> = {}

  for (const t of AREA_TYPES) map[t.key] = "areas"
  // Legacy layers are still accepted while old rows migrate to `roundabouts`.
  map.city_center = "roundabouts"
  map.roundabout = "roundabouts"
  map.roundabouts = "roundabouts"
  for (const t of DISTRICT_TYPES) map[t.key] = "districts"
  for (const t of ROAD_TYPES) map[t.key] = "roads"
  map.main_entrance = "houseEntrances"
  map.secondary_entrance = "houseEntrances"
  map.public_building = "publicBuildings"
  for (const sector of PUBLIC_BUILDING_SECTORS) {
    for (const b of sector.buildings) map[b.key] = "publicBuildings"
  }
  // Legacy layers are still accepted for features saved before the type renames.
  for (const key of [
    "convention_centre",
    "public_market",
    "school",
    "school_library",
    "indoor_arena",
  ]) {
    map[key] = "publicBuildings"
  }
  for (const t of PUBLIC_SPACE_TYPES) map[t.key] = "publicSpaces"
  map.naming_panel = "namingPanels"

  _apiLayerToPhase = map
  return map
}
