import { describe, it, expect, vi, beforeEach } from "vitest"
import { setActivePinia, createPinia } from "pinia"
import type { LayerEntry } from "../types"

const mockBatchAdd = vi.hoisted(() => vi.fn())
const mockBatchUpdate = vi.hoisted(() => vi.fn())
const mockBatchRemove = vi.hoisted(() => vi.fn())
const mockApiFetch = vi.hoisted(() => vi.fn())

vi.mock("../stores/featuresStore", () => ({
  useFeaturesStore: () => ({
    batchAdd: mockBatchAdd,
    batchUpdate: mockBatchUpdate,
    batchRemove: mockBatchRemove,
  }),
}))

vi.mock("../api", () => ({ apiFetch: mockApiFetch }))

let useLayerStore: any
let generateNamingPanels: () => Promise<void>
let nextPanelId: number

function callsByMethod(method: string): Array<{ body?: string }> {
  return mockApiFetch.mock.calls
    .filter(([, init]) => (init?.method ?? "GET") === method)
    .map(([, init]) => ({ body: init?.body }))
}

function district(label: string, coords: { lat: number; lng: number }[]): LayerEntry {
  return {
    id: `d-${label}`,
    dbId: `d-${label}`,
    type: "polygon",
    data: { type: "districts", label, coordinates: coords },
  } as LayerEntry
}

function road(label: string, coords: { lat: number; lng: number }[]): LayerEntry {
  return {
    id: `r-${label}`,
    dbId: `r-${label}`,
    type: "line",
    data: { type: "roads", label, coordinates: coords },
  } as LayerEntry
}

function panel(data: Record<string, unknown>): LayerEntry {
  return {
    id: `panel-${String(data.label)}`,
    dbId: (data.dbId as string) ?? `db-panel-${String(data.label)}`,
    type: "marker",
    data: { type: "namingPanels", ...data } as LayerEntry["data"],
  } as LayerEntry
}

beforeEach(async () => {
  vi.clearAllMocks()
  nextPanelId = 0
  mockApiFetch.mockImplementation(async (_url: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET"
    if (method === "POST") {
      nextPanelId += 1
      return { ok: true, json: vi.fn().mockResolvedValue({ id: `db-panel-${nextPanelId}` }) }
    }
    return { ok: true, json: vi.fn().mockResolvedValue({}) }
  })
  setActivePinia(createPinia())
  const ls = await import("../stores/layerStore")
  useLayerStore = ls.useLayerStore
  const mod = await import("./naming-panels")
  generateNamingPanels = mod.generateNamingPanels
})

describe("generateNamingPanels", () => {
  it("persists generated panels and uses real dbIds", async () => {
    const store = useLayerStore()
    store.addFeature(
      "districts",
      district("D1", [
        { lat: 36.0, lng: 127.0 },
        { lat: 36.001, lng: 127.001 },
        { lat: 36.001, lng: 127.0 },
      ]),
    )

    await generateNamingPanels()

    expect(mockApiFetch).toHaveBeenCalledTimes(3)
    const body = JSON.parse((mockApiFetch.mock.calls[0][1] as { body: string }).body)
    expect(body).toMatchObject({
      type: "naming_panel",
      layer: "naming_panel",
    })
    expect(body.data).toMatchObject({
      sourcePhaseKey: "districts",
      sourceDbId: "d-D1",
    })
    expect(body.label.toLowerCase()).toContain("district")
    expect(body.label).toContain("D1")
    const panel = store.$state.namingPanels[0]
    expect(panel.dbId).toBe("db-panel-1")
    expect(panel.data.label.toLowerCase()).toContain("district")
    expect(panel.data.label).toContain("D1")
  })

  it("keeps panels local-only when persistence fails", async () => {
    mockApiFetch.mockImplementation(async () => {
      throw new Error("network down")
    })
    const store = useLayerStore()
    store.addFeature(
      "districts",
      district("D1", [
        { lat: 36.0, lng: 127.0 },
        { lat: 36.001, lng: 127.001 },
        { lat: 36.001, lng: 127.0 },
      ]),
    )

    await generateNamingPanels()

    expect(mockBatchAdd).toHaveBeenCalledTimes(1)
    expect(store.$state.namingPanels).toHaveLength(3)
    expect(store.$state.namingPanels.every((p: LayerEntry) => p.dbId.startsWith("local_"))).toBe(
      true,
    )
  })

  it("batches all generated panels into a single setData", async () => {
    const store = useLayerStore()
    store.addFeature(
      "districts",
      district("D1", [
        { lat: 36.0, lng: 127.0 },
        { lat: 36.001, lng: 127.001 },
        { lat: 36.001, lng: 127.0 },
      ]),
    )
    store.addFeature(
      "roads",
      road("R1", [
        { lat: 36.002, lng: 127.0 },
        { lat: 36.0025, lng: 127.0 },
      ]),
    )

    await generateNamingPanels()

    expect(mockBatchAdd).toHaveBeenCalledTimes(1)
    const added = mockBatchAdd.mock.calls[0][0] as {
      properties: { phaseKey: string; label: string; circleRadius?: number }
    }[]
    const panelLabels = added.map((f) => f.properties.label).sort()
    expect(panelLabels).toHaveLength(5)
    expect(panelLabels.filter((l) => l.includes("D1"))).toHaveLength(3)
    expect(panelLabels.filter((l) => l.includes("R1"))).toHaveLength(2)
    expect(
      panelLabels.every(
        (l) => l.toLowerCase().includes("district") || l.toLowerCase().includes("road"),
      ),
    ).toBe(true)
    expect(added.every((f) => f.properties.circleRadius === 9)).toBe(true)
    expect(store.$state.namingPanels.length).toBe(5)
  })

  it("uses the source subtype in the panel label when present", async () => {
    const store = useLayerStore()
    store.addFeature("roads", {
      id: "r-typed",
      dbId: "r-typed",
      type: "line",
      data: {
        type: "roads",
        label: "R2",
        roadTypeKey: "street",
        coordinates: [
          { lat: 36.002, lng: 127.0 },
          { lat: 36.0025, lng: 127.0 },
        ],
      },
    } as LayerEntry)

    await generateNamingPanels()

    const added = mockBatchAdd.mock.calls[0][0] as { properties: { label: string } }[]
    expect(added.length).toBeGreaterThan(0)
    expect(added.every((f) => f.properties.label.includes("Street"))).toBe(true)
    expect(added.every((f) => f.properties.label.includes("R2"))).toBe(true)
  })

  it("dedupes nearby vertices within one source feature", async () => {
    const store = useLayerStore()
    store.addFeature("publicBuildings", {
      id: "pb-1",
      dbId: "pb-1",
      type: "polygon",
      data: {
        type: "publicBuildings",
        label: "PB1",
        coordinates: [
          { lat: 36.0, lng: 127.0 },
          { lat: 36.00001, lng: 127.00001 },
          { lat: 36.00002, lng: 127.00002 },
          { lat: 36.0, lng: 127.0 },
        ],
      },
    } as LayerEntry)

    await generateNamingPanels()

    expect(mockBatchAdd).toHaveBeenCalledTimes(1)
    expect(mockBatchAdd.mock.calls[0][0]).toHaveLength(1)
    expect(store.$state.namingPanels).toHaveLength(1)
  })

  it("keeps panels from different sources at the same point", async () => {
    const store = useLayerStore()
    store.addFeature("publicBuildings", {
      id: "pb-1",
      dbId: "pb-1",
      type: "polygon",
      data: {
        type: "publicBuildings",
        label: "PB1",
        coordinates: [
          { lat: 36.0, lng: 127.0 },
          { lat: 36.0001, lng: 127.0001 },
          { lat: 36.0, lng: 127.0 },
        ],
      },
    } as LayerEntry)
    store.addFeature("publicSpaces", {
      id: "ps-1",
      dbId: "ps-1",
      type: "polygon",
      data: {
        type: "publicSpaces",
        label: "PS1",
        coordinates: [
          { lat: 36.0, lng: 127.0 },
          { lat: 36.00005, lng: 127.00005 },
          { lat: 36.0, lng: 127.0 },
        ],
      },
    } as LayerEntry)

    await generateNamingPanels()

    const added = mockBatchAdd.mock.calls[0][0] as { properties: { label: string } }[]
    expect(added).toHaveLength(2)
    expect(store.$state.namingPanels.length).toBe(2)
  })

  it("is idempotent: re-running does not duplicate or rewrite unchanged panels", async () => {
    const store = useLayerStore()
    store.addFeature(
      "districts",
      district("D1", [
        { lat: 36.0, lng: 127.0 },
        { lat: 36.001, lng: 127.001 },
        { lat: 36.001, lng: 127.0 },
      ]),
    )

    await generateNamingPanels()
    const countAfterFirst = store.$state.namingPanels.length
    const idAfterFirst = store.$state.namingPanels[0].dbId
    mockBatchAdd.mockClear()
    mockApiFetch.mockClear()

    await generateNamingPanels()

    expect(store.$state.namingPanels).toHaveLength(countAfterFirst)
    expect(store.$state.namingPanels[0].dbId).toBe(idAfterFirst)
    expect(mockBatchAdd).not.toHaveBeenCalled()
    expect(callsByMethod("POST")).toHaveLength(0)
    expect(callsByMethod("PUT")).toHaveLength(0)
  })

  it("updates labels in place and removes panels whose source disappeared", async () => {
    const store = useLayerStore()
    store.addFeature(
      "districts",
      district("D1", [
        { lat: 36.0, lng: 127.0 },
        { lat: 36.001, lng: 127.001 },
        { lat: 36.001, lng: 127.0 },
      ]),
    )

    await generateNamingPanels()
    const panelIds = store.$state.namingPanels.map((p: LayerEntry) => p.id)

    store.updateFeature("districts", "d-D1", { label: "New Name" })
    await generateNamingPanels()

    expect(store.$state.namingPanels).toHaveLength(3)
    expect(
      store.$state.namingPanels.every((p: LayerEntry) => p.data.label.includes("New Name")),
    ).toBe(true)
    expect(callsByMethod("PUT")).toHaveLength(3)

    store.removeFeature("districts", "d-D1")
    await generateNamingPanels()

    expect(store.$state.namingPanels).toHaveLength(0)
    expect(callsByMethod("DELETE")).toHaveLength(3)
    expect(mockBatchRemove).toHaveBeenCalledWith(panelIds)
  })

  it("adopts legacy panels without a sourceDbId instead of duplicating them", async () => {
    const store = useLayerStore()
    const d = district("D1", [
      { lat: 36.0, lng: 127.0 },
      { lat: 36.001, lng: 127.001 },
      { lat: 36.001, lng: 127.0 },
    ])
    store.addFeature("districts", d)
    store.addFeature(
      "namingPanels",
      panel({
        dbId: "legacy-panel",
        label: "D1",
        lat: 36.0,
        lng: 127.0,
      }),
    )

    await generateNamingPanels()

    expect(mockBatchAdd).toHaveBeenCalledTimes(1)
    expect(mockBatchAdd.mock.calls[0][0]).toHaveLength(2)
    expect(store.$state.namingPanels).toHaveLength(3)
    const adopted = store.$state.namingPanels.find((p: LayerEntry) => p.dbId === "legacy-panel")
    expect(adopted?.data.sourceDbId).toBe("d-D1")
    expect(callsByMethod("POST")).toHaveLength(2)
    expect(callsByMethod("PUT")).toHaveLength(1)
  })

  it("adopts a localized legacy panel when only the source phase key matches", async () => {
    const store = useLayerStore()
    store.addFeature(
      "roads",
      road("El Nasr", [
        { lat: 36.0, lng: 127.0 },
        { lat: 36.0005, lng: 127.0 },
      ]),
    )
    store.addFeature(
      "namingPanels",
      panel({
        dbId: "localized-panel",
        label: "طريق النصر",
        lat: 36.0,
        lng: 127.0,
        sourcePhaseKey: "roads",
      }),
    )

    await generateNamingPanels()

    expect(store.$state.namingPanels).toHaveLength(2)
    expect(store.$state.namingPanels.some((p: LayerEntry) => p.dbId === "localized-panel")).toBe(
      true,
    )
    expect(callsByMethod("POST")).toHaveLength(1)
  })

  it("handles zero longitude when matching existing panels", async () => {
    const store = useLayerStore()
    store.addFeature(
      "districts",
      district("D0", [
        { lat: 36.0, lng: 0 },
        { lat: 36.001, lng: 0 },
      ]),
    )
    store.addFeature(
      "namingPanels",
      panel({
        dbId: "zero-panel",
        label: "District D0",
        lat: 36.0,
        lng: 0,
        sourceDbId: "d-D0",
      }),
    )

    await generateNamingPanels()

    expect(store.$state.namingPanels).toHaveLength(2)
    expect(store.$state.namingPanels.some((p: LayerEntry) => p.dbId === "zero-panel")).toBe(true)
    // The existing panel at longitude 0 was matched, so only one new panel is created.
    expect(callsByMethod("POST")).toHaveLength(1)
  })

  it("does not call batchAdd when there is nothing to place", async () => {
    await generateNamingPanels()
    expect(mockBatchAdd).not.toHaveBeenCalled()
    expect(mockApiFetch).not.toHaveBeenCalled()
  })
})
