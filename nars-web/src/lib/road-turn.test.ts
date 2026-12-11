import { describe, it, expect } from "vitest"
import { roadLineCoordinates, roadTurnViolation, type RoadPoint } from "./road-turn"

// A screen-space 91° turn at latitude ~36°: in raw lon/lat degrees this corner
// measures only ~80.6°, so the old degree-space check let it through. Measured
// in Web-Mercator (what MapLibre renders) it is the 91° the user drew.
const SCREEN_91_AT_LAT36: RoadPoint[] = [
  { lat: 36.069422747222646, lng: 7.35019019970602 },
  { lat: 36.081, lng: 7.375 },
  { lat: 36.06074749636179, lng: 7.388888772553728 },
]

describe("roadTurnViolation", () => {
  it("rejects a turn over 90° on screen at latitude 36 (raw degrees under-report it)", () => {
    const violation = roadTurnViolation(SCREEN_91_AT_LAT36, "street")
    expect(violation).not.toBeNull()
    expect(violation?.kind).toBe("corner")
    expect(violation?.angle).toBeGreaterThan(90)
    expect(violation?.angle).toBeLessThan(92)
  })

  it("allows the same geometry for a dispersed road type", () => {
    expect(roadTurnViolation(SCREEN_91_AT_LAT36, "communal_road")).toBeNull()
    expect(roadTurnViolation(SCREEN_91_AT_LAT36, "national_road")).toBeNull()
  })

  it("enforces the cap when the road type is missing or unknown", () => {
    expect(roadTurnViolation(SCREEN_91_AT_LAT36, undefined)).not.toBeNull()
    expect(roadTurnViolation(SCREEN_91_AT_LAT36, null)).not.toBeNull()
    expect(roadTurnViolation(SCREEN_91_AT_LAT36, "not_a_real_type")).not.toBeNull()
  })

  it("rejects an exact 90° corner for urban roads", () => {
    const lShape: RoadPoint[] = [
      { lat: 0, lng: 0 },
      { lat: 0, lng: 0.5 },
      { lat: 0.5, lng: 0.5 },
    ]
    expect(roadTurnViolation(lShape, "avenue")?.kind).toBe("corner")
  })

  it("rejects gentle corners that accumulate to 90° or more", () => {
    // Two 60° corners in opposite directions: first→last direction is unchanged.
    const accumulated: RoadPoint[] = [
      { lat: 0, lng: 0 },
      { lat: 0, lng: 0.3 },
      { lat: 0.259807, lng: 0.45 },
      { lat: 0.259807, lng: 0.75 },
    ]
    expect(roadTurnViolation(accumulated, "street")?.kind).toBe("accumulated")
  })

  // A 95° left corner followed by a 10° right corner. The overall first→last
  // direction change is only 85°, so the corner check is what must catch it.
  const SHARP_THEN_GENTLE: RoadPoint[] = [
    { lat: 36, lng: 7 },
    { lat: 36, lng: 7.01 },
    { lat: 36.007967, lng: 7.009128 },
    { lat: 36.015957, lng: 7.009985 },
  ]

  it("rejects a sharp corner hidden behind a repeated vertex", () => {
    expect(roadTurnViolation(SHARP_THEN_GENTLE, "street")?.kind).toBe("corner")
    // Snapping puts the same coordinate twice when the corner vertex is clicked twice.
    const repeated = [
      SHARP_THEN_GENTLE[0],
      SHARP_THEN_GENTLE[1],
      { ...SHARP_THEN_GENTLE[1] },
      SHARP_THEN_GENTLE[2],
      SHARP_THEN_GENTLE[3],
    ]
    const violation = roadTurnViolation(repeated, "street")
    expect(violation?.kind).toBe("corner")
    expect(violation?.angle).toBeGreaterThan(90)
    expect(violation?.index).toBe(1)
  })

  it("rejects accumulated gentle corners when the finishing double-click repeats the end", () => {
    // Two 50° corners in the same direction (100° in total). The repeated last
    // vertex left the final segment zero-length, which also skipped the overall check.
    const accumulated: RoadPoint[] = [
      { lat: 0, lng: 0 },
      { lat: 0, lng: 0.01 },
      { lat: 0.00766, lng: 0.016428 },
      { lat: 0.017508, lng: 0.014692 },
      { lat: 0.017508, lng: 0.014692 },
    ]
    expect(roadTurnViolation(accumulated, "street")?.kind).toBe("accumulated")
  })

  it("rejects a gentle double turn split by repeated vertices at both corners", () => {
    const accumulated: RoadPoint[] = [
      { lat: 0, lng: 0 },
      { lat: 0, lng: 0.3 },
      { lat: 0, lng: 0.3 },
      { lat: 0.259807, lng: 0.45 },
      { lat: 0.259807, lng: 0.45 },
      { lat: 0.259807, lng: 0.75 },
    ]
    expect(roadTurnViolation(accumulated, "street")?.kind).toBe("accumulated")
  })

  it("still allows a straight urban road with repeated vertices", () => {
    const straight: RoadPoint[] = [
      { lat: 36, lng: 7 },
      { lat: 36, lng: 7.1 },
      { lat: 36, lng: 7.1 },
      { lat: 36, lng: 7.2 },
      { lat: 36, lng: 7.2 },
    ]
    expect(roadTurnViolation(straight, "street")).toBeNull()
  })

  it("allows a straight urban road and roads with fewer than 3 points", () => {
    const straight: RoadPoint[] = [
      { lat: 36, lng: 7 },
      { lat: 36, lng: 7.1 },
      { lat: 36, lng: 7.2 },
    ]
    expect(roadTurnViolation(straight, "street")).toBeNull()
    expect(roadTurnViolation(straight.slice(0, 2), "street")).toBeNull()
  })
})

describe("roadLineCoordinates", () => {
  it("extracts a LineString path", () => {
    const geometry: GeoJSON.LineString = {
      type: "LineString",
      coordinates: [
        [7, 36],
        [8, 37],
      ],
    }
    expect(roadLineCoordinates(geometry)).toEqual([
      { lat: 36, lng: 7 },
      { lat: 37, lng: 8 },
    ])
  })

  it("extracts the outer ring of a Polygon", () => {
    const geometry: GeoJSON.Polygon = {
      type: "Polygon",
      coordinates: [
        [
          [7, 36],
          [8, 36],
          [8, 37],
          [7, 36],
        ],
      ],
    }
    expect(roadLineCoordinates(geometry)).toEqual([
      { lat: 36, lng: 7 },
      { lat: 36, lng: 8 },
      { lat: 37, lng: 8 },
      { lat: 36, lng: 7 },
    ])
  })

  it("extracts the first part of a MultiLineString", () => {
    const geometry: GeoJSON.MultiLineString = {
      type: "MultiLineString",
      coordinates: [
        [
          [7, 36],
          [8, 37],
        ],
        [
          [9, 38],
          [10, 39],
        ],
      ],
    }
    expect(roadLineCoordinates(geometry)).toEqual([
      { lat: 36, lng: 7 },
      { lat: 37, lng: 8 },
    ])
  })

  it("returns no points for non-linear geometry", () => {
    expect(roadLineCoordinates({ type: "Point", coordinates: [7, 36] })).toEqual([])
  })
})
