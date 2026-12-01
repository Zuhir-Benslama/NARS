import * as maplibregl from "maplibre-gl"
import { getCtx } from "../core/state"
import { useAppStore } from "../../stores/appStore"
import { useLayerStore } from "../../stores/layerStore"
import { useSnapStore } from "../../stores/snapStore"
import { useEditStore } from "../../stores/editStore"
import type { LayerState } from "../../stores/layerStore"
import type { LatLng } from "../../types"
import { SNAP_CONFIG } from "../../config"
import { PHASES, getVisiblePhaseKeys } from "../../phases"
import {
  unpatchGeomanMarker,
  repatchMarker,
  isSnappingEnabled,
  setSnappingEnabled,
} from "../draw/draw-complete"
import { findNearestSnap } from "./snap-search"
import { debugWarn, debugError } from "../../utils/debug"
export { findNearestSnap, mergeExternalSnapWithDrawFirstVertex } from "./snap-search"
export type { SnapResult } from "./snap-search"

import { setSnapSourceExclude } from "./snap-sources"
export { getSnapRings, getRoadChains, getRoundaboutsCircles, getSnapPoints } from "./snap-sources"

declare global {
  interface Window {
    __narsSnapLatLng?: { lat: number; lng: number } | null
  }
}

let snapMarker: maplibregl.Marker | null = null
let snapCursor: HTMLDivElement | null = null
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    snapMarker?.remove()
    snapCursor?.remove()
    snapMarker = null
    snapCursor = null
  })
}

export function resetSnapState(): void {
  const store = useSnapStore()
  store.resetSnap()
  snapMarker?.remove()
  snapMarker = null
  snapCursor?.remove()
  snapCursor = null
}

export function getFrozenSnapPos(): { lat: number; lng: number } | null {
  return useSnapStore().getFrozenSnapPos
}

export function setEditModeActive(v: boolean): void {
  useEditStore().setIsEditMode(v)
}

export function setEditDragActive(v: boolean): void {
  useSnapStore().setEditDragActive(v)
}

export function setSnapExclude(id: string | null): void {
  setSnapSourceExclude(id)
}

export function getActiveSnapPhases(): string[] {
  const currentPhaseKey = PHASES[useAppStore().currentPhase]?.key ?? ""
  // Snap sources are read from layerStore, which holds features from EVERY
  // phase. Intersect with the phases the map actually renders, otherwise the
  // cursor snaps to geometry that is hidden by the phase visibility filters
  // (rendering/labels.ts).
  const visiblePhases = new Set(getVisiblePhaseKeys(currentPhaseKey))

  if (useEditStore().isEditMode) {
    const entry = useEditStore().activeEditEntry
    if (entry?.data?.type === "houseEntrances") return []
    const layerStore = useLayerStore()
    const state = layerStore.$state
    return Object.keys(state).filter((key) => {
      if (!visiblePhases.has(key)) return false
      const entries = state[key as keyof LayerState]
      return entries && entries.length > 0
    })
  }

  const allowedTargets =
    SNAP_CONFIG.snapTargets[currentPhaseKey as keyof typeof SNAP_CONFIG.snapTargets] ?? []

  const completedPhaseKeys = new Set<string>()
  for (let i = 0; i <= useAppStore().currentPhase; i++) {
    const phaseKey = PHASES[i]?.key
    if (phaseKey) completedPhaseKeys.add(phaseKey)
  }

  return [...allowedTargets].filter((key) => completedPhaseKeys.has(key) && visiblePhases.has(key))
}

export function enableCrosshair(): void {
  const { map } = getCtx()
  const store = useSnapStore()
  if (store.crosshairActive) return
  store.patchSnapState({ crosshairActive: true })
  map.getCanvas().style.cursor = "crosshair"
}

export function disableCrosshair(): void {
  const { map } = getCtx()
  const store = useSnapStore()
  if (!store.crosshairActive) return
  store.patchSnapState({ crosshairActive: false })
  map.getCanvas().style.cursor = ""
}

function onMouseDown(): void {
  const store = useSnapStore()
  if (!useEditStore().isEditMode && store.snapActive && store.snapLatLng) {
    store.patchSnapState({ snapFrozen: true })
  }
}

function onMouseUp(): void {
  useSnapStore().patchSnapState({ snapFrozen: false })
}

export function enableSnapping(): void {
  if (isSnappingEnabled()) return
  const { map } = getCtx()
  const store = useSnapStore()
  setSnappingEnabled(true)
  store.patchSnapState({ snapActive: true })
  if (!useEditStore().isEditMode) setSnapSourceExclude(null)
  map.getContainer().addEventListener("mousemove", onSnapMove, true)
  map.getContainer().addEventListener("mousedown", onMouseDown, true)
  map.getContainer().addEventListener("mouseup", onMouseUp, true)
  if (!useEditStore().isEditMode) repatchMarker()
}

export function disableSnapping(): void {
  if (!isSnappingEnabled()) return
  // Flip the master toggle first so the UI/state reflect "disabled" even if
  // the DOM cleanup below throws (e.g. map not ready).
  setSnappingEnabled(false)
  try {
    const { map } = getCtx()
    const store = useSnapStore()
    if (store.snapRafId !== null) {
      cancelAnimationFrame(store.snapRafId)
    }
    store.patchSnapState({
      snapActive: false,
      snapFrozen: false,
      snapLatLng: null,
      snapPendingCoords: null,
      snapRafId: null,
    })
    if (!useEditStore().isEditMode) setSnapSourceExclude(null)
    map.getContainer().removeEventListener("mousemove", onSnapMove, true)
    map.getContainer().removeEventListener("mousedown", onMouseDown, true)
    map.getContainer().removeEventListener("mouseup", onMouseUp, true)
    if (snapMarker) {
      snapMarker.remove()
      snapMarker = null
    }
    if (snapCursor) {
      snapCursor.remove()
      snapCursor = null
    }
    if (import.meta.env.DEV) {
      window.__narsSnapLatLng = null
    }
    map.getCanvas().style.cursor = store.crosshairActive ? "crosshair" : ""
  } catch (err) {
    console.error("[SNAP] disableSnapping cleanup failed:", err)
  }
  // In geometry-edit mode the marker patch must stay in place so that
  // re-enabling snapping (via either the drawer or the editing menu) keeps
  // working — unpatching here would orphan the patch and leave the toggle
  // showing "on" while snapping silently no-ops.
  if (!useEditStore().isEditMode) {
    unpatchGeomanMarker()
  }
}

export function toggleSnapping(): boolean {
  if (isSnappingEnabled()) {
    disableSnapping()
    return false
  } else {
    enableSnapping()
    return true
  }
}

export function resetSnapping(): void {
  disableSnapping()
  enableSnapping()
}

function onSnapMove(e: MouseEvent): void {
  const store = useSnapStore()
  if (!useSnapStore().snappingEnabled) return
  store.patchSnapState({ snapPendingCoords: { x: e.clientX, y: e.clientY } })
  if (store.snapRafId !== null) return
  store.patchSnapState({ snapRafId: requestAnimationFrame(processSnapMove) })
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    const store = useSnapStore()
    if (store.snapRafId !== null) {
      cancelAnimationFrame(store.snapRafId)
      store.patchSnapState({ snapRafId: null })
    }
  })
}

function processSnapMove(): void {
  const store = useSnapStore()
  if (!store.snappingEnabled) {
    store.patchSnapState({ snapRafId: null, snapPendingCoords: null })
    return
  }
  const coords = store.snapPendingCoords
  store.patchSnapState({ snapRafId: null, snapPendingCoords: null })
  if (!coords || store.snapFrozen) return

  try {
    const { map } = getCtx()

    if (useEditStore().isEditMode && !store.editDragActive) {
      if (store.snapActive) {
        store.patchSnapState({ snapActive: false, snapLatLng: null })
        snapMarker?.remove()
        snapMarker = null
        snapCursor?.remove()
        snapCursor = null
      }
      return
    }

    const activePhases = getActiveSnapPhases()
    if (activePhases.length === 0) return

    const rect = map.getContainer().getBoundingClientRect()
    const x = coords.x - rect.left
    const y = coords.y - rect.top

    const snap = findNearestSnap(x, y, activePhases, true)
    if (snap) {
      store.patchSnapState({ snapActive: true, snapLatLng: { lat: snap.lat, lng: snap.lng } })
      const pos = map.project([snap.lng, snap.lat])
      showSnapIndicator(pos.x, pos.y, snap.type)
      if (import.meta.env.DEV) window.__narsSnapLatLng = store.snapLatLng
    } else {
      store.patchSnapState({ snapActive: false, snapLatLng: null })
      if (import.meta.env.DEV) window.__narsSnapLatLng = null
      snapMarker?.remove()
      snapMarker = null
      snapCursor?.remove()
      snapCursor = null
      map.getCanvas().style.cursor = store.crosshairActive ? "crosshair" : ""
    }
  } catch (err) {
    // Only the "map context destroyed between scheduling and execution" case
    // is expected here; anything else is a real bug and must not be swallowed.
    if (err instanceof Error && err.message.includes("accessed before initMap")) {
      return
    }
    debugError("[SNAP] processSnapMove failed:", err)
  }
}

const SNAP_COLORS: Record<string, string> = {
  vertex: "#f39c12",
  midpoint: "#f39c12",
  edge: "#27ae60",
  circle: "#e74c3c",
}

const MARKER_SHAPES: Record<string, string> = {
  vertex:
    "width:16px;height:16px;background:yellow;border:3px solid {color};border-radius:50%;box-shadow:0 0 8px rgba(0,0,0,0.5);",
  midpoint:
    "width:12px;height:12px;background:{color};border:2px solid white;border-radius:2px;transform:translate(-50%,-50%) rotate(45deg);box-shadow:0 0 6px rgba(0,0,0,0.5);",
  circle:
    "width:10px;height:10px;background:{color};border:2px solid white;border-radius:50%;box-shadow:0 0 6px rgba(0,0,0,0.5);",
  edge: "width:12px;height:12px;background:transparent;border:2px solid {color};border-radius:2px;box-shadow:0 0 6px rgba(0,0,0,0.4);",
}

function showSnapIndicator(px: number, py: number, type: string): void {
  const { map } = getCtx()
  const color = SNAP_COLORS[type]
  const snapLngLat = useSnapStore().snapLatLng
  if (!snapMarker) {
    const el = document.createElement("div")
    snapMarker = new maplibregl.Marker({ element: el, anchor: "center", pitchAlignment: "map" })
    snapMarker.setLngLat([snapLngLat?.lng ?? 0, snapLngLat?.lat ?? 0]).addTo(map)
  }
  if (snapLngLat) {
    snapMarker.setLngLat([snapLngLat.lng, snapLngLat.lat])
    const el = snapMarker.getElement()
    el.style.cssText = MARKER_SHAPES[type].replace("{color}", color)
  }

  map.getCanvas().style.cursor = "crosshair"
  if (!snapCursor) {
    snapCursor = document.createElement("div")
    snapCursor.className = "nars-snap-crosshair"
    map.getContainer().appendChild(snapCursor)
  }
  snapCursor.style.cssText = `
    position:absolute;pointer-events:none;z-index:10000;
    left:${px}px;top:${py}px;
    --snap-color:${color};
  `
}

/**
 * True when `lat/lng` is already a vertex of the feature being edited.
 *
 * Snapping a dragged vertex onto another vertex of the *same* geometry (even
 * when that coordinate belongs to a different, visible feature) creates
 * zero-length edges and overlapping edge handles. The next click then inserts
 * another vertex at the same spot; repeating that is what turns one edit into
 * a ring full of duplicate coordinates.
 */
function editingFeatureAlreadyHasCoordinate(lat: number, lng: number): boolean {
  const entry = useEditStore().activeEditEntry
  if (!entry) return false

  const d = entry.data as { lat?: number; lng?: number; coordinates?: LatLng[] }
  const same = (c: { lat: number; lng: number }) =>
    Math.abs(c.lat - lat) < 1e-9 && Math.abs(c.lng - lng) < 1e-9

  if (d.coordinates?.some(same)) return true
  return d.lat != null && d.lng != null && same({ lat: d.lat, lng: d.lng })
}

export function snapPointForEdit(
  cursorX: number,
  cursorY: number,
  excludeId: string | null,
): { lat: number; lng: number } | null {
  const result = findNearestSnap(cursorX, cursorY, getActiveSnapPhases(), true, excludeId)
  if (!result) return null
  if (editingFeatureAlreadyHasCoordinate(result.lat, result.lng)) return null
  return { lat: result.lat, lng: result.lng }
}

function snapLngLat(e: maplibregl.MapMouseEvent): void {
  const store = useSnapStore()
  if (!store.snapActive || !store.snapLatLng) return
  const { lng, lat } = store.snapLatLng
  try {
    Object.defineProperty(e, "lngLat", {
      value: { lng, lat, toArray: () => [lng, lat] },
      writable: true,
      configurable: true,
    })
  } catch (err) {
    debugWarn("[SNAP] Could not override lngLat on event:", err)
  }
}

/** Early-exit wrapper: avoids reading the Pinia store on every click
 *  when snapping is not active (the common case). */
function onSnapEvent(e: maplibregl.MapMouseEvent): void {
  if (!useSnapStore().snapActive) return
  snapLngLat(e)
}

export function installSnapInterceptors(): void {
  const { map } = getCtx()

  map.on("click", onSnapEvent)
  map.on("mousedown", onSnapEvent)
}

export function uninstallSnapInterceptors(): void {
  const { map } = getCtx()
  map.off("click", onSnapEvent)
  map.off("mousedown", onSnapEvent)
}
