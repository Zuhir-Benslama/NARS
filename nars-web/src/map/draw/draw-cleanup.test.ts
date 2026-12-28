import { describe, it, expect, vi, beforeEach } from "vitest"

const {
  mockBuildDrawControl,
  mockClearEdgeVisibilityPoll,
  mockRepatchMarker,
  mockGetCtx,
  setGeoman,
} = vi.hoisted(() => {
  let geoman: unknown = null
  return {
    mockBuildDrawControl: vi.fn(async () => {}),
    mockClearEdgeVisibilityPoll: vi.fn(),
    mockRepatchMarker: vi.fn(),
    mockGetCtx: vi.fn(() => ({ geoman })),
    setGeoman: (value: unknown) => {
      geoman = value
    },
  }
})

vi.mock("../core/state", () => ({ getCtx: mockGetCtx }))
vi.mock("../../utils/debug", () => ({ debugError: vi.fn() }))
vi.mock("./draw-control", () => ({
  buildDrawControl: mockBuildDrawControl,
  clearEdgeVisibilityPoll: mockClearEdgeVisibilityPoll,
}))
vi.mock("./draw-state", () => ({ repatchMarker: mockRepatchMarker }))

import { deleteGeomanFeature, resetDrawAfterCancel } from "./draw-cleanup"
import { PHASES } from "../../phases"

const areaPhase = PHASES[0]

describe("draw cleanup", () => {
  beforeEach(() => {
    mockBuildDrawControl.mockReset()
    mockClearEdgeVisibilityPoll.mockReset()
    mockRepatchMarker.mockReset()
    setGeoman(null)
  })

  it("deletes the feature, unregisters it, and waits for pending source updates", async () => {
    const order: string[] = []
    const waitForPendingUpdates = vi.fn(async () => {
      order.push("wait")
    })
    const featureStore = new Map<string, unknown>([["feature-1", {}]])
    const selection = new Set<string>(["feature-1"])
    setGeoman({
      features: {
        featureStore,
        selection,
        updateManager: { waitForPendingUpdates },
      },
    })

    const featureData = {
      id: "feature-1",
      delete: vi.fn(async () => {
        order.push("delete")
      }),
    }

    await deleteGeomanFeature(featureData)

    expect(featureData.delete).toHaveBeenCalledTimes(1)
    expect(featureStore.has("feature-1")).toBe(false)
    expect(selection.has("feature-1")).toBe(false)
    expect(waitForPendingUpdates).toHaveBeenCalledTimes(3)
    expect(order[0]).toBe("delete")
    expect(order[order.length - 1]).toBe("wait")
  })

  it("resets every Geoman artifact on cancel before re-arming draw mode", async () => {
    const events: string[] = []
    const mainFeature = {
      id: "feature-1",
      delete: vi.fn(async () => {
        events.push("main-delete")
      }),
    }
    const tempFeature = {
      id: "feature-2",
      delete: vi.fn(async () => {
        events.push("temp-delete")
      }),
    }
    const featureStore = new Map<string, unknown>([
      ["feature-1", mainFeature],
      ["feature-2", tempFeature],
    ])
    const waitForPendingUpdates = vi.fn(async () => {
      events.push("wait")
    })
    setGeoman({
      disableDraw: vi.fn(async () => {
        events.push("disableDraw")
      }),
      features: {
        featureStore,
        tmpForEach: (cb: (f: unknown) => void) => cb(tempFeature),
        updateManager: { waitForPendingUpdates },
      },
    })
    mockBuildDrawControl.mockImplementation(async () => {
      events.push("buildDrawControl")
    })
    mockRepatchMarker.mockImplementation(() => {
      events.push("repatchMarker")
    })

    await resetDrawAfterCancel(areaPhase, mainFeature)

    expect(mockClearEdgeVisibilityPoll).toHaveBeenCalledTimes(1)
    expect(mainFeature.delete).toHaveBeenCalledTimes(1)
    expect(tempFeature.delete).toHaveBeenCalledTimes(1)
    expect(featureStore.size).toBe(0)
    expect(mockBuildDrawControl).toHaveBeenCalledWith({
      key: areaPhase.key,
      drawType: areaPhase.drawType,
      color: areaPhase.color,
    })
    expect(mockRepatchMarker).toHaveBeenCalledTimes(1)
    expect(events.indexOf("main-delete")).toBeLessThan(events.indexOf("disableDraw"))
    expect(events.indexOf("disableDraw")).toBeLessThan(events.indexOf("temp-delete"))
    expect(events.indexOf("temp-delete")).toBeLessThan(events.indexOf("buildDrawControl"))
  })
})
