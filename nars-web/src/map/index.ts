// ─── MAP ORCHESTRATOR ─────────────────────────────────────────────────────────

import { applyInitialLang } from "../i18n"
import { useRotationStore } from "../stores/rotationStore"
import { tryGetCtx } from "./core/state"
import { destroyRotationControls } from "./rotation"
import { registerDrawEvents, destroyDrawEvents } from "./draw/draw-events"
import { registerGeomanEvents, unregisterGeomanEvents } from "./core/geoman-events"
import { disposeGeoman, initMap as initMapInstance } from "./map-init"
import { disposeNamingPanelLabels } from "./rendering/panel-labels"
import { registerFieldWorkerClick, unregisterFieldWorkerClick } from "./field-click"
import { removeBoundaryClickEvents } from "./map-boundary"

// ─── RE-EXPORTS ───────────────────────────────────────────────────────

export { setBaseLayer } from "./map-init"
export { displayCommuneBoundary } from "./rendering/geometry"
export { bindContextMenu, showDraftContextMenu } from "./context-menu/context-menu"
export { buildFeatureData, toApiSaveShape } from "./features/feature-data"
export { saveToDatabase } from "./features/feature-persistence"
export { prepareModalExtras } from "./features/feature-modal"
export { areaStyle } from "./rendering/styles"
export { loadFromDatabase, loadUserAndCommune } from "./features/loader"
export { navigatePhase, goToPhase, setPhase } from "../phases-nav/navigation"
export { setHouseNumbers, getFeatureType } from "./house-numbering"
export { startDraftEdit, commitDraftEdit } from "./drafts/draft-edit"

// ─── FULL INITIALIZATION / CLEANUP ────────────────────────────────────────────

export async function initMap(): Promise<void> {
  await initMapInstance()
  await applyInitialLang()
  // Keep the compass direction in sync with drag/pinch rotation gestures on the
  // map, not just the tools-menu buttons.
  const ctx = tryGetCtx()
  if (ctx) {
    const rotationStore = useRotationStore()
    rotationStore.setBearing(ctx.map.getBearing())
    ctx.map.on("rotate", () => rotationStore.setBearing(ctx.map.getBearing()))
  }
  registerDrawEvents()
  registerGeomanEvents()
  registerFieldWorkerClick()
}

export async function destroyMap(): Promise<void> {
  const ctx = tryGetCtx()
  if (!ctx) return
  destroyRotationControls()
  destroyDrawEvents()
  unregisterGeomanEvents()
  unregisterFieldWorkerClick()
  removeBoundaryClickEvents()
  disposeNamingPanelLabels()
  // map.remove() must run before the async geoman disposal so that
  // beforeunload (which calls this function synchronously up to the first
  // await) still removes the WebGL canvas and releases GPU resources.
  ctx.map.remove()
  await disposeGeoman()
}
