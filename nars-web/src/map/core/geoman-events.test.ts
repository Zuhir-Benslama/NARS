import { describe, it, expect, vi, beforeEach } from "vitest"
import { setActivePinia, createPinia } from "pinia"

const {
  mockApiFetch,
  mockSetEditDragActive,
  mockGetActiveSnapPhases,
  mockSnapPointForEdit,
  mockDisableEditMode,
  mockGetActiveEditEntry,
  mockIsEditMode,
  mockRecordDelete,
  mockRefreshLayerVisibility,
  mockGetUserMessageKey,
  mockShowToast,
  mockDebugError,
  mockUpdateEndpointMarkers,
  mockNumberOneRoad,
} = vi.hoisted(() => ({
  mockApiFetch: vi.fn(),
  mockSetEditDragActive: vi.fn(),
  mockGetActiveSnapPhases: vi.fn((): any[] => []),
  mockSnapPointForEdit: vi.fn((): any => null),
  mockDisableEditMode: vi.fn(),
  mockGetActiveEditEntry: vi.fn((): any => null),
  mockIsEditMode: vi.fn((): boolean => false),
  mockRecordDelete: vi.fn(),
  mockRefreshLayerVisibility: vi.fn(),
  mockGetUserMessageKey: vi.fn((): string => "err_unknown"),
  mockShowToast: vi.fn(),
  mockDebugError: vi.fn(),
  mockUpdateEndpointMarkers: vi.fn(),
  mockNumberOneRoad: vi.fn(),
}))

vi.mock("../../api", () => ({ apiFetch: mockApiFetch }))
vi.mock("../snapping/snapping", () => ({
  setEditDragActive: mockSetEditDragActive,
  getActiveSnapPhases: mockGetActiveSnapPhases,
  snapPointForEdit: mockSnapPointForEdit,
}))
vi.mock("../edit/edit-mode", () => ({
  disableEditMode: mockDisableEditMode,
  getActiveEditEntry: mockGetActiveEditEntry,
  isEditMode: mockIsEditMode,
}))
vi.mock("../undo", () => ({ recordDelete: mockRecordDelete }))
vi.mock("../rendering/labels", () => ({ refreshLayerVisibility: mockRefreshLayerVisibility }))
vi.mock("../roads/road-markers", () => ({ updateEndpointMarkers: mockUpdateEndpointMarkers }))
vi.mock("../house-numbering", () => ({ numberOneRoad: mockNumberOneRoad }))
vi.mock("../../lib/errors", () => ({ getUserMessageKey: mockGetUserMessageKey }))
vi.mock("../../lib/toast", () => ({ showToast: mockShowToast }))
vi.mock("../../utils/debug", () => ({
  debugError: mockDebugError,
  debugWarn: vi.fn(),
  debugLog: vi.fn(),
}))

import { useLayerStore } from "../../stores/layerStore"

let _setCtx: (ctx: any) => void
let mockFeaturesStoreGetAll: ReturnType<typeof vi.fn>
let mockFeaturesStoreRemove: ReturnType<typeof vi.fn>
let mockFeaturesStoreAdd: ReturnType<typeof vi.fn>
let mod: typeof import("./geoman-events")
let mapOn: ReturnType<typeof vi.fn>
let useEditStore: any

function getHandler(eventName: string): (...args: any[]) => void {
  const call = mapOn.mock.calls.find((call: any[]) => call[0] === eventName)
  return call ? call[1] : vi.fn()
}

function addLayerEntry(phaseKey: string, overrides: Record<string, any> = {}): any {
  const dbId = overrides.dbId || "1"
  const entry: any = {
    id: `feat_${dbId}`,
    dbId,
    type: "geojson",
    ...overrides,
    data: {
      type: phaseKey,
      label: "Test",
      coordinates: [{ lat: 36.0, lng: 127.0 }],
      ...(overrides.data || {}),
    },
  }
  useLayerStore().addFeature(phaseKey as any, entry)
  return entry
}

beforeEach(async () => {
  vi.clearAllMocks()
  vi.resetModules()
  setActivePinia(createPinia())

  const stateMod = await import("./state")
  _setCtx = stateMod._setCtx

  mockFeaturesStoreGetAll = vi.fn(() => [])
  mockFeaturesStoreRemove = vi.fn()
  mockFeaturesStoreAdd = vi.fn()
  vi.doMock("../../stores/featuresStore", () => ({
    useFeaturesStore: () => ({
      getAll: mockFeaturesStoreGetAll,
      add: mockFeaturesStoreAdd,
      remove: mockFeaturesStoreRemove,
      update: vi.fn(),
    }),
  }))

  mapOn = vi.fn()
  _setCtx({
    map: { on: mapOn } as any,
    geoman: {} as any,
    featuresSource: { setData: vi.fn() } as any,
  })

  mod = await import("./geoman-events")

  const es = await import("../../stores/editStore")
  useEditStore = es.useEditStore
})

describe("registerGeomanEvents", () => {
  it("binds all five event handlers when geoman is available", () => {
    mod.registerGeomanEvents()

    expect(mapOn).toHaveBeenCalledWith("pm:markerdragstart", expect.any(Function))
    expect(mapOn).toHaveBeenCalledWith("pm:markerdragend", expect.any(Function))
    expect(mapOn).toHaveBeenCalledWith("dblclick", expect.any(Function))
    expect(mapOn).toHaveBeenCalledWith("gm:editend", expect.any(Function))
    expect(mapOn).toHaveBeenCalledWith("gm:remove", expect.any(Function))
  })

  it("still binds handlers when geoman is not yet initialized (lazy init)", () => {
    _setCtx({ map: { on: mapOn } as any, geoman: undefined } as any)

    mod.registerGeomanEvents()

    expect(mapOn).toHaveBeenCalledWith("pm:markerdragstart", expect.any(Function))
    expect(mapOn).toHaveBeenCalledWith("pm:markerdragend", expect.any(Function))
    expect(mapOn).toHaveBeenCalledWith("dblclick", expect.any(Function))
    expect(mapOn).toHaveBeenCalledWith("gm:editend", expect.any(Function))
    expect(mapOn).toHaveBeenCalledWith("gm:remove", expect.any(Function))
  })
})

describe("unregisterGeomanEvents", () => {
  it("unbinds all five event handlers", () => {
    const mapOff = vi.fn()
    _setCtx({ map: { on: mapOn, off: mapOff } as any, geoman: {} as any })

    mod.unregisterGeomanEvents()

    expect(mapOff).toHaveBeenCalledWith("pm:markerdragstart", expect.any(Function))
    expect(mapOff).toHaveBeenCalledWith("pm:markerdragend", expect.any(Function))
    expect(mapOff).toHaveBeenCalledWith("dblclick", expect.any(Function))
    expect(mapOff).toHaveBeenCalledWith("gm:editend", expect.any(Function))
    expect(mapOff).toHaveBeenCalledWith("gm:remove", expect.any(Function))
  })
})

describe("onVertexDragStart", () => {
  it("sets drag active and stores markerIndex", () => {
    mod.registerGeomanEvents()
    const handler = getHandler("pm:markerdragstart")
    handler({ markerIndex: 3, vertexIndex: undefined })

    expect(mockSetEditDragActive).toHaveBeenCalledWith(true)
    expect(useEditStore().draggedVertexIndex).toBe(3)
  })

  it("falls back to vertexIndex when markerIndex is undefined", () => {
    mod.registerGeomanEvents()
    const handler = getHandler("pm:markerdragstart")
    handler({ vertexIndex: 5 })

    expect(useEditStore().draggedVertexIndex).toBe(5)
  })
})

describe("onVertexDragEnd", () => {
  it("clears drag state", () => {
    useEditStore().draggedVertexIndex = 42
    mod.registerGeomanEvents()
    const handler = getHandler("pm:markerdragend")
    handler()

    expect(mockSetEditDragActive).toHaveBeenCalledWith(false)
    expect(useEditStore().draggedVertexIndex).toBeNull()
  })
})

describe("onEditEnd", () => {
  it("updates point geometry coordinates", () => {
    const entry = addLayerEntry("areas", { dbId: "pt1", data: { lat: 0, lng: 0 } })
    mockGetActiveEditEntry.mockReturnValue(entry)
    mod.registerGeomanEvents()
    const handler = getHandler("gm:editend")

    handler({ feature: { _geoJson: { geometry: { type: "Point", coordinates: [10, 20] } } } })

    expect(entry.data.lat).toBe(20)
    expect(entry.data.lng).toBe(10)
  })

  it("updates line geometry coordinates", () => {
    const entry = addLayerEntry("areas", { dbId: "ln1", data: { coordinates: [] } })
    mockGetActiveEditEntry.mockReturnValue(entry)
    mod.registerGeomanEvents()
    const handler = getHandler("gm:editend")

    handler({
      feature: {
        _geoJson: {
          geometry: {
            type: "LineString",
            coordinates: [
              [127.0, 36.0],
              [127.1, 36.1],
            ],
          },
        },
      },
    })

    expect(entry.data.coordinates).toEqual([
      { lat: 36.0, lng: 127.0 },
      { lat: 36.1, lng: 127.1 },
    ])
  })

  it("does not rebuild road endpoint markers on every editend (performance)", () => {
    const entry = addLayerEntry("roads", { dbId: "rd1", data: { coordinates: [] } })
    mockGetActiveEditEntry.mockReturnValue(entry)
    mod.registerGeomanEvents()
    const handler = getHandler("gm:editend")

    handler({
      feature: {
        _geoJson: {
          geometry: {
            type: "LineString",
            coordinates: [
              [127.0, 36.0],
              [127.1, 36.1],
            ],
          },
        },
      },
    })

    expect(mockUpdateEndpointMarkers).not.toHaveBeenCalled()
  })

  it("does not refresh road endpoint markers for non-road features", () => {
    const entry = addLayerEntry("areas", { dbId: "ar1", data: { coordinates: [] } })
    mockGetActiveEditEntry.mockReturnValue(entry)
    mod.registerGeomanEvents()
    const handler = getHandler("gm:editend")

    handler({
      feature: {
        _geoJson: {
          geometry: {
            type: "LineString",
            coordinates: [
              [127.0, 36.0],
              [127.1, 36.1],
            ],
          },
        },
      },
    })

    expect(mockUpdateEndpointMarkers).not.toHaveBeenCalled()
  })

  it("snaps dragged vertex when active snap phases exist", () => {
    mockGetActiveSnapPhases.mockReturnValue(["roads"])
    useEditStore().draggedVertexIndex = 0
    mockSnapPointForEdit.mockReturnValue({ lat: 37.0, lng: 128.0 })
    _setCtx({
      map: { on: mapOn, project: vi.fn(() => ({ x: 100, y: 200 })) } as any,
      geoman: {} as any,
      featuresSource: { setData: vi.fn() } as any,
    })

    const entry = addLayerEntry("areas", { dbId: "snap1", data: { coordinates: [] } })
    mockGetActiveEditEntry.mockReturnValue(entry)
    mod.registerGeomanEvents()
    const handler = getHandler("gm:editend")

    handler({
      feature: {
        _geoJson: {
          geometry: {
            type: "LineString",
            coordinates: [[127.0, 36.0]],
          },
        },
      },
    })

    expect(mockSnapPointForEdit).toHaveBeenCalled()
    expect((entry.data.coordinates as any)[0].lat).toBe(37.0)
    expect((entry.data.coordinates as any)[0].lng).toBe(128.0)
  })

  it("does not snap untouched vertices when the drag index is unknown", () => {
    mockGetActiveSnapPhases.mockReturnValue(["roads"])
    useEditStore().draggedVertexIndex = null
    _setCtx({
      map: { on: mapOn, project: vi.fn(() => ({ x: 100, y: 200 })) } as any,
      geoman: {} as any,
      featuresSource: { setData: vi.fn() } as any,
    })

    const entry = addLayerEntry("areas", { dbId: "nosnap", data: { coordinates: [] } })
    mockGetActiveEditEntry.mockReturnValue(entry)
    mod.registerGeomanEvents()
    const handler = getHandler("gm:editend")

    handler({
      feature: {
        _geoJson: {
          geometry: {
            type: "LineString",
            coordinates: [
              [127.0, 36.0],
              [128.0, 37.0],
            ],
          },
        },
      },
    })

    expect(mockSnapPointForEdit).not.toHaveBeenCalled()
    expect(entry.data.coordinates).toEqual([
      { lat: 36.0, lng: 127.0 },
      { lat: 37.0, lng: 128.0 },
    ])
  })

  it("flattens MultiLineString coordinates", () => {
    mockGetActiveSnapPhases.mockReturnValue([])
    const entry = addLayerEntry("areas", { dbId: "ml1", data: { coordinates: [] } })
    mockGetActiveEditEntry.mockReturnValue(entry)
    mod.registerGeomanEvents()
    const handler = getHandler("gm:editend")

    handler({
      feature: {
        _geoJson: {
          geometry: {
            type: "MultiLineString",
            coordinates: [
              [
                [127.0, 36.0],
                [127.1, 36.1],
              ],
              [
                [127.2, 36.2],
                [127.3, 36.3],
              ],
            ],
          },
        },
      },
    })

    expect(entry.data.coordinates).toEqual([
      { lat: 36.0, lng: 127.0 },
      { lat: 36.1, lng: 127.1 },
      { lat: 36.2, lng: 127.2 },
      { lat: 36.3, lng: 127.3 },
    ])
  })

  it("uses the first polygon's outer ring for MultiPolygon", () => {
    const entry = addLayerEntry("areas", { dbId: "mp1", data: { coordinates: [] } })
    mockGetActiveEditEntry.mockReturnValue(entry)
    mod.registerGeomanEvents()
    const handler = getHandler("gm:editend")

    handler({
      feature: {
        _geoJson: {
          geometry: {
            type: "MultiPolygon",
            coordinates: [
              [
                [
                  [127.0, 36.0],
                  [127.1, 36.1],
                  [127.0, 36.0],
                ],
              ],
              [
                [
                  [128.0, 37.0],
                  [128.1, 37.1],
                  [128.0, 37.0],
                ],
              ],
            ],
          },
        },
      },
    })

    expect(entry.data.coordinates).toEqual([
      { lat: 36.0, lng: 127.0 },
      { lat: 36.1, lng: 127.1 },
      { lat: 36.0, lng: 127.0 },
    ])
  })

  it("does nothing when no active edit entry", () => {
    mockGetActiveEditEntry.mockReturnValue(null)
    mod.registerGeomanEvents()
    const handler = getHandler("gm:editend")

    handler({ feature: { _geoJson: { geometry: { type: "Point", coordinates: [0, 0] } } } })

    expect(mockSetEditDragActive).not.toHaveBeenCalled()
  })
})

describe("onRemove", () => {
  it("shows error when feature has no dbId", async () => {
    mod.registerGeomanEvents()
    const handler = getHandler("gm:remove")

    await handler({ feature: { _geoJson: { properties: {} } } })

    expect(mockShowToast).toHaveBeenCalledWith("map_cannot_delete_no_id", "error")
  })

  it("disables edit mode when active entry matches", async () => {
    mockGetActiveEditEntry.mockReturnValue({ dbId: "del42" })
    mod.registerGeomanEvents()
    const handler = getHandler("gm:remove")

    await handler({ feature: { _geoJson: { properties: { dbId: "del42" } } } })

    expect(mockDisableEditMode).toHaveBeenCalled()
  })

  it("removes layer entry when feature exists in store", async () => {
    addLayerEntry("areas", { dbId: "del1" })
    mockGetActiveEditEntry.mockReturnValue(null)
    mockApiFetch.mockResolvedValue({ ok: true })
    mod.registerGeomanEvents()
    const handler = getHandler("gm:remove")

    await handler({ feature: { _geoJson: { properties: { dbId: "del1" } } } })

    expect(mockApiFetch).toHaveBeenCalledWith("/api/features/del1", { method: "DELETE" })
    expect(mockRecordDelete).toHaveBeenCalled()
    expect(mockFeaturesStoreRemove).toHaveBeenCalledWith("feat_del1")
    expect(mockShowToast).toHaveBeenCalledWith("map_feature_deleted", "success")
  })

  it("does not send a DELETE for a local, unsaved feature", async () => {
    addLayerEntry("areas", { dbId: "local_123" })
    mockGetActiveEditEntry.mockReturnValue(null)
    mod.registerGeomanEvents()
    const handler = getHandler("gm:remove")

    await handler({ feature: { _geoJson: { properties: { dbId: "local_123" } } } })

    expect(mockApiFetch).not.toHaveBeenCalled()
    expect(mockRecordDelete).toHaveBeenCalled()
    expect(mockShowToast).toHaveBeenCalledWith("map_feature_deleted", "success")
  })

  it("shows error on failed API response", async () => {
    addLayerEntry("areas", { dbId: "fail1" })
    mockGetActiveEditEntry.mockReturnValue(null)
    mockApiFetch.mockResolvedValue({ ok: false, status: 500 })
    mod.registerGeomanEvents()
    const handler = getHandler("gm:remove")

    await handler({ feature: { _geoJson: { properties: { dbId: "fail1" } } } })

    expect(mockShowToast).toHaveBeenCalledWith("map_delete_http_failed", "error")
  })

  it("does not record undo when DELETE fails; re-renders the feature", async () => {
    addLayerEntry("areas", { dbId: "fail2" })
    mockGetActiveEditEntry.mockReturnValue(null)
    mockApiFetch.mockRejectedValue(new Error("Network failure"))
    mod.registerGeomanEvents()
    const handler = getHandler("gm:remove")

    await handler({ feature: { _geoJson: { properties: { dbId: "fail2" } } } })

    expect(mockRecordDelete).not.toHaveBeenCalled()
    expect(mockFeaturesStoreRemove).not.toHaveBeenCalled()
    expect(mockFeaturesStoreAdd).toHaveBeenCalled()
    expect(mockShowToast).toHaveBeenCalledWith("map_delete_failed", expect.any(String))
  })

  it("does not re-render when the feature is still present in the store", async () => {
    addLayerEntry("areas", { dbId: "fail3" })
    mockGetActiveEditEntry.mockReturnValue(null)
    mockApiFetch.mockResolvedValue({ ok: false, status: 500 })
    mockFeaturesStoreGetAll.mockReturnValue([{ id: "feat_fail3" }])
    mod.registerGeomanEvents()
    const handler = getHandler("gm:remove")

    await handler({ feature: { _geoJson: { properties: { dbId: "fail3" } } } })

    expect(mockFeaturesStoreAdd).not.toHaveBeenCalled()
  })
})
