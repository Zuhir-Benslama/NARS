import { describe, it, expect } from "vitest"
import {
  normalizeOpenRing,
  projectTraceRings,
  traceEdge,
  tracePolygonClosingEdge,
} from "./polygon-trace"
import type { TraceEdgeOptions, TraceLngLat, TraceRingSource } from "./polygon-trace"

const project = (ll: [number, number]) => ({ x: ll[0] * 100, y: ll[1] * 100 })
const unproject = (pt: [number, number]) => ({ lng: pt[0] / 100, lat: pt[1] / 100 })

const OPTIONS: TraceEdgeOptions = {
  endpointTolerancePx: 40,
  minPathRatio: 0.5,
  minEdgePx: 6,
  vertexTolerancePx: 3,
}

function sourceFromLngLat(id: string, points: TraceLngLat[]): TraceRingSource {
  return { id, ring: points.map(([lng, lat]) => ({ lat, lng })) }
}

function projected(sources: TraceRingSource[]) {
  return projectTraceRings(sources, project)
}

describe("normalizeOpenRing", () => {
  it("drops a duplicated closing point", () => {
    expect(
      normalizeOpenRing([
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 0],
      ]),
    ).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
    ])
  })

  it("collapses consecutive duplicates", () => {
    expect(
      normalizeOpenRing([
        [0, 0],
        [0, 0],
        [1, 0],
        [1, 0],
        [1, 1],
      ]),
    ).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
    ])
  })

  it("ignores non-finite coordinates", () => {
    expect(
      normalizeOpenRing([
        [0, 0],
        [Number.NaN, 1],
        [1, 1],
      ]),
    ).toEqual([
      [0, 0],
      [1, 1],
    ])
  })
})

describe("traceEdge", () => {
  it("inserts source vertices between two endpoints on a straight boundary", () => {
    const ring = sourceFromLngLat("a", [
      [0, 0],
      [3, 0],
      [6, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ])

    const result = traceEdge([0, 0], [10, 0], projected([ring]), project, unproject, OPTIONS)

    expect(result).not.toBeNull()
    expect(result!.sourceId).toBe("a")
    expect(result!.snappedPrev).toEqual([0, 0])
    expect(result!.snappedNext).toEqual([10, 0])
    expect(result!.intermediates).toEqual([
      [3, 0],
      [6, 0],
    ])
  })

  it("projects offset endpoints onto the source boundary", () => {
    const ring = sourceFromLngLat("a", [
      [0, 0],
      [3, 0],
      [6, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ])

    // 5px off the boundary: within tolerance but outside vertex tolerance.
    const result = traceEdge([1, 0.05], [9, 0.05], projected([ring]), project, unproject, OPTIONS)

    expect(result).not.toBeNull()
    expect(result!.snappedPrev[0]).toBeCloseTo(1)
    expect(result!.snappedPrev[1]).toBeCloseTo(0)
    expect(result!.snappedNext[0]).toBeCloseTo(9)
    expect(result!.snappedNext[1]).toBeCloseTo(0)
    expect(result!.intermediates).toEqual([
      [3, 0],
      [6, 0],
    ])
  })

  it("chooses the shorter boundary direction and preserves travel order", () => {
    const ring = sourceFromLngLat("a", [
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 0],
      [4, 0],
      [4, 4],
      [0, 4],
    ])
    const rings = projected([ring])

    const forward = traceEdge([0, 0], [4, 0], rings, project, unproject, OPTIONS)
    expect(forward!.intermediates).toEqual([
      [1, 0],
      [2, 0],
      [3, 0],
    ])

    const backward = traceEdge([4, 0], [0, 0], rings, project, unproject, OPTIONS)
    expect(backward!.intermediates).toEqual([
      [3, 0],
      [2, 0],
      [1, 0],
    ])
  })

  it("returns no intermediates when both endpoints sit on the same segment", () => {
    const ring = sourceFromLngLat("a", [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ])

    const result = traceEdge([2, 0.04], [8, -0.04], projected([ring]), project, unproject, OPTIONS)

    expect(result).not.toBeNull()
    expect(result!.intermediates).toEqual([])
    expect(result!.snappedPrev[0]).toBeCloseTo(2)
    expect(result!.snappedNext[0]).toBeCloseTo(8)
  })

  it("reuses exact source vertices when both endpoints are vertices", () => {
    const ring = sourceFromLngLat("a", [
      [0, 0],
      [3, 0],
      [6, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ])

    const result = traceEdge([0, 0], [10, 0], projected([ring]), project, unproject, OPTIONS)

    expect(result!.snappedPrev).toEqual([0, 0])
    expect(result!.snappedNext).toEqual([10, 0])
  })

  it("returns null when the endpoints belong to different rings", () => {
    const left = sourceFromLngLat("left", [
      [0, 0],
      [1, 0],
      [1, 1],
    ])
    const right = sourceFromLngLat("right", [
      [10, 0],
      [11, 0],
      [11, 1],
    ])

    expect(
      traceEdge([0, 0], [10, 0], projected([left, right]), project, unproject, OPTIONS),
    ).toBeNull()
  })

  it("traces long edges whose endpoints are beyond the old fixed pixel cap", () => {
    const ring = sourceFromLngLat("a", [
      [0, 0],
      [3, 0],
      [6, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ])

    // 20px off the boundary — the old fixed 12px cap rejected this, but it is
    // still within the snapping distance.
    const result = traceEdge([1, 0.2], [9, 0.2], projected([ring]), project, unproject, OPTIONS)

    expect(result).not.toBeNull()
    expect(result!.snappedPrev[1]).toBeCloseTo(0)
    expect(result!.snappedNext[1]).toBeCloseTo(0)
    expect(result!.intermediates).toEqual([
      [3, 0],
      [6, 0],
    ])
  })

  it("ignores boundaries beyond the snapping distance", () => {
    const ring = sourceFromLngLat("a", [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ])

    // A 1000px edge, but 60px off the boundary — farther than the 40px snap
    // distance, so it must not be pulled onto the ring.
    expect(
      traceEdge([1, 10.6], [9, 10.6], projected([ring]), project, unproject, OPTIONS),
    ).toBeNull()
  })

  it("returns null when a short edge is far from every boundary", () => {
    const ring = sourceFromLngLat("a", [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ])

    // 100px edge, 900px away from the ring: rejected by the snap distance.
    expect(traceEdge([0, 10], [1, 10], projected([ring]), project, unproject, OPTIONS)).toBeNull()
  })

  it("ignores edges shorter than minEdgePx", () => {
    const ring = sourceFromLngLat("a", [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ])

    expect(traceEdge([0, 0], [0.01, 0], projected([ring]), project, unproject, OPTIONS)).toBeNull()
  })

  it("normalizes closed source rings with duplicate vertices", () => {
    const ring = sourceFromLngLat("a", [
      [0, 0],
      [0, 0],
      [3, 0],
      [3, 0],
      [6, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ])

    const result = traceEdge([0, 0], [10, 0], projected([ring]), project, unproject, OPTIONS)

    expect(result!.intermediates).toEqual([
      [3, 0],
      [6, 0],
    ])
  })
})

describe("tracePolygonClosingEdge", () => {
  const boundary = sourceFromLngLat("commune-boundary:0", [
    [0, 0],
    [3, 0],
    [7, 0],
    [10, 0],
    [10, -5],
    [0, -5],
  ])

  it("inserts boundary vertices between the last and first vertex", () => {
    const ring: TraceLngLat[] = [
      [0, 0],
      [5, 5],
      [10, 0],
    ]

    const result = tracePolygonClosingEdge(ring, [boundary], project, unproject, OPTIONS)

    expect(result).toEqual([
      [0, 0],
      [5, 5],
      [10, 0],
      [7, 0],
      [3, 0],
      [0, 0],
    ])
  })

  it("keeps the closing edge straight when there are no source vertices", () => {
    const straight = sourceFromLngLat("a", [
      [0, 0],
      [10, 0],
      [10, -5],
      [0, -5],
    ])
    const ring: TraceLngLat[] = [
      [0, 0],
      [5, 5],
      [10, 0],
    ]

    const result = tracePolygonClosingEdge(ring, [straight], project, unproject, OPTIONS)

    expect(result).toEqual([
      [0, 0],
      [5, 5],
      [10, 0],
      [0, 0],
    ])
  })

  it("is idempotent when the closing edge was already traced", () => {
    const ring: TraceLngLat[] = [
      [0, 0],
      [5, 5],
      [10, 0],
    ]
    const once = tracePolygonClosingEdge(ring, [boundary], project, unproject, OPTIONS)
    const twice = tracePolygonClosingEdge(once, [boundary], project, unproject, OPTIONS)

    expect(twice).toEqual(once)
  })

  it("returns the original ring when the endpoints are not on a boundary", () => {
    const ring: TraceLngLat[] = [
      [0, 0],
      [5, 5],
      [10, 0],
    ]
    const farAway = sourceFromLngLat("a", [
      [50, 50],
      [60, 50],
      [60, 60],
    ])

    expect(tracePolygonClosingEdge(ring, [farAway], project, unproject, OPTIONS)).toBe(ring)
  })
})
