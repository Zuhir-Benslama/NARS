// ─── DRAW SAVE ────────────────────────────────────────────────────────────────
// Handles saving a completed drawing to the database, updating the feature store,
// and resetting the draw mode for the next feature.

import { AREA_TYPES, PHASES } from "../../phases"
import { useLayerStore } from "../../stores/layerStore"
import type { FeatureDataByType, ModalResult } from "../../types"
import { getCtx } from "../core/state"
import { useFeaturesStore } from "../../stores/featuresStore"

import { buildDrawControl, clearEdgeVisibilityPoll } from "./draw-control"
import { refreshLayerVisibility } from "../rendering/labels"
import { computeCircleRadius, closeRing } from "../rendering/geometry"
import { ROUNDABOUTS_COLOR } from "../../phases"
import { getFeatureType } from "../house-numbering"
import { getUserMessageKey } from "../../lib/errors"
import { showToast } from "../../lib/toast"
import { debugError } from "../../utils/debug"
import { t } from "../../i18n"
import { updateEndpointMarkers } from "../roads/road-directions"
import {
  buildFeatureData,
  featureDataToGeometry,
  roundaboutsGeometryKind,
} from "../features/feature-data"
import { displayLabelFor } from "../features/feature-labels"
import { DRAW_CONFIG, ROUNDABOUTS_CONFIG } from "../../config"
import {
  roundaboutsPointFromGeometry,
  roundaboutsRadiusError,
  plainRoundaboutsPlacementError,
} from "../../lib/roundabouts"
import { geometryWithinMunicipalLimit, pointInDispersedArea } from "../rendering/geometry"
import { pointInMainSecondaryUrbanArea } from "../../lib/roads"
import { roadLineCoordinates, roadTurnViolation } from "../../lib/road-turn"
import { DISTRICT_TYPES, ROAD_TYPES } from "../../phases"
import { saveToDatabase } from "../features/feature-persistence"
import { openModalForFeature } from "./draw-modal"
import { getDrawingPhase, setSavingFeature, repatchMarker } from "./draw-state"
import { areaStyle } from "../rendering/styles"
import { delay } from "../../utils/time"

// ─── GEOMAN CLEANUP HELPER ─────────────────────────────────────────────────────
// Geoman's feature data type is poorly typed — accessing .delete() requires
// an unchecked cast. Extracting it here avoids repeating the cast pattern.

interface GeomanFeature {
  delete?: () => void
}

function deleteGeomanFeature(feature: Record<string, unknown>): void {
  try {
    ;(feature as unknown as GeomanFeature).delete?.()
  } catch (err) {
    debugError("[GEOMAN] delete:", err)
  }
}

// ─── GEOMETRY NORMALIZATION ───────────────────────────────────────────────────

export function normalizeGeometry(
  geometry: GeoJSON.Geometry,
  drawType: string,
): GeoJSON.Point | GeoJSON.LineString | GeoJSON.Polygon {
  if (drawType === "polyline" && geometry.type === "Polygon") {
    const ring = geometry.coordinates[0].map((c) => [c[0], c[1]] as [number, number])
    return { type: "LineString", coordinates: ring }
  }
  if (drawType === "polygon" && geometry.type === "LineString") {
    const ring = geometry.coordinates.map((c) => [c[0], c[1]] as [number, number])
    return { type: "Polygon", coordinates: [closeRing(ring)] }
  }
  if (geometry.type === "MultiPolygon" || geometry.type === "MultiLineString") {
    debugError("[NORMALIZE] Unexpected geometry type:", geometry.type)
    if (geometry.type === "MultiLineString") {
      return { type: "LineString", coordinates: geometry.coordinates[0] ?? [] }
    }
    const outer = (geometry as GeoJSON.MultiPolygon).coordinates[0]?.[0] ?? []
    return { type: "Polygon", coordinates: [outer.map((c) => [c[0], c[1]] as [number, number])] }
  }
  return geometry as GeoJSON.Point | GeoJSON.LineString | GeoJSON.Polygon
}

// ─── FEATURE STYLE ────────────────────────────────────────────────────────────

export function getDefaultStyle(color: string): Record<string, unknown> {
  return {
    fillColor: color,
    fillOpacity: 0.1,
    lineColor: color,
    lineWidth: 2,
    circleColor: color,
    circleRadius: 8,
    textColor: "#333333",
  }
}

export function getFeatureStyle(
  phase: (typeof PHASES)[number],
  modalResult: ModalResult,
): Record<string, unknown> {
  const style = getDefaultStyle(phase.color)

  if (phase.key === "areas") {
    const areaType = modalResult.type === "areas" ? modalResult.areaTypeKey : undefined
    const s = areaStyle(areaType ?? "central_urban")
    style.fillColor = s.lineColor
    style.fillOpacity = 0
    style.lineColor = s.lineColor
    style.lineWidth = s.lineWidth
  } else if (phase.key === "districts") {
    style.fillColor = phase.color
    style.fillOpacity = 0
    style.lineColor = phase.color
    style.lineWidth = 3
  } else if (phase.key === "publicBuildings") {
    style.fillColor = phase.color
    style.fillOpacity = 0.25
    style.lineColor = phase.color
    style.lineWidth = 3
  } else if (phase.key === "publicSpaces") {
    style.fillColor = phase.color
    style.fillOpacity = 0.2
    style.lineColor = phase.color
    style.lineWidth = 3
  } else if (phase.drawType === "polyline") {
    style.lineColor = phase.color
    style.lineWidth = 8
    delete style.fillColor
    delete style.fillOpacity
  } else if (phase.key === "houseEntrances") {
    style.circleColor = phase.color
    style.circleRadius = 10
    style.textColor = "#000000"
  } else if (phase.key === "namingPanels") {
    style.circleColor = phase.color
    style.circleRadius = 9
    style.textColor = "#2d3436"
  }

  return style
}

// ─── ROUNDABOUTS CHECK ────────────────────────────────────────────

function checkRoundaboutsPlacement(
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

function checkDistrictPlacement(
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

function checkRoadPlacement(
  geometry: GeoJSON.Geometry,
  drawingPhase: (typeof PHASES)[number],
  modalResult: ModalResult,
): boolean {
  if (drawingPhase.key !== "roads") return true
  const roadTypeKey = modalResult.type === "roads" ? modalResult.roadTypeKey : undefined
  const roadType = ROAD_TYPES.find((r) => r.key === roadTypeKey)
  if (!roadType) return true
  const isDispersed = roadType.category === "dispersed"
  const areas = useLayerStore().$state.areas ?? []
  // Urban road types are only allowed inside a main/secondary urban area;
  // dispersed road types only outside one. Every vertex must agree so a road
  // cannot straddle the boundary with the wrong type.
  for (const { lat, lng } of roadLineCoordinates(geometry)) {
    if (typeof lat !== "number" || typeof lng !== "number") continue
    const inUrbanArea = pointInMainSecondaryUrbanArea({ lat, lng }, areas)
    if (isDispersed && inUrbanArea) {
      showToast(t("alert_road_type_outside_urban_area_only"), "error")
      return false
    }
    if (!isDispersed && !inUrbanArea) {
      showToast(t("alert_road_type_in_urban_area_only"), "error")
      return false
    }
  }
  return true
}

/**
 * Urban roads must not turn 90° or more (per corner, accumulated, or overall).
 * A road drawn inside a main/secondary urban area cannot be a dispersed type,
 * so the cap applies before the info menu opens. Roads outside urban areas may
 * be dispersed (free turns) and are validated after type selection instead.
 */
function checkRoadTurnAngleBeforeModal(
  geometry: GeoJSON.Geometry,
  drawingPhase: (typeof PHASES)[number],
): boolean {
  if (drawingPhase.key !== "roads") return true
  const coords = roadLineCoordinates(geometry)
  const areas = useLayerStore().$state.areas ?? []
  const inUrbanArea = coords.some(
    ({ lat, lng }) =>
      typeof lat === "number" &&
      typeof lng === "number" &&
      pointInMainSecondaryUrbanArea({ lat, lng }, areas),
  )
  if (!inUrbanArea) return true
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
function checkRoadTurnAngle(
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

// ─── ROUNDABOUTS GEOMETRY OVERRIDE ───────────────────────────────────

function applyRoundaboutsOverride(
  featureData: FeatureDataByType,
  style: Record<string, unknown>,
  storeGeometry: GeoJSON.Geometry,
): { style: Record<string, unknown>; storeGeometry: GeoJSON.Geometry } {
  const d = featureData as { radius?: number; lat?: number; lng?: number }
  if (!d.radius || d.lat == null || d.lng == null) return { style, storeGeometry }
  const geometryKind = roundaboutsGeometryKind(featureData)
  const isFilled = geometryKind === "filledCircle"
  return {
    storeGeometry: featureDataToGeometry(d, geometryKind),
    style: {
      ...(isFilled
        ? {
            fillColor: ROUNDABOUTS_COLOR,
            fillOpacity: ROUNDABOUTS_CONFIG.cityCenterFillOpacity,
          }
        : {}),
      lineColor: ROUNDABOUTS_COLOR,
      lineWidth: ROUNDABOUTS_CONFIG.ringStrokeWidth,
      textColor: "#333333",
      radius: d.radius,
    },
  }
}

// ─── STORE PAYLOAD BUILDER ──────────────────────────────────────────

interface StorePayload {
  dbId: string
  style: Record<string, unknown>
  storeGeometry: GeoJSON.Geometry
}

function buildStorePayload(
  saveId: string,
  geometry: GeoJSON.Geometry,
  drawingPhase: (typeof PHASES)[number],
  modalResult: ModalResult,
  featureData: FeatureDataByType,
): StorePayload {
  const style = getFeatureStyle(drawingPhase, modalResult)
  const storeGeometry = normalizeGeometry(geometry, drawingPhase.drawType)

  if (drawingPhase.key !== "roundabouts") return { dbId: saveId, style, storeGeometry }

  const overridden = applyRoundaboutsOverride(featureData, style, storeGeometry)
  return { dbId: saveId, style: overridden.style, storeGeometry: overridden.storeGeometry }
}

// ─── STORE & UI UPDATE ──────────────────────────────────────────────

async function updateStoresAfterSave(
  featureId: string,
  payload: StorePayload,
  drawingPhase: (typeof PHASES)[number],
  featureData: FeatureDataByType,
  narsDrawType: string,
): Promise<void> {
  const featuresStore = useFeaturesStore()
  const areaTypeKey =
    drawingPhase.key === "areas" ? (featureData as { areaTypeKey?: string }).areaTypeKey : undefined
  const areaProperties =
    drawingPhase.key === "areas"
      ? {
          areaTypeKey,
          urbanClassification: AREA_TYPES.find((a) => a.key === areaTypeKey)?.urbanClassification,
        }
      : {}
  featuresStore.add({
    id: featureId,
    geometry: payload.storeGeometry,
    properties: {
      dbId: payload.dbId,
      phaseKey: drawingPhase.key,
      label: displayLabelFor(drawingPhase, featureData),
      geomType: payload.storeGeometry.type,
      ...areaProperties,
      ...payload.style,
    },
  })

  const layerStore = useLayerStore()
  const phaseKey = drawingPhase.key
  layerStore.addFeature(phaseKey, {
    id: featureId,
    dbId: payload.dbId,
    data: featureData,
    type: getFeatureType(narsDrawType),
  })

  refreshLayerVisibility()
  if (drawingPhase.key === "roads") updateEndpointMarkers()
  // House entrances are cached locally and only persisted later (with their
  // computed numbers), so do not claim they were saved to the database now.
  if (drawingPhase.key !== "houseEntrances") {
    showToast(t("map_feature_saved"), "success")
  }
}

// ─── SAVE & UPDATE STORE ──────────────────────────────────────────

async function saveAndUpdateStore(
  geometry: GeoJSON.Geometry,
  drawingPhase: (typeof PHASES)[number],
  modalResult: ModalResult,
  narsDrawType: string,
  featureId: string,
  geomanFeatureData: Record<string, unknown>,
): Promise<void> {
  setSavingFeature(true)
  let saveOk = false
  try {
    const featureData = buildFeatureData(geometry, drawingPhase, modalResult)

    // House entrances are cached locally and only persisted once their house
    // numbers have been computed (see house-numbering.ts), so drawing one
    // does not hit the database.
    if (drawingPhase.key === "houseEntrances") {
      const tempId = `local_${crypto.randomUUID()}`
      const payload = buildStorePayload(tempId, geometry, drawingPhase, modalResult, featureData)
      await updateStoresAfterSave(featureId, payload, drawingPhase, featureData, narsDrawType)
      saveOk = true

      await delay(DRAW_CONFIG.geomanCleanupDelayMs)
      deleteGeomanFeature(geomanFeatureData)
      return
    }

    const saveResult = await saveToDatabase(featureData)
    if (!saveResult.ok || !saveResult.data) {
      // The API refused the save (e.g. its turn-angle cap). Remove the drawn
      // Geoman feature too — leaving it on the map makes a rejected road look
      // saved until the next refresh.
      deleteGeomanFeature(geomanFeatureData)
      showToast(
        saveResult.error?.includes("Road turn")
          ? t("map_road_turn_too_sharp")
          : t("map_save_failed", { error: saveResult.error ?? t("map_save_failed_fallback") }),
        "error",
      )
      return
    }

    const payload = buildStorePayload(
      saveResult.data.id,
      geometry,
      drawingPhase,
      modalResult,
      featureData,
    )
    await updateStoresAfterSave(featureId, payload, drawingPhase, featureData, narsDrawType)
    saveOk = true

    await delay(DRAW_CONFIG.geomanCleanupDelayMs)
    deleteGeomanFeature(geomanFeatureData)
  } catch (err) {
    // Same ghost-feature problem as the refused-save branch above: never leave
    // an unsaved drawing behind looking like it was stored.
    deleteGeomanFeature(geomanFeatureData)
    debugError("[COMPLETE] Save error:", err)
    showToast(t("map_save_failed", { error: t(getUserMessageKey(err)) }), "error")
  } finally {
    setSavingFeature(false)
    if (saveOk) {
      await delay(DRAW_CONFIG.drawModeResetDelayMs)
      await resetDrawMode()
    }
  }
}

// ─── COMPLETE DRAWING ─────────────────────────────────────────────────────────

export async function completeDrawingWithGeometry(
  geometry: GeoJSON.Geometry,
  narsDrawType: string,
  geomanFeatureData: Record<string, unknown>,
): Promise<void> {
  const drawingPhase = getDrawingPhase()
  if (!drawingPhase) return

  if (!validateGeometry(geometry, drawingPhase, geomanFeatureData)) return

  // Urban roads (inside main/secondary urban areas) cannot be dispersed types,
  // so the 90° turn cap applies regardless of the type picked in the info menu.
  // Reject before opening the modal to avoid the confusing "menu then error" flow.
  if (!checkRoadTurnAngleBeforeModal(geometry, drawingPhase)) {
    deleteGeomanFeature(geomanFeatureData)
    void buildDrawControl({
      key: drawingPhase.key,
      drawType: drawingPhase.drawType,
      color: drawingPhase.color,
    })
    repatchMarker()
    return
  }

  const featureId = crypto.randomUUID()
  const gm = getCtx().geoman
  if (gm) {
    clearEdgeVisibilityPoll()
    try {
      await gm.disableDraw()
    } catch (err) {
      debugError("[DRAW-SAVE] disableDraw:", err)
    }
  }

  const modalResult = await openModalForFeature(drawingPhase, featureId, geometry)
  const isRoundabout =
    modalResult?.type === "roundabouts" && modalResult.roundaboutsTypeKey === "roundabout"
  if (modalResult && !checkRoundaboutsPlacement(geometry, drawingPhase, isRoundabout)) {
    deleteGeomanFeature(geomanFeatureData)
    return
  }
  if (modalResult && !checkDistrictPlacement(geometry, drawingPhase, modalResult)) {
    deleteGeomanFeature(geomanFeatureData)
    return
  }
  if (modalResult && !checkRoadPlacement(geometry, drawingPhase, modalResult)) {
    deleteGeomanFeature(geomanFeatureData)
    return
  }
  if (modalResult && !checkRoadTurnAngle(geometry, drawingPhase, modalResult)) {
    deleteGeomanFeature(geomanFeatureData)
    return
  }
  if (!modalResult) {
    deleteGeomanFeature(geomanFeatureData)
    void buildDrawControl({
      key: drawingPhase.key,
      drawType: drawingPhase.drawType,
      color: drawingPhase.color,
    })
    repatchMarker()
    return
  }

  await saveAndUpdateStore(
    geometry,
    drawingPhase,
    modalResult,
    narsDrawType,
    featureId,
    geomanFeatureData,
  )
}

// ─── GEOMETRY VALIDATION ──────────────────────────────────────────────────────

function isNullIslandPoint(geometry: GeoJSON.Geometry): boolean {
  if (geometry.type !== "Point") return false
  const [lng, lat] = geometry.coordinates
  return Number.isFinite(lng) && Number.isFinite(lat) && lng === 0 && lat === 0
}

function validateGeometry(
  geometry: GeoJSON.Geometry,
  phase: (typeof PHASES)[number],
  geomanFeatureData: Record<string, unknown>,
): boolean {
  const cleanup = () => deleteGeomanFeature(geomanFeatureData)

  if (!geometryWithinMunicipalLimit(geometry as GeoJSON.Geometry & { radius?: number })) {
    showToast(t("alert_outside_boundary", { feature: phase.label }), "error")
    cleanup()
    return false
  }

  // A degenerate marker at (0,0) is a placeholder, not a map position. It used
  // to be persisted as an entrance and hold the even/odd slot that belongs to
  // the first real entrance on that side.
  if (phase.key === "houseEntrances" && isNullIslandPoint(geometry)) {
    showToast(t("alert_entrance_invalid_position"), "error")
    cleanup()
    return false
  }

  if (geometry.type === "LineString" && geometry.coordinates.length < 2) {
    showToast(t("map_road_min_points"), "error")
    cleanup()
    return false
  }
  if (
    geometry.type === "Polygon" &&
    (!geometry.coordinates[0] || geometry.coordinates[0].length < 3)
  ) {
    showToast(t("map_area_min_points"), "error")
    cleanup()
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
      cleanup()
      return false
    }
    if (radiusError === "too_large") {
      showToast(t("map_roundabouts_too_large"), "error")
      cleanup()
      return false
    }
  }
  return true
}

// ─── DRAW MODE RESET ──────────────────────────────────────────────────────────

async function resetDrawMode(): Promise<void> {
  const gm = getCtx().geoman
  const phase = getDrawingPhase()
  if (!gm || !phase) return

  clearEdgeVisibilityPoll()
  try {
    await gm.disableDraw()
  } catch (err) {
    debugError("[DRAW-SAVE] reset disableDraw:", err)
  }
  void buildDrawControl({
    key: phase.key,
    drawType: phase.drawType,
    color: phase.color,
  })
  repatchMarker()
}
