import { describe, it, expect, vi, beforeEach } from "vitest"
import type { TraceRingSource } from "../snapping/polygon-trace"

const mocks = vi.hoisted(() => {
  let ctx: any = null
  return {
    getActiveSnapPhases: vi.fn<() => string[]>(() => ["areas"]),
    getTraceRings: vi.fn<() => TraceRingSource[]>(() => []),
    isSnappingEnabled: vi.fn(() => true),
    debugWarn: vi.fn(),
    setCtx: (value: any) => {
      ctx = value
    },
    getCtx: () => ctx,
  }
})

vi.mock("../core/state", () => ({ getCtx: mocks.getCtx }))
vi.mock("../snapping/snapping", () => ({ getActiveSnapPhases: mocks.getActiveSnapPhases }))
vi.mock("../snapping/snap-sources", () => ({ getTraceRings: mocks.getTraceRings }))
vi.mock("./draw-state", () => ({ isSnappingEnabled: mocks.isSnappingEnabled }))
vi.mock("../../utils/debug", () => ({ debugWarn: mocks.debugWarn }))

import { installPolygonTracePatch, tracePolygonGeometry } from "./draw-trace"

const project = (ll: [number, number]) => ({ x: ll[0] * 100, y: ll[1] * 100 })
const unproject = (pt: [number, number]) => ({ lng: pt[0] / 100, lat: pt[1] / 100 })

function boundarySource(): TraceRingSource {
  return {
    id: "a",
    ring: [
      { lng: 0, lat: 0 },
      { lng: 3, lat: 0 },
      { lng: 6, lat: 0 },
      { lng: 10, lat: 0 },
      { lng: 10, lat: 10 },
      { lng: 0, lat: 10 },
    ],
  }
}

type AddedLngLats = (
  this: unknown,
  newLngLat: [number, number],
  markerInfo: unknown,
) => [number, number][]

function makePrototype() {
  const original = vi.fn(function (this: unknown, newLngLat: [number, number]): [number, number][] {
    return [[newLngLat[0], newLngLat[1]]]
  })
  const proto: { getAddedLngLats: AddedLngLats; __narsTracePatched?: boolean } = {
    getAddedLngLats: original as unknown as AddedLngLats,
  }
  return { proto, original }
}

function makeDrawer(options: { polygon?: boolean } = {}) {
  const markers = new Map<
    string,
    {
      position?: { coordinate: [number, number] }
      instance?: { setLngLat?: (ll: [number, number]) => void }
    }
  >()
  const drawer: any = {
    shapeLngLats: [[0, 0]] as [number, number][],
    featureData: { markers },
    gm: { actionInstances: {} as any },
  }
  drawer.gm.actionInstances.draw__polygon = {
    lineDrawer: options.polygon === false ? { other: true } : drawer,
  }
  return drawer
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getActiveSnapPhases.mockReturnValue(["areas"])
  mocks.getTraceRings.mockReturnValue([])
  mocks.isSnappingEnabled.mockReturnValue(true)
  mocks.setCtx({ map: { project, unproject } })
})

describe("installPolygonTracePatch", () => {
  it("installs the wrapper only once", () => {
    const { proto, original } = makePrototype()
    const drawer = makeDrawer({ polygon: false })

    installPolygonTracePatch(proto)
    installPolygonTracePatch(proto)

    proto.getAddedLngLats.call(drawer, [10, 0], {})
    expect(original).toHaveBeenCalledTimes(1)
  })

  it("does nothing when the method is missing", () => {
    const proto = {}
    expect(() => installPolygonTracePatch(proto)).not.toThrow()
    expect(mocks.debugWarn).toHaveBeenCalled()
  })
})

describe("live trace wrapper", () => {
  it("inserts boundary vertices and keeps the previous vertex on the source", () => {
    mocks.getTraceRings.mockReturnValue([boundarySource()])
    const { proto } = makePrototype()
    installPolygonTracePatch(proto)
    const drawer = makeDrawer()

    const result = proto.getAddedLngLats.call(drawer, [10, 0], {})

    expect(result).toEqual([
      [3, 0],
      [6, 0],
      [10, 0],
    ])
    expect(drawer.shapeLngLats).toEqual([[0, 0]])
  })

  it("moves the previous vertex and its marker onto the source", () => {
    mocks.getTraceRings.mockReturnValue([boundarySource()])
    const setLngLat = vi.fn()
    const { proto } = makePrototype()
    installPolygonTracePatch(proto)
    const drawer = makeDrawer()
    drawer.shapeLngLats = [[1, 0.05]]
    drawer.featureData.markers.set("geometry.coordinates.0", {
      position: { coordinate: [1, 0.05] },
      instance: { setLngLat },
    })

    proto.getAddedLngLats.call(drawer, [10, 0], {})

    expect(drawer.shapeLngLats[0]).toEqual([1, 0])
    expect(setLngLat).toHaveBeenCalledWith([1, 0])
    const marker = drawer.featureData.markers.get("geometry.coordinates.0")
    expect(marker.position.coordinate).toEqual([1, 0])
  })

  it("passes through when snapping is disabled", () => {
    mocks.isSnappingEnabled.mockReturnValue(false)
    mocks.getTraceRings.mockReturnValue([boundarySource()])
    const { proto } = makePrototype()
    installPolygonTracePatch(proto)
    const drawer = makeDrawer()

    expect(proto.getAddedLngLats.call(drawer, [10, 0], {})).toEqual([[10, 0]])
    expect(mocks.getTraceRings).not.toHaveBeenCalled()
  })

  it("passes through for non-polygon drawer instances", () => {
    mocks.getTraceRings.mockReturnValue([boundarySource()])
    const { proto } = makePrototype()
    installPolygonTracePatch(proto)
    const drawer = makeDrawer({ polygon: false })

    expect(proto.getAddedLngLats.call(drawer, [10, 0], {})).toEqual([[10, 0]])
    expect(mocks.getTraceRings).not.toHaveBeenCalled()
  })

  it("passes through when no source boundary matches", () => {
    mocks.getTraceRings.mockReturnValue([])
    const { proto } = makePrototype()
    installPolygonTracePatch(proto)
    const drawer = makeDrawer()

    expect(proto.getAddedLngLats.call(drawer, [10, 0], {})).toEqual([[10, 0]])
  })

  it("swallows trace failures so drawing continues", () => {
    mocks.getTraceRings.mockImplementation(() => {
      throw new Error("boom")
    })
    const { proto } = makePrototype()
    installPolygonTracePatch(proto)
    const drawer = makeDrawer()

    expect(proto.getAddedLngLats.call(drawer, [10, 0], {})).toEqual([[10, 0]])
    expect(mocks.debugWarn).toHaveBeenCalled()
  })
})

describe("tracePolygonGeometry", () => {
  const hole: [number, number][] = [
    [4, 1],
    [5, 1],
    [5, 2],
    [4, 1],
  ]

  it("traces the closing edge and preserves holes", () => {
    mocks.getTraceRings.mockReturnValue([boundarySource()])
    const geometry: GeoJSON.Polygon = {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [5, 5],
          [10, 0],
          [0, 0],
        ],
        hole,
      ],
    }

    const result = tracePolygonGeometry(geometry) as GeoJSON.Polygon

    expect(result.coordinates[0]).toEqual([
      [0, 0],
      [5, 5],
      [10, 0],
      [6, 0],
      [3, 0],
      [0, 0],
    ])
    expect(result.coordinates[1]).toBe(hole)
  })

  it("returns the original geometry when snapping is disabled", () => {
    mocks.isSnappingEnabled.mockReturnValue(false)
    mocks.getTraceRings.mockReturnValue([boundarySource()])
    const geometry: GeoJSON.Polygon = {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [5, 5],
          [10, 0],
          [0, 0],
        ],
      ],
    }

    expect(tracePolygonGeometry(geometry)).toBe(geometry)
  })

  it("returns non-polygon geometry untouched", () => {
    const point: GeoJSON.Point = { type: "Point", coordinates: [0, 0] }
    expect(tracePolygonGeometry(point)).toBe(point)
  })

  it("returns the original geometry when no source boundary exists", () => {
    mocks.getTraceRings.mockReturnValue([])
    const geometry: GeoJSON.Polygon = {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [5, 5],
          [10, 0],
          [0, 0],
        ],
      ],
    }

    expect(tracePolygonGeometry(geometry)).toBe(geometry)
  })
})
