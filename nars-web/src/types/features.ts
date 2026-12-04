import type { LatLng } from "./coordinates"

export type SpecialNumberingMode = "cite" | "roundabout" | "square"

export type FeatureTypeKey =
  | "areas"
  | "districts"
  | "roundabouts"
  | "roads"
  | "publicBuildings"
  | "publicSpaces"
  | "houseEntrances"
  | "namingPanels"

// ── Permissive bag-of-optional-fields (backward compat for stores / generic code) ──

export interface FeatureData {
  type: FeatureTypeKey
  label: string
  labelAr?: string
  labelFr?: string
  labelEn?: string
  labelLatin?: string
  decisionNumber?: string
  decisionDate?: string
  coordinates?: LatLng[]
  lat?: number
  lng?: number
  radius?: number
  areaTypeKey?: string
  districtTypeKey?: string
  roadTypeKey?: string
  roadDbId?: string
  roadLabel?: string
  side?: "left" | "right"
  entranceNumber?: number
  numberSuffix?: string
  numberingMode?: SpecialNumberingMode
  numberingFeatureId?: string
  numberingStart?: LatLng
  mainEntranceDbId?: string
  mainEntranceLabel?: string
  bisNumber?: number
  entranceTypeKey?: "main_entrance" | "secondary_entrance"
  numberingOutsideBandM?: number
  roundaboutsTypeKey?: string
  /** Legacy JSON key written before roundabouts became a single layer. */
  cityCenterTypeKey?: string
  spaceTypeKey?: string
  sectorKey?: string
  buildingTypeKey?: string
  geometry?: string
}

// ── Strict per-type interfaces (only relevant fields per type) ─────────────────

interface CommonFields {
  type: FeatureTypeKey
  label: string
  labelAr?: string
  labelFr?: string
  labelEn?: string
  labelLatin?: string
  coordinates?: LatLng[]
  geometry?: string
}

export interface AreaFeatureData extends CommonFields {
  type: "areas"
  decisionNumber: string
  decisionDate: string
  areaTypeKey: string
}
export interface DistrictFeatureData extends CommonFields {
  type: "districts"
  decisionNumber: string
  decisionDate: string
  districtTypeKey: string
}
export interface RoundaboutsFeatureData extends CommonFields {
  type: "roundabouts"
  decisionNumber: string
  decisionDate: string
  radius?: number
  lat?: number
  lng?: number
  roundaboutsTypeKey?: string
  numberingOutsideBandM?: number
}
export interface RoadFeatureData extends CommonFields {
  type: "roads"
  decisionNumber: string
  decisionDate: string
  roadTypeKey: string
}
export interface HouseEntranceFeatureData extends CommonFields {
  type: "houseEntrances"
  entranceTypeKey: "main_entrance" | "secondary_entrance"
  roadDbId?: string
  roadLabel?: string
  side?: "left" | "right"
  entranceNumber?: number
  numberSuffix?: string
  numberingMode?: SpecialNumberingMode
  numberingFeatureId?: string
  numberingStart?: LatLng
  mainEntranceDbId?: string
  mainEntranceLabel?: string
  bisNumber?: number
  lat?: number
  lng?: number
}
export interface PublicBuildingFeatureData extends CommonFields {
  type: "publicBuildings"
  decisionNumber: string
  decisionDate: string
  sectorKey: string
  buildingTypeKey: string
}
export interface PublicSpaceFeatureData extends CommonFields {
  type: "publicSpaces"
  decisionNumber: string
  decisionDate: string
  spaceTypeKey: string
  numberingOutsideBandM?: number
}
export interface NamingPanelFeatureData extends CommonFields {
  type: "namingPanels"
  lat?: number
  lng?: number
  /** Phase key of the feature this panel was generated from (districts, roads, ...). */
  sourcePhaseKey?: FeatureTypeKey
  /** Subtype key of the source feature (e.g. primary_road, school). */
  sourceSubtypeKey?: string
  /** DB id of the source feature, so regeneration can update/remove derived panels. */
  sourceDbId?: string
}

export type FeatureDataByType =
  | AreaFeatureData
  | DistrictFeatureData
  | RoundaboutsFeatureData
  | RoadFeatureData
  | HouseEntranceFeatureData
  | PublicBuildingFeatureData
  | PublicSpaceFeatureData
  | NamingPanelFeatureData

export interface LayerEntry<T = FeatureDataByType> {
  id: string
  dbId: string
  data: T
  type: "polygon" | "line" | "circle" | "marker"
}
