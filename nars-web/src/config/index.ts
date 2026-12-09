// ─── APPLICATION CONFIGURATION ────────────────────────────────────────────────
// Centralized configuration constants for the NARS application.
// Environment variables and magic numbers should be defined here.

// ─── API CONFIGURATION ────────────────────────────────────────────────────────

export const API_CONFIG = {
  /** Base URL for API requests (from environment variable) */
  baseUrl: import.meta.env.VITE_API_BASE ?? "",

  /** Default timeout for API requests in milliseconds */
  defaultTimeout: 10000,

  /** Maximum number of retries for failed API requests */
  maxRetries: 3,

  /** Base delay between retries in milliseconds */
  retryBaseDelay: 1000,

  /** Maximum delay between retries in milliseconds */
  retryMaxDelay: 10000,
} as const

// ─── MAP CONFIGURATION ────────────────────────────────────────────────────────

export const MAP_CONFIG = {
  /** Default map center [longitude, latitude] */
  defaultCenter: [2.5, 28.0] as [number, number],

  /** Default map zoom level */
  defaultZoom: 5,

  /** Minimum allowed zoom level */
  minZoom: 4,

  /** Maximum allowed zoom level */
  maxZoom: 18,

  /** Default map bearing (rotation) in degrees */
  defaultBearing: 0,

  /** Default map pitch (tilt) in degrees */
  defaultPitch: 0,

  /** Timeout for style loading in milliseconds */
  styleLoadTimeout: 10000,

  /** Max zoom for raster tile sources */
  tileMaxZoomSatellite: 18,
  tileMaxZoomStreet: 19,
  tileMaxZoomLight: 19,
  tileMaxZoomDark: 19,

  /**
   * Base tile URLs per style key — configurable via env vars.
   * Carto's public light_all/dark_all basemaps now require an API key, so the
   * key-free ESRI Canvas services are used instead (same host as satellite,
   * already allowed by the CSP). The reference services supply labels/roads
   * on top of the gray base tiles.
   */
  tileUrls: {
    satellite: [
      import.meta.env.VITE_TILE_SATELLITE ??
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    ],
    street: [
      import.meta.env.VITE_TILE_STREET ?? "https://a.tile.openstreetmap.org/{z}/{x}/{y}.png",
    ],
    light: [
      import.meta.env.VITE_TILE_LIGHT ??
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    ],
    dark: [
      import.meta.env.VITE_TILE_DARK ??
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    ],
  },

  /** Transparent label/road overlays drawn above the light/dark base tiles */
  tileReferenceUrls: {
    light: [
      import.meta.env.VITE_TILE_LIGHT_REFERENCE ??
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
    ],
    dark: [
      import.meta.env.VITE_TILE_DARK_REFERENCE ??
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
    ],
  },
} as const

// ─── SNAPPING CONFIGURATION ───────────────────────────────────────────────────

export const SNAP_CONFIG = {
  /** Per-type snap thresholds in pixels */
  thresholds: {
    vertex: 40,
    edge: 40,
    circle: 20,
    midpoint: 20,
  } as const,

  /** Phases that support snapping (polygon/polyline geometry only) */
  phases: ["areas", "districts", "roads", "publicBuildings", "publicSpaces"] as const,

  /**
   * Boundary tracing ("polyline snapping"): when a polygon edge starts and
   * ends on an existing boundary, replace the straight edge with the boundary
   * path so both shapes share the exact vertices.
   */
  trace: {
    /** Edges shorter than this (px) are left untouched. */
    minEdgePx: 6,
    /**
     * A boundary is used only when its farthest hit from an endpoint is no
     * farther than this fraction of the drawn edge's length. This replaces the
     * old fixed pixel cap, so a long edge can trace even when its clicked
     * endpoints sit well off the boundary, while a small shape drawn far from
     * every boundary never snaps to a remote one.
     */
    maxEndpointDistanceRatio: 2,
    /**
     * The traced boundary path must be at least this fraction of the drawn
     * edge's length. Rejects a candidate ring that happens to be near both
     * endpoints but would replace the edge with a tiny, unrelated corner.
     */
    minPathRatio: 0.5,
    /** Endpoints within this (px) of a source vertex reuse its coordinate. */
    vertexTolerancePx: 3,
  } as const,

  /**
   * Per-phase snap targets — defines what each phase can snap TO.
   * Based on Snapping.xlsx specification.
   * Key = phase being drawn, Value = array of phases it can snap to.
   */
  snapTargets: {
    areas: ["areas"],
    districts: ["areas", "districts"],
    roundabouts: [],
    roads: ["areas", "roundabouts", "roads"],
    houseEntrances: [],
    publicBuildings: ["areas", "publicBuildings", "publicSpaces"],
    publicSpaces: ["areas", "publicBuildings", "publicSpaces"],
    namingPanels: [],
  } as const,
} as const

// ─── DRAW TIMING CONFIGURATION ───────────────────────────────────────────────

export const DRAW_CONFIG = {
  modeSwitchSettleMs: 50,
  edgeRetryMax: 10,
  edgeRetryIntervalMs: 200,
  edgeRetryTimeoutMs: 2500,
  geomanCleanupDelayMs: 100,
  drawModeResetDelayMs: 200,
} as const

// ─── ROUNDABOUTS CONFIGURATION ────────────────────────────────────────────────

export const ROUNDABOUTS_CONFIG = {
  /** Minimum allowed radius in meters */
  minRadiusM: 5,

  /** Maximum allowed radius in meters */
  maxRadiusM: 50_000,

  /** Stroke width of the roundabouts ring rendered as a LineString */
  ringStrokeWidth: 6,

  /** Fill opacity of a plain city center circle, which is rendered as a Polygon */
  cityCenterFillOpacity: 0.25,
} as const

// ─── EDIT VISUAL CONFIGURATION ───────────────────────────────────────────────

export const EDIT_CONFIG = {
  edgeLineOpacity: 0.8,
  edgeLineColor: "#3498db",
  edgeLineWidth: 3,
} as const

// ─── UI CONFIGURATION ─────────────────────────────────────────────────────────

export const UI_CONFIG = {
  /** Toast notification duration in milliseconds */
  toastDuration: 3500,

  /** Toast background colors by type */
  toastColors: {
    success: "#22c55e",
    error: "#ef4444",
    info: "#3b82f6",
    warning: "#f59e0b",
  } as const,

  /** Default text color for labels */
  defaultTextColor: "#333333",

  /** Default text color for entrance markers */
  entranceTextColor: "#000000",
} as const

// ─── GENERATION CONFIG ───────────────────────────────────────────────────────

export const GEN_CONFIG = {
  /** Milestones of the generate-roads flow (percent when each stage begins). */
  progressMilestones: {
    tiles: 5,
    detect: 35,
    save: 70,
    done: 100,
  } as const,

  /** How long the bar stays at 100% before fading out, in milliseconds. */
  completeSettleMs: 400,
} as const

// ─── GEOMETRY CONSTANTS ───────────────────────────────────────────────────────

export const GEOMETRY_CONFIG = {
  /** Earth radius in meters (WGS84 mean radius) */
  earthRadiusMeters: 6371000,

  /** Number of segments for smooth circle rendering */
  circleSegments: 64,

  /** Number of segments for circle rendering in edit mode */
  editCircleSegments: 16,
} as const

// ─── EXPORT HELPERS ───────────────────────────────────────────────────────────

/** Get API base URL */
export function getApiBaseUrl(): string {
  return API_CONFIG.baseUrl
}

/**
 * Login page path.
 * In Vite dev we use the static public login page; in production we keep
 * backend /login to preserve server-side token/nonce injection behavior.
 */
export function getLoginPath(): string {
  return isDev() ? "/login.html" : "/login"
}

/** Check if running in development mode */
export function isDev(): boolean {
  return import.meta.env?.DEV ?? false
}
