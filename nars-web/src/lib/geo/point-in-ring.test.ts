import { describe, expect, it } from "vitest"
import { pointInPolygon, pointInRing, pointOnRingEdge } from "./point-in-ring"

function mercY(latDeg: number): number {
  const lat = (Math.max(-85.051129, Math.min(85.051129, latDeg)) * Math.PI) / 180
  return Math.log(Math.tan(Math.PI / 4 + lat / 2))
}

function invMercY(y: number): number {
  return (2 * Math.atan(Math.exp(y)) - Math.PI / 2) * (180 / Math.PI)
}

const square: [number, number][] = [
  [0, 0],
  [10, 0],
  [10, 4],
  [0, 4],
  [0, 0],
]

describe("pointOnRingEdge", () => {
  it("returns true for a point exactly on an edge", () => {
    expect(pointOnRingEdge([5, 0], square)).toBe(true) // [lng,lat]
    expect(pointOnRingEdge({ lat: 0, lng: 5 }, square)).toBe(true)
  })

  it("returns true for a vertex", () => {
    expect(pointOnRingEdge([10, 4], square)).toBe(true)
  })

  it("returns false for a point far from edges", () => {
    expect(pointOnRingEdge([5, 2], square)).toBe(false)
    expect(pointOnRingEdge([20, 20], square)).toBe(false)
  })

  it("accepts a point on the Mercator-projected segment (screen-snap case)", () => {
    // Long-ish segment where Mercator straight line differs from lat/lng straight line.
    const a = { lat: 10, lng: 0 }
    const b = { lat: 40, lng: 10 }
    const midMerc = {
      lat: invMercY((mercY(a.lat) + mercY(b.lat)) / 2),
      lng: (a.lng + b.lng) / 2,
    }
    // Midpoint is on the Mercator straight line by construction.
    expect(pointOnRingEdge(midMerc, [a, b])).toBe(true)
  })
})

describe("pointInRing", () => {
  it("returns true for a point inside", () => {
    expect(pointInRing([5, 2], square)).toBe(true)
  })

  it("returns false for a point outside", () => {
    expect(pointInRing([20, 20], square)).toBe(false)
  })

  it("treats boundary as inside", () => {
    expect(pointInRing([5, 0], square)).toBe(true)
    expect(pointInRing([0, 0], square)).toBe(true)
  })
})

describe("pointInPolygon", () => {
  it("excludes holes but keeps outer area", () => {
    const outer: [number, number][] = [
      [0, 0],
      [20, 0],
      [20, 10],
      [0, 10],
      [0, 0],
    ]
    const hole: [number, number][] = [
      [5, 3],
      [15, 3],
      [15, 7],
      [5, 7],
      [5, 3],
    ]
    expect(pointInPolygon([2, 2], outer, [hole])).toBe(true)
    expect(pointInPolygon([10, 5], outer, [hole])).toBe(false)
    expect(pointInPolygon([30, 30], outer, [hole])).toBe(false)
  })
})
