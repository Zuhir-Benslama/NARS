// ─── GEOMAN DRAW CLEANUP ──────────────────────────────────────────────────────
// Deterministic cleanup of Geoman's temporary/main features and draw state.
//
// Geoman's FeatureData.delete() is async and only queues a throttled source
// diff — it also does NOT remove the feature from gm.features.featureStore.
// Calling it fire-and-forget left zombie features and vertex markers behind
// after cancelled draws. All cancel/reject paths must go through here.

import { getCtx } from "../core/state"
import { debugError } from "../../utils/debug"
import { buildDrawControl, clearEdgeVisibilityPoll } from "./draw-control"
import { repatchMarker } from "./draw-state"
import type { PHASES } from "../../phases"

type PhaseConfig = (typeof PHASES)[number]

interface GeomanFeatureData {
  id?: string
  delete?: () => unknown | Promise<unknown>
}

interface GeomanFeaturesApi {
  featureStore?: unknown
  selection?: unknown
  tmpForEach?: unknown
  updateManager?: unknown
}

interface GeomanApi {
  disableDraw?: () => unknown | Promise<unknown>
  features?: GeomanFeaturesApi
}

const GEOMAN_SOURCES = ["gm_main", "gm_temporary", "gm_internal"] as const

function geoman(): GeomanApi | undefined {
  return getCtx().geoman as GeomanApi | undefined
}

async function waitForSourceUpdates(gm: GeomanApi | undefined): Promise<void> {
  const manager = gm?.features?.updateManager as
    { waitForPendingUpdates?: (sourceName: string) => Promise<unknown> } | undefined
  const wait = manager?.waitForPendingUpdates
  if (!manager || !wait) return
  for (const source of GEOMAN_SOURCES) {
    try {
      await wait.call(manager, source)
    } catch (err) {
      debugError("[GEOMAN] waitForPendingUpdates:", err)
    }
  }
}

function unregisterFeature(gm: GeomanApi | undefined, feature: GeomanFeatureData): void {
  if (!feature.id) return
  const store = gm?.features?.featureStore as { delete?: (id: unknown) => unknown } | undefined
  const selection = gm?.features?.selection as { delete?: (id: unknown) => unknown } | undefined
  try {
    store?.delete?.(feature.id)
    selection?.delete?.(feature.id)
  } catch (err) {
    debugError("[GEOMAN] unregisterFeature:", err)
  }
}

/** Delete a finished Geoman feature from the map, its feature registry, and markers. */
export async function deleteGeomanFeature(
  feature: Record<string, unknown> | null | undefined,
): Promise<void> {
  if (!feature) return
  const gm = geoman()
  const data = feature as unknown as GeomanFeatureData
  try {
    await data.delete?.()
    unregisterFeature(gm, data)
    await waitForSourceUpdates(gm)
  } catch (err) {
    debugError("[GEOMAN] delete:", err)
  }
}

/** Remove any temporary Geoman features left behind by an interrupted draw. */
export async function cleanupGeomanTemporaryFeatures(gm?: GeomanApi): Promise<void> {
  await clearTemporaryFeatures(gm ?? geoman())
}

async function clearTemporaryFeatures(gm: GeomanApi | undefined): Promise<void> {
  const tmpForEach = gm?.features?.tmpForEach as
    ((cb: (feature: GeomanFeatureData) => void) => void) | undefined
  if (!tmpForEach) return
  const leftovers: GeomanFeatureData[] = []
  try {
    tmpForEach((feature) => leftovers.push(feature))
  } catch (err) {
    debugError("[GEOMAN] tmpForEach:", err)
    return
  }
  for (const feature of leftovers) {
    try {
      await feature.delete?.()
      unregisterFeature(gm, feature)
    } catch (err) {
      debugError("[GEOMAN] delete temporary:", err)
    }
  }
  await waitForSourceUpdates(gm)
}

/**
 * Deterministic teardown of an in-progress draw session:
 * disable active draw modes (removes temporary geometry, vertex/control
 * markers, and detaches Geoman's marker pointer), then remove any surviving
 * temporary features. Re-arms draw mode for `phase` when provided.
 */
export async function cancelActiveDraw(phase?: PhaseConfig): Promise<void> {
  clearEdgeVisibilityPoll()
  const gm = geoman()
  if (gm) {
    try {
      await gm.disableDraw?.()
    } catch (err) {
      debugError("[GEOMAN] disableDraw:", err)
    }
    await clearTemporaryFeatures(gm)
  }

  if (phase) {
    // disableDraw() guarantees buildDrawControl() cannot take its
    // already-active fast path, so a fresh draw session is always armed.
    await buildDrawControl({
      key: phase.key,
      drawType: phase.drawType,
      color: phase.color,
    })
    repatchMarker()
  }
}

/** Full deterministic reset after an invalid or cancelled draw. */
export async function resetDrawAfterCancel(
  phase: PhaseConfig,
  geomanFeatureData?: Record<string, unknown> | null,
): Promise<void> {
  await deleteGeomanFeature(geomanFeatureData)
  await cancelActiveDraw(phase)
}
