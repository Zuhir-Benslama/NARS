// ─── FEATURE SUB-TYPE DEFINITIONS ─────────────────────────────────────
// All per-phase feature type lists: area types, district types, road types,
// public space types, and public building sector/type hierarchies.
//
// Importers: FeatureModal.vue, map/styles.ts, map/labels.ts, map/create-handler.ts────────

export interface AreaType {
  key: string
  label: string
  color: string
  urbanClassification?: "urban" | "dispersed"
}

export interface DistrictType {
  key: string
  label: string
  allowInDispersed?: boolean
}

export interface RoadType {
  key: string
  label: string
  category: "primary" | "secondary" | "tertiary" | "dispersed"
}

export interface PublicSpaceType {
  key: string
  label: string
  color: string
}

export interface RoundaboutsSubtype {
  key: string
  label: string
}

// Settlement types. Main/secondary urban areas are subtypes of urban areas.
// "urbanClassification" is used for validation and UI grouping.
export const AREA_TYPES: AreaType[] = [
  {
    key: "central_urban",
    label: "Main Urban Area",
    color: "#c0392b",
    urbanClassification: "urban",
  },
  {
    key: "secondary_urban",
    label: "Secondary Urban Area",
    color: "#8e44ad",
    urbanClassification: "urban",
  },
  {
    key: "isolated_dwelling",
    label: "Isolated dwelling",
    color: "#7f8c8d",
    urbanClassification: "dispersed",
  },
  { key: "hamlet", label: "Hamlet", color: "#95a5a6", urbanClassification: "dispersed" },
  { key: "village", label: "Village", color: "#16a085", urbanClassification: "dispersed" },
  {
    key: "large_village",
    label: "Large village",
    color: "#1abc9c",
    urbanClassification: "dispersed",
  },
  { key: "small_town", label: "Small town", color: "#d35400", urbanClassification: "dispersed" },
  { key: "town", label: "Town", color: "#e67e22", urbanClassification: "urban" },
  { key: "city", label: "City", color: "#c0392b", urbanClassification: "urban" },
]

/**
 * Settlement type keys classified as "urban". Derived from AREA_TYPES so the
 * classification never drifts from the type table (backend counterpart:
 * FeatureTypes.AreaLayers.Urban). Used for urban-area containment rules and
 * for bounding road generation/orientation to urban settlements.
 */
export const URBAN_AREA_TYPE_KEYS: ReadonlySet<string> = new Set(
  AREA_TYPES.filter((a) => a.urbanClassification === "urban").map((a) => a.key),
)

/** Settlement type keys classified as "dispersed" (backend: DispersedSettlementTypes). */
export const DISPERSED_AREA_TYPE_KEYS: ReadonlySet<string> = new Set(
  AREA_TYPES.filter((a) => a.urbanClassification === "dispersed").map((a) => a.key),
)

/**
 * Main and secondary urban areas. The roads phase uses exactly these two
 * settlement types as the boundary between urban and outside-urban roads:
 * urban road types are allowed inside them, dispersed road types outside.
 */
export const MAIN_SECONDARY_URBAN_AREA_TYPE_KEYS: ReadonlySet<string> = new Set([
  "central_urban",
  "secondary_urban",
])

// ── District types ────────────────────────────────────────────────────

export const DISTRICT_TYPES: DistrictType[] = [
  { key: "housing_estate", label: "Housing Estate" },
  { key: "cite", label: "Cité" },
  { key: "urban_pole", label: "Urban Pole" },
  { key: "district", label: "District" },
  { key: "trad_activities_zone", label: "Trad. Activities Zone" },
  { key: "industry_zone", label: "Industry Zone", allowInDispersed: true },
]

// ── Roundabouts subtypes: plain city center vs. true roundabout ───────

export const ROUNDABOUTS_SUBTYPES: RoundaboutsSubtype[] = [
  { key: "city_center", label: "City Center" },
  { key: "roundabout", label: "Roundabout" },
]

// ── Road types ────────────────────────────────────────────────────────

export const ROAD_TYPES: RoadType[] = [
  { key: "boulevard", label: "Boulevard", category: "primary" },
  { key: "avenue", label: "Avenue", category: "primary" },
  { key: "street", label: "Street", category: "secondary" },
  { key: "drive", label: "Drive", category: "tertiary" },
  { key: "lane", label: "Lane", category: "tertiary" },
  { key: "cul_de_sac", label: "Cul-de-sac", category: "tertiary" },
  { key: "way", label: "Way", category: "tertiary" },
  // Dispersed-settlement road types
  { key: "high_speed_motorway", label: "High speed motorway", category: "dispersed" },
  { key: "national_road", label: "National road", category: "dispersed" },
  { key: "wilaya_road", label: "Wilaya road", category: "dispersed" },
  { key: "communal_road", label: "Communal road", category: "dispersed" },
  { key: "dirt_road", label: "Dirt road", category: "dispersed" },
]

// ── Public space types ────────────────────────────────────────────────

export const PUBLIC_SPACE_TYPES: PublicSpaceType[] = [
  { key: "garden", label: "Garden", color: "#27ae60" },
  { key: "square", label: "Square", color: "#2980b9" },
]

// ── Public building sector / type hierarchy ───────────────────────────

export interface PublicBuildingType {
  key: string
  label: string
}

export interface PublicBuildingSector {
  key: string
  label: string
  buildings: PublicBuildingType[]
}

export const PUBLIC_BUILDING_SECTORS: PublicBuildingSector[] = [
  {
    key: "banking_postal",
    label: "Banking & Postal",
    buildings: [
      { key: "bank", label: "Bank" },
      { key: "post_office", label: "Post Office" },
    ],
  },
  {
    key: "commerce",
    label: "Commerce",
    buildings: [
      { key: "trade_centre", label: "Trade Centre" },
      { key: "weekly_market", label: "Weekly Market" },
      { key: "neighbourhood_market", label: "Neighbourhood Market" },
    ],
  },
  {
    key: "culture",
    label: "Culture",
    buildings: [
      { key: "library", label: "Library" },
      { key: "museum", label: "Museum" },
      { key: "theater", label: "Theater" },
    ],
  },
  {
    key: "defence_security",
    label: "Defence and Security",
    buildings: [
      { key: "borders_guard", label: "Borders Guard Unit" },
      { key: "customs", label: "Customs Unit" },
      { key: "fire_station", label: "Fire Station Unit" },
      { key: "gendarmes", label: "Gendarmes Unit" },
      { key: "military_barrack", label: "Military Barrack" },
      { key: "police_station", label: "Police Station" },
    ],
  },
  {
    key: "government_law",
    label: "Government & Law",
    buildings: [{ key: "administrative_branch", label: "Administrative Branch" }],
  },
  {
    key: "healthcare",
    label: "Healthcare",
    buildings: [
      { key: "public_hospital", label: "Public Hospital Establishment" },
      { key: "neighborhood_health", label: "Public Neighborhood Health Establishment" },
      { key: "specialized_hospital", label: "Specialized Hospital Establishment" },
      { key: "treatment_room", label: "Treatment Room" },
      { key: "university_hospital", label: "University Hospital Center" },
    ],
  },
  {
    key: "higher_education",
    label: "Higher Education",
    buildings: [
      { key: "research_institute", label: "Research Institute" },
      { key: "university", label: "University" },
      { key: "university_dormitory", label: "University Dormitory" },
    ],
  },
  {
    key: "national_education",
    label: "National Education",
    buildings: [
      { key: "primary_school", label: "Primary School" },
      { key: "college", label: "College" },
      { key: "high_school", label: "High School" },
    ],
  },
  {
    key: "religious",
    label: "Religious",
    buildings: [
      { key: "cemetery", label: "Cemetery" },
      { key: "mosque", label: "Mosque" },
    ],
  },
  {
    key: "tourism",
    label: "Tourism",
    buildings: [
      { key: "hostel", label: "Hostel" },
      { key: "hotel", label: "Hotel" },
      { key: "motel", label: "Motel" },
    ],
  },
  {
    key: "transport",
    label: "Transport",
    buildings: [
      { key: "airport", label: "Airport" },
      { key: "bus_station", label: "Bus Station" },
      { key: "train_station", label: "Train Station" },
    ],
  },
  {
    key: "vocational_training",
    label: "Vocational Training and Education",
    buildings: [
      {
        key: "specialized_vocational_institute",
        label: "National Specialized Vocational Training Institute",
      },
      { key: "vocational_education_institute", label: "Vocational Education Institute" },
      {
        key: "vocational_apprenticeship_center",
        label: "Vocational Training and Apprenticeship Center",
      },
      { key: "vocational_training_institute", label: "Vocational Training Institute" },
    ],
  },
  {
    key: "youth_sports",
    label: "Youth & Sports",
    buildings: [
      { key: "sports_hall", label: "Sports Hall" },
      { key: "leisure_center", label: "Leisure Center" },
      { key: "sports_complex", label: "Sports Complex" },
      { key: "stadium", label: "Stadium" },
      { key: "swimming_pool", label: "Swimming Pool" },
      { key: "youth_clubs", label: "Youth Clubs" },
      { key: "youth_hostel", label: "Youth Hostel" },
    ],
  },
]
