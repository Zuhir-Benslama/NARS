import { describe, it, expect } from "vitest"
import type { FeatureData, LatLng } from "../types"
import { firstRoadPointInUrbanArea, pointInMainSecondaryUrbanArea } from "./roads"

function square(centerLat: number, centerLng: number): LatLng[] {
  return [
    { lat: centerLat - 1, lng: centerLng - 1 },
    { lat: centerLat - 1, lng: centerLng + 1 },
    { lat: centerLat + 1, lng: centerLng + 1 },
    { lat: centerLat + 1, lng: centerLng - 1 },
    { lat: centerLat - 1, lng: centerLng - 1 },
  ]
}

function area(id: string, centerLat: number, centerLng: number, areaTypeKey = "central_urban") {
  return {
    dbId: id,
    data: {
      type: "areas",
      label: id,
      areaTypeKey,
      coordinates: square(centerLat, centerLng),
    } as FeatureData,
  }
}

describe("pointInMainSecondaryUrbanArea", () => {
  it("returns true inside a main urban area", () => {
    expect(pointInMainSecondaryUrbanArea({ lat: 0, lng: 0 }, [area("main", 0, 0)])).toBe(true)
  })

  it("returns true inside a secondary urban area", () => {
    expect(
      pointInMainSecondaryUrbanArea({ lat: 0, lng: 0 }, [
        area("secondary", 0, 0, "secondary_urban"),
      ]),
    ).toBe(true)
  })

  it("returns false outside every main/secondary area", () => {
    expect(pointInMainSecondaryUrbanArea({ lat: 5, lng: 5 }, [area("main", 0, 0)])).toBe(false)
    expect(pointInMainSecondaryUrbanArea({ lat: 0, lng: 0 }, [])).toBe(false)
  })

  it("ignores settlement types that are not main/secondary urban areas", () => {
    expect(pointInMainSecondaryUrbanArea({ lat: 0, lng: 0 }, [area("town", 0, 0, "town")])).toBe(
      false,
    )
  })

  it("returns false for an invalid point", () => {
    expect(pointInMainSecondaryUrbanArea(null, [area("main", 0, 0)])).toBe(false)
    expect(pointInMainSecondaryUrbanArea({ lat: Number.NaN, lng: 0 }, [area("main", 0, 0)])).toBe(
      false,
    )
  })
})

describe("firstRoadPointInUrbanArea", () => {
  it("uses the first valid vertex to classify the road", () => {
    expect(
      firstRoadPointInUrbanArea(
        [
          { lat: 0, lng: 0 },
          { lat: 5, lng: 5 },
        ],
        [area("main", 0, 0)],
      ),
    ).toBe(true)
  })

  it("skips missing vertices", () => {
    expect(
      firstRoadPointInUrbanArea(
        [
          { lat: Number.NaN, lng: 0 },
          { lat: 5, lng: 5 },
        ],
        [area("main", 0, 0)],
      ),
    ).toBe(false)
  })

  it("returns false when there are no vertices", () => {
    expect(firstRoadPointInUrbanArea([], [area("main", 0, 0)])).toBe(false)
    expect(firstRoadPointInUrbanArea(undefined, [area("main", 0, 0)])).toBe(false)
  })
})
