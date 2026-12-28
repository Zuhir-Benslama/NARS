import { describe, it, expect, vi, beforeEach } from "vitest"
import { createPinia, setActivePinia } from "pinia"
import type { LayerEntry } from "../../types"
import { ROUNDABOUTS_CONFIG } from "../../config"

// ─── HOISTED MODULE MOCKS ────────────────────────────────────────────────────
// These replace external dependencies so the orchestration flow is testable.

const mockFeaturesStoreAdd = vi.fn()
const mockDisableDraw = vi.fn()
const mockOpenModal = vi.fn()
const mockSaveToDatabase = vi.fn()
const mockRefreshLayers = vi.fn()
const mockUpdateEndpoints = vi.fn()
const mockToast = vi.fn()
const mockBuildDrawControl = vi.fn()

vi.mock("../core/state", () => ({
  getCtx: () => ({ geoman: { disableDraw: mockDisableDraw } }),
}))

vi.mock("../../stores/featuresStore", () => ({
  useFeaturesStore: () => ({ add: mockFeaturesStoreAdd }),
}))

vi.mock("./draw-modal", () => ({
  openModalForFeature: mockOpenModal,
}))

vi.mock("../features/feature-persistence", () => ({
  saveToDatabase: mockSaveToDatabase,
}))

vi.mock("../rendering/labels", () => ({
  refreshLayerVisibility: mockRefreshLayers,
}))

vi.mock("../roads/road-directions", () => ({
  updateEndpointMarkers: mockUpdateEndpoints,
}))

vi.mock("../../lib/toast", () => ({
  showToast: mockToast,
}))

vi.mock("./draw-control", () => ({
  buildDrawControl: mockBuildDrawControl,
  clearEdgeVisibilityPoll: vi.fn(),
}))

// ─── MODULE REFERENCES (loaded dynamically) ───────────────────────────────────

let completeDrawingWithGeometry: (
  geometry: GeoJSON.Geometry,
  narsDrawType: string,
  geomanFeatureData: Record<string, unknown>,
) => Promise<void>
let normalizeGeometry: (
  geometry: GeoJSON.Geometry,
  drawType: string,
) => GeoJSON.Point | GeoJSON.LineString | GeoJSON.Polygon
let resetDrawState: () => void
let setDrawingPhase: (phase: (typeof import("../../phases").PHASES)[number] | null) => void

async function loadModule() {
  const mod = await import("./draw-save")
  completeDrawingWithGeometry = mod.completeDrawingWithGeometry
  normalizeGeometry = mod.normalizeGeometry

  const state = await import("./draw-state")
  resetDrawState = state.resetDrawState
  setDrawingPhase = state.setDrawingPhase
}

// ─── HELPERS ──────────────────────────────────────────────────────────────────

const areaPhase = (await import("../../phases")).PHASES[0]
const roundaboutsPhase = (await import("../../phases")).PHASES.find(
  (phase) => phase.key === "roundabouts",
)!
const houseEntrancesPhase = (await import("../../phases")).PHASES.find(
  (phase) => phase.key === "houseEntrances",
)!
const roadsPhase = (await import("../../phases")).PHASES.find((phase) => phase.key === "roads")!

function polygonGeometry(): GeoJSON.Polygon {
  return {
    type: "Polygon",
    coordinates: [
      [
        [1, 2],
        [3, 4],
        [5, 6],
        [1, 2],
      ],
    ],
  }
}

function roundaboutsPoint(lng: number, lat: number): GeoJSON.Point & { radius: number } {
  return { type: "Point", coordinates: [lng, lat], radius: 100 }
}

function urbanArea(
  dbId: string,
  lat: number,
  lng: number,
  areaTypeKey = "central_urban",
): LayerEntry {
  return {
    id: dbId,
    dbId,
    type: "polygon",
    data: {
      type: "areas",
      label: dbId,
      areaTypeKey,
      coordinates: [
        { lat: lat - 1, lng: lng - 1 },
        { lat: lat - 1, lng: lng + 1 },
        { lat: lat + 1, lng: lng + 1 },
        { lat: lat + 1, lng: lng - 1 },
        { lat: lat - 1, lng: lng - 1 },
      ],
    },
  } as LayerEntry
}

function roundabouts(
  dbId: string,
  lat: number,
  lng: number,
  roundaboutsTypeKey = "city_center",
): LayerEntry {
  return {
    id: dbId,
    dbId,
    type: "marker",
    data: {
      type: "roundabouts",
      label: dbId,
      lat,
      lng,
      radius: 100,
      roundaboutsTypeKey,
    },
  } as LayerEntry
}

function roundaboutsModalResult(roundaboutsTypeKey = "city_center") {
  return {
    type: "roundabouts",
    label: "City Center",
    radius: 100,
    roundaboutsTypeKey,
    numberingOutsideBandM: 100,
  }
}

function roadModalResult(roadTypeKey: string) {
  return {
    type: "roads" as const,
    label: "Road",
    decisionNumber: "",
    decisionDate: "",
    roadTypeKey,
  }
}

function roadLine(lng1: number, lat1: number, lng2: number, lat2: number): GeoJSON.LineString {
  return {
    type: "LineString",
    coordinates: [
      [lng1, lat1],
      [lng2, lat2],
    ],
  }
}

// ─── SETUP ────────────────────────────────────────────────────────────────────

beforeEach(async () => {
  setActivePinia(createPinia())

  mockFeaturesStoreAdd.mockReset()
  mockDisableDraw.mockReset()
  mockOpenModal.mockReset()
  mockSaveToDatabase.mockReset()
  mockRefreshLayers.mockReset()
  mockUpdateEndpoints.mockReset()
  mockToast.mockReset()
  mockBuildDrawControl.mockReset()

  await loadModule()
  resetDrawState()
})

// ─── TESTS ────────────────────────────────────────────────────────────────────

describe("completeDrawingWithGeometry", () => {
  it("rejects a house entrance drawn at (0,0)", async () => {
    setDrawingPhase(houseEntrancesPhase)

    await completeDrawingWithGeometry({ type: "Point", coordinates: [0, 0] }, "point", {})

    expect(mockOpenModal).not.toHaveBeenCalled()
    expect(mockFeaturesStoreAdd).not.toHaveBeenCalled()
    expect(mockToast).toHaveBeenCalledWith("alert_entrance_invalid_position", "error")
  })

  it("returns early when no drawing phase is set", async () => {
    await completeDrawingWithGeometry(polygonGeometry(), "polygon", {})
    expect(mockOpenModal).not.toHaveBeenCalled()
    expect(mockSaveToDatabase).not.toHaveBeenCalled()
  })

  it("saves a polygon feature and updates the layer store", async () => {
    setDrawingPhase(areaPhase)

    mockOpenModal.mockResolvedValue({
      type: "areas",
      label: "Test Area",
      decisionNumber: "123/2024",
      decisionDate: "2024-01-15",
      areaTypeKey: "central_urban",
    })

    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "abc-123" } })

    await completeDrawingWithGeometry(polygonGeometry(), "polygon", {})

    const { useLayerStore } = await import("../../stores/layerStore")
    const layerStore = useLayerStore()

    expect(layerStore.areas).toHaveLength(1)
    expect(layerStore.areas[0].dbId).toBe("abc-123")
    expect(layerStore.areas[0].type).toBe("polygon")
    expect(layerStore.areas[0].data.label).toBe("Test Area")

    expect(mockFeaturesStoreAdd).toHaveBeenCalledTimes(1)
    expect(mockFeaturesStoreAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        properties: expect.objectContaining({
          dbId: "abc-123",
          phaseKey: "areas",
          label: "Main Urban Area Test Area",
        }),
      }),
    )

    expect(mockDisableDraw).toHaveBeenCalled()
    expect(mockToast).toHaveBeenCalledWith("map_feature_saved", "success")
  })

  it("handles modal cancellation gracefully", async () => {
    setDrawingPhase(areaPhase)
    mockOpenModal.mockResolvedValue(null)

    const mockDelete = vi.fn(async () => {})
    await completeDrawingWithGeometry(polygonGeometry(), "polygon", { delete: mockDelete })

    const { useLayerStore } = await import("../../stores/layerStore")
    const layerStore = useLayerStore()

    expect(layerStore.areas).toHaveLength(0)
    expect(mockFeaturesStoreAdd).not.toHaveBeenCalled()
    expect(mockSaveToDatabase).not.toHaveBeenCalled()
    // Cancelled draws must delete the Geoman feature AND tear down the draw
    // session before re-arming, so no vertices/line remnants stay on the map.
    expect(mockDelete).toHaveBeenCalledTimes(1)
    expect(mockDisableDraw).toHaveBeenCalled()
    expect(mockBuildDrawControl).toHaveBeenCalledTimes(1)
  })

  it("cleans up Geoman state when geometry validation rejects a draw", async () => {
    setDrawingPhase(houseEntrancesPhase)
    const order: string[] = []
    const mockDelete = vi.fn(async () => {
      order.push("delete")
    })
    mockDisableDraw.mockImplementation(async () => {
      order.push("disableDraw")
    })
    mockBuildDrawControl.mockImplementation(async () => {
      order.push("buildDrawControl")
    })

    await completeDrawingWithGeometry({ type: "Point", coordinates: [0, 0] }, "polygon", {
      delete: mockDelete,
    })

    expect(mockToast).toHaveBeenCalledWith("alert_entrance_invalid_position", "error")
    expect(mockDelete).toHaveBeenCalledTimes(1)
    expect(mockDisableDraw).toHaveBeenCalledTimes(1)
    expect(mockBuildDrawControl).toHaveBeenCalledTimes(1)
    expect(order).toEqual(["delete", "disableDraw", "buildDrawControl"])
  })

  it("shows error toast on save failure", async () => {
    setDrawingPhase(areaPhase)

    mockOpenModal.mockResolvedValue({
      label: "Failed Area",
      decisionNumber: "",
      decisionDate: "",
    })

    mockSaveToDatabase.mockResolvedValue({ ok: false, error: "Server error" })

    await completeDrawingWithGeometry(polygonGeometry(), "polygon", {})

    const { useLayerStore } = await import("../../stores/layerStore")
    const layerStore = useLayerStore()

    expect(layerStore.areas).toHaveLength(0)
    expect(mockFeaturesStoreAdd).not.toHaveBeenCalled()
    expect(mockToast).toHaveBeenCalledWith("map_save_failed", "error")
  })

  it("saves a road LineString and updates the layer store", async () => {
    setDrawingPhase(roadsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    useLayerStore().addFeature("areas", urbanArea("area-1", 2.5, 2))

    mockOpenModal.mockResolvedValue(roadModalResult("street"))

    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "road-1" } })

    const lineGeometry: GeoJSON.LineString = {
      type: "LineString",
      coordinates: [
        [1.5, 2.5],
        [2.5, 2.5],
      ],
    }

    await completeDrawingWithGeometry(lineGeometry, "polyline", {})

    const layerStore = useLayerStore()

    expect(layerStore.roads).toHaveLength(1)
    expect(layerStore.roads[0].dbId).toBe("road-1")
    expect(layerStore.roads[0].type).toBe("line")
    expect(layerStore.roads[0].data.label).toBe("Road")

    expect(mockUpdateEndpoints).toHaveBeenCalled()
  })

  it("rejects an urban road drawn outside a main/secondary urban area", async () => {
    setDrawingPhase(roadsPhase)
    mockOpenModal.mockResolvedValue(roadModalResult("street"))
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "road-1" } })

    await completeDrawingWithGeometry(roadLine(5, 5, 6, 5), "polyline", {})

    expect(mockToast).toHaveBeenCalledWith("alert_road_type_in_urban_area_only", "error")
    expect(mockSaveToDatabase).not.toHaveBeenCalled()
  })

  it("allows an urban road inside a main urban area", async () => {
    setDrawingPhase(roadsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    useLayerStore().addFeature("areas", urbanArea("area-1", 0, 0))
    mockOpenModal.mockResolvedValue(roadModalResult("street"))
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "road-1" } })

    await completeDrawingWithGeometry(roadLine(-0.5, 0, 0.5, 0), "polyline", {})

    expect(mockSaveToDatabase).toHaveBeenCalledTimes(1)
  })

  it("allows an urban road inside a secondary urban area", async () => {
    setDrawingPhase(roadsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    useLayerStore().addFeature("areas", urbanArea("area-1", 0, 0, "secondary_urban"))
    mockOpenModal.mockResolvedValue(roadModalResult("avenue"))
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "road-1" } })

    await completeDrawingWithGeometry(roadLine(-0.5, 0, 0.5, 0), "polyline", {})

    expect(mockSaveToDatabase).toHaveBeenCalledTimes(1)
  })

  it("rejects a dispersed road drawn inside a main urban area", async () => {
    setDrawingPhase(roadsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    useLayerStore().addFeature("areas", urbanArea("area-1", 0, 0))
    mockOpenModal.mockResolvedValue(roadModalResult("national_road"))
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "road-1" } })

    await completeDrawingWithGeometry(roadLine(-0.5, 0, 0.5, 0), "polyline", {})

    expect(mockToast).toHaveBeenCalledWith("alert_road_type_outside_urban_area_only", "error")
    expect(mockSaveToDatabase).not.toHaveBeenCalled()
  })

  it("allows a dispersed road outside main/secondary urban areas", async () => {
    setDrawingPhase(roadsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    useLayerStore().addFeature("areas", urbanArea("area-1", 0, 0))
    mockOpenModal.mockResolvedValue(roadModalResult("communal_road"))
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "road-1" } })

    await completeDrawingWithGeometry(roadLine(5, 5, 6, 5), "polyline", {})

    expect(mockSaveToDatabase).toHaveBeenCalledTimes(1)
  })

  it("rejects an urban road that turns 90 degrees or more", async () => {
    setDrawingPhase(roadsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    useLayerStore().addFeature("areas", urbanArea("area-1", 0, 0))
    mockOpenModal.mockResolvedValue(roadModalResult("street"))
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "road-1" } })
    const mockDelete = vi.fn()

    const sharpLine: GeoJSON.LineString = {
      type: "LineString",
      coordinates: [
        [0, 0],
        [0.5, 0],
        [0.5, 0.5],
      ],
    }

    await completeDrawingWithGeometry(sharpLine, "polyline", { delete: mockDelete })

    expect(mockToast).toHaveBeenCalledWith("map_road_turn_too_sharp", "error")
    expect(mockSaveToDatabase).not.toHaveBeenCalled()
    // The rejected drawing must be removed from the map, not left looking saved.
    expect(mockDelete).toHaveBeenCalledTimes(1)
  })

  it("rejects an urban road whose gentle corners add up to 90 degrees or more", async () => {
    setDrawingPhase(roadsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    useLayerStore().addFeature("areas", urbanArea("area-1", 0, 0))
    mockOpenModal.mockResolvedValue(roadModalResult("street"))
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "road-1" } })

    // Two 60° corners in opposite directions: each corner is under 90° and the
    // first→last direction is unchanged, but the road turns 120° in total.
    const accumulated: GeoJSON.LineString = {
      type: "LineString",
      coordinates: [
        [0, 0],
        [0.3, 0],
        [0.45, 0.259807],
        [0.75, 0.259807],
      ],
    }

    await completeDrawingWithGeometry(accumulated, "polyline", {})

    expect(mockToast).toHaveBeenCalledWith("map_road_turn_too_sharp", "error")
    expect(mockSaveToDatabase).not.toHaveBeenCalled()
  })

  it("allows a dispersed road to turn more than 90 degrees", async () => {
    setDrawingPhase(roadsPhase)
    mockOpenModal.mockResolvedValue(roadModalResult("communal_road"))
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "road-1" } })

    // 135° turn between the two segments.
    const sharpLine: GeoJSON.LineString = {
      type: "LineString",
      coordinates: [
        [5, 5],
        [6, 5],
        [5, 4],
      ],
    }

    await completeDrawingWithGeometry(sharpLine, "polyline", {})

    expect(mockToast).not.toHaveBeenCalledWith("map_road_turn_too_sharp", "error")
    expect(mockSaveToDatabase).toHaveBeenCalledTimes(1)
  })

  it("rejects an urban road drawn as a Polygon with a sharp turn", async () => {
    setDrawingPhase(roadsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    useLayerStore().addFeature("areas", urbanArea("area-1", 0, 0))
    mockOpenModal.mockResolvedValue(roadModalResult("street"))
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "road-1" } })

    // Geoman can hand back a closed ring for a road; the turn cap must still run
    // (normalizeGeometry would collapse it to a LineString only at save time).
    const polygonRoad: GeoJSON.Polygon = {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [0.5, 0],
          [0.5, 0.5],
          [0, 0],
        ],
      ],
    }

    await completeDrawingWithGeometry(polygonRoad, "polyline", {})

    expect(mockToast).toHaveBeenCalledWith("map_road_turn_too_sharp", "error")
    expect(mockSaveToDatabase).not.toHaveBeenCalled()
  })

  it("rejects an urban road drawn as a MultiLineString with a sharp turn", async () => {
    setDrawingPhase(roadsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    useLayerStore().addFeature("areas", urbanArea("area-1", 0, 0))
    mockOpenModal.mockResolvedValue(roadModalResult("street"))
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "road-1" } })

    const multiRoad: GeoJSON.MultiLineString = {
      type: "MultiLineString",
      coordinates: [
        [
          [0, 0],
          [0.5, 0],
          [0.5, 0.5],
        ],
      ],
    }

    await completeDrawingWithGeometry(multiRoad, "polyline", {})

    expect(mockToast).toHaveBeenCalledWith("map_road_turn_too_sharp", "error")
    expect(mockSaveToDatabase).not.toHaveBeenCalled()
  })

  it("rejects an urban road that turns 91° on screen at latitude 36", async () => {
    setDrawingPhase(roadsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    useLayerStore().addFeature("areas", urbanArea("area-1", 36.07, 7.37))
    mockOpenModal.mockResolvedValue(roadModalResult("street"))
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "road-1" } })

    // Screen (Web-Mercator) turn is 91°, but only ~80.6° in raw lon/lat degrees:
    // measuring in degrees used to let this exact shape save.
    const screenSharp: GeoJSON.LineString = {
      type: "LineString",
      coordinates: [
        [7.35019019970602, 36.069422747222646],
        [7.375, 36.081],
        [7.388888772553728, 36.06074749636179],
      ],
    }

    await completeDrawingWithGeometry(screenSharp, "polyline", {})

    expect(mockToast).toHaveBeenCalledWith("map_road_turn_too_sharp", "error")
    expect(mockSaveToDatabase).not.toHaveBeenCalled()
  })

  it("still rejects a sharp urban turn when the drawing phase changes during the modal", async () => {
    setDrawingPhase(roadsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    useLayerStore().addFeature("areas", urbanArea("area-1", 0, 0))
    // The phase global is cleared while the modal is open; the check must use the
    // phase captured when the drawing completed, not re-read the global.
    mockOpenModal.mockImplementation(async () => {
      setDrawingPhase(null)
      return roadModalResult("street")
    })
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "road-1" } })

    const sharpLine: GeoJSON.LineString = {
      type: "LineString",
      coordinates: [
        [0, 0],
        [0.5, 0],
        [0.5, 0.5],
      ],
    }

    await completeDrawingWithGeometry(sharpLine, "polyline", {})

    expect(mockToast).toHaveBeenCalledWith("map_road_turn_too_sharp", "error")
    expect(mockSaveToDatabase).not.toHaveBeenCalled()
  })

  it("removes the drawn feature when the API refuses the save for a sharp turn", async () => {
    setDrawingPhase(roadsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    useLayerStore().addFeature("areas", urbanArea("area-1", 0, 0))
    mockOpenModal.mockResolvedValue(roadModalResult("street"))
    // Straight geometry (passes the front-end check) refused by the API's cap —
    // the stale-tab case where only the back-end catches the turn.
    mockSaveToDatabase.mockResolvedValue({
      ok: false,
      error: "Road turn at point 2 is 91.0°, which exceeds the 90° maximum.",
    })
    const mockDelete = vi.fn()

    await completeDrawingWithGeometry(roadLine(-0.5, 0, 0.5, 0), "polyline", {
      delete: mockDelete,
    })

    expect(mockToast).toHaveBeenCalledWith("map_road_turn_too_sharp", "error")
    expect(mockDelete).toHaveBeenCalledTimes(1)
    expect(useLayerStore().roads).toHaveLength(0)
  })

  it("rejects an urban road touching the boundary even when it starts inside", async () => {
    setDrawingPhase(roadsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    useLayerStore().addFeature("areas", urbanArea("area-1", 0, 0))
    mockOpenModal.mockResolvedValue(roadModalResult("street"))
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "road-1" } })

    await completeDrawingWithGeometry(roadLine(0, 0, 5, 0), "polyline", {})

    expect(mockToast).toHaveBeenCalledWith("alert_road_type_in_urban_area_only", "error")
    expect(mockSaveToDatabase).not.toHaveBeenCalled()
  })

  it("rejects a second plain city center in the same urban area", async () => {
    setDrawingPhase(roundaboutsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    const store = useLayerStore()
    store.addFeature("areas", urbanArea("area-1", 0, 0))
    store.addFeature("roundabouts", roundabouts("cc-existing", 0, 0))

    mockOpenModal.mockResolvedValue(roundaboutsModalResult())
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "cc-new" } })

    await completeDrawingWithGeometry(roundaboutsPoint(0.5, 0.5), "circle", {})

    expect(mockToast).toHaveBeenCalledWith("map_plain_roundabouts_exists", "error")
    expect(mockSaveToDatabase).not.toHaveBeenCalled()
  })

  it("rejects a plain city center outside every urban area", async () => {
    setDrawingPhase(roundaboutsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    useLayerStore().addFeature("areas", urbanArea("area-1", 0, 0))

    mockOpenModal.mockResolvedValue(roundaboutsModalResult())
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "cc-new" } })

    await completeDrawingWithGeometry(roundaboutsPoint(5, 5), "circle", {})

    expect(mockToast).toHaveBeenCalledWith("alert_plain_roundabouts_must_be_in_urban_area", "error")
    expect(mockSaveToDatabase).not.toHaveBeenCalled()
  })

  it("allows one plain city center in each urban area", async () => {
    setDrawingPhase(roundaboutsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    const store = useLayerStore()
    store.addFeature("areas", urbanArea("area-1", 0, 0))
    store.addFeature("areas", urbanArea("area-2", 10, 10))
    store.addFeature("roundabouts", roundabouts("cc-existing", 0, 0))

    mockOpenModal.mockResolvedValue(roundaboutsModalResult())
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "cc-new" } })

    await completeDrawingWithGeometry(roundaboutsPoint(10, 10), "circle", {})

    expect(mockSaveToDatabase).toHaveBeenCalledTimes(1)
    expect(mockToast).not.toHaveBeenCalledWith("map_plain_roundabouts_exists", "error")
  })

  it("does not count a roundabout toward the plain city-center slot", async () => {
    setDrawingPhase(roundaboutsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    const store = useLayerStore()
    store.addFeature("areas", urbanArea("area-1", 0, 0))
    store.addFeature("roundabouts", roundabouts("ra-existing", 0, 0, "roundabout"))

    mockOpenModal.mockResolvedValue(roundaboutsModalResult())
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "cc-new" } })

    await completeDrawingWithGeometry(roundaboutsPoint(0.5, 0.5), "circle", {})

    expect(mockSaveToDatabase).toHaveBeenCalledTimes(1)
  })

  it("allows a roundabout alongside a plain city center in the same urban area", async () => {
    setDrawingPhase(roundaboutsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    const store = useLayerStore()
    store.addFeature("areas", urbanArea("area-1", 0, 0))
    store.addFeature("roundabouts", roundabouts("cc-existing", 0, 0))

    mockOpenModal.mockResolvedValue(roundaboutsModalResult("roundabout"))
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "ra-new" } })

    await completeDrawingWithGeometry(roundaboutsPoint(0.5, 0.5), "circle", {})

    expect(mockSaveToDatabase).toHaveBeenCalledTimes(1)
  })

  it("allows a second roundabout in the same urban area", async () => {
    setDrawingPhase(roundaboutsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    const store = useLayerStore()
    store.addFeature("areas", urbanArea("area-1", 0, 0))
    store.addFeature("roundabouts", roundabouts("ra-existing", 0, 0, "roundabout"))

    mockOpenModal.mockResolvedValue(roundaboutsModalResult("roundabout"))
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "ra-new" } })

    await completeDrawingWithGeometry(roundaboutsPoint(0.5, 0.5), "circle", {})

    expect(mockSaveToDatabase).toHaveBeenCalledTimes(1)
  })

  it("stores a newly added city center as a filled Polygon named City Center", async () => {
    setDrawingPhase(roundaboutsPhase)
    const { useLayerStore } = await import("../../stores/layerStore")
    useLayerStore().addFeature("areas", urbanArea("area-1", 0, 0))

    mockOpenModal.mockResolvedValue(roundaboutsModalResult())
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "cc-new" } })

    await completeDrawingWithGeometry(roundaboutsPoint(0.5, 0.5), "circle", {})

    expect(mockFeaturesStoreAdd).toHaveBeenCalledTimes(1)
    const added = mockFeaturesStoreAdd.mock.calls[0][0]
    expect(added.geometry.type).toBe("Polygon")
    expect(added.properties).toMatchObject({
      dbId: "cc-new",
      phaseKey: "roundabouts",
      geomType: "Polygon",
      label: "City Center",
      fillOpacity: ROUNDABOUTS_CONFIG.cityCenterFillOpacity,
    })
  })

  it("stores a newly added roundabout as a hollow LineString", async () => {
    setDrawingPhase(roundaboutsPhase)

    mockOpenModal.mockResolvedValue(roundaboutsModalResult("roundabout"))
    mockSaveToDatabase.mockResolvedValue({ ok: true, data: { id: "ra-new" } })

    await completeDrawingWithGeometry(roundaboutsPoint(0.5, 0.5), "circle", {})

    expect(mockFeaturesStoreAdd).toHaveBeenCalledTimes(1)
    const added = mockFeaturesStoreAdd.mock.calls[0][0]
    expect(added.geometry.type).toBe("LineString")
    expect(added.properties).toMatchObject({
      dbId: "ra-new",
      phaseKey: "roundabouts",
      geomType: "LineString",
      label: "Roundabout",
    })
    expect(added.properties.fillOpacity).toBeUndefined()
  })
})

describe("normalizeGeometry", () => {
  it("returns LineString from LineString input unchanged", () => {
    const geom: GeoJSON.LineString = {
      type: "LineString",
      coordinates: [
        [1, 2],
        [3, 4],
      ],
    }
    const result = normalizeGeometry(geom, "polyline")
    expect(result.type).toBe("LineString")
  })

  it("converts Polygon to LineString for polyline draw type", () => {
    const geom: GeoJSON.Polygon = {
      type: "Polygon",
      coordinates: [
        [
          [1, 2],
          [3, 4],
          [1, 2],
        ],
      ],
    }
    const result = normalizeGeometry(geom, "polyline")
    expect(result.type).toBe("LineString")
  })

  it("converts LineString to Polygon for polygon draw type", () => {
    const geom: GeoJSON.LineString = {
      type: "LineString",
      coordinates: [
        [1, 2],
        [3, 4],
        [5, 6],
        [1, 2],
      ],
    }
    const result = normalizeGeometry(geom, "polygon")
    expect(result.type).toBe("Polygon")
  })
})
