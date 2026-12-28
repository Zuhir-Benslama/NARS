import { describe, it, expect, beforeEach, vi } from "vitest"
import {
  pointInMunicipalLimit,
  geometryWithinMunicipalLimit,
  pointInDispersedArea,
  clearDispersedAreas,
  addDispersedArea,
  computeCircleRing,
  computeCircleRingForEdit,
  closeRing,
  haversineDistance,
  computeCircleRadius,
  computeCircleCenter,
  resetGeometryState,
  displayCommuneBoundary,
} from "./geometry"
import { mockApiFetch, createMockSuccessResponse } from "../../test/setup"
import { _setCtx } from "../core/state"

const TOLERANCE_M = 50

describe("geometry", () => {
  describe("pointInMunicipalLimit", () => {
    it("returns true when no boundary loaded", () => {
      expect(pointInMunicipalLimit(0, 0)).toBe(true)
    })
  })

  describe("addDispersedArea & pointInDispersedArea", () => {
    beforeEach(() => {
      clearDispersedAreas()
    })

    // GeoJSON rings are [lng, lat]. The rectangle below is asymmetric on
    // purpose: an axis swap would make the (lat 2, lng 5) point fall outside.
    const rectangle = [
      [
        [0, 0],
        [10, 0],
        [10, 4],
        [0, 4],
        [0, 0],
      ],
    ]

    it("parses a Polygon GeoJSON string", () => {
      addDispersedArea(JSON.stringify({ type: "Polygon", coordinates: rectangle }))
      expect(pointInDispersedArea(2, 5)).toBe(true)
      expect(pointInDispersedArea(5, 2)).toBe(false)
      expect(pointInDispersedArea(20, 20)).toBe(false)
    })

    it("parses a MultiPolygon GeoJSON string", () => {
      addDispersedArea(JSON.stringify({ type: "MultiPolygon", coordinates: [rectangle] }))
      expect(pointInDispersedArea(2, 5)).toBe(true)
      expect(pointInDispersedArea(5, 2)).toBe(false)
    })

    it("rejects points inside holes", () => {
      const geojson = JSON.stringify({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [20, 0],
            [20, 10],
            [0, 10],
            [0, 0],
          ],
          [
            [5, 3],
            [15, 3],
            [15, 7],
            [5, 7],
            [5, 3],
          ],
        ],
      })
      addDispersedArea(geojson)
      expect(pointInDispersedArea(2, 2)).toBe(true) // inside outer, outside hole
      expect(pointInDispersedArea(5, 10)).toBe(false) // inside the hole
    })

    it("handles empty/null geometry string", () => {
      clearDispersedAreas()
      expect(pointInDispersedArea(0, 0)).toBe(false)
    })

    it("handles invalid JSON gracefully", () => {
      addDispersedArea("not-json")
      expect(pointInDispersedArea(0, 0)).toBe(false)
    })

    it("handles Polygon with no type field gracefully", () => {
      addDispersedArea(JSON.stringify({}))
      expect(pointInDispersedArea(0, 0)).toBe(false)
    })

    it("accepts GeoJSON.Geometry object directly", () => {
      addDispersedArea({
        type: "Polygon",
        coordinates: rectangle,
      })
      expect(pointInDispersedArea(2, 5)).toBe(true)
    })

    it("accumulates across multiple features until cleared", () => {
      // Regression for the loadFromDatabase clobber bug: each dispersed
      // feature is appended individually, so two disjoint polygons loaded in
      // sequence must BOTH stay hit-testable. The old self-resetting
      // renderDispersedAreas silently kept only the last one.
      const polyA: GeoJSON.Geometry = {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [10, 4],
            [0, 4],
            [0, 0],
          ],
        ],
      }
      const polyB: GeoJSON.Geometry = {
        type: "Polygon",
        coordinates: [
          [
            [20, 20],
            [30, 20],
            [30, 24],
            [20, 24],
            [20, 20],
          ],
        ],
      }
      addDispersedArea(polyA)
      addDispersedArea(polyB)
      expect(pointInDispersedArea(2, 5)).toBe(true) // inside A
      expect(pointInDispersedArea(22, 25)).toBe(true) // inside B
      expect(pointInDispersedArea(15, 15)).toBe(false)

      clearDispersedAreas()
      expect(pointInDispersedArea(2, 5)).toBe(false)
      expect(pointInDispersedArea(22, 25)).toBe(false)
    })
  })

  describe("computeCircleRing", () => {
    it("returns a closed ring with 65 points (64 segments + close)", () => {
      const ring = computeCircleRing(0, 0, 1000)
      expect(ring.length).toBe(65)
    })

    it("first and last points match (closed ring)", () => {
      const ring = computeCircleRing(36.7, 3.2, 500)
      expect(ring[0][0]).toBe(ring[ring.length - 1][0])
      expect(ring[0][1]).toBe(ring[ring.length - 1][1])
    })

    it("points are roughly within expected radius", () => {
      const lat = 48.8566
      const lng = 2.3522
      const radius = 1000
      const ring = computeCircleRing(lat, lng, radius)
      for (let i = 0; i < ring.length - 1; i++) {
        const d = haversineDistance(lat, lng, ring[i][1], ring[i][0])
        expect(d).toBeGreaterThan(radius - TOLERANCE_M)
        expect(d).toBeLessThan(radius + TOLERANCE_M)
      }
    })

    it("zero radius produces points near center", () => {
      const ring = computeCircleRing(36.7, 3.2, 0)
      for (const [lng, lat] of ring) {
        const d = haversineDistance(36.7, 3.2, lat, lng)
        expect(d).toBeLessThan(1)
      }
    })
  })

  describe("computeCircleRingForEdit", () => {
    it("returns fewer segments than computeCircleRing", () => {
      const ring = computeCircleRingForEdit(36.7, 3.2, 500)
      expect(ring.length).toBe(17)
    })
  })

  describe("closeRing", () => {
    it("appends first point when ring is open", () => {
      const ring: [number, number][] = [
        [0, 0],
        [1, 0],
        [1, 1],
      ]
      const result = closeRing(ring)
      expect(result.length).toBe(4)
      expect(result[3][0]).toBe(0)
      expect(result[3][1]).toBe(0)
    })

    it("does not modify an already closed ring", () => {
      const ring: [number, number][] = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 0],
      ]
      const result = closeRing(ring)
      expect(result.length).toBe(4)
    })

    it("returns empty array unchanged", () => {
      const ring: [number, number][] = []
      expect(closeRing(ring)).toEqual([])
    })

    it("returns single point ring unchanged", () => {
      const ring: [number, number][] = [[5, 5]]
      expect(closeRing(ring)).toEqual([[5, 5]])
    })
  })

  describe("haversineDistance", () => {
    it("zero distance for same point", () => {
      expect(haversineDistance(36.7, 3.2, 36.7, 3.2)).toBe(0)
    })

    it("approximate distance between known points", () => {
      const paris = { lat: 48.8566, lng: 2.3522 }
      const london = { lat: 51.5074, lng: -0.1278 }
      const d = haversineDistance(paris.lat, paris.lng, london.lat, london.lng)
      expect(d).toBeGreaterThan(300000)
      expect(d).toBeLessThan(400000)
    })

    it("symmetric", () => {
      const d1 = haversineDistance(0, 0, 10, 10)
      const d2 = haversineDistance(10, 10, 0, 0)
      expect(Math.abs(d1 - d2)).toBeLessThan(0.001)
    })

    it("1 degree lat ~ 111km", () => {
      const d = haversineDistance(0, 0, 1, 0)
      expect(d).toBeGreaterThan(110000)
      expect(d).toBeLessThan(112000)
    })
  })

  describe("computeCircleRadius", () => {
    it("returns average radius from ring points", () => {
      const lat = 36.7
      const lng = 3.2
      const radius = 500
      const ring = computeCircleRing(lat, lng, radius)
      const avgRadius = computeCircleRadius(lat, lng, ring)
      expect(avgRadius).toBeGreaterThan(radius - TOLERANCE_M)
      expect(avgRadius).toBeLessThan(radius + TOLERANCE_M)
    })

    it("returns 0 for empty ring", () => {
      expect(computeCircleRadius(0, 0, [])).toBe(0)
    })
  })

  describe("computeCircleCenter", () => {
    it("averages the ring coordinates", () => {
      const coords: [number, number][] = [
        [0, 10],
        [10, 0],
        [10, 20],
        [0, 10],
      ]
      expect(computeCircleCenter(coords)).toEqual({ lat: 10, lng: 5 })
    })
  })

  describe("geometryWithinMunicipalLimit", () => {
    it("allows anything when no boundary is loaded", () => {
      resetGeometryState()
      expect(geometryWithinMunicipalLimit({ type: "Point", coordinates: [3.15, 36.7] })).toBe(true)
    })

    it("rejects a point outside the boundary and accepts one inside", async () => {
      const geometry = {
        type: "Polygon",
        coordinates: [
          [
            [3.1, 36.6],
            [3.2, 36.6],
            [3.2, 36.8],
            [3.1, 36.8],
            [3.1, 36.6],
          ],
        ],
      }
      mockApiFetch.mockResolvedValue(
        createMockSuccessResponse({ geometry: JSON.stringify(geometry) }),
      )
      _setCtx({ map: { fitBounds: vi.fn() } as any, boundariesSource: { setData: vi.fn() } as any })
      await displayCommuneBoundary(1)

      expect(geometryWithinMunicipalLimit({ type: "Point", coordinates: [3.15, 36.7] })).toBe(true)
      expect(geometryWithinMunicipalLimit({ type: "Point", coordinates: [0, 0] })).toBe(false)
    })

    it("rejects a line/polygon when any vertex is outside", async () => {
      const boundary = {
        type: "Polygon",
        coordinates: [
          [
            [3.1, 36.6],
            [3.2, 36.6],
            [3.2, 36.8],
            [3.1, 36.8],
            [3.1, 36.6],
          ],
        ],
      }
      mockApiFetch.mockResolvedValue(
        createMockSuccessResponse({ geometry: JSON.stringify(boundary) }),
      )
      _setCtx({ map: { fitBounds: vi.fn() } as any, boundariesSource: { setData: vi.fn() } as any })
      await displayCommuneBoundary(1)

      expect(
        geometryWithinMunicipalLimit({
          type: "LineString",
          coordinates: [
            [3.15, 36.7],
            [3.16, 36.71],
          ],
        }),
      ).toBe(true)
      expect(
        geometryWithinMunicipalLimit({
          type: "LineString",
          coordinates: [
            [3.15, 36.7],
            [0, 0],
          ],
        }),
      ).toBe(false)
      expect(
        geometryWithinMunicipalLimit({
          type: "Polygon",
          coordinates: [
            [
              [3.12, 36.65],
              [3.18, 36.65],
              [3.18, 36.75],
              [3.12, 36.65],
            ],
          ],
        }),
      ).toBe(true)
    })
  })

  describe("displayCommuneBoundary", () => {
    const mockMap = {
      fitBounds: vi.fn(),
      getCanvas: vi.fn(() => ({ style: { cursor: "" } })),
    }
    const boundariesSource = { setData: vi.fn() }

    beforeEach(() => {
      mockApiFetch.mockReset()
      mockMap.fitBounds.mockReset()
      boundariesSource.setData.mockReset()
      _setCtx({ map: mockMap as any, boundariesSource: boundariesSource as any })
      resetGeometryState()
    })

    it("loads a Polygon boundary, updates the source and fits bounds", async () => {
      const geometry = {
        type: "Polygon",
        coordinates: [
          [
            [3.1, 36.6],
            [3.2, 36.6],
            [3.2, 36.8],
            [3.1, 36.8],
            [3.1, 36.6],
          ],
        ],
      }
      mockApiFetch.mockResolvedValue(
        createMockSuccessResponse({ geometry: JSON.stringify(geometry) }),
      )

      await displayCommuneBoundary(1)

      expect(mockApiFetch).toHaveBeenCalledWith("/api/commune/1/boundary")
      expect(boundariesSource.setData).toHaveBeenCalledTimes(1)
      expect(mockMap.fitBounds).toHaveBeenCalledTimes(1)
      expect(pointInMunicipalLimit(36.7, 3.15)).toBe(true)
      expect(pointInMunicipalLimit(0, 0)).toBe(false)
      // A point on the border (snapping can land exactly on the commune boundary)
      // must be treated as inside, not rejected as outside.
      expect(pointInMunicipalLimit(36.6, 3.15)).toBe(true) // on south edge
      expect(pointInMunicipalLimit(36.7, 3.1)).toBe(true) // on west edge
      expect(pointInMunicipalLimit(36.6, 3.1)).toBe(true) // corner vertex
    })

    it("loads a MultiPolygon boundary", async () => {
      const geometry = {
        type: "MultiPolygon",
        coordinates: [
          [
            [
              [0, 0],
              [10, 0],
              [10, 4],
              [0, 4],
              [0, 0],
            ],
          ],
        ],
      }
      mockApiFetch.mockResolvedValue(
        createMockSuccessResponse({ geometry: JSON.stringify(geometry) }),
      )

      await displayCommuneBoundary(2)

      expect(mockMap.fitBounds).toHaveBeenCalledTimes(1)
      expect(pointInMunicipalLimit(2, 5)).toBe(true)
      expect(pointInMunicipalLimit(5, 2)).toBe(false)
    })

    it("does not fit bounds when the geometry has no coordinates", async () => {
      mockApiFetch.mockResolvedValue(
        createMockSuccessResponse({
          geometry: JSON.stringify({ type: "Polygon", coordinates: [] }),
        }),
      )

      await displayCommuneBoundary(3)

      expect(boundariesSource.setData).toHaveBeenCalledTimes(1)
      expect(mockMap.fitBounds).not.toHaveBeenCalled()
    })

    it("ignores geometry without a type", async () => {
      mockApiFetch.mockResolvedValue(createMockSuccessResponse({ geometry: JSON.stringify({}) }))

      await displayCommuneBoundary(4)

      expect(boundariesSource.setData).not.toHaveBeenCalled()
    })

    it("handles fetch failures gracefully", async () => {
      mockApiFetch.mockRejectedValue(new Error("boom"))

      await expect(displayCommuneBoundary(5)).resolves.toBeUndefined()
      const { useAppStore } = await import("../../stores/appStore")
      expect(useAppStore().loadError).toBe(true)
    })

    it("works before the boundaries source is created", async () => {
      _setCtx({ map: mockMap as any, boundariesSource: undefined })
      const geometry = {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [10, 4],
            [0, 4],
            [0, 0],
          ],
        ],
      }
      mockApiFetch.mockResolvedValue(
        createMockSuccessResponse({ geometry: JSON.stringify(geometry) }),
      )

      await displayCommuneBoundary(6)

      expect(mockMap.fitBounds).toHaveBeenCalledTimes(1)
      expect(pointInMunicipalLimit(2, 5)).toBe(true)
      expect(pointInMunicipalLimit(5, 2)).toBe(false)
    })
  })
})
