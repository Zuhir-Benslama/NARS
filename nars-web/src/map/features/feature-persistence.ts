import { apiFetch } from "../../api"
import { logError, createServerError, getErrorMessage, getUserMessageKey } from "../../lib/errors"
import { debugError } from "../../utils/debug"
import { t } from "../../i18n"
import type { FeatureData, SaveResult } from "../../types"
import { toApiSaveShape } from "./feature-data"

async function persistError(action: string, err: unknown, logLabel: string): Promise<SaveResult> {
  const technical = getErrorMessage(err)
  logError(createServerError(technical, { action }, err))
  debugError(logLabel, {
    message: technical,
    stack: err instanceof Error ? err.stack : undefined,
  })
  return { ok: false, error: t(getUserMessageKey(err)) }
}

export async function saveToDatabase(featureData: FeatureData): Promise<SaveResult> {
  try {
    const shape = toApiSaveShape(featureData)

    const response = await apiFetch("/api/features", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: shape.type,
        layer: shape.layer,
        label: featureData.label,
        data: featureData,
      }),
    })
    const data = (await response.json()) as { id: string }
    return { ok: true, data }
  } catch (err) {
    return persistError("saveToDatabase", err, "[SAVE] Database save failed:")
  }
}

/**
 * Persist changes to an existing feature. A local-only entry (its POST failed
 * earlier) is retried as a create so it can still acquire a real server id.
 */
export async function updateInDatabase(
  dbId: string,
  featureData: FeatureData,
): Promise<SaveResult> {
  if (String(dbId).startsWith("local_")) {
    return saveToDatabase(featureData)
  }

  try {
    await apiFetch(`/api/features/${dbId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: featureData.label, data: featureData }),
    })
    return { ok: true, data: { id: dbId } }
  } catch (err) {
    return persistError("updateInDatabase", err, "[SAVE] Database update failed:")
  }
}

/** Delete a persisted feature. Local-only entries have nothing to delete. */
export async function deleteFromDatabase(dbId: string): Promise<SaveResult> {
  if (String(dbId).startsWith("local_")) {
    return { ok: true, data: { id: dbId } }
  }

  try {
    await apiFetch(`/api/features/${dbId}`, { method: "DELETE" })
    return { ok: true, data: { id: dbId } }
  } catch (err) {
    return persistError("deleteFromDatabase", err, "[SAVE] Database delete failed:")
  }
}
