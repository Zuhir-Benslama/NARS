// ─── LABELS & LAYER VISIBILITY ───────────────────────────────────────────────

import { PHASES, getVisiblePhaseKeys, hidesDispersedSettlements } from "../../phases"
import { useAppStore } from "../../stores/appStore"
import type * as maplibregl from "maplibre-gl"
import { getCtx } from "../core/state"
import { debugLog } from "../../utils/debug"
import {
  PANEL_LABEL_LAYER_ID,
  PANEL_LEADER_LAYER_ID,
  scheduleNamingPanelLabels,
} from "./panel-labels"

const KNOWN_PHASE_KEYS = PHASES.map((p) => p.key)

function isNamingPanelExpr(): maplibregl.ExpressionSpecification {
  return ["==", ["get", "phaseKey"], "namingPanels"]
}

function dimmedOpacityExpr(
  normal: number | maplibregl.ExpressionSpecification,
  dimmed: number,
): maplibregl.ExpressionSpecification {
  return [
    "case",
    isNamingPanelExpr(),
    normal,
    dimmed,
  ] as unknown as maplibregl.ExpressionSpecification
}

function applyNamingPanelEmphasis(map: maplibregl.Map, emphasize: boolean): void {
  // Keep naming panels above road endpoint markers and all other feature
  // layers. Leaders sit under the dots, and offset labels sit on top.
  const visualOrder = [
    PANEL_LEADER_LAYER_ID,
    "nars-point",
    "nars-point-label",
    PANEL_LABEL_LAYER_ID,
  ]
  for (const layerId of visualOrder) {
    if (map.getLayer(layerId)) {
      try {
        map.moveLayer(layerId)
      } catch {
        /* layer order is best-effort */
      }
    }
  }

  // Offset labels/leaders only exist while the naming-panels phase is active.
  for (const layerId of [PANEL_LABEL_LAYER_ID, PANEL_LEADER_LAYER_ID]) {
    if (!map.getLayer(layerId)) continue
    try {
      map.setLayoutProperty(layerId, "visibility", emphasize ? "visible" : "none")
    } catch {
      /* layer may not support visibility in this context */
    }
  }

  const opacityByLayer: Record<
    string,
    [string, number | maplibregl.ExpressionSpecification, number]
  > = {
    "nars-polygon-fill": ["fill-opacity", ["get", "fillOpacity"], 0.08],
    "nars-polygon-stroke": ["line-opacity", 1, 0.3],
    "nars-polygon-label": ["text-opacity", 1, 0.3],
    "nars-line": ["line-opacity", 1, 0.3],
    "nars-line-label": ["text-opacity", 1, 0.3],
    "nars-point": ["circle-opacity", 1, 0.4],
    "nars-point-label": ["text-opacity", 1, 0.4],
  }
  const strokeOpacityByLayer: Record<string, [number, number]> = {
    "nars-polygon-stroke": [1, 0.3],
    "nars-line": [1, 0.3],
    "nars-point": [1, 0.4],
  }

  // Road endpoint markers stay quieter than the panels, but remain readable
  // as context while naming panels are edited.
  const endpointOpacityByLayer: Record<string, [string, number, number]> = {
    "nars-endpoint-start": ["circle-opacity", 1, 0.25],
    "nars-endpoint-end": ["circle-opacity", 1, 0.25],
    "nars-endpoint-start-label": ["text-opacity", 1, 0.35],
    "nars-endpoint-end-label": ["text-opacity", 1, 0.35],
  }

  for (const [layerId, [prop, normal, dimmed]] of Object.entries(opacityByLayer)) {
    if (!map.getLayer(layerId)) continue
    try {
      map.setPaintProperty(
        layerId,
        prop as never,
        (emphasize ? dimmedOpacityExpr(normal, dimmed) : normal) as never,
      )
    } catch {
      /* style may not support this property in current context */
    }
  }

  for (const [layerId, [normal, dimmed]] of Object.entries(strokeOpacityByLayer)) {
    if (!map.getLayer(layerId)) continue
    try {
      map.setPaintProperty(
        layerId,
        "circle-stroke-opacity" as never,
        (emphasize ? dimmedOpacityExpr(normal, dimmed) : normal) as never,
      )
    } catch {
      /* not a circle layer */
    }
  }

  for (const [layerId, [prop, normal, dimmed]] of Object.entries(endpointOpacityByLayer)) {
    if (!map.getLayer(layerId)) continue
    try {
      map.setPaintProperty(layerId, prop as never, (emphasize ? dimmed : normal) as never)
    } catch {
      /* layer may not support this property */
    }
  }

  for (const layerId of ["nars-endpoint-start", "nars-endpoint-end"]) {
    if (!map.getLayer(layerId)) continue
    try {
      map.setPaintProperty(
        layerId,
        "circle-stroke-opacity" as never,
        (emphasize ? 0.25 : 1) as never,
      )
    } catch {
      /* not a circle layer */
    }
  }

  if (map.getLayer("nars-point")) {
    try {
      map.setPaintProperty(
        "nars-point",
        "circle-radius",
        (emphasize
          ? [
              "case",
              isNamingPanelExpr(),
              ["interpolate", ["linear"], ["zoom"], 12, 6, 16, 10],
              ["interpolate", ["linear"], ["zoom"], 12, 4, 16, 8],
            ]
          : ["interpolate", ["linear"], ["zoom"], 12, 4, 16, 8]) as never,
      )
      map.setPaintProperty(
        "nars-point",
        "circle-stroke-width",
        (emphasize
          ? ["case", isNamingPanelExpr(), 2.5, ["interpolate", ["linear"], ["zoom"], 12, 1, 16, 2]]
          : ["interpolate", ["linear"], ["zoom"], 12, 1, 16, 2]) as never,
      )
    } catch {
      /* paint update failed */
    }
  }

  if (map.getLayer("nars-point-label")) {
    try {
      map.setPaintProperty(
        "nars-point-label",
        "text-halo-width",
        (emphasize ? ["case", isNamingPanelExpr(), 2.5, 1] : 1) as never,
      )
      map.setLayoutProperty(
        "nars-point-label",
        "text-size",
        (emphasize
          ? [
              "case",
              isNamingPanelExpr(),
              ["interpolate", ["linear"], ["zoom"], 12, 10, 16, 13],
              ["interpolate", ["linear"], ["zoom"], 12, 8, 16, 10],
            ]
          : ["interpolate", ["linear"], ["zoom"], 12, 8, 16, 10]) as never,
      )
    } catch {
      /* layout/paint update failed */
    }
  }
}

export function refreshLayerVisibility(): void {
  const appStore = useAppStore()
  const currentPhaseKey = PHASES[appStore.currentPhase]?.key

  const map = getCtx().map
  if (!map) return

  const visibleLayers = getVisiblePhaseKeys(currentPhaseKey ?? "")
  const emphasizeNamingPanels = currentPhaseKey === "namingPanels"

  // Dispersed settlements are context for most phases but must not be drawn
  // while editing districts, roundabouts or roads (urban-only phases).
  const hideDispersedSettlements = hidesDispersedSettlements(currentPhaseKey ?? "")
  const settlementVisibilityFilters: maplibregl.FilterSpecification[] = hideDispersedSettlements
    ? [["!=", ["get", "urbanClassification"], "dispersed"]]
    : []
  const phaseFilter =
    visibleLayers.length === 1
      ? ["==", ["get", "phaseKey"], visibleLayers[0]]
      : ["any", ...visibleLayers.map((layer) => ["==", ["get", "phaseKey"], layer])]

  debugLog(
    "[LAYERS] currentPhase:",
    appStore.currentPhase,
    "key:",
    currentPhaseKey,
    "visible:",
    visibleLayers,
  )

  // Keep matrix-driven visibility from Phases.xlsx, but fail-safe render
  // legacy data when phaseKey is absent or not recognized.
  // House-entrance numbers (labels) stay visible in every phase, mirroring
  // the (unfiltered) circle layer, so the numbers are never hidden.
  const phaseScopedFilter = [
    "any",
    phaseFilter,
    ["!", ["has", "phaseKey"]],
    ["!", ["in", ["get", "phaseKey"], ["literal", KNOWN_PHASE_KEYS]]],
  ]

  const layerGeometryTypes: Record<string, string> = {
    "nars-polygon-fill": "Polygon",
    "nars-polygon-stroke": "Polygon",
    "nars-polygon-label": "Polygon",
    "nars-line": "LineString",
    "nars-line-label": "LineString",
    "nars-point": "Point",
    "nars-point-label": "Point",
  }

  for (const [layerId, geomType] of Object.entries(layerGeometryTypes)) {
    if (map.getLayer(layerId)) {
      // House entrances follow phase visibility (hidden outside their phase);
      // all other point markers stay always visible.
      if (layerId === "nars-point") {
        const pointFilter = [
          "all",
          ["==", ["geometry-type"], geomType],
          [
            "any",
            // Other point markers stay visible in every phase, but house
            // entrances and naming-panel dots follow their phase matrix.
            [
              "all",
              ["!=", ["get", "phaseKey"], "houseEntrances"],
              ["!=", ["get", "phaseKey"], "namingPanels"],
            ],
            phaseScopedFilter,
          ],
        ]
        map.setFilter(layerId, pointFilter as maplibregl.FilterSpecification)
        continue
      }
      const combinedFilter =
        layerId === "nars-point-label"
          ? [
              "all",
              ["==", ["geometry-type"], geomType],
              ...settlementVisibilityFilters,
              phaseScopedFilter,
              // Panel names are drawn by the collision-aware offset layer.
              ["!=", ["get", "phaseKey"], "namingPanels"],
            ]
          : [
              "all",
              ["==", ["geometry-type"], geomType],
              ...settlementVisibilityFilters,
              phaseScopedFilter,
            ]
      map.setFilter(layerId, combinedFilter as maplibregl.FilterSpecification)
    }
  }

  applyNamingPanelEmphasis(map, emphasizeNamingPanels)

  // Endpoint markers sit on top of the road polyline, so they should be
  // visible in every phase where the road polyline itself is visible.
  const showEndpoints = visibleLayers.includes("roads")
  const endpointLayers = [
    "nars-endpoint-start",
    "nars-endpoint-start-label",
    "nars-endpoint-end",
    "nars-endpoint-end-label",
  ]
  for (const layerId of endpointLayers) {
    if (map.getLayer(layerId)) {
      map.setLayoutProperty(
        layerId,
        "visibility",
        showEndpoints || emphasizeNamingPanels ? "visible" : "none",
      )
    }
  }

  // Phase, data and style changes can all invalidate the label/leader layout.
  scheduleNamingPanelLabels()
}
