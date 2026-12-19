import { describe, it, expect, vi, beforeEach } from "vitest"
import { setActivePinia, createPinia } from "pinia"

let _setCtx: (ctx: any) => void
let mod: typeof import("./snap-sources")
let useLayerStore: any

beforeEach(async () => {
  vi.clearAllMocks()
  vi.resetModules()
  setActivePinia(createPinia())

  const stateMod = await import("../core/state")
  _setCtx = stateMod._setCtx
  _setCtx({} as any)

  mod = await import("./snap-sources")
  const ls = await import("../../stores/layerStore")
  useLayerStore = ls.useLayerStore
})

describe("setSnapSourceExclude", () => {
  it("sets snapExclude on snapStore", async () => {
    mod.setSnapSourceExclude("feat_1")
    const { useSnapStore } = await import("../../stores/snapStore")
    expect(useSnapStore().snapExclude).toBe("feat_1")
  })
})

describe("getSnapRings", () => {
  function addPoly(phaseKey: string, id: string, coords: { lat: number; lng: number }[]) {
    useLayerStore().addFeature(phaseKey, {
      id,
      dbId: id,
      type: "polygon",
      data: { type: phaseKey, label: "P", coordinates: coords },
    } as any)
  }

  it("returns empty array when no polygon entries", () => {
    const result = mod.getSnapRings(["areas"])
    expect(result).toEqual([])
  })

  it("collects polygon rings from matching phase keys", () => {
    addPoly("areas", "a1", [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 0 },
      { lat: 0, lng: 1 },
    ])

    const result = mod.getSnapRings(["areas"])

    expect(result).toHaveLength(1)
    expect(result[0]).toHaveLength(3)
  })

  it("excludes entry by id", () => {
    addPoly("areas", "keep", [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 0 },
      { lat: 0, lng: 1 },
    ])
    addPoly("areas", "skip", [
      { lat: 2, lng: 2 },
      { lat: 3, lng: 2 },
      { lat: 2, lng: 3 },
    ])

    const result = mod.getSnapRings(["areas"], "skip")

    expect(result).toHaveLength(1)
    expect(result[0][0]).toEqual({ lat: 0, lng: 0 })
  })

  it("skips non-polygon entries", () => {
    useLayerStore().addFeature("areas", {
      id: "line1",
      dbId: "line1",
      type: "line",
      data: {
        type: "areas",
        label: "L",
        coordinates: [
          { lat: 0, lng: 0 },
          { lat: 1, lng: 1 },
        ],
      },
    } as any)

    const result = mod.getSnapRings(["areas"])

    expect(result).toEqual([])
  })

  it("skips polygon with fewer than 3 coordinates", () => {
    addPoly("areas", "short", [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 0 },
    ])

    const result = mod.getSnapRings(["areas"])

    expect(result).toEqual([])
  })

  it("does not collect rings from a feature removed from the layer store", () => {
    addPoly("areas", "removed", [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 0 },
      { lat: 0, lng: 1 },
    ])
    useLayerStore().removeFeature("areas", "removed")

    expect(mod.getSnapRings(["areas"])).toEqual([])
  })

  it("includes boundary rings when ctx.boundariesGeoJson is set", async () => {
    _setCtx({
      boundariesGeoJson: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [127.0, 36.0],
                  [127.1, 36.0],
                  [127.05, 36.1],
                  [127.0, 36.0],
                ],
              ],
            },
            properties: {},
          },
        ],
      },
    } as any)

    const result = mod.getSnapRings([])

    expect(result).toHaveLength(1)
    expect(result[0][0]).toEqual({ lat: 36.0, lng: 127.0 })
  })

  it("includes rings from MultiPolygon boundaries", async () => {
    _setCtx({
      boundariesGeoJson: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "MultiPolygon",
              coordinates: [
                [
                  [
                    [127.0, 36.0],
                    [127.1, 36.0],
                    [127.05, 36.1],
                    [127.0, 36.0],
                  ],
                ],
                [
                  [
                    [128.0, 36.0],
                    [128.1, 36.0],
                    [128.05, 36.1],
                    [128.0, 36.0],
                  ],
                ],
              ],
            },
            properties: {},
          },
        ],
      },
    } as any)

    const result = mod.getSnapRings([])

    expect(result).toHaveLength(2)
    expect(result[0][0]).toEqual({ lat: 36.0, lng: 127.0 })
    expect(result[1][0]).toEqual({ lat: 36.0, lng: 128.0 })
  })

  it("recurses through non-linear-ring coordinate arrays", async () => {
    _setCtx({
      boundariesGeoJson: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [127.0, 36.0],
                  [127.1, 36.0],
                  [127.05, 36.1],
                  [127.0, 36.0],
                ],
                [["not-a-ring"], [0, 0]],
              ],
            },
            properties: {},
          },
        ],
      },
    } as any)

    const result = mod.getSnapRings([])

    expect(result).toHaveLength(1)
    expect(result[0][0]).toEqual({ lat: 36.0, lng: 127.0 })
  })

  it("skips dispersed settlement rings when the current phase hides them", async () => {
    const { useAppStore } = await import("../../stores/appStore")
    const { PHASES } = await import("../../phases")
    useAppStore().setCurrentPhase(PHASES.findIndex((p) => p.key === "roads"))

    addPoly("areas", "urban", [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 0 },
      { lat: 0, lng: 1 },
    ])
    useLayerStore().addFeature("areas", {
      id: "dispersed",
      dbId: "dispersed",
      type: "polygon",
      data: {
        type: "areas",
        label: "Hamlet",
        areaTypeKey: "hamlet",
        coordinates: [
          { lat: 10, lng: 10 },
          { lat: 11, lng: 10 },
          { lat: 10, lng: 11 },
        ],
      },
    } as any)

    const result = mod.getSnapRings(["areas"])

    expect(result).toHaveLength(1)
    expect(result[0][0]).toEqual({ lat: 0, lng: 0 })
  })

  it("keeps dispersed settlement rings when the current phase shows them", async () => {
    const { useAppStore } = await import("../../stores/appStore")
    const { PHASES } = await import("../../phases")
    useAppStore().setCurrentPhase(PHASES.findIndex((p) => p.key === "areas"))

    useLayerStore().addFeature("areas", {
      id: "dispersed",
      dbId: "dispersed",
      type: "polygon",
      data: {
        type: "areas",
        label: "Hamlet",
        areaTypeKey: "hamlet",
        coordinates: [
          { lat: 10, lng: 10 },
          { lat: 11, lng: 10 },
          { lat: 10, lng: 11 },
        ],
      },
    } as any)

    const result = mod.getSnapRings(["areas"])

    expect(result).toHaveLength(1)
    expect(result[0][0]).toEqual({ lat: 10, lng: 10 })
  })
})

describe("getTraceRings", () => {
  function addPoly(phaseKey: string, id: string, coords: { lat: number; lng: number }[]) {
    useLayerStore().addFeature(phaseKey, {
      id,
      dbId: id,
      type: "polygon",
      data: { type: phaseKey, label: "P", coordinates: coords },
    } as any)
  }

  it("returns empty when there are no layer polygons and no boundary", () => {
    expect(mod.getTraceRings(["areas"])).toEqual([])
  })

  it("returns layer polygons with their ids", () => {
    addPoly("areas", "a1", [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 0 },
      { lat: 0, lng: 1 },
    ])

    const result = mod.getTraceRings(["areas"])

    expect(result).toHaveLength(1)
    expect(result[0].id).toBe("a1")
    expect(result[0].ring).toHaveLength(3)
  })

  it("honors excludeId for layer entries", () => {
    addPoly("areas", "keep", [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 0 },
      { lat: 0, lng: 1 },
    ])
    addPoly("areas", "skip", [
      { lat: 2, lng: 2 },
      { lat: 3, lng: 2 },
      { lat: 2, lng: 3 },
    ])

    const result = mod.getTraceRings(["areas"], "skip")

    expect(result).toHaveLength(1)
    expect(result[0].id).toBe("keep")
  })

  it("skips non-polygon entries and short rings", () => {
    useLayerStore().addFeature("areas", {
      id: "line1",
      dbId: "line1",
      type: "line",
      data: {
        type: "areas",
        label: "L",
        coordinates: [
          { lat: 0, lng: 0 },
          { lat: 1, lng: 1 },
        ],
      },
    } as any)
    addPoly("areas", "short", [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 0 },
    ])

    expect(mod.getTraceRings(["areas"])).toEqual([])
  })

  it("always includes commune boundary rings, even with empty phase keys", async () => {
    _setCtx({
      boundariesGeoJson: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [127.0, 36.0],
                  [127.1, 36.0],
                  [127.05, 36.1],
                  [127.0, 36.0],
                ],
              ],
            },
            properties: {},
          },
        ],
      },
    } as any)

    const result = mod.getTraceRings([])

    expect(result).toHaveLength(1)
    expect(result[0].id).toBe("commune-boundary:0")
    expect(result[0].ring[0]).toEqual({ lat: 36.0, lng: 127.0 })
  })

  it("includes boundary rings alongside layer polygons", async () => {
    addPoly("areas", "a1", [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 0 },
      { lat: 0, lng: 1 },
    ])
    _setCtx({
      boundariesGeoJson: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [127.0, 36.0],
                  [127.1, 36.0],
                  [127.05, 36.1],
                  [127.0, 36.0],
                ],
              ],
            },
            properties: {},
          },
        ],
      },
    } as any)

    const result = mod.getTraceRings(["areas"])

    expect(result.map((source) => source.id)).toEqual(["a1", "commune-boundary:0"])
  })
})

describe("getRoadChains", () => {
  it("returns empty when phaseKeys does not include roads", () => {
    expect(mod.getRoadChains(["areas"])).toEqual([])
  })

  it("collects line entries from roads layer", () => {
    useLayerStore().addFeature("roads", {
      id: "r1",
      dbId: "r1",
      type: "line",
      data: {
        type: "roads",
        label: "R",
        coordinates: [
          { lat: 0, lng: 0 },
          { lat: 1, lng: 1 },
        ],
      },
    } as any)

    const result = mod.getRoadChains(["roads"])

    expect(result).toHaveLength(1)
    expect(result[0]).toHaveLength(2)
  })

  it("excludes entry by id", () => {
    useLayerStore().addFeature("roads", {
      id: "exclude",
      dbId: "exclude",
      type: "line",
      data: {
        type: "roads",
        label: "X",
        coordinates: [
          { lat: 0, lng: 0 },
          { lat: 1, lng: 1 },
        ],
      },
    } as any)

    expect(mod.getRoadChains(["roads"], "exclude")).toEqual([])
  })

  it("skips non-line entries", () => {
    useLayerStore().addFeature("roads", {
      id: "r2",
      dbId: "r2",
      type: "polygon",
      data: {
        type: "roads",
        label: "P",
        coordinates: [
          { lat: 0, lng: 0 },
          { lat: 1, lng: 0 },
          { lat: 0, lng: 1 },
        ],
      },
    } as any)

    expect(mod.getRoadChains(["roads"])).toEqual([])
  })
})

describe("getRoundaboutsCircles", () => {
  it("returns empty when phaseKeys has no roundabouts", () => {
    expect(mod.getRoundaboutsCircles(["areas"])).toEqual([])
  })

  it("collects entries with valid lat/lng/radius", () => {
    useLayerStore().addFeature("roundabouts", {
      id: "cc1",
      dbId: "cc1",
      type: "circle",
      data: { type: "roundabouts", label: "CC", lat: 36.0, lng: 127.0, radius: 500 },
    } as any)

    const result = mod.getRoundaboutsCircles(["roundabouts"])

    expect(result).toEqual([{ lat: 36.0, lng: 127.0, radius: 500 }])
  })

  it("skips entries with missing or zero radius", () => {
    useLayerStore().addFeature("roundabouts", {
      id: "cc2",
      dbId: "cc2",
      type: "circle",
      data: { type: "roundabouts", label: "CC", lat: 36.0, lng: 127.0, radius: 0 },
    } as any)

    expect(mod.getRoundaboutsCircles(["roundabouts"])).toEqual([])
  })
})

describe("getSnapPoints", () => {
  it("collects point features with lat/lng", () => {
    useLayerStore().addFeature("roundabouts", {
      id: "p1",
      dbId: "p1",
      type: "point",
      data: { type: "roundabouts", label: "P", lat: 36.5, lng: 127.5 },
    } as any)

    const result = mod.getSnapPoints(["roundabouts"])

    expect(result).toEqual([{ lat: 36.5, lng: 127.5 }])
  })

  it("skips entries without lat/lng", () => {
    useLayerStore().addFeature("roundabouts", {
      id: "p2",
      dbId: "p2",
      type: "point",
      data: { type: "roundabouts", label: "P" },
    } as any)

    expect(mod.getSnapPoints(["roundabouts"])).toEqual([])
  })

  it("does not expose a roundabout center as a snap point when it has a radius", () => {
    useLayerStore().addFeature("roundabouts", {
      id: "cc1",
      dbId: "cc1",
      type: "circle",
      data: { type: "roundabouts", label: "CC", lat: 36.0, lng: 127.0, radius: 500 },
    } as any)

    expect(mod.getSnapPoints(["roundabouts"])).toEqual([])
  })
})
