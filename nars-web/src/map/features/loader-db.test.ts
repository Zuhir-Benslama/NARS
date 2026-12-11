import { describe, it, expect, vi, beforeEach } from "vitest"
import { setActivePinia, createPinia } from "pinia"

const {
  mockApiFetch,
  mockClearDispersedAreas,
  mockAddDispersedArea,
  mockRefreshLayerVisibility,
  mockGetFeatureType,
  mockDebugError,
  mockDebugLog,
  mockUpdateEndpointMarkers,
  mockLoadPhase,
  mockBuildGeoJsonFeature,
  mockFeaturesStoreBatchAdd,
  mockFeaturesStoreClear,
} = vi.hoisted(() => ({
  mockApiFetch: vi.fn(),
  mockClearDispersedAreas: vi.fn(),
  mockAddDispersedArea: vi.fn(),
  mockRefreshLayerVisibility: vi.fn(),
  mockGetFeatureType: vi.fn(),
  mockDebugError: vi.fn(),
  mockDebugLog: vi.fn(),
  mockUpdateEndpointMarkers: vi.fn(),
  mockLoadPhase: vi.fn(),
  mockBuildGeoJsonFeature: vi.fn(),
  mockFeaturesStoreBatchAdd: vi.fn(),
  mockFeaturesStoreClear: vi.fn(),
}))

vi.mock("../../api", () => ({ apiFetch: mockApiFetch }))
vi.mock("../rendering/geometry", () => ({
  clearDispersedAreas: mockClearDispersedAreas,
  addDispersedArea: mockAddDispersedArea,
}))
vi.mock("../rendering/labels", () => ({ refreshLayerVisibility: mockRefreshLayerVisibility }))
vi.mock("../house-numbering", () => ({ getFeatureType: mockGetFeatureType }))
vi.mock("../../utils/debug", () => ({
  debugError: mockDebugError,
  debugLog: mockDebugLog,
  debugWarn: vi.fn(),
}))
vi.mock("../roads/road-directions", () => ({ updateEndpointMarkers: mockUpdateEndpointMarkers }))
vi.mock("../../phases-nav/storage", () => ({ loadPhase: mockLoadPhase }))
vi.mock("./loader-build", () => ({ buildGeoJsonFeature: mockBuildGeoJsonFeature }))

import { _setCtx } from "../core/state"

vi.mock("../../stores/featuresStore", () => ({
  useFeaturesStore: () => ({
    clear: mockFeaturesStoreClear,
    batchAdd: mockFeaturesStoreBatchAdd,
    updateSource: vi.fn(),
  }),
}))

let loadFromDatabase: () => Promise<void>

beforeEach(async () => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  _setCtx({} as any)

  const mod = await import("./loader-db")
  loadFromDatabase = mod.loadFromDatabase
})

describe("loader-db", () => {
  it("returns early when API returns empty array", async () => {
    mockApiFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve([]) })

    await loadFromDatabase()

    expect(mockDebugLog).toHaveBeenCalledWith("[LOAD] No saved features in database.")
  })

  it("returns early when API returns {features: []}", async () => {
    mockApiFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ features: [], count: 0 }),
    })

    await loadFromDatabase()

    expect(mockDebugLog).toHaveBeenCalledWith("[LOAD] No saved features in database.")
  })

  it("processes a road feature successfully", async () => {
    const feature = {
      id: "1",
      layer: "street",
      data: { type: "roads", coordinates: [{ lat: 36.0, lng: 127.0 }], label: "Main St" },
      geometry: null,
    }
    mockApiFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve([feature]) })
    mockGetFeatureType.mockReturnValue("geojson")
    mockBuildGeoJsonFeature.mockReturnValue({
      geometry: { type: "Point", coordinates: [127.0, 36.0] },
      properties: { label: "Main St" },
    })

    await loadFromDatabase()

    expect(mockApiFetch).toHaveBeenCalledWith("/api/features")
    expect(mockFeaturesStoreBatchAdd).toHaveBeenCalledTimes(1)
    expect(mockFeaturesStoreBatchAdd.mock.calls[0][0]).toHaveLength(1)
  })

  // Regression: DraftGeometry.ToRoadData writes data.type = "road" (singular),
  // but every consumer matches entry.data.type against the PHASES key "roads".
  // A reloaded generated road therefore matched no phase, so the context menu
  // bailed out with "unknown feature type" and geometry edits silently no-op'd.
  it("normalizes a DB-shaped road's data.type ('road') to the phase key", async () => {
    const feature = {
      id: "road-singular",
      layer: "street",
      data: { type: "road", coordinates: [{ lat: 36.0, lng: 127.0 }], label: "" },
      geometry: null,
    }
    mockApiFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve([feature]) })
    mockGetFeatureType.mockReturnValue("line")
    mockBuildGeoJsonFeature.mockReturnValue({
      geometry: { type: "LineString", coordinates: [[127.0, 36.0]] },
      properties: { label: "" },
    })

    await loadFromDatabase()

    const { useLayerStore } = await import("../../stores/layerStore")
    const entry = useLayerStore().getFeature("road-singular")
    expect(entry).not.toBeNull()
    expect(entry?.data.type).toBe("roads")
    // The rest of the payload is passed through untouched.
    expect(entry?.data.coordinates).toEqual([{ lat: 36.0, lng: 127.0 }])
  })

  it("normalizes data.type for every feature type, not just roads", async () => {
    const features = [
      { id: "a", layer: "central_urban", data: { type: "areas", coordinates: [] } },
      { id: "d", layer: "district", data: { type: "districts", coordinates: [] } },
      { id: "c", layer: "city_center", data: { type: "city_center", radius: 100 } },
      { id: "h", layer: "main_entrance", data: { type: "house_entrance", coordinates: [] } },
      { id: "n", layer: "naming_panel", data: { type: "naming_panel", coordinates: [] } },
    ]
    mockApiFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve(features) })
    mockGetFeatureType.mockReturnValue("geojson")
    mockBuildGeoJsonFeature.mockReturnValue(null)

    await loadFromDatabase()

    const { useLayerStore } = await import("../../stores/layerStore")
    const store = useLayerStore()
    // The phase key is authoritative; the stored data.type is normalized to it.
    expect(store.getFeature("a")?.data.type).toBe("areas")
    expect(store.getFeature("d")?.data.type).toBe("districts")
    expect(store.getFeature("c")?.data.type).toBe("roundabouts")
    expect(store.getFeature("h")?.data.type).toBe("houseEntrances")
    expect(store.getFeature("n")?.data.type).toBe("namingPanels")
  })

  it("falls back to the DB layer when an area's settlement subtype is missing", async () => {
    const feature = {
      id: "legacy-village",
      layer: "village",
      data: { type: "areas", coordinates: [], label: "Old Village" },
    }
    mockApiFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve([feature]) })
    mockGetFeatureType.mockReturnValue("polygon")
    mockBuildGeoJsonFeature.mockReturnValue(null)

    await loadFromDatabase()

    const { useLayerStore } = await import("../../stores/layerStore")
    const entry = useLayerStore().getFeature("legacy-village")
    expect((entry?.data as { areaTypeKey?: string }).areaTypeKey).toBe("village")
  })

  it("keeps an area's stored settlement subtype when present", async () => {
    const feature = {
      id: "area-with-subtype",
      layer: "central_urban",
      data: { type: "areas", areaTypeKey: "city", coordinates: [], label: "City" },
    }
    mockApiFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve([feature]) })
    mockGetFeatureType.mockReturnValue("polygon")
    mockBuildGeoJsonFeature.mockReturnValue(null)

    await loadFromDatabase()

    const { useLayerStore } = await import("../../stores/layerStore")
    const entry = useLayerStore().getFeature("area-with-subtype")
    expect((entry?.data as { areaTypeKey?: string }).areaTypeKey).toBe("city")
  })

  it("normalizes a legacy roundabouts subtype key on load", async () => {
    const feature = {
      id: "legacy-roundabout",
      layer: "roundabout",
      data: { type: "roundabout", cityCenterTypeKey: "roundabout", radius: 100 },
    }
    mockApiFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve([feature]) })
    mockGetFeatureType.mockReturnValue("geojson")
    mockBuildGeoJsonFeature.mockReturnValue(null)

    await loadFromDatabase()

    const { useLayerStore } = await import("../../stores/layerStore")
    const entry = useLayerStore().getFeature("legacy-roundabout")
    const data = entry?.data as { roundaboutsTypeKey?: string } | undefined
    expect(entry?.data.type).toBe("roundabouts")
    expect(data?.roundaboutsTypeKey).toBe("roundabout")
    expect(data).not.toHaveProperty("cityCenterTypeKey")
  })

  it("infers a legacy naming panel from its label before polygon containment", async () => {
    // The panel sits inside the district polygon but belongs to the road that
    // runs through it. The old inference checked districts first and mislabelled
    // every road/building panel inside a district as a district panel.
    const features = [
      {
        id: "district-1",
        layer: "district",
        data: {
          type: "districts",
          label: "D1",
          coordinates: [
            { lat: 0, lng: 0 },
            { lat: 0, lng: 1 },
            { lat: 1, lng: 1 },
            { lat: 1, lng: 0 },
            { lat: 0, lng: 0 },
          ],
        },
        geometry: null,
      },
      {
        id: "road-1",
        layer: "street",
        data: {
          type: "roads",
          label: "Main St",
          coordinates: [
            { lat: 0.5, lng: 0 },
            { lat: 0.5, lng: 1 },
          ],
        },
        geometry: null,
      },
      {
        id: "panel-1",
        layer: "naming_panel",
        data: { type: "naming_panel", label: "Main St", lat: 0.5, lng: 0.5 },
        geometry: null,
      },
    ]
    mockApiFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve(features) })
    mockGetFeatureType.mockReturnValue("geojson")
    mockBuildGeoJsonFeature.mockReturnValue(null)

    await loadFromDatabase()

    const { useLayerStore } = await import("../../stores/layerStore")
    const data = useLayerStore().getFeature("panel-1")?.data as
      { sourcePhaseKey?: string } | undefined
    expect(data?.sourcePhaseKey).toBe("roads")
  })

  it("handles dispersed features", async () => {
    const feature = {
      id: "2",
      layer: "dispersed",
      data: { geometry: { type: "Point", coordinates: [0, 0] } },
    }
    mockApiFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve([feature]) })

    await loadFromDatabase()

    // Clear happens once per load; each dispersed feature is appended.
    expect(mockClearDispersedAreas).toHaveBeenCalledTimes(1)
    expect(mockAddDispersedArea).toHaveBeenCalledWith(feature.data.geometry)
    expect(mockFeaturesStoreBatchAdd).toHaveBeenCalledWith([])
  })

  it("clears dispersed state exactly once across multiple dispersed features", async () => {
    const features = [1, 2].map((n) => ({
      id: String(n),
      layer: "dispersed",
      data: {
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [0, 0],
              [1, 0],
              [1, 1],
              [0, 0],
            ],
          ],
        },
      },
    }))
    mockApiFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve(features) })

    await loadFromDatabase()

    // Regression for the clobber bug: the old per-feature reset meant N
    // dispersed features left only the last one hit-testable. Now state is
    // reset once before the loop and appended per feature.
    expect(mockClearDispersedAreas).toHaveBeenCalledTimes(1)
    expect(mockAddDispersedArea).toHaveBeenCalledTimes(2)
  })

  it("handles unknown layer gracefully", async () => {
    const feature = { id: "3", layer: "unknown_layer", data: { type: "nope", label: "X" } }
    mockApiFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve([feature]) })

    await loadFromDatabase()

    expect(mockDebugError).toHaveBeenCalled()
    expect(mockFeaturesStoreBatchAdd).toHaveBeenCalledWith([])
  })

  it("parses feature.data when it is a string", async () => {
    const feature = {
      id: "1",
      layer: "street",
      data: JSON.stringify({
        type: "roads",
        label: "Parsed St",
        coordinates: [{ lat: 36.0, lng: 127.0 }],
      }),
    }
    mockApiFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve([feature]) })
    mockGetFeatureType.mockReturnValue("geojson")
    mockBuildGeoJsonFeature.mockReturnValue({
      geometry: { type: "Point", coordinates: [127.0, 36.0] },
      properties: { label: "Parsed St" },
    })

    await loadFromDatabase()

    expect(mockFeaturesStoreBatchAdd).toHaveBeenCalledTimes(1)
    const batchFeatures = mockFeaturesStoreBatchAdd.mock.calls[0][0]
    expect(batchFeatures).toHaveLength(1)
    expect(batchFeatures[0].properties.label).toBe("Parsed St")
  })

  it("handles roundabouts feature and updates appStore", async () => {
    const feature = {
      id: "4",
      layer: "city_center",
      data: { type: "roundabouts", label: "CC", lat: 36.0, lng: 127.5 },
    }
    mockApiFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve([feature]) })
    mockGetFeatureType.mockReturnValue("circle")
    mockBuildGeoJsonFeature.mockReturnValue({
      geometry: { type: "Point", coordinates: [127.5, 36.0] },
      properties: { label: "CC" },
    })

    const { useAppStore } = await import("../../stores/appStore")
    const { useLayerStore } = await import("../../stores/layerStore")

    await loadFromDatabase()

    expect(useLayerStore().roundabouts).toHaveLength(1)
    expect(useAppStore().roundaboutsLatLng).toEqual({ lat: 36.0, lng: 127.5 })
  })

  it("restores persisted phase index", async () => {
    const feature = {
      id: "1",
      layer: "city_center",
      data: { type: "roundabouts", label: "X", lat: 36.0, lng: 127.0 },
    }
    mockApiFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve([feature]) })
    mockGetFeatureType.mockReturnValue("circle")
    mockBuildGeoJsonFeature.mockReturnValue(null)
    mockLoadPhase.mockReturnValue(3)

    const { useAppStore } = await import("../../stores/appStore")

    await loadFromDatabase()

    expect(useAppStore().currentPhase).toBe(3)
  })

  it("falls back to phase 0 when persisted phase is invalid", async () => {
    const feature = {
      id: "1",
      layer: "city_center",
      data: { type: "roundabouts", label: "X", lat: 36.0, lng: 127.0 },
    }
    mockApiFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve([feature]) })
    mockGetFeatureType.mockReturnValue("circle")
    mockBuildGeoJsonFeature.mockReturnValue(null)
    mockLoadPhase.mockReturnValue(null)

    const { useAppStore } = await import("../../stores/appStore")

    await loadFromDatabase()

    expect(useAppStore().currentPhase).toBe(0)
  })

  it("sets loading states and calls post-load hooks", async () => {
    const feature = {
      id: "1",
      layer: "city_center",
      data: { type: "roundabouts", label: "X", lat: 36.0, lng: 127.0 },
    }
    mockApiFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve([feature]) })
    mockGetFeatureType.mockReturnValue("circle")
    mockBuildGeoJsonFeature.mockReturnValue(null)
    mockLoadPhase.mockReturnValue(0)

    const { useAppStore } = await import("../../stores/appStore")
    await loadFromDatabase()

    expect(useAppStore().isLoading).toBe(false)
    expect(mockRefreshLayerVisibility).toHaveBeenCalled()
    expect(mockUpdateEndpointMarkers).toHaveBeenCalled()
  })

  it("pages through /api/features when the total count exceeds one page", async () => {
    const makeFeature = (id: string) => ({
      id,
      layer: "street",
      data: { type: "roads", coordinates: [{ lat: 36.0, lng: 127.0 }], label: id },
    })
    const firstPage = Array.from({ length: 500 }, (_, i) => makeFeature(`r${i}`))
    const secondPage = [makeFeature("r500")]

    mockApiFetch.mockImplementation((url: string) => {
      const isFirst = url === "/api/features"
      const features = isFirst ? firstPage : secondPage
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ features, count: 501, skip: isFirst ? 0 : 500, take: 500 }),
      })
    })
    mockGetFeatureType.mockReturnValue("line")
    mockBuildGeoJsonFeature.mockReturnValue({
      geometry: { type: "LineString", coordinates: [[127.0, 36.0]] },
      properties: {},
    })

    await loadFromDatabase()

    expect(mockApiFetch).toHaveBeenNthCalledWith(1, "/api/features")
    expect(mockApiFetch).toHaveBeenNthCalledWith(2, "/api/features?skip=500&take=500")
    expect(mockFeaturesStoreBatchAdd).toHaveBeenCalledTimes(1)
    expect(mockFeaturesStoreBatchAdd.mock.calls[0][0]).toHaveLength(501)
  })

  it("sets loadError on API failure", async () => {
    mockApiFetch.mockRejectedValue(new Error("API down"))

    const { useAppStore } = await import("../../stores/appStore")
    await loadFromDatabase()

    expect(useAppStore().loadError).toBe(true)
    expect(useAppStore().isLoading).toBe(false)
  })
})
