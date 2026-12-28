import { PHASES, DISTRICT_TYPES } from "../../phases"
import { useLayerStore } from "../../stores/layerStore"
import type { ModalResult } from "../../types"
import { showToast } from "../../lib/toast"
import { t } from "../../i18n"
import {
  roundaboutsPointFromGeometry,
  plainRoundaboutsPlacementError,
  roundaboutsRadiusError,
} from "../../lib/roundabouts"
import {
  computeCircleRadius,
  geometryWithinMunicipalLimit,
  pointInDispersedArea,
} from "../rendering/geometry"
import { classifyRoadGeometry, classifyRoadLocation } from "../../lib/roads"
import { roadLineCoordinates, roadTurnViolation } from "../../lib/road-turn"

export function checkRoundaboutsPlacement(
  geometry: GeoJSON.Geometry,
  drawingPhase: (typeof PHASES)[number],
  isRoundabout: boolean,
): boolean {
  if (drawingPhase.key !== "roundabouts") return true
  // Roundabouts share the roundabouts layer with the plain city-center subtype but are not capped.
  if (isRoundabout) return true

  const state = useLayerStore().$state
  const error = plainRoundaboutsPlacementError(
    roundaboutsPointFromGeometry(geometry),
    state.areas ?? [],
    state.roundabouts ?? [],
  )
  if (error) {
    showToast(
      t(
        error === "outside_urban_area"
          ? "alert_plain_roundabouts_must_be_in_urban_area"
          : "map_plain_roundabouts_exists",
      ),
      "error",
    )
    return false
  }
  return true
}

export function checkDistrictPlacement(
  geometry: GeoJSON.Geometry,
  drawingPhase: (typeof PHASES)[number],
  modalResult: ModalResult,
): boolean {
  if (drawingPhase.key !== "districts") return true
  const districtTypeKey = modalResult.type === "districts" ? modalResult.districtTypeKey : undefined
  const districtType = DISTRICT_TYPES.find((d) => d.key === districtTypeKey)
  if (!districtType || districtType.allowInDispersed) return true
  if (geometry.type !== "Polygon") return true
  const ring = geometry.coordinates?.[0] ?? []
  // if any vertex falls in dispersed settlement, reject (similar to legacy scattered rule)
  for (const c of ring) {
    const lng = c[0]
    const lat = c[1]
    if (typeof lat === "number" && typeof lng === "number" && pointInDispersedArea(lat, lng)) {
      showToast(t("alert_district_type_in_dispersed"), "error")
      return false
    }
  }
  return true
}

export function checkRoadPlacement(
  geometry: GeoJSON.Geometry,
  drawingPhase: (typeof PHASES)[number],
  modalResult: ModalResult,
): boolean {
  if (drawingPhase.key !== "roads") return true
  const roadTypeKey = modalResult.type === "roads" ? modalResult.roadTypeKey : undefined
  if (!roadTypeKey) return true
  const areas = useLayerStore().$state.areas ?? []
  // Urban road types are only allowed inside a main/secondary urban area;
  // dispersed road types only outside one. Boundary-snapped endpoints don't
  // decide the side — the road's direction into or out of the settlement does.
  const err = classifyRoadGeometry(roadLineCoordinates(geometry), roadTypeKey, areas)
  if (err === "inside_urban_area") {
    showToast(t("alert_road_type_outside_urban_area_only"), "error")
    return false
  }
  if (err === "outside_urban_area") {
    showToast(t("alert_road_type_in_urban_area_only"), "error")
    return false
  }
  return true
}

/**
 * Urban roads must not turn 90° or more (per corner, accumulated, or overall).
 * A road drawn inside a main/secondary urban area cannot be a dispersed type,
 * so the cap applies before the info menu opens. Roads outside urban areas may
 * be dispersed (free turns) and are validated after type selection instead.
 */
export function checkRoadTurnAngleBeforeModal(
  geometry: GeoJSON.Geometry,
  drawingPhase: (typeof PHASES)[number],
): boolean {
  if (drawingPhase.key !== "roads") return true
  const coords = roadLineCoordinates(geometry)
  const areas = useLayerStore().$state.areas ?? []
  const location = classifyRoadLocation(coords, areas)
  // Boundary-only roads are ambiguous (either road family is allowed), so let
  // the post-modal check apply the turn cap according to the chosen type.
  if (location !== "urban") return true
  if (roadTurnViolation(coords, null)) {
    showToast(t("map_road_turn_too_sharp"), "error")
    return false
  }
  return true
}

/**
 * Urban road types must not turn 90° or more. Dispersed-settlement road types
 * (motorway/national/wilaya/communal) link sparse settlements across the
 * countryside, so they are allowed to turn freely — including over 90°.
 *
 * Runs after the type modal because the limit depends on the selected road
 * type; the geometry alone cannot tell urban from dispersed.
 */
export function checkRoadTurnAngle(
  geometry: GeoJSON.Geometry,
  drawingPhase: (typeof PHASES)[number],
  modalResult: ModalResult,
): boolean {
  if (drawingPhase.key !== "roads") return true
  const roadTypeKey = modalResult.type === "roads" ? modalResult.roadTypeKey : undefined
  // Accept any linear geometry (LineString, Polygon, MultiLineString, …): the
  // turn cap must run before `normalizeGeometry` collapses a non-LineString road
  // into a LineString, otherwise such a draw would skip the check entirely.
  const coords = roadLineCoordinates(geometry)
  if (roadTurnViolation(coords, roadTypeKey)) {
    showToast(t("map_road_turn_too_sharp"), "error")
    return false
  }
  return true
}

// ─── GEOMETRY VALIDATION ──────────────────────────────────────────────────────

function isNullIslandPoint(geometry: GeoJSON.Geometry): boolean {
  if (geometry.type !== "Point") return false
  const [lng, lat] = geometry.coordinates
  return Number.isFinite(lng) && Number.isFinite(lat) && lng === 0 && lat === 0
}

export function validateGeometry(
  geometry: GeoJSON.Geometry,
  phase: (typeof PHASES)[number],
  _geomanFeatureData?: Record<string, unknown>,
): boolean {
  if (!geometryWithinMunicipalLimit(geometry as GeoJSON.Geometry & { radius?: number })) {
    showToast(t("alert_outside_boundary", { feature: phase.label }), "error")
    return false
  }

  // A degenerate marker at (0,0) is a placeholder, not a map position. It used
  // to be persisted as an entrance and hold the even/odd slot that belongs to
  // the first real entrance on that side.
  if (phase.key === "houseEntrances" && isNullIslandPoint(geometry)) {
    showToast(t("alert_entrance_invalid_position"), "error")
    return false
  }

  if (geometry.type === "LineString" && geometry.coordinates.length < 2) {
    showToast(t("map_road_min_points"), "error")
    return false
  }
  if (
    geometry.type === "Polygon" &&
    (!geometry.coordinates[0] || geometry.coordinates[0].length < 3)
  ) {
    showToast(t("map_area_min_points"), "error")
    return false
  }
  if (phase.key === "roundabouts") {
    let radius = (geometry as { radius?: number }).radius
    if (geometry.type === "Polygon" && geometry.coordinates[0]?.length >= 3) {
      const coords = geometry.coordinates[0] as [number, number][]
      let sumLat = 0,
        sumLng = 0
      for (const [lng, lat] of coords) {
        sumLat += lat
        sumLng += lng
      }
      const centerLat = sumLat / coords.length
      const centerLng = sumLng / coords.length
      radius = computeCircleRadius(centerLat, centerLng, coords)
    }
    // Shared rule — the modal validation in useFeatureValidation enforces the
    // same limits with inline errors instead of toasts.
    const radiusError = roundaboutsRadiusError(radius)
    if (radiusError === "too_small") {
      showToast(t("map_roundabouts_too_small"), "error")
      return false
    }
    if (radiusError === "too_large") {
      showToast(t("map_roundabouts_too_large"), "error")
      return false
    }
  }
  return true
}
