import { describe, it, expect, vi, beforeEach } from "vitest"

const {
  mockSetStyle,
  mockOnce,
  mockCreateGeoman,
  mockInitSources,
  mockUpdateSource,
  mockDraftUpdateSource,
  mockCtx,
} = vi.hoisted(() => ({
  mockSetStyle: vi.fn(),
  mockOnce: vi.fn(),
  mockCreateGeoman: vi.fn(),
  mockInitSources: vi.fn(),
  mockUpdateSource: vi.fn(),
  mockDraftUpdateSource: vi.fn(),
  mockCtx: {} as {
    map?: {
      setStyle: unknown
      once: unknown
      doubleClickZoom: { disable: () => void }
      on: unknown
      off: unknown
    }
    satelliteStyle?: unknown
    streetStyle?: unknown
    darkStyle?: unknown
    lightStyle?: unknown
    geoman?: { destroyed: boolean; destroy: () => Promise<void> }
    [key: string]: unknown
  },
}))

const styleLoadHandlers: (() => void)[] = []
mockOnce.mockImplementation((event: string, cb: () => void) => {
  if (event === "style.load") styleLoadHandlers.push(cb)
})

vi.mock("maplibre-gl", () => ({
  Map: class {
    setStyle = mockSetStyle
    once = mockOnce
    doubleClickZoom = { disable: vi.fn() }
    on = vi.fn()
    off = vi.fn()
  },
  setRTLTextPlugin: vi.fn(),
}))

vi.mock("@geoman-io/maplibre-geoman-free", () => ({
  createGeomanInstance: mockCreateGeoman,
  LineDrawer: class {},
}))

vi.mock("./core/state", () => ({
  getCtx: () => mockCtx,
  tryGetCtx: () => mockCtx,
  _setCtx: (ctx: unknown) => {
    Object.assign(mockCtx, ctx)
  },
}))

vi.mock("./map-layers", () => ({ initSources: mockInitSources }))
vi.mock("./edit/edit-mode", () => ({
  suppressGeomanFill: vi.fn(),
  ensureGeomanDrawEdgesVisible: vi.fn(),
}))
vi.mock("./roads/road-directions", () => ({ updateEndpointMarkers: vi.fn() }))
vi.mock("./rendering/labels", () => ({ refreshLayerVisibility: vi.fn() }))
vi.mock("../stores/featuresStore", () => ({
  useFeaturesStore: () => ({ updateSource: mockUpdateSource }),
}))
vi.mock("../stores/draftsStore", () => ({
  useDraftsStore: () => ({ updateSource: mockDraftUpdateSource }),
}))

import { initMap, setBaseLayer, resetMapInit } from "./map-init"

describe("switchBaseLayer", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    styleLoadHandlers.length = 0
    Object.assign(mockCtx, {
      map: {
        setStyle: mockSetStyle,
        once: mockOnce,
        doubleClickZoom: { disable: vi.fn() },
        on: vi.fn(),
        off: vi.fn(),
      },
      satelliteStyle: { version: 8, sources: {}, layers: [] },
      streetStyle: { version: 8, sources: {}, layers: [] },
      darkStyle: { version: 8, sources: {}, layers: [] },
      lightStyle: { version: 8, sources: {}, layers: [] },
      geoman: { destroyed: false, destroy: vi.fn().mockResolvedValue(undefined) },
    })
    mockCreateGeoman.mockResolvedValue({
      destroyed: false,
      destroy: vi.fn().mockResolvedValue(undefined),
    })
    resetMapInit()
  })

  it("applies the latest concurrent style switch after the in-flight one", async () => {
    // Wire the internal setBaseLayer implementation via initMap.
    const initPromise = initMap()
    const mapLoadHandler = mockOnce.mock.calls.find((c) => c[0] === "load")?.[1] as
      (() => void) | undefined
    expect(mapLoadHandler).toBeDefined()
    mapLoadHandler!()
    await initPromise

    mockOnce.mockClear()
    mockSetStyle.mockClear()
    mockInitSources.mockClear()
    mockUpdateSource.mockClear()
    mockCreateGeoman.mockClear()

    const first = setBaseLayer("street")
    const second = setBaseLayer("dark")

    expect(mockSetStyle).toHaveBeenCalledTimes(1)

    // Let the first switch finish. Its completion kicks off the queued
    // "dark" switch, which synchronously registers its own style.load
    // handler and calls setStyle before suspending.
    styleLoadHandlers[0]!()
    await first
    await Promise.resolve()

    // Latest selection was applied — a second full switch cycle ran.
    expect(mockSetStyle).toHaveBeenCalledTimes(2)
    const darkHandler = styleLoadHandlers[1]
    expect(darkHandler).toBeDefined()
    darkHandler!()

    // Resolves only once the queued request has been fully applied.
    await second

    expect(mockInitSources).toHaveBeenCalledTimes(2)
    expect(mockUpdateSource).toHaveBeenCalledTimes(2)
    expect(mockCreateGeoman).toHaveBeenCalledTimes(2)
  })

  it("uses key-free ESRI Canvas tiles with a label overlay for light and dark", async () => {
    const initPromise = initMap()
    const mapLoadHandler = mockOnce.mock.calls.find((c) => c[0] === "load")?.[1] as
      (() => void) | undefined
    mapLoadHandler!()
    await initPromise

    const styles = [
      mockCtx.lightStyle as { sources: Record<string, { tiles: string[] }> },
      mockCtx.darkStyle as { sources: Record<string, { tiles: string[] }> },
    ]
    expect(styles.map((s) => Object.keys(s.sources))).toEqual([
      ["carto", "carto-reference"],
      ["carto-dark", "carto-dark-reference"],
    ])
    const urls = styles.flatMap((s) => Object.values(s.sources).flatMap((src) => src.tiles))
    expect(urls.every((url) => new URL(url).hostname === "server.arcgisonline.com")).toBe(true)
    const paths = urls.map((url) => new URL(url).pathname)
    expect(paths.some((path) => path.includes("Gray_Base"))).toBe(true)
    expect(paths.some((path) => path.includes("Gray_Reference"))).toBe(true)
    expect(paths.some((path) => path.includes("cartocdn"))).toBe(false)
  })

  it("allows a subsequent switch after the previous one completed", async () => {
    const initPromise = initMap()
    const mapLoadHandler = mockOnce.mock.calls.find((c) => c[0] === "load")?.[1] as
      (() => void) | undefined
    mapLoadHandler!()
    await initPromise

    mockOnce.mockClear()
    mockSetStyle.mockClear()
    mockInitSources.mockClear()
    mockUpdateSource.mockClear()

    const first = setBaseLayer("street")
    styleLoadHandlers[0]!()
    await first
    mockInitSources.mockClear()
    mockSetStyle.mockClear()

    const second = setBaseLayer("dark")
    styleLoadHandlers[1]!()
    await second

    expect(mockSetStyle).toHaveBeenCalledTimes(1)
    expect(mockInitSources).toHaveBeenCalledTimes(1)
  })
})
