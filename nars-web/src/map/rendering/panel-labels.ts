// ─── NAMING PANEL LABELS ─────────────────────────────────────────────────────
// Panel dots must stay exactly where the generator placed them, but stacking
// every label on top of its dot makes dense areas unreadable. This module
// places each label in a free screen-space slot around its dot and draws a
// short leader line back to the dot.
//
// The label point is stored in geographic coordinates (unprojected from the
// chosen screen slot), so the label and its leader line scale and move
// together. The layout is recomputed on zoom/move end and whenever the panel
// data or active phase changes.

import { watch, type WatchStopHandle } from "vue"
import { PHASES } from "../../phases"
import { useAppStore } from "../../stores/appStore"
import { useLayerStore } from "../../stores/layerStore"
import { tryGetCtx, type GeoJSONSourceLike } from "../core/state"
import type * as maplibregl from "maplibre-gl"
import type { NamingPanelFeatureData } from "../../types"

export const PANEL_LABEL_SOURCE_ID = "panel-labels"
export const PANEL_LEADER_SOURCE_ID = "panel-leaders"
export const PANEL_LABEL_LAYER_ID = "nars-panel-label"
export const PANEL_LEADER_LAYER_ID = "nars-panel-leader"

/** Minimum distance in pixels between a dot and its label box. */
const LABEL_GAP = 10
/** Extra distance added by each fallback ring. */
const RING_STEP = 16
/** Wider rings let labels escape crowded clusters before giving up. */
const MAX_RINGS = 4
const BOX_PADDING_X = 4
const BOX_PADDING_Y = 3
const COLLISION_PADDING = 2
const VIEWPORT_MARGIN = 2
/** Dots are obstacles too, so a label never covers a neighbouring panel dot. */
const DOT_OBSTACLE_RADIUS = 7
/** Spatial grid cell size; boxes only collide with others in nearby cells. */
const GRID_CELL_SIZE = 64
const LABEL_TEXT_COLOR = "#2d3436"

interface Direction {
  x: -1 | 0 | 1
  y: -1 | 0 | 1
}

// Cardinal directions first, then diagonals. Each panel tries these in order
// before moving to a wider ring.
const DIRECTIONS: Direction[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: -1 },
  { x: 0, y: 1 },
  { x: 1, y: -1 },
  { x: 1, y: 1 },
  { x: -1, y: -1 },
  { x: -1, y: 1 },
]

export interface NamingPanelLabelInput {
  dbId: string
  label: string
  lat: number
  lng: number
  color: string
}

export interface ScreenPoint {
  x: number
  y: number
}

export interface LabelBox {
  x: number
  y: number
  width: number
  height: number
}

export interface NamingPanelLabelPlacement {
  panel: NamingPanelLabelInput
  dot: ScreenPoint
  box: LabelBox
  /** Point on the label box border facing the dot. */
  leaderEnd: ScreenPoint
}

export interface NamingPanelLayoutOptions {
  fontSize: number
  measureText?: (label: string, fontSize: number) => number
}

const SOURCE_COLORS = new Map<string, string>()
for (const phase of PHASES) {
  if (["districts", "roads", "publicBuildings", "publicSpaces"].includes(phase.key)) {
    SOURCE_COLORS.set(phase.key, phase.color)
  }
}
const DEFAULT_PANEL_COLOR = PHASES.find((phase) => phase.key === "namingPanels")?.color ?? "#27ae60"

/** Matches the `text-size` expression used by the panel label symbol layer. */
export function panelLabelFontSize(zoom: number): number {
  if (zoom <= 12) return 10
  if (zoom >= 16) return 13
  return 10 + (zoom - 12) * 0.75
}

let measureCanvas: HTMLCanvasElement | null | undefined
const measureCache = new Map<string, number>()

/** Measure a label once per string+size; falls back to a character estimate. */
export function measurePanelLabel(label: string, fontSize: number): number {
  const key = `${fontSize}\u0000${label}`
  const cached = measureCache.get(key)
  if (cached !== undefined) return cached

  let width: number | null = null
  if (measureCanvas === undefined) {
    try {
      // jsdom exposes canvas elements but not a 2D context (unless the canvas
      // package is installed); skip it and use the estimate instead of
      // triggering jsdom's "not implemented" warning.
      const canMeasure =
        typeof document !== "undefined" && typeof CanvasRenderingContext2D !== "undefined"
      measureCanvas = canMeasure ? document.createElement("canvas") : null
    } catch {
      measureCanvas = null
    }
  }
  if (measureCanvas) {
    try {
      const context = measureCanvas.getContext("2d")
      if (context) {
        context.font = `${fontSize}px "Open Sans", "Arial Unicode MS", sans-serif`
        width = context.measureText(label).width
      }
    } catch {
      /* canvas measurement is best-effort */
    }
  }
  if (width == null) width = label.length * fontSize * 0.58
  measureCache.set(key, width)
  return width
}

function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  return (
    a.x < b.x + b.width + COLLISION_PADDING &&
    a.x + a.width + COLLISION_PADDING > b.x &&
    a.y < b.y + b.height + COLLISION_PADDING &&
    a.y + a.height + COLLISION_PADDING > b.y
  )
}

function overlapArea(a: LabelBox, b: LabelBox): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height : 0
}

/**
 * Uniform grid over screen space. Both placed labels and dots are indexed so a
 * candidate only has to be compared with boxes in the cells it touches.
 */
class BoxIndex {
  private cells = new Map<string, LabelBox[]>()

  private keysFor(box: LabelBox): string[] {
    const minX = Math.floor(box.x / GRID_CELL_SIZE)
    const maxX = Math.floor((box.x + box.width) / GRID_CELL_SIZE)
    const minY = Math.floor(box.y / GRID_CELL_SIZE)
    const maxY = Math.floor((box.y + box.height) / GRID_CELL_SIZE)
    const keys: string[] = []
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) keys.push(`${x}:${y}`)
    }
    return keys
  }

  insert(box: LabelBox): void {
    for (const key of this.keysFor(box)) {
      const list = this.cells.get(key)
      if (list) list.push(box)
      else this.cells.set(key, [box])
    }
  }

  query(box: LabelBox): LabelBox[] {
    const found = new Set<LabelBox>()
    for (const key of this.keysFor(box)) {
      for (const other of this.cells.get(key) ?? []) found.add(other)
    }
    return [...found]
  }
}

/** Intersection of the box-centre→dot segment with the box border. */
function leaderEndPoint(dot: ScreenPoint, box: LabelBox): ScreenPoint {
  const centerX = box.x + box.width / 2
  const centerY = box.y + box.height / 2
  const dx = dot.x - centerX
  const dy = dot.y - centerY
  const tx = dx !== 0 ? box.width / 2 / Math.abs(dx) : Infinity
  const ty = dy !== 0 ? box.height / 2 / Math.abs(dy) : Infinity
  const t = Math.min(tx, ty)
  if (!Number.isFinite(t)) return { x: centerX, y: centerY }
  return { x: centerX + dx * t, y: centerY + dy * t }
}

/**
 * Pure screen-space label placement. Exported so the collision rules can be
 * tested without a real MapLibre instance.
 *
 * Dots never move. Each label tries a free slot around its dot (right, left,
 * up, down, then diagonals, then progressively wider rings). If a dense
 * cluster leaves no free slot, the least-overlapping slot is used instead of
 * dropping the label, so every visible panel keeps its name.
 */
export function layoutNamingPanelLabels(
  panels: NamingPanelLabelInput[],
  viewport: { width: number; height: number },
  project: (lng: number, lat: number) => ScreenPoint,
  options: NamingPanelLayoutOptions,
): NamingPanelLabelPlacement[] {
  if (viewport.width <= 0 || viewport.height <= 0 || panels.length === 0) return []

  const measure = options.measureText ?? measurePanelLabel
  const fontSize = options.fontSize

  const projected = panels
    .map((panel) => ({ panel, dot: project(panel.lng, panel.lat) }))
    .filter(
      ({ dot }) =>
        Number.isFinite(dot.x) &&
        Number.isFinite(dot.y) &&
        dot.x >= -VIEWPORT_MARGIN &&
        dot.x <= viewport.width + VIEWPORT_MARGIN &&
        dot.y >= -VIEWPORT_MARGIN &&
        dot.y <= viewport.height + VIEWPORT_MARGIN,
    )
    // Stable spatial priority: upper/left panels place first, then by dbId so
    // the layout is identical regardless of store iteration order.
    .sort(
      (a, b) => a.dot.y - b.dot.y || a.dot.x - b.dot.x || a.panel.dbId.localeCompare(b.panel.dbId),
    )

  const labelIndex = new BoxIndex()
  const dotIndex = new BoxIndex()
  for (const { dot } of projected) {
    dotIndex.insert({
      x: dot.x - DOT_OBSTACLE_RADIUS,
      y: dot.y - DOT_OBSTACLE_RADIUS,
      width: DOT_OBSTACLE_RADIUS * 2,
      height: DOT_OBSTACLE_RADIUS * 2,
    })
  }

  const placements: NamingPanelLabelPlacement[] = []
  const height = Math.ceil(fontSize * 1.3) + BOX_PADDING_Y * 2

  for (const { panel, dot } of projected) {
    // Slight safety margin: canvas fallback fonts and MapLibre's glyph atlas
    // can differ by a few percent, which would otherwise allow a small overlap.
    const textWidth = Math.ceil(measure(panel.label, fontSize) * 1.05)
    const width = Math.max(fontSize, textWidth) + BOX_PADDING_X * 2
    let chosen: LabelBox | null = null
    let best: { box: LabelBox; score: number } | null = null

    search: for (let ring = 0; ring <= MAX_RINGS; ring++) {
      const extra = ring * RING_STEP
      for (const direction of DIRECTIONS) {
        const centerX = dot.x + direction.x * (width / 2 + LABEL_GAP + extra)
        const centerY = dot.y + direction.y * (height / 2 + LABEL_GAP + extra)
        const box: LabelBox = {
          x: centerX - width / 2,
          y: centerY - height / 2,
          width,
          height,
        }
        if (
          box.x < VIEWPORT_MARGIN ||
          box.y < VIEWPORT_MARGIN ||
          box.x + box.width > viewport.width - VIEWPORT_MARGIN ||
          box.y + box.height > viewport.height - VIEWPORT_MARGIN
        ) {
          continue
        }

        const labelHits = labelIndex.query(box).filter((other) => boxesOverlap(box, other))
        const dotHits = dotIndex.query(box).filter((other) => boxesOverlap(box, other))
        if (labelHits.length === 0 && dotHits.length === 0) {
          chosen = box
          break search
        }

        // Covering a dot is worse than overlapping another label.
        let score = 0
        for (const other of labelHits) score += overlapArea(box, other)
        for (const other of dotHits) score += overlapArea(box, other) * 4
        if (!best || score < best.score) best = { box, score }
      }
    }

    chosen ??= best?.box ?? null
    if (!chosen) continue

    labelIndex.insert(chosen)
    placements.push({
      panel,
      dot,
      box: chosen,
      leaderEnd: leaderEndPoint(dot, chosen),
    })
  }

  return placements
}

function panelColor(data: NamingPanelFeatureData): string {
  const key = data.sourcePhaseKey
  return (typeof key === "string" ? SOURCE_COLORS.get(key) : undefined) ?? DEFAULT_PANEL_COLOR
}

function viewportSize(map: maplibregl.Map): { width: number; height: number } {
  try {
    const canvas = map.getCanvas?.()
    const width = canvas?.clientWidth ?? 0
    const height = canvas?.clientHeight ?? 0
    if (width > 0 && height > 0) return { width, height }
    const container = map.getContainer?.()
    return {
      width: container?.clientWidth ?? 0,
      height: container?.clientHeight ?? 0,
    }
  } catch {
    return { width: 0, height: 0 }
  }
}

function mapZoom(map: maplibregl.Map): number {
  const fn = (map as unknown as { getZoom?: () => number }).getZoom
  return typeof fn === "function" ? fn.call(map) : 16
}

function setSourceData(map: maplibregl.Map, sourceId: string, features: GeoJSON.Feature[]): void {
  if (typeof map.getSource !== "function") return
  const source = map.getSource(sourceId) as GeoJSONSourceLike | undefined
  source?.setData({ type: "FeatureCollection", features })
}

function clearSources(map: maplibregl.Map): void {
  setSourceData(map, PANEL_LABEL_SOURCE_ID, [])
  setSourceData(map, PANEL_LEADER_SOURCE_ID, [])
}

/** Recompute label slots and leader lines for the current viewport. */
export function refreshNamingPanelLabels(): void {
  const map = tryGetCtx()?.map
  if (!map) return

  const appStore = useAppStore()
  if (PHASES[appStore.currentPhase]?.key !== "namingPanels") {
    clearSources(map)
    return
  }

  const viewport = viewportSize(map)
  if (viewport.width <= 0 || viewport.height <= 0) {
    clearSources(map)
    return
  }

  const panels: NamingPanelLabelInput[] = []
  for (const entry of useLayerStore().$state.namingPanels) {
    const data = entry.data as NamingPanelFeatureData
    const lat = Number(data.lat)
    const lng = Number(data.lng)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
    const label = typeof data.label === "string" ? data.label.trim() : ""
    if (!label) continue
    panels.push({ dbId: entry.dbId, label, lat, lng, color: panelColor(data) })
  }

  let placements: NamingPanelLabelPlacement[]
  try {
    placements = layoutNamingPanelLabels(panels, viewport, (lng, lat) => map.project([lng, lat]), {
      fontSize: panelLabelFontSize(mapZoom(map)),
    })
  } catch {
    clearSources(map)
    return
  }

  const labelFeatures: GeoJSON.Feature[] = []
  const leaderFeatures: GeoJSON.Feature[] = []
  for (const placement of placements) {
    const center = map.unproject([
      placement.box.x + placement.box.width / 2,
      placement.box.y + placement.box.height / 2,
    ])
    labelFeatures.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [center.lng, center.lat] },
      properties: { label: placement.panel.label, textColor: LABEL_TEXT_COLOR },
    })

    const end = map.unproject([placement.leaderEnd.x, placement.leaderEnd.y])
    leaderFeatures.push({
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [placement.panel.lng, placement.panel.lat],
          [end.lng, end.lat],
        ],
      },
      properties: { color: placement.panel.color },
    })
  }

  setSourceData(map, PANEL_LABEL_SOURCE_ID, labelFeatures)
  setSourceData(map, PANEL_LEADER_SOURCE_ID, leaderFeatures)
}

let initialized = false
let stopHandles: WatchStopHandle[] = []
let scheduled = false
let frame: number | null = null

function schedule(): void {
  if (!initialized || scheduled) return
  scheduled = true
  const run = () => {
    scheduled = false
    frame = null
    refreshNamingPanelLabels()
  }
  if (typeof requestAnimationFrame === "function") {
    frame = requestAnimationFrame(run)
  } else {
    setTimeout(run, 0)
  }
}

export function scheduleNamingPanelLabels(): void {
  schedule()
}

/** Register map listeners and store watchers once, after the map is ready. */
export function initNamingPanelLabels(): void {
  if (initialized) return
  const map = tryGetCtx()?.map
  if (!map || typeof map.on !== "function") return

  initialized = true
  map.on("moveend", scheduleNamingPanelLabels)
  map.on("zoomend", scheduleNamingPanelLabels)
  map.on("resize", scheduleNamingPanelLabels)
  try {
    stopHandles.push(watch(() => useLayerStore().$state.namingPanels, schedule, { deep: true }))
    stopHandles.push(watch(() => useAppStore().$state.currentPhase, schedule))
  } catch {
    /* Pinia may not be active during early boot; watchers are optional */
  }
  schedule()
}

/** Remove listeners/watchers (tests, HMR and map teardown). */
export function disposeNamingPanelLabels(): void {
  const map = tryGetCtx()?.map
  if (map && typeof map.off === "function") {
    map.off("moveend", scheduleNamingPanelLabels)
    map.off("zoomend", scheduleNamingPanelLabels)
    map.off("resize", scheduleNamingPanelLabels)
  }
  for (const stop of stopHandles) stop()
  stopHandles = []
  if (frame !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame)
  frame = null
  scheduled = false
  initialized = false
}
