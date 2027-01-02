import { describe, it, expect, vi, beforeEach } from "vitest"
import { mount } from "@vue/test-utils"

const mockSetBaseLayer = vi.hoisted(() => vi.fn())
const mockResetNorth = vi.hoisted(() => vi.fn())
const mockRotateCcw = vi.hoisted(() => vi.fn())
const mockRotateCw = vi.hoisted(() => vi.fn())

vi.mock("vue-i18n", () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

vi.mock("../map/index", () => ({
  setBaseLayer: mockSetBaseLayer,
}))

vi.mock("../map/rotation", () => ({
  resetNorth: mockResetNorth,
  rotateCcw: mockRotateCcw,
  rotateCw: mockRotateCw,
}))

import TileControl from "./TileControl.vue"
import { vClickOutside } from "../directives/clickOutside"
import { useRotationStore } from "../stores/rotationStore"

const globalOpts = {
  directives: { "click-outside": vClickOutside },
}

describe("TileControl", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("renders toggle button", () => {
    const wrapper = mount(TileControl, { global: globalOpts })
    expect(wrapper.find(".tools-toggle").exists()).toBe(true)
  })

  it("dropdown is hidden by default", () => {
    const wrapper = mount(TileControl, { global: globalOpts })
    expect(wrapper.find(".tools-panel").exists()).toBe(false)
  })

  it("opens dropdown on toggle click", async () => {
    const wrapper = mount(TileControl, { global: globalOpts })
    await wrapper.find(".tools-toggle").trigger("click")
    expect(wrapper.find(".tools-panel").exists()).toBe(true)
  })

  it("closes dropdown on second toggle click", async () => {
    const wrapper = mount(TileControl, { global: globalOpts })
    await wrapper.find(".tools-toggle").trigger("click")
    await wrapper.find(".tools-toggle").trigger("click")
    expect(wrapper.find(".tools-panel").exists()).toBe(false)
  })

  it("renders all four layer options", async () => {
    const wrapper = mount(TileControl, { global: globalOpts })
    await wrapper.find(".tools-toggle").trigger("click")
    await wrapper.find(".tile-toggle").trigger("click")
    const items = wrapper.findAll(".tile-item")
    expect(items).toHaveLength(4)
  })

  it("calls setBaseLayer on layer selection", async () => {
    const wrapper = mount(TileControl, { global: globalOpts })
    await wrapper.find(".tools-toggle").trigger("click")
    await wrapper.find(".tile-toggle").trigger("click")
    await wrapper.findAll(".tile-item")[1].trigger("click")
    expect(mockSetBaseLayer).toHaveBeenCalledWith("street")
  })

  it("closes dropdown on layer selection", async () => {
    const wrapper = mount(TileControl, { global: globalOpts })
    await wrapper.find(".tools-toggle").trigger("click")
    await wrapper.find(".tile-toggle").trigger("click")
    await wrapper.findAll(".tile-item")[0].trigger("click")
    expect(wrapper.find(".tile-dropdown").exists()).toBe(false)
  })

  it("does not call setBaseLayer when selecting active layer", async () => {
    const wrapper = mount(TileControl, { global: globalOpts })
    await wrapper.find(".tools-toggle").trigger("click")
    await wrapper.find(".tile-toggle").trigger("click")
    await wrapper.findAll(".tile-item")[0].trigger("click")
    expect(mockSetBaseLayer).not.toHaveBeenCalled()
  })

  it("shows a compass button oriented opposite to the current map bearing", async () => {
    useRotationStore().setBearing(90)
    const wrapper = mount(TileControl, { global: globalOpts })
    await wrapper.find(".tools-toggle").trigger("click")

    const compass = wrapper.find(".compass-btn")
    expect(compass.exists()).toBe(true)
    expect(compass.attributes("title")).toBe("map_reset_north")
    expect(compass.find(".compass-icon").attributes("style")).toContain("rotate(-90deg)")
  })

  it("reorients the map to north when the compass button is clicked", async () => {
    const wrapper = mount(TileControl, { global: globalOpts })
    await wrapper.find(".tools-toggle").trigger("click")
    await wrapper.find(".compass-btn").trigger("click")
    expect(mockResetNorth).toHaveBeenCalledTimes(1)
  })
})
