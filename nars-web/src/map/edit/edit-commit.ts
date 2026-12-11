// ─── EDIT COMMIT ──────────────────────────────────────────────────────────────
// Handles saving edited geometry to API, canceling edits with restore,
// and cleaning up Geoman state.

import { apiFetch } from "../../api"
import { getCtx } from "../core/state"
import { useFeaturesStore } from "../../stores/featuresStore"
import { useDraftsStore } from "../../stores/draftsStore"
import { useLayerStore } from "../../stores/layerStore"
import {
  computeCircleRadius,
  computeCircleCenter,
  geometryWithinMunicipalLimit,
} from "../rendering/geometry"
import { showToast } from "../../lib/toast"
import { t } from "../../i18n"
import { debugError } from "../../utils/debug"
import { PHASES } from "../../phases"
import { repatchMarker } from "../draw/draw-complete"
import { featureDataToGeometry } from "../features/feature-data"
import type { LayerEntry, LatLng } from "../../types"
import { commitDraftEdit, cancelDraftEdit } from "../drafts/draft-edit"
import { dedupePolygonRing } from "./geometry-sanitize"
import { updateEndpointMarkers } from "../roads/road-markers"
import { getRoadSide } from "../../lib/validation"
import { roadTurnViolation } from "../../lib/road-turn"
import { isPlainRoundabouts, plainRoundaboutsPlacementError } from "../../lib/roundabouts"
import {
  renumberEntranceAfterChange,
  renumberSpecialFeatureByDbId,
  specialModeForFeature,
} from "../special-numbering"
import {
  getActiveEditEntry,
  getActiveGeomanFeatureId,
  getActiveEditCoordsSnapshot,
  setActiveGeomanFeatureId,
  disableEditMode,
} from "./edit-state"

let _commitInProgress = false

// ─── GEOMAN FEATURE REMOVAL ──────────────────────────────────────────────────

async function removeGeomanFeature(): Promise<void> {
  const { geoman } = getCtx()
  if (!geoman) return

  let geomanId = getActiveGeomanFeatureId()
  if (!geomanId) {
    const entry = getActiveEditEntry()
    if (entry?.dbId) {
      try {
        const all = (await geoman.features.getAll()) as {
          features?: Array<{ id?: string; properties?: { dbId?: string } }>
        }
        geomanId = all?.features?.find((f) => f.properties?.dbId === entry.dbId)?.id ?? null
      } catch {
        // ignore
      }
    }
  }
  if (!geomanId) {
    setActiveGeomanFeatureId(null)
    return
  }
  try {
    await geoman.features.delete(geomanId)
  } catch {
    // Feature may already be gone
  }
  setActiveGeomanFeatureId(null)
}

// ─── GEOMETRY EXTRACTION ─────────────────────────────────────────

async function readGeomanGeometry(entry: LayerEntry): Promise<boolean> {
  if (!getActiveGeomanFeatureId() || !getCtx().geoman) return true
  const { geoman } = getCtx()
  if (!geoman) return true
  try {
    const geomanFeatures = await geoman.features.getAll()
    const geomanFeature = (
      geomanFeatures as {
        features?: Array<{ id?: string; geometry?: unknown }>
      }
    ).features?.find((f) => f.id === getActiveGeomanFeatureId())
    const rawGeometry = geomanFeature?.geometry
    if (!rawGeometry || typeof rawGeometry !== "object" || !("type" in rawGeometry)) return true

    const geometry = rawGeometry as { type: string; coordinates?: unknown }

    if (geometry.type === "LineString") {
      const lineCoords = geometry.coordinates as [number, number][] | undefined
      if (!lineCoords || lineCoords.length < 2) {
        showToast(t("map_road_min_points"), "error")
        await cancelEditMode()
        return false
      }
    }
    if (geometry.type === "Polygon") {
      const polygonCoords = geometry.coordinates as [number, number][][] | undefined
      if (!polygonCoords?.[0] || polygonCoords[0].length < 3) {
        showToast(t("map_area_min_points"), "error")
        await cancelEditMode()
        return false
      }
    }

    const patch: { lat?: number; lng?: number; radius?: number; coordinates?: LatLng[] } = {}

    if (geometry.type === "Point") {
      const c = geometry.coordinates as [number, number]
      patch.lat = c[1]
      patch.lng = c[0]
    } else if (geometry.type === "Polygon") {
      const coords = (geometry.coordinates as [number, number][][])[0]
      const ring = dedupePolygonRing(coords.map((c) => ({ lat: c[1], lng: c[0] })))
      if (ring.length < 3) {
        showToast(t("map_area_min_points"), "error")
        await cancelEditMode()
        return false
      }
      patch.coordinates = ring
      if (entry.type === "circle" && coords.length >= 3) {
        const { lat, lng } = computeCircleCenter(coords)
        patch.lat = lat
        patch.lng = lng
        patch.radius = computeCircleRadius(lat, lng, coords)
      }
    } else {
      // LineString
      const coords = geometry.coordinates as [number, number][]
      patch.coordinates = coords.map((c) => ({ lat: c[1], lng: c[0] }))
    }

    useLayerStore().updateFeature(entry.data.type, entry.dbId, patch)
  } catch (err) {
    debugError("Failed to read Geoman geometry:", err)
    // Without the fresh geometry the commit below would silently PUT the
    // STALE pre-edit data and report success. Abort instead and say why.
    showToast(t("map_geometry_save_failed"), "error")
    return false
  }
  return true
}

// ─── API SAVE ─────────────────────────────────────────────────────

async function saveGeometry(entry: LayerEntry): Promise<boolean> {
  // Newly drawn house entrances live only in the client until house numbering
  // persists them with a real DB id (see house-numbering.ts). PATCHing their
  // temporary id hits /api/features/{guid} with a non-GUID and returns 404.
  // Keep the edited geometry in the stores; numbering will save it.
  if (String(entry.dbId).startsWith("local_")) {
    showToast(t("map_draft_saved"), "success")
    return true
  }

  try {
    await apiFetch(`/api/features/${entry.dbId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: entry.data }),
    })
    showToast(t("map_geometry_saved"), "success")
    return true
  } catch (err) {
    debugError("Failed to save geometry:", err)
    showToast(t("map_geometry_save_failed"), "error")
    return false
  }
}

// ─── COMMIT EDIT MODE ────────────────────────────────────────────────────────

function updateFeatureGeometry(entry: LayerEntry): void {
  const featuresStore = useFeaturesStore()
  const d = entry.data as { lat?: number; lng?: number; radius?: number; coordinates?: LatLng[] }
  // Shared mapper — this used to be a fourth divergent copy of the
  // FeatureData→GeoJSON mapping (see feature-data.ts).
  featuresStore.update(entry.id, {
    geometry: featureDataToGeometry(
      { lat: d.lat, lng: d.lng, radius: d.radius, coordinates: d.coordinates },
      entry.type,
    ),
  })
}

export async function commitEditMode(): Promise<void> {
  if (_commitInProgress) return
  _commitInProgress = true
  try {
    const draftsStore = useDraftsStore()
    if (draftsStore.activeDraftEditId) {
      await commitDraftEdit()
      return
    }

    const entry = getActiveEditEntry()
    if (!entry) {
      disableEditMode()
      return
    }

    if (getActiveGeomanFeatureId() && getCtx().geoman) {
      const ok = await readGeomanGeometry(entry)
      if (!ok) return
    }

    // Reject edits that move a feature outside the commune boundary.
    const editedGeometry = featureDataToGeometry(
      {
        lat: (entry.data as { lat?: number }).lat,
        lng: (entry.data as { lng?: number }).lng,
        radius: (entry.data as { radius?: number }).radius,
        coordinates: (entry.data as { coordinates?: LatLng[] }).coordinates,
      },
      entry.type,
    ) as GeoJSON.Geometry & { radius?: number }
    if (!geometryWithinMunicipalLimit(editedGeometry)) {
      const phase = PHASES.find((p) => p.key === entry.data.type)
      showToast(t("alert_outside_boundary", { feature: phase?.label ?? entry.data.type }), "error")
      await cancelEditMode()
      return
    }

    // Dragging road vertices is another way to bend an urban road; apply the
    // same turn cap as drawing so an edit cannot bypass it.
    const roadData = entry.data as {
      type?: string
      roadTypeKey?: string
      coordinates?: LatLng[]
    }
    if (
      roadData.type === "roads" &&
      roadTurnViolation(roadData.coordinates ?? [], roadData.roadTypeKey)
    ) {
      showToast(t("map_road_turn_too_sharp"), "error")
      await cancelEditMode()
      return
    }

    // Moving the plain city-center subtype must preserve the 0-or-1-per-urban-area rule.
    if (entry.data.type === "roundabouts" && isPlainRoundabouts(entry.data)) {
      const state = useLayerStore().$state
      const error = plainRoundaboutsPlacementError(
        { lat: entry.data.lat ?? undefined, lng: entry.data.lng ?? undefined },
        state.areas ?? [],
        state.roundabouts ?? [],
        entry.dbId,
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
        return
      }
    }

    // Recompute the side (left/right) for a moved house entrance so the
    // odd/even numbering stays consistent with the new position.
    const ed0 = entry.data as {
      type?: string
      entranceTypeKey?: string
      roadDbId?: string
      lat?: number
      lng?: number
      side?: string
      numberingMode?: string
    }
    if (
      ed0.type === "houseEntrances" &&
      ed0.entranceTypeKey === "main_entrance" &&
      ed0.roadDbId &&
      !ed0.numberingMode &&
      ed0.lat != null &&
      ed0.lng != null
    ) {
      const sideResult = await getRoadSide(ed0.roadDbId, ed0.lat, ed0.lng)
      if (sideResult?.side) {
        useLayerStore().updateFeature("houseEntrances", entry.dbId, { side: sideResult.side })
        ed0.side = sideResult.side
        ;(entry.data as { side?: string }).side = sideResult.side
      }
    }

    const saved = await saveGeometry(entry)
    if (!saved) return

    // Update the NARS visual source so the change shows immediately
    // (without requiring a hard refresh to reload from the API)
    updateFeatureGeometry(entry)

    const ed = entry.data as {
      type?: string
      entranceTypeKey?: string
      roadDbId?: string
      numberingMode?: "cite" | "roundabout" | "square"
      numberingFeatureId?: string
      numberingStart?: { lat: number; lng: number }
    }
    if (
      ed.type === "houseEntrances" &&
      (ed.entranceTypeKey === "main_entrance" || ed.numberingMode)
    ) {
      await renumberEntranceAfterChange(ed)
    } else if (specialModeForFeature(entry.data.type, entry.data)) {
      // Moving a cité/roundabout/square changes the numbering scope; re-run
      // its pass so inside/outside classification and order stay correct.
      await renumberSpecialFeatureByDbId(entry.dbId)
    }

    await removeGeomanFeature()
    disableEditMode()

    const phase = PHASES.find((p) => p.key === entry.data.type)
    if (phase) {
      if (phase.key === "roads") {
        updateEndpointMarkers()
      }
      // Hand (pan/select) is the default mode: do not re-arm a draw mode
      // after an edit session ends.
      repatchMarker()
    }
  } finally {
    _commitInProgress = false
  }
}

// ─── CANCEL EDIT MODE ────────────────────────────────────────────────────────

export async function cancelEditMode(): Promise<void> {
  const draftsStore = useDraftsStore()
  if (draftsStore.activeDraftEditId) {
    await cancelDraftEdit()
    return
  }

  const entry = getActiveEditEntry()
  if (!entry) {
    disableEditMode()
    return
  }

  const snapshot = getActiveEditCoordsSnapshot()
  if (snapshot && snapshot.length > 0) {
    if (entry.type === "marker") {
      // Point features are stored as lat/lng; drag-end overwrote them, so
      // restore the original position and drop the coordinates array that
      // the generic cancel path leaves behind on markers.
      useLayerStore().updateFeature(entry.data.type, entry.dbId, {
        lat: snapshot[0].lat,
        lng: snapshot[0].lng,
      })
      // Key REMOVAL, not an undefined patch: updateFeature merges via
      // Object.assign, which would keep the key present with an undefined
      // value. If updateFeature ever gains delete semantics, fold this in.
      delete entry.data.coordinates
    } else {
      useLayerStore().updateFeature(entry.data.type, entry.dbId, { coordinates: snapshot })
    }
    updateFeatureGeometry(entry)
  }

  await removeGeomanFeature()
  disableEditMode()
  showToast(t("map_edit_cancelled"), "info")

  const phase = PHASES.find((p) => p.key === entry.data.type)
  if (phase) {
    if (phase.key === "roads") {
      updateEndpointMarkers()
    }
    // Hand (pan/select) is the default mode: do not re-arm a draw mode.
    repatchMarker()
  }
}
