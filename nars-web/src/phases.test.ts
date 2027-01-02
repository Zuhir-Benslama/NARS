import { describe, it, expect } from "vitest"
import {
  AREA_TYPES,
  PHASES,
  DISPERSED_AREA_TYPE_KEYS,
  URBAN_AREA_TYPE_KEYS,
  getApiLayerToPhase,
  getVisiblePhaseKeys,
  hidesDispersedSettlements,
} from "./phases"

describe("PHASES", () => {
  it("has exactly 8 phases", () => {
    expect(PHASES).toHaveLength(8)
  })

  it("each phase has required fields", () => {
    for (const p of PHASES) {
      expect(p.index).toBeTypeOf("number")
      expect(p.key).toBeTypeOf("string")
      expect(p.label).toBeTypeOf("string")
      expect(p.drawType).toBeTypeOf("string")
      expect(p.color).toMatch(/^#[0-9a-f]{6}$/)
      expect(p.hint).toBeTypeOf("string")
      expect(p.geometryType).toBeTypeOf("string")
    }
  })

  it("phases are ordered sequentially", () => {
    for (let i = 0; i < PHASES.length; i++) {
      expect(PHASES[i].index).toBe(i)
    }
  })

  it("runs public buildings and spaces before house entrances", () => {
    expect(PHASES.map((p) => p.key)).toEqual([
      "areas",
      "districts",
      "roundabouts",
      "roads",
      "publicBuildings",
      "publicSpaces",
      "houseEntrances",
      "namingPanels",
    ])
  })

  it("each phase has a unique key", () => {
    const keys = PHASES.map((p) => p.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it("has unique colors across phases", () => {
    const colors = PHASES.map((p) => p.color)
    expect(new Set(colors).size).toBe(colors.length)
  })

  it("areas phase uses polygon drawType", () => {
    const areas = PHASES.find((p) => p.key === "areas")
    expect(areas?.drawType).toBe("polygon")
    expect(areas?.geometryType).toBe("Polygon")
  })

  it("roundabouts phase uses circle drawType and Point geometry", () => {
    const cc = PHASES.find((p) => p.key === "roundabouts")
    expect(cc?.drawType).toBe("circle")
    expect(cc?.geometryType).toBe("Point")
  })

  it("roads phase uses polyline drawType and LineString geometry", () => {
    const roads = PHASES.find((p) => p.key === "roads")
    expect(roads?.drawType).toBe("polyline")
    expect(roads?.geometryType).toBe("LineString")
  })

  it("namingPanels phase uses marker drawType and Point geometry", () => {
    const np = PHASES.find((p) => p.key === "namingPanels")
    expect(np?.drawType).toBe("marker")
    expect(np?.geometryType).toBe("Point")
  })
})

describe("getVisiblePhaseKeys", () => {
  it("returns only phases rendered in publicBuildings phase", () => {
    expect(getVisiblePhaseKeys("publicBuildings")).toEqual(["areas", "publicBuildings"])
  })

  it("includes roundabouts in roads phase", () => {
    expect(getVisiblePhaseKeys("roads")).toEqual(["areas", "roundabouts", "roads"])
  })

  it("keeps naming panel source phases visible but includes naming panels", () => {
    expect(getVisiblePhaseKeys("namingPanels")).toEqual([
      "areas",
      "districts",
      "roads",
      "publicBuildings",
      "publicSpaces",
      "namingPanels",
    ])
  })

  it("falls back to the current phase for unknown keys", () => {
    expect(getVisiblePhaseKeys("unknown")).toEqual(["unknown"])
  })
})

describe("hidesDispersedSettlements", () => {
  it("hides dispersed settlements in districts, roundabouts and roads", () => {
    expect(["districts", "roundabouts", "roads"].every(hidesDispersedSettlements)).toBe(true)
  })

  it("keeps dispersed settlements visible in every other phase", () => {
    const visiblePhases = PHASES.map((p) => p.key).filter((key) => !hidesDispersedSettlements(key))
    expect(visiblePhases).toEqual([
      "areas",
      "publicBuildings",
      "publicSpaces",
      "houseEntrances",
      "namingPanels",
    ])
  })
})

describe("getApiLayerToPhase", () => {
  it("maps central_urban to areas", () => {
    expect(getApiLayerToPhase()["central_urban"]).toBe("areas")
  })

  it("maps secondary_urban to areas", () => {
    expect(getApiLayerToPhase()["secondary_urban"]).toBe("areas")
  })

  it("maps city_center to roundabouts", () => {
    expect(getApiLayerToPhase()["city_center"]).toBe("roundabouts")
  })

  it("maps all road types to roads", () => {
    const roadLayers = [
      "boulevard",
      "avenue",
      "street",
      "drive",
      "lane",
      "cul_de_sac",
      "way",
      "high_speed_motorway",
      "national_road",
      "wilaya_road",
      "communal_road",
      "dirt_road",
    ]
    for (const layer of roadLayers) {
      expect(getApiLayerToPhase()[layer]).toBe("roads")
    }
  })

  it("maps naming_panel to namingPanels", () => {
    expect(getApiLayerToPhase()["naming_panel"]).toBe("namingPanels")
  })

  it("maps all public building sub-types to publicBuildings", () => {
    const buildingLayers = [
      "bank",
      "post_office",
      "primary_school",
      "university_dormitory",
      "weekly_market",
      "mosque",
      "public_hospital",
      "sports_hall",
      "stadium",
    ]
    for (const layer of buildingLayers) {
      expect(getApiLayerToPhase()[layer]).toBe("publicBuildings")
    }
  })

  it("every phase key has at least one corresponding API layer", () => {
    const map = getApiLayerToPhase()
    const phaseKeys = new Set(PHASES.map((p) => p.key))
    const mappedKeys = new Set(Object.values(map))
    for (const key of phaseKeys) {
      expect(mappedKeys.has(key)).toBe(true)
    }
  })

  it("all layer values are valid phase keys", () => {
    const map = getApiLayerToPhase()
    const phaseKeys = new Set(PHASES.map((p) => p.key))
    for (const phaseKey of Object.values(map)) {
      expect(phaseKeys.has(phaseKey)).toBe(true)
    }
  })
})

describe("settlement classification", () => {
  it("classifies main/secondary urban areas plus town and city as urban", () => {
    expect([...URBAN_AREA_TYPE_KEYS].sort()).toEqual(
      ["central_urban", "city", "secondary_urban", "town"].sort(),
    )
  })

  it("classifies isolated dwelling through small town as dispersed", () => {
    expect([...DISPERSED_AREA_TYPE_KEYS].sort()).toEqual(
      ["hamlet", "isolated_dwelling", "large_village", "small_town", "village"].sort(),
    )
  })

  it("partitions every area type into exactly one classification", () => {
    const classified = new Set([...URBAN_AREA_TYPE_KEYS, ...DISPERSED_AREA_TYPE_KEYS])
    expect(classified.size).toBe(URBAN_AREA_TYPE_KEYS.size + DISPERSED_AREA_TYPE_KEYS.size)
    expect(classified.size).toBe(AREA_TYPES.length)
    for (const area of AREA_TYPES) {
      expect(classified.has(area.key)).toBe(true)
    }
  })
})
