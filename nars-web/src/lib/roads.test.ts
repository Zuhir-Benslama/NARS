import { describe, it, expect } from "vitest"
import type { FeatureData, LatLng } from "../types"
import {
  classifyRoadGeometry,
  classifyRoadLocation,
  firstRoadPointInUrbanArea,
  pointInMainSecondaryUrbanArea,
  urbanAreaRelation,
} from "./roads"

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

  it("treats a point on the urban area border as inside (snap/border tolerance)", () => {
    // Point exactly on the square edge (lat = -1 is the south boundary).
    expect(pointInMainSecondaryUrbanArea({ lat: -1, lng: 0 }, [area("main", 0, 0)])).toBe(true)
    // Point exactly on a corner vertex.
    expect(pointInMainSecondaryUrbanArea({ lat: -1, lng: -1 }, [area("main", 0, 0)])).toBe(true)
  })

  it("returns false for an invalid point", () => {
    expect(pointInMainSecondaryUrbanArea(null, [area("main", 0, 0)])).toBe(false)
    expect(pointInMainSecondaryUrbanArea({ lat: Number.NaN, lng: 0 }, [area("main", 0, 0)])).toBe(
      false,
    )
  })
})

describe("urbanAreaRelation", () => {
  const urban = [area("main", 0, 0)]

  it("distinguishes inside, boundary, and outside", () => {
    expect(urbanAreaRelation({ lat: 0, lng: 0 }, urban)).toBe("inside")
    expect(urbanAreaRelation({ lat: -1, lng: 0 }, urban)).toBe("boundary")
    expect(urbanAreaRelation({ lat: -5, lng: 5 }, urban)).toBe("outside")
  })
})

describe("classifyRoadLocation", () => {
  const urban = [area("main", 0, 0)]

  it("classifies a road from the settlement border inward as urban", () => {
    expect(
      classifyRoadLocation(
        [
          { lat: -1, lng: 0 },
          { lat: 0, lng: 0 },
        ],
        urban,
      ),
    ).toBe("urban")
  })

  it("classifies a road from the settlement border outward as dispersed", () => {
    expect(
      classifyRoadLocation(
        [
          { lat: -1, lng: 0 },
          { lat: -2, lng: 0 },
        ],
        urban,
      ),
    ).toBe("dispersed")
  })

  it("classifies a road wholly inside as urban and wholly outside as dispersed", () => {
    expect(
      classifyRoadLocation(
        [
          { lat: 0, lng: 0 },
          { lat: 0.5, lng: 0.5 },
        ],
        urban,
      ),
    ).toBe("urban")
    expect(
      classifyRoadLocation(
        [
          { lat: -5, lng: 5 },
          { lat: -6, lng: 6 },
        ],
        urban,
      ),
    ).toBe("dispersed")
  })

  it("flags a road that crosses the boundary as mixed", () => {
    expect(
      classifyRoadLocation(
        [
          { lat: 0, lng: 0 },
          { lat: -2, lng: 0 },
        ],
        urban,
      ),
    ).toBe("mixed")
  })

  it("treats a road running along the boundary as boundary", () => {
    expect(
      classifyRoadLocation(
        [
          { lat: -1, lng: -0.5 },
          { lat: -1, lng: 0.5 },
        ],
        urban,
      ),
    ).toBe("boundary")
  })
})

describe("classifyRoadGeometry", () => {
  const urban = [area("main", 0, 0)]

  it("allows a dispersed road starting on the border and heading outward", () => {
    expect(
      classifyRoadGeometry(
        [
          { lat: -1, lng: 0 },
          { lat: -2, lng: 0 },
        ],
        "communal_road",
        urban,
      ),
    ).toBeNull()
  })

  it("allows an urban road starting on the border and heading inward", () => {
    expect(
      classifyRoadGeometry(
        [
          { lat: -1, lng: 0 },
          { lat: 0, lng: 0 },
        ],
        "street",
        urban,
      ),
    ).toBeNull()
  })

  it("rejects a dispersed road heading into the urban area from the border", () => {
    expect(
      classifyRoadGeometry(
        [
          { lat: -1, lng: 0 },
          { lat: 0, lng: 0 },
        ],
        "communal_road",
        urban,
      ),
    ).toBe("inside_urban_area")
  })

  it("rejects an urban road heading outside the urban area from the border", () => {
    expect(
      classifyRoadGeometry(
        [
          { lat: -1, lng: 0 },
          { lat: -2, lng: 0 },
        ],
        "street",
        urban,
      ),
    ).toBe("outside_urban_area")
  })

  it("rejects a road straddling the boundary with either road family", () => {
    const coords = [
      { lat: 0, lng: 0 },
      { lat: -2, lng: 0 },
    ]
    expect(classifyRoadGeometry(coords, "street", urban)).toBe("outside_urban_area")
    expect(classifyRoadGeometry(coords, "communal_road", urban)).toBe("inside_urban_area")
  })

  it("allows either road family when the road runs along the boundary", () => {
    const coords = [
      { lat: -1, lng: -0.5 },
      { lat: -1, lng: 0.5 },
    ]
    expect(classifyRoadGeometry(coords, "street", urban)).toBeNull()
    expect(classifyRoadGeometry(coords, "communal_road", urban)).toBeNull()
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

  it("returns false for an outside first vertex", () => {
    expect(
      firstRoadPointInUrbanArea(
        [
          { lat: 5, lng: 5 },
          { lat: 0, lng: 0 },
        ],
        [area("main", 0, 0)],
      ),
    ).toBe(false)
  })

  it("treats a road starting on the urban boundary but heading outside as dispersed", () => {
    expect(
      firstRoadPointInUrbanArea(
        [
          { lat: -1, lng: 0 }, // on the urban area border (snapped to an urban road)
          { lat: -2, lng: 0 }, // outside the urban area
        ],
        [area("main", 0, 0)],
      ),
    ).toBe(false)
  })

  it("treats a road starting on the urban boundary but heading inside as urban", () => {
    expect(
      firstRoadPointInUrbanArea(
        [
          { lat: -1, lng: 0 }, // on the urban area border
          { lat: 0, lng: 0 }, // inside the urban area
        ],
        [area("main", 0, 0)],
      ),
    ).toBe(true)
  })

  it("returns false for an empty list", () => {
    expect(firstRoadPointInUrbanArea([], [area("main", 0, 0)])).toBe(false)
    expect(firstRoadPointInUrbanArea(undefined, [area("main", 0, 0)])).toBe(false)
  })
})
