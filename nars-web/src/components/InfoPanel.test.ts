import { describe, it, expect, vi, beforeEach } from "vitest"
import { mount } from "@vue/test-utils"
import { setActivePinia, createPinia } from "pinia"

vi.mock("vue-i18n", () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

import InfoPanel from "./InfoPanel.vue"
import { useLayerStore } from "../stores/layerStore"
import type { LayerEntry } from "../types"

function entrance(label: string, type: "main_entrance" | "secondary_entrance"): LayerEntry {
  return {
    id: `e-${label}`,
    dbId: `e-${label}`,
    type: "marker",
    data: { type: "houseEntrances", label, entranceTypeKey: type },
  } as LayerEntry
}

describe("InfoPanel", () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it("renders info title", () => {
    const wrapper = mount(InfoPanel)
    expect(wrapper.text()).toContain("info_title")
  })

  it("lists features in phase order and includes naming panels", () => {
    const store = useLayerStore()
    store.addFeature("namingPanels", {
      id: "np1",
      dbId: "np1",
      type: "marker",
      data: { type: "namingPanels", label: "NP1", lat: 36.7, lng: 3.1 },
    } as LayerEntry)

    const wrapper = mount(InfoPanel)
    const text = wrapper.text()
    const orderedKeys = [
      "info_areas",
      "info_districts",
      "info_roundabouts",
      "info_roads",
      "info_public_buildings",
      "info_public_spaces",
      "info_main_entrances",
      "info_secondary_entrances",
      "info_naming_panels",
    ]
    const positions = orderedKeys.map((key) => text.indexOf(key))

    expect(positions.every((position) => position >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
  })

  it("displays counts derived from the layer store", () => {
    const store = useLayerStore()
    store.addFeature("areas", {
      id: "a1",
      dbId: "a1",
      type: "polygon",
      data: { type: "areas", label: "A1" },
    } as LayerEntry)
    store.addFeature("districts", {
      id: "d1",
      dbId: "d1",
      type: "polygon",
      data: { type: "districts", label: "D1" },
    } as LayerEntry)
    store.addFeature("roads", {
      id: "r1",
      dbId: "r1",
      type: "line",
      data: { type: "roads", label: "R1" },
    } as LayerEntry)
    store.addFeature("houseEntrances", entrance("E1", "main_entrance"))
    store.addFeature("houseEntrances", entrance("E2", "main_entrance"))
    store.addFeature("houseEntrances", entrance("E3", "secondary_entrance"))
    store.addFeature("publicBuildings", {
      id: "pb1",
      dbId: "pb1",
      type: "polygon",
      data: { type: "publicBuildings", label: "PB1" },
    } as LayerEntry)
    store.addFeature("publicSpaces", {
      id: "ps1",
      dbId: "ps1",
      type: "polygon",
      data: { type: "publicSpaces", label: "PS1" },
    } as LayerEntry)

    const wrapper = mount(InfoPanel)
    expect(wrapper.text()).toContain("1")
    expect(wrapper.text()).toContain("2")
    expect(wrapper.text()).toContain("—")
  })

  it('shows "placed" for roundabouts when one exists', () => {
    const store = useLayerStore()
    store.addFeature("roundabouts", {
      id: "cc1",
      dbId: "cc1",
      type: "circle",
      data: { type: "roundabouts", label: "CC", lat: 36.7, lng: 3.1, radius: 500 },
    } as LayerEntry)
    const wrapper = mount(InfoPanel)
    expect(wrapper.text()).toContain("info_status_placed")
  })

  it("shows em dash for roundabouts when not placed", () => {
    const wrapper = mount(InfoPanel)
    expect(wrapper.text()).toContain("—")
  })

  it("shows zero counts by default", () => {
    const wrapper = mount(InfoPanel)
    expect(wrapper.text()).toContain("0")
  })
})
