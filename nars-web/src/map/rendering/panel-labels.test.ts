import { describe, it, expect, vi, beforeEach } from "vitest"
import { createPinia, setActivePinia } from "pinia"
import { PHASES } from "../../phases"
import { useAppStore } from "../../stores/appStore"
import { useLayerStore } from "../../stores/layerStore"
import { _setCtx, resetMapState } from "../core/state"
import {
  PANEL_LABEL_SOURCE_ID,
  PANEL_LEADER_SOURCE_ID,
  layoutNamingPanelLabels,
  panelLabelFontSize,
  refreshNamingPanelLabels,
  type LabelBox,
  type NamingPanelLabelInput,
} from "./panel-labels"

const VIEWPORT = { width: 500, height: 400 }

/** Treat lng/lat as screen coordinates for the pure layout tests. */
const project = (lng: number, lat: number) => ({ x: lng, y: lat })

function panel(dbId: string, x: number, y: number, label = `Panel ${dbId}`): NamingPanelLabelInput {
  return { dbId, label, lng: x, lat: y, color: "#27ae60" }
}

function layout(input: NamingPanelLabelInput[], measureText = () => 40) {
  return layoutNamingPanelLabels(input, VIEWPORT, project, { fontSize: 12, measureText })
}

function overlaps(a: LabelBox, b: LabelBox): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

function contains(box: LabelBox, point: { x: number; y: number }): boolean {
  return (
    point.x >= box.x &&
    point.x <= box.x + box.width &&
    point.y >= box.y &&
    point.y <= box.y + box.height
  )
}

function onBorder(box: LabelBox, point: { x: number; y: number }): boolean {
  const epsilon = 1e-6
  const onVertical =
    Math.abs(point.x - box.x) < epsilon || Math.abs(point.x - (box.x + box.width)) < epsilon
  const onHorizontal =
    Math.abs(point.y - box.y) < epsilon || Math.abs(point.y - (box.y + box.height)) < epsilon
  return (onVertical || onHorizontal) && contains(box, point)
}

describe("panelLabelFontSize", () => {
  it("matches the symbol layer text-size stops", () => {
    expect(panelLabelFontSize(10)).toBe(10)
    expect(panelLabelFontSize(12)).toBe(10)
    expect(panelLabelFontSize(14)).toBe(11.5)
    expect(panelLabelFontSize(16)).toBe(13)
    expect(panelLabelFontSize(18)).toBe(13)
  })
})

describe("layoutNamingPanelLabels", () => {
  it("keeps the dot fixed and offsets its label", () => {
    const [placement] = layout([panel("a", 250, 200)])

    expect(placement.dot).toEqual({ x: 250, y: 200 })
    expect(contains(placement.box, placement.dot)).toBe(false)
    expect(placement.leaderEnd).not.toEqual(placement.dot)
  })

  it("draws the leader to the border of the label box", () => {
    const [placement] = layout([panel("a", 250, 200)])

    expect(onBorder(placement.box, placement.leaderEnd)).toBe(true)
    expect(contains(placement.box, placement.leaderEnd)).toBe(true)
  })

  it("separates labels whose dots coincide", () => {
    const placements = layout([panel("a", 250, 200), panel("b", 250, 200)])

    expect(placements).toHaveLength(2)
    expect(overlaps(placements[0]!.box, placements[1]!.box)).toBe(false)
  })

  it("separates labels for nearby dots without moving either dot", () => {
    const input = [panel("a", 250, 200), panel("b", 254, 203), panel("c", 247, 197)]
    const placements = layout(input)

    expect(placements).toHaveLength(3)
    expect(placements.map((p) => p.dot)).toEqual(
      expect.arrayContaining([
        { x: 250, y: 200 },
        { x: 254, y: 203 },
        { x: 247, y: 197 },
      ]),
    )
    for (let i = 0; i < placements.length; i++) {
      for (let j = i + 1; j < placements.length; j++) {
        expect(overlaps(placements[i]!.box, placements[j]!.box)).toBe(false)
      }
    }
  })

  it("does not drop labels when a dense cluster leaves no free slot", () => {
    const input = Array.from({ length: 40 }, (_, i) => panel(`p${i}`, 250, 200))
    const placements = layout(input, () => 80)

    expect(placements).toHaveLength(input.length)
    for (const placement of placements) {
      expect(Number.isFinite(placement.box.x)).toBe(true)
      expect(Number.isFinite(placement.box.y)).toBe(true)
    }
  })

  it("ignores dots outside the viewport", () => {
    const placements = layout([
      panel("off-left", -100, 100),
      panel("off-bottom", 100, 900),
      panel("inside", 100, 100),
    ])

    expect(placements.map((p) => p.panel.dbId)).toEqual(["inside"])
  })

  it("produces the same layout regardless of input order", () => {
    const a = panel("a", 250, 200, "Alpha")
    const b = panel("b", 250, 200, "Beta")
    const first = layout([a, b])
    const second = layout([b, a])

    const byId = (placements: ReturnType<typeof layout>) =>
      Object.fromEntries(placements.map((p) => [p.panel.dbId, p.box]))
    expect(byId(first)).toEqual(byId(second))
  })

  it("respects the viewport bounds", () => {
    const placements = layout([panel("edge", 1, 1)])
    const [placement] = placements

    expect(placement).toBeDefined()
    expect(placement!.box.x).toBeGreaterThanOrEqual(0)
    expect(placement!.box.y).toBeGreaterThanOrEqual(0)
    expect(placement!.box.x + placement!.box.width).toBeLessThanOrEqual(VIEWPORT.width)
    expect(placement!.box.y + placement!.box.height).toBeLessThanOrEqual(VIEWPORT.height)
  })
})

describe("refreshNamingPanelLabels", () => {
  function makeMap() {
    const labelSource = { setData: vi.fn() }
    const leaderSource = { setData: vi.fn() }
    const map = {
      getCanvas: vi.fn(() => ({ clientWidth: 800, clientHeight: 600 })),
      getZoom: vi.fn(() => 16),
      project: vi.fn(([lng, lat]: [number, number]) => ({ x: lng * 10, y: lat * 10 })),
      unproject: vi.fn(([x, y]: [number, number]) => ({ lng: x / 10, lat: y / 10 })),
      getSource: vi.fn((id: string) => {
        if (id === PANEL_LABEL_SOURCE_ID) return labelSource
        if (id === PANEL_LEADER_SOURCE_ID) return leaderSource
        return null
      }),
    }
    return { map, labelSource, leaderSource }
  }

  function setPhase(key: string) {
    useAppStore().currentPhase = PHASES.findIndex((phase) => phase.key === key)
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    resetMapState()
  })

  it("publishes one offset label and one leader per panel", () => {
    const { map, labelSource, leaderSource } = makeMap()
    _setCtx({ map: map as never })
    useLayerStore().$state.namingPanels.push({
      id: "local_1",
      dbId: "db_1",
      type: "marker",
      data: {
        type: "namingPanels",
        label: "Road A",
        lat: 10,
        lng: 20,
        sourcePhaseKey: "roads",
      },
    })
    setPhase("namingPanels")

    refreshNamingPanelLabels()

    const labelCalls = labelSource.setData.mock.calls
    const leaderCalls = leaderSource.setData.mock.calls
    const labels = labelCalls[labelCalls.length - 1]?.[0] as {
      features: Array<{ geometry: { coordinates: number[] }; properties: { label: string } }>
    }
    const leaders = leaderCalls[leaderCalls.length - 1]?.[0] as {
      features: Array<{ geometry: { coordinates: number[][] } }>
    }
    expect(labels.features).toHaveLength(1)
    expect(labels.features[0]!.properties.label).toBe("Road A")
    expect(leaders.features).toHaveLength(1)
    expect(leaders.features[0]!.geometry.coordinates[0]).toEqual([20, 10])
  })

  it("clears both sources outside the naming-panels phase", () => {
    const { map, labelSource, leaderSource } = makeMap()
    _setCtx({ map: map as never })
    setPhase("roads")

    refreshNamingPanelLabels()

    expect(labelSource.setData).toHaveBeenCalledWith({ type: "FeatureCollection", features: [] })
    expect(leaderSource.setData).toHaveBeenCalledWith({ type: "FeatureCollection", features: [] })
  })

  it("does nothing before the map exists", () => {
    setPhase("namingPanels")
    expect(() => refreshNamingPanelLabels()).not.toThrow()
  })
})
