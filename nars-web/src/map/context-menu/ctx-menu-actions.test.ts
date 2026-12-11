import { describe, it, expect, vi, beforeEach } from "vitest"
import { setActivePinia, createPinia } from "pinia"

const {
  mockApiFetch,
  mockShowToast,
  mockShowConfirm,
  mockGetUserMessageKey,
  mockRecordDelete,
  mockEnableEditMode,
  mockComputeCircleRing,
  mockCloseRing,
  mockDebugError,
  mockUpdateEndpointMarkers,
  mockOpenEditModal,
  mockNumberOneRoad,
} = vi.hoisted(() => ({
  mockApiFetch: vi.fn(),
  mockShowToast: vi.fn(),
  mockShowConfirm: vi.fn(),
  mockGetUserMessageKey: vi.fn(() => "err_unknown"),
  mockRecordDelete: vi.fn(),
  mockEnableEditMode: vi.fn(() => Promise.resolve()),
  mockComputeCircleRing: vi.fn(
    () =>
      [
        [0, 0],
        [1, 1],
      ] as [number, number][],
  ),
  mockCloseRing: vi.fn((ring) => ring),
  mockDebugError: vi.fn(),
  mockUpdateEndpointMarkers: vi.fn(),
  mockOpenEditModal: vi.fn(),
  mockNumberOneRoad: vi.fn(),
}))

vi.mock("../../api", () => ({ apiFetch: mockApiFetch }))
vi.mock("../../lib/toast", () => ({ showToast: mockShowToast, showConfirm: mockShowConfirm }))
vi.mock("../../lib/errors", () => ({ getUserMessageKey: mockGetUserMessageKey }))
vi.mock("../undo", () => ({ recordDelete: mockRecordDelete }))
vi.mock("../draw/draw-events", () => ({ enableEditMode: mockEnableEditMode }))
vi.mock("../rendering/geometry", () => ({
  computeCircleRing: mockComputeCircleRing,
  closeRing: mockCloseRing,
}))
vi.mock("../../utils/debug", () => ({
  debugError: mockDebugError,
  debugWarn: vi.fn(),
  debugLog: vi.fn(),
}))
vi.mock("../roads/road-directions", () => ({ updateEndpointMarkers: mockUpdateEndpointMarkers }))
vi.mock("../house-numbering", () => ({ numberOneRoad: mockNumberOneRoad }))
vi.mock("../../stores/modalStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/modalStore")>()),
  openEditModal: mockOpenEditModal,
}))

let _setCtx: (ctx: any) => void
let mockFeaturesStoreRemove: ReturnType<typeof vi.fn>
let mockFeaturesStoreRemoveAllPhase: ReturnType<typeof vi.fn>
let mod: any
let useLayerStore: any
let useAppStore: any
let useSelectionStore: any

beforeEach(async () => {
  vi.clearAllMocks()
  vi.resetModules()
  mockNumberOneRoad.mockResolvedValue("ok")
  setActivePinia(createPinia())

  const stateMod = await import("../core/state")
  _setCtx = stateMod._setCtx
  mockFeaturesStoreRemove = vi.fn()
  mockFeaturesStoreRemoveAllPhase = vi.fn()
  vi.doMock("../../stores/featuresStore", () => ({
    useFeaturesStore: () => ({
      getAll: vi.fn().mockReturnValue([]),
      add: vi.fn(),
      remove: mockFeaturesStoreRemove,
      removeAllPhase: mockFeaturesStoreRemoveAllPhase,
      update: vi.fn(),
    }),
  }))
  _setCtx({ featuresSource: { setData: vi.fn() } } as any)

  mod = await import("./ctx-menu-actions")

  const ls = await import("../../stores/layerStore")
  useLayerStore = ls.useLayerStore
  const as = await import("../../stores/appStore")
  useAppStore = as.useAppStore
  const ss = await import("../../stores/selectionStore")
  useSelectionStore = ss.useSelectionStore
})

function addLayerEntry(phaseKey: string, overrides: Record<string, any> = {}): Record<string, any> {
  const dbId = overrides.dbId || "1"
  const entry = {
    id: `feat_${dbId}`,
    dbId,
    type: "geojson",
    ...overrides,
    data: {
      type: "areas",
      label: "Test",
      coordinates: [{ lat: 36.0, lng: 127.0 }],
      ...(overrides.data || {}),
    },
  }
  useLayerStore().addFeature(phaseKey, entry)
  return entry
}

describe("findLayerEntryByDbId", () => {
  it("returns null when dbId not found", () => {
    expect(mod.findLayerEntryByDbId("nonexistent")).toBeNull()
  })

  it("finds entry by dbId", () => {
    const entry = addLayerEntry("areas", { dbId: "42" })
    expect(mod.findLayerEntryByDbId("42")).toEqual(entry)
  })
})

describe("enableEditGeometry", () => {
  it("adopts the requested feature when another one is selected", () => {
    useSelectionStore().setSelectedFeatureDbId("other")
    addLayerEntry("areas", { dbId: "myfeature" })

    mod.enableEditGeometry("myfeature")

    expect(useSelectionStore().selectedFeatureDbId).toBe("myfeature")
    expect(mockEnableEditMode).toHaveBeenCalledWith("feat_myfeature")
    expect(mockShowToast).not.toHaveBeenCalledWith("map_select_feature_first", "info")
  })

  it("selects feature when none is selected", () => {
    addLayerEntry("areas", { dbId: "myfeature" })

    mod.enableEditGeometry("myfeature")

    expect(useSelectionStore().selectedFeatureDbId).toBe("myfeature")
  })

  it("shows error toast when entry not found", () => {
    mod.enableEditGeometry("nonexistent")

    expect(mockShowToast).toHaveBeenCalledWith("map_feature_not_found", "error")
  })

  it("delegates to editFeatureInfo for circle type", () => {
    addLayerEntry("roundabouts", {
      dbId: "circle1",
      type: "circle",
      data: { type: "roundabouts", label: "CC", radius: 100, lat: 36.0, lng: 127.0 },
    })

    mod.enableEditGeometry("circle1")

    expect(mockShowToast).not.toHaveBeenCalledWith("map_edit_mode_unavailable", "error")
  })

  it("shows error when enabling edit mode fails", async () => {
    addLayerEntry("areas", { dbId: "g1" })
    mockEnableEditMode.mockRejectedValueOnce(new Error("init failed"))

    mod.enableEditGeometry("g1")
    await vi.waitFor(() => {
      expect(mockShowToast).toHaveBeenCalledWith("map_edit_mode_unavailable", "error")
    })
    expect(mockShowToast).not.toHaveBeenCalledWith("map_edit_mode_hint", "info")
  })

  it("enables edit mode when geoman is available", async () => {
    addLayerEntry("areas", { dbId: "g1" })

    mod.enableEditGeometry("g1")

    expect(mockEnableEditMode).toHaveBeenCalledWith("feat_g1")
    await vi.waitFor(() => {
      expect(mockShowToast).toHaveBeenCalledWith("map_edit_mode_hint", "info")
    })
  })
})

describe("editFeatureInfo", () => {
  it("shows error when entry not found", async () => {
    await mod.editFeatureInfo("nonexistent")

    expect(mockShowToast).toHaveBeenCalledWith("map_feature_not_found", "error")
  })

  it("returns early for houseEntrances type", async () => {
    addLayerEntry("houseEntrances", { dbId: "he1", data: { type: "houseEntrances", label: "H1" } })

    await mod.editFeatureInfo("he1")

    expect(mockShowToast).not.toHaveBeenCalled()
  })

  it("sends the label at the top level so the label column is updated", async () => {
    addLayerEntry("roads", {
      dbId: "r1",
      type: "line",
      data: {
        type: "roads",
        label: "",
        coordinates: [{ lat: 36, lng: 127 }],
        decisionNumber: "",
        decisionDate: "",
        roadTypeKey: "street",
      },
    })
    mockOpenEditModal.mockResolvedValue({
      type: "roads",
      label: "Rue Exemple",
      decisionNumber: "",
      decisionDate: "",
      roadTypeKey: "avenue",
    })
    mockApiFetch.mockResolvedValue({ success: true })

    await mod.editFeatureInfo("r1")

    expect(mockApiFetch).toHaveBeenCalledTimes(2)
    const [url, init] = mockApiFetch.mock.calls[0]
    expect(url).toBe("/api/features/r1")
    expect(init.method).toBe("PUT")
    const body = JSON.parse(init.body)
    // Top-level label drives FeatureService's label-column write...
    expect(body.label).toBe("Rue Exemple")
    // ...while data carries the full merged payload for the JSONB column.
    expect(body.data).toMatchObject({
      type: "roads",
      label: "Rue Exemple",
      roadTypeKey: "avenue",
    })
    // Geometry must survive the info edit.
    expect(body.data.coordinates).toEqual([{ lat: 36, lng: 127 }])
    expect(mockShowToast).toHaveBeenCalledWith("map_feature_updated", "success")
  })

  it("blocks retyping a bent road as an urban type", async () => {
    addLayerEntry("roads", {
      dbId: "r-sharp",
      type: "line",
      data: {
        type: "roads",
        label: "R",
        coordinates: [
          { lat: 36.5, lng: 127.5 },
          { lat: 36.5, lng: 127.6 },
          { lat: 36.6, lng: 127.6 },
        ],
        decisionNumber: "",
        decisionDate: "",
        roadTypeKey: "communal_road",
      },
    })
    mockOpenEditModal.mockResolvedValue({
      type: "roads",
      label: "R",
      decisionNumber: "",
      decisionDate: "",
      roadTypeKey: "street",
    })

    await mod.editFeatureInfo("r-sharp")

    expect(mockShowToast).toHaveBeenCalledWith("map_road_turn_too_sharp", "error")
    expect(mockApiFetch).not.toHaveBeenCalled()
  })

  it("allows retyping a bent road as a dispersed type", async () => {
    addLayerEntry("roads", {
      dbId: "r-bent",
      type: "line",
      data: {
        type: "roads",
        label: "R",
        coordinates: [
          { lat: 36.5, lng: 127.5 },
          { lat: 36.5, lng: 127.6 },
          { lat: 36.6, lng: 127.6 },
        ],
        decisionNumber: "",
        decisionDate: "",
        roadTypeKey: "street",
      },
    })
    mockOpenEditModal.mockResolvedValue({
      type: "roads",
      label: "R",
      decisionNumber: "",
      decisionDate: "",
      roadTypeKey: "communal_road",
    })
    mockApiFetch.mockResolvedValue({ success: true })

    await mod.editFeatureInfo("r-bent")

    expect(mockShowToast).not.toHaveBeenCalledWith("map_road_turn_too_sharp", "error")
    expect(mockApiFetch).toHaveBeenCalled()
  })
})

describe("removeFeature", () => {
  it("shows error when entry not found", async () => {
    await mod.removeFeature("nonexistent")

    expect(mockShowToast).toHaveBeenCalledWith("map_feature_not_found", "error")
  })

  it("returns early when confirm is denied", async () => {
    addLayerEntry("areas", { dbId: "d1", data: { type: "areas", label: "Denied" } })
    mockShowConfirm.mockResolvedValue(false)

    await mod.removeFeature("d1")

    expect(mockRecordDelete).not.toHaveBeenCalled()
  })

  it("deletes feature and calls cleanup hooks", async () => {
    addLayerEntry("areas", { dbId: "del1", data: { type: "areas", label: "Delete Me" } })
    mockShowConfirm.mockResolvedValue(true)
    mockApiFetch.mockResolvedValue({ ok: true })

    await mod.removeFeature("del1")

    expect(mockRecordDelete).toHaveBeenCalled()
    expect(mockApiFetch).toHaveBeenCalledWith("/api/features/del1", { method: "DELETE" })
    expect(mockFeaturesStoreRemove).toHaveBeenCalledWith("feat_del1")
    expect(mockShowToast).toHaveBeenCalledWith("map_feature_deleted", "success")
  })

  it("does not record undo when DELETE fails", async () => {
    addLayerEntry("areas", { dbId: "fail1", data: { type: "areas", label: "Fail" } })
    mockShowConfirm.mockResolvedValue(true)
    mockApiFetch.mockRejectedValue(new Error("Network failure"))

    await mod.removeFeature("fail1")

    expect(mockRecordDelete).not.toHaveBeenCalled()
    expect(mockFeaturesStoreRemove).not.toHaveBeenCalled()
    expect(mockShowToast).toHaveBeenCalledWith("map_delete_failed", expect.any(String))
  })

  it("roundabouts state derives from the layer store after delete", async () => {
    const { useLayerStore } = await import("../../stores/layerStore")
    addLayerEntry("roundabouts", { dbId: "cc1", data: { type: "roundabouts", label: "CC" } })
    expect(useLayerStore().roundabouts).toHaveLength(1)
    mockShowConfirm.mockResolvedValue(true)
    mockApiFetch.mockResolvedValue({ ok: true })

    await mod.removeFeature("cc1")

    expect(useLayerStore().roundabouts).toHaveLength(0)
    expect(useAppStore().roundaboutsLatLng).toBeNull()
  })

  it("calls updateEndpointMarkers on road delete", async () => {
    addLayerEntry("roads", { dbId: "rd1", data: { type: "roads", label: "Road" } })
    mockShowConfirm.mockResolvedValue(true)
    mockApiFetch.mockResolvedValue({ ok: true })

    await mod.removeFeature("rd1")

    expect(mockUpdateEndpointMarkers).toHaveBeenCalled()
  })

  it("warns when a deleted main entrance could not be renumbered", async () => {
    addLayerEntry("houseEntrances", {
      dbId: "ent1",
      data: {
        type: "houseEntrances",
        label: "7",
        entranceTypeKey: "main_entrance",
        roadDbId: "road-1",
      },
    })
    mockShowConfirm.mockResolvedValue(true)
    mockApiFetch.mockResolvedValue({ ok: true })
    mockNumberOneRoad.mockResolvedValue("failed")

    await mod.removeFeature("ent1")

    expect(mockNumberOneRoad).toHaveBeenCalledWith("road-1")
    expect(mockShowToast).toHaveBeenCalledWith("map_delete_numbering_warning", "warning")
    expect(mockShowToast).not.toHaveBeenCalledWith("map_feature_deleted", "success")
  })
})

describe("removeAllRoads", () => {
  it("returns early when there are no roads", async () => {
    await mod.removeAllRoads()

    expect(mockShowConfirm).not.toHaveBeenCalled()
    expect(mockShowToast).toHaveBeenCalledWith("ctx_roads_none", "info")
  })

  it("returns early when confirm is denied", async () => {
    addLayerEntry("roads", { dbId: "r1", data: { type: "roads", label: "Road" } })
    mockShowConfirm.mockResolvedValue(false)

    await mod.removeAllRoads()

    expect(mockApiFetch).not.toHaveBeenCalled()
  })

  it("clears roads from layer and feature stores on success", async () => {
    addLayerEntry("roads", { dbId: "r1", data: { type: "roads", label: "Road A" } })
    addLayerEntry("roads", { dbId: "r2", data: { type: "roads", label: "Road B" } })
    addLayerEntry("areas", { dbId: "a1", data: { type: "areas", label: "Area" } })
    mockShowConfirm.mockResolvedValue(true)
    mockApiFetch.mockResolvedValue({ ok: true })

    await mod.removeAllRoads()

    expect(mockApiFetch).toHaveBeenCalledWith("/api/features/clear-roads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    })
    expect(useLayerStore().roads).toHaveLength(0)
    expect(useLayerStore().areas).toHaveLength(1)
    expect(mockFeaturesStoreRemoveAllPhase).toHaveBeenCalledWith("roads")
    expect(mockUpdateEndpointMarkers).toHaveBeenCalled()
    expect(mockShowToast).toHaveBeenCalledWith("ctx_roads_removed_all", "success")
  })

  it("clears selection when the selected feature is a road", async () => {
    addLayerEntry("roads", {
      dbId: "sel",
      data: { type: "roads", label: "Selected Road" },
    })
    useSelectionStore().setSelectedFeatureDbId("sel")
    mockShowConfirm.mockResolvedValue(true)
    mockApiFetch.mockResolvedValue({ ok: true })

    await mod.removeAllRoads()

    expect(useSelectionStore().selectedFeatureDbId).toBeNull()
  })

  it("does not clear stores when the API call fails", async () => {
    addLayerEntry("roads", { dbId: "r2", data: { type: "roads", label: "Road C" } })
    mockShowConfirm.mockResolvedValue(true)
    mockApiFetch.mockRejectedValue(new Error("Network failure"))

    await mod.removeAllRoads()

    expect(useLayerStore().roads).toHaveLength(1)
    expect(mockFeaturesStoreRemoveAllPhase).not.toHaveBeenCalled()
    expect(mockUpdateEndpointMarkers).not.toHaveBeenCalled()
    expect(mockShowToast).toHaveBeenCalledWith("map_delete_failed", expect.any(String))
  })
})
