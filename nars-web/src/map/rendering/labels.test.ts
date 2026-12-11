import { describe, it, expect, vi, beforeEach } from "vitest"
import { createPinia, setActivePinia } from "pinia"
import { _setCtx, resetMapState } from "../core/state"
import { useAppStore } from "../../stores/appStore"
import { refreshLayerVisibility } from "./labels"
import { PANEL_LABEL_LAYER_ID, PANEL_LEADER_LAYER_ID } from "./panel-labels"
import { PHASES } from "../../phases"

function makeMockMap() {
  return {
    getLayer: vi.fn(() => true),
    setFilter: vi.fn(),
    setLayoutProperty: vi.fn(),
    setPaintProperty: vi.fn(),
    moveLayer: vi.fn(),
  }
}

function paintCalls(map: ReturnType<typeof makeMockMap>, layerId: string, prop: string) {
  return map.setPaintProperty.mock.calls.filter(
    ([calledLayer, calledProp]) => calledLayer === layerId && calledProp === prop,
  )
}

function layoutCalls(map: ReturnType<typeof makeMockMap>, layerId: string, prop: string) {
  return map.setLayoutProperty.mock.calls.filter(
    ([calledLayer, calledProp]) => calledLayer === layerId && calledProp === prop,
  )
}

function phaseIndex(key: string): number {
  return PHASES.findIndex((phase) => phase.key === key)
}

describe("labels", () => {
  let map: ReturnType<typeof makeMockMap>

  beforeEach(() => {
    setActivePinia(createPinia())
    resetMapState()
    map = makeMockMap()
    _setCtx({ map: map as any })
  })

  describe("refreshLayerVisibility", () => {
    it("calls setFilter on known layers", () => {
      const appStore = useAppStore()
      appStore.currentPhase = 0
      refreshLayerVisibility()
      expect(map.setFilter).toHaveBeenCalled()
    })

    it("handles map not being initialized", () => {
      resetMapState()
      _setCtx({} as any)
      expect(() => refreshLayerVisibility()).not.toThrow()
    })

    it("hides dispersed settlements in districts, roundabouts and roads phases", () => {
      const appStore = useAppStore()
      for (const phaseKey of ["districts", "roundabouts", "roads"]) {
        map.setFilter.mockClear()
        appStore.currentPhase = phaseIndex(phaseKey)
        refreshLayerVisibility()

        const polygonFilter = map.setFilter.mock.calls.find(
          ([layerId]) => layerId === "nars-polygon-fill",
        )
        expect(JSON.stringify(polygonFilter?.[1])).toContain(
          '["!=",["get","urbanClassification"],"dispersed"]',
        )
      }
    })

    it("keeps dispersed settlements visible in the other phases", () => {
      const appStore = useAppStore()
      for (const phaseKey of [
        "areas",
        "publicBuildings",
        "publicSpaces",
        "houseEntrances",
        "namingPanels",
      ]) {
        map.setFilter.mockClear()
        appStore.currentPhase = phaseIndex(phaseKey)
        refreshLayerVisibility()

        const polygonFilter = map.setFilter.mock.calls.find(
          ([layerId]) => layerId === "nars-polygon-fill",
        )
        expect(JSON.stringify(polygonFilter?.[1])).not.toContain("urbanClassification")
      }
    })

    it("shows endpoint layers during roads phase", () => {
      const appStore = useAppStore()
      appStore.currentPhase = phaseIndex("roads")
      refreshLayerVisibility()
      expect(map.setLayoutProperty).toHaveBeenCalled()
    })

    it("filters naming-panel dots out of the point layer outside their phase", () => {
      const appStore = useAppStore()
      appStore.currentPhase = phaseIndex("areas")
      refreshLayerVisibility()

      const pointFilterCall = map.setFilter.mock.calls.find(([layerId]) => layerId === "nars-point")
      expect(pointFilterCall).toBeDefined()
      const serialized = JSON.stringify(pointFilterCall?.[1])
      expect(serialized).toContain('["!=",["get","phaseKey"],"namingPanels"]')
    })

    it("hides offset naming-panel labels and leaders outside their phase", () => {
      const appStore = useAppStore()
      appStore.currentPhase = phaseIndex("areas")
      refreshLayerVisibility()

      expect(layoutCalls(map, PANEL_LABEL_LAYER_ID, "visibility").length).toBeGreaterThan(0)
      expect(layoutCalls(map, PANEL_LEADER_LAYER_ID, "visibility").length).toBeGreaterThan(0)
      for (const call of layoutCalls(map, PANEL_LABEL_LAYER_ID, "visibility")) {
        expect(call[2]).toBe("none")
      }
      for (const call of layoutCalls(map, PANEL_LEADER_LAYER_ID, "visibility")) {
        expect(call[2]).toBe("none")
      }
    })

    it("shows offset naming-panel labels and leaders during their phase", () => {
      const appStore = useAppStore()
      appStore.currentPhase = phaseIndex("namingPanels")
      refreshLayerVisibility()

      for (const call of layoutCalls(map, PANEL_LABEL_LAYER_ID, "visibility")) {
        expect(call[2]).toBe("visible")
      }
      for (const call of layoutCalls(map, PANEL_LEADER_LAYER_ID, "visibility")) {
        expect(call[2]).toBe("visible")
      }
    })

    it("dims other features during the naming-panels phase", () => {
      const appStore = useAppStore()
      appStore.currentPhase = phaseIndex("namingPanels")
      refreshLayerVisibility()

      const lineOpacity = paintCalls(map, "nars-line", "line-opacity")
      const lastLineOpacity = lineOpacity[lineOpacity.length - 1]?.[2]
      expect(JSON.stringify(lastLineOpacity)).toContain("0.3")

      const pointOpacity = paintCalls(map, "nars-point", "circle-opacity")
      const lastPointOpacity = pointOpacity[pointOpacity.length - 1]?.[2]
      expect(JSON.stringify(lastPointOpacity)).toContain("0.4")
    })

    it("restores full feature visibility when leaving the naming-panels phase", () => {
      const appStore = useAppStore()
      appStore.currentPhase = phaseIndex("namingPanels")
      refreshLayerVisibility()
      map.setPaintProperty.mockClear()

      appStore.currentPhase = phaseIndex("areas")
      refreshLayerVisibility()

      const lineOpacity = paintCalls(map, "nars-line", "line-opacity")
      expect(lineOpacity[lineOpacity.length - 1]?.[2]).toBe(1)

      const pointOpacity = paintCalls(map, "nars-point", "circle-opacity")
      expect(pointOpacity[pointOpacity.length - 1]?.[2]).toBe(1)

      const pointLabelOpacity = paintCalls(map, "nars-point-label", "text-opacity")
      expect(pointLabelOpacity[pointLabelOpacity.length - 1]?.[2]).toBe(1)
    })
  })
})
