// ─── FEATURE LABELS ──────────────────────────────────────────────────────────
// Shared localization helpers for feature display labels. Kept in its own
// module (no dependency on draw-save) so both the loader and the draw save
// path can use it without creating a circular import.

import { PHASES } from "../../phases"
import { sanitizeApiText } from "../../utils/sanitize"
import { t, currentLang, i18n } from "../../i18n"
import enMessages from "../../i18n/en.json"
import {
  AREA_TYPES,
  DISTRICT_TYPES,
  ROAD_TYPES,
  ROUNDABOUTS_SUBTYPES,
  PUBLIC_SPACE_TYPES,
  PUBLIC_BUILDING_SECTORS,
} from "../../types/feature-types"
import { roundaboutsSubtype } from "../../lib/roundabouts"
import type { FeatureData, FeatureTypeKey } from "../../types"

function subtypeKeyFor(phaseKey: string, data: FeatureData): string | undefined {
  switch (phaseKey) {
    case "areas":
      return "areaTypeKey" in data ? data.areaTypeKey : undefined
    case "districts":
      return "districtTypeKey" in data ? data.districtTypeKey : undefined
    case "roads":
      return "roadTypeKey" in data ? data.roadTypeKey : undefined
    case "publicBuildings":
      return "buildingTypeKey" in data ? data.buildingTypeKey : undefined
    case "publicSpaces":
      return "spaceTypeKey" in data ? data.spaceTypeKey : undefined
    case "roundabouts":
      return roundaboutsSubtype(data)
    case "namingPanels":
      return "sourceSubtypeKey" in data && typeof data.sourceSubtypeKey === "string"
        ? data.sourceSubtypeKey
        : undefined
    default:
      return undefined
  }
}

export function subtypeLabelFor(phaseKey: string, data: FeatureData): string {
  const key = subtypeKeyFor(phaseKey, data)
  if (key) {
    const resolved = t(`featureTypes.${key}`)
    if (resolved && resolved !== `featureTypes.${key}`) return resolved
    const all = [
      ...AREA_TYPES,
      ...ROUNDABOUTS_SUBTYPES,
      ...DISTRICT_TYPES,
      ...ROAD_TYPES,
      ...PUBLIC_SPACE_TYPES,
      ...PUBLIC_BUILDING_SECTORS.flatMap((s) => s.buildings),
    ]
    return all.find((x) => x.key === key)?.label ?? key
  }
  const phaseLabelKey = `phase_${phaseKey}_label`
  const resolved = t(phaseLabelKey)
  if (resolved && resolved !== phaseLabelKey) return resolved
  return phaseKey
}

// ─── TYPE-PREFIX STRIPPING ────────────────────────────────────────────────────
function collectPrefixes(messages: Record<string, unknown>): string[] {
  const out: string[] = []
  if (messages?.featureTypes) out.push(...(Object.values(messages.featureTypes) as string[]))
  for (const k of Object.keys(messages ?? {})) {
    if (k.startsWith("phase_") && k.endsWith("_label")) out.push(String(messages[k]))
  }
  out.push(
    "areas",
    "roundabouts",
    "roads",
    "districts",
    "houseEntrances",
    "publicBuildings",
    "publicSpaces",
    "namingPanels",
  )
  return out
}

function getAllTypePrefixes(): string[] {
  const msgs: Record<string, unknown>[] = [enMessages as Record<string, unknown>]
  try {
    const fr = i18n.global.getLocaleMessage("fr")
    if (fr) msgs.push(fr as Record<string, unknown>)
  } catch {}
  try {
    const ar = i18n.global.getLocaleMessage("ar")
    if (ar) msgs.push(ar as Record<string, unknown>)
  } catch {}
  return [...new Set(msgs.flatMap((m) => collectPrefixes(m)))].sort(
    (a, b) => String(b).length - String(a).length,
  )
}

function stripLeadingTypePrefix(label: string): string {
  for (const p of getAllTypePrefixes()) {
    const prefix = String(p)
    if (label === prefix) return ""
    if (label.startsWith(prefix + " ")) return label.slice(prefix.length + 1).trim()
  }
  return label
}

function parentLabelForPhase(phaseKey: FeatureTypeKey): string | null {
  const singularKey = `naming_panel_parent_${phaseKey}`
  const singular = t(singularKey)
  if (singular && singular !== singularKey) return singular
  const fallback = subtypeLabelFor(phaseKey, { type: phaseKey } as FeatureData)
  return fallback || null
}

function resolvedSubtypeLabel(phaseKey: string, data: FeatureData): string | null {
  const key = subtypeKeyFor(data.type === "namingPanels" ? "namingPanels" : phaseKey, data)
  if (!key) return null
  const i18nKey = `featureTypes.${key}`
  const resolved = t(i18nKey)
  if (resolved && resolved !== i18nKey) return resolved
  const all = [
    ...AREA_TYPES,
    ...ROUNDABOUTS_SUBTYPES,
    ...DISTRICT_TYPES,
    ...ROAD_TYPES,
    ...PUBLIC_SPACE_TYPES,
    ...PUBLIC_BUILDING_SECTORS.flatMap((s) => s.buildings),
  ]
  return all.find((x) => x.key === key)?.label ?? null
}

function namingPanelPhaseKey(data: FeatureData): FeatureTypeKey | undefined {
  if (data.type !== "namingPanels") return data.type

  const sourcePhaseKey =
    "sourcePhaseKey" in data && typeof data.sourcePhaseKey === "string"
      ? (data.sourcePhaseKey as FeatureTypeKey)
      : undefined
  if (sourcePhaseKey) return sourcePhaseKey

  const sourceSubtypeKey =
    "sourceSubtypeKey" in data && typeof data.sourceSubtypeKey === "string"
      ? data.sourceSubtypeKey
      : undefined
  if (sourceSubtypeKey) {
    // Infer parent phase from subtype key.
    const bySubtype: Record<string, FeatureTypeKey> = {
      district: "districts",
      trad_activities_zone: "districts",
      industry_zone: "districts",
      street: "roads",
      avenue: "roads",
      boulevard: "roads",
      alley: "roads",
      passage: "roads",
      square: "publicSpaces",
      garden: "publicSpaces",
      park: "publicSpaces",
      place: "publicSpaces",
      public_building: "publicBuildings",
    }
    const inferred = bySubtype[sourceSubtypeKey]
    if (inferred) return inferred
  }

  // Back-compat: older naming panels may not have source metadata.
  // Try to infer parent type from the stored label in any locale.
  const rawCandidates = [data.label, data.labelLatin, data.labelEn, data.labelFr, data.labelAr]
    .map((v) => sanitizeApiText(v).trim())
    .filter((v) => v.length > 0)
  const parentKeys: FeatureTypeKey[] = ["roads", "districts", "publicBuildings", "publicSpaces"]
  const localeKeys = ["en", "fr", "ar"] as const
  const allParentLabels = (key: FeatureTypeKey): string[] => {
    const labels = new Set<string>()
    const singularKey = `naming_panel_parent_${key}`
    for (const lk of localeKeys) {
      try {
        const msgs = i18n.global.getLocaleMessage(lk) as Record<string, unknown>
        const v = msgs?.[singularKey]
        if (typeof v === "string" && v.trim()) labels.add(v.trim())
      } catch {
        /* ignore */
      }
    }
    // Also subtype labels from all locales as weak fallback.
    for (const lk of localeKeys) {
      try {
        const msgs = i18n.global.getLocaleMessage(lk) as Record<string, unknown>
        for (const [k, v] of Object.entries(msgs ?? {})) {
          if (
            !k.startsWith(
              key === "roads"
                ? "road_type_"
                : key === "districts"
                  ? "district_type_"
                  : key === "publicBuildings"
                    ? "building_type_"
                    : "space_type_",
            )
          )
            continue
          if (typeof v === "string" && v.trim()) labels.add(v.trim())
        }
      } catch {
        /* ignore */
      }
    }
    const current = parentLabelForPhase(key)
    if (current) labels.add(current)
    return [...labels].sort((a, b) => b.length - a.length)
  }

  for (const raw of rawCandidates) {
    for (const key of parentKeys) {
      for (const c of allParentLabels(key)) {
        const r = raw.toLowerCase()
        const cl = c.toLowerCase()
        if (r === cl || r.startsWith(cl + " ") || r.startsWith(cl + ":")) return key
      }
    }
  }
  return undefined
}

export function namingPanelTypeLabel(data: FeatureData): string | null {
  const key = namingPanelPhaseKey(data)
  return key ? parentLabelForPhase(key) : null
}

function inferSubtypeKeyFromLabel(phaseKey: FeatureTypeKey, data: FeatureData): string | undefined {
  const rawCandidates = [data.label, data.labelLatin, data.labelEn, data.labelFr, data.labelAr]
    .map((v) => sanitizeApiText(v).trim())
    .filter((v) => v.length > 0)
  if (rawCandidates.length === 0) return undefined

  const subtypeKeysByPhase: Record<string, string[]> = {
    districts: DISTRICT_TYPES.map((t) => t.key),
    roads: ROAD_TYPES.map((t) => t.key),
    publicSpaces: PUBLIC_SPACE_TYPES.map((t) => t.key),
    publicBuildings: PUBLIC_BUILDING_SECTORS.flatMap((s) => s.buildings.map((b) => b.key)),
    roundabouts: ROUNDABOUTS_SUBTYPES.map((t) => t.key),
    areas: AREA_TYPES.map((t) => t.key),
  }
  const keys = subtypeKeysByPhase[phaseKey] ?? []
  const localeKeys = ["en", "fr", "ar"] as const

  for (const raw of rawCandidates) {
    const r = raw.toLowerCase()
    for (const sk of keys) {
      const labels = new Set<string>()
      const i18nKey = `featureTypes.${sk}`
      for (const lk of localeKeys) {
        try {
          const msgs = i18n.global.getLocaleMessage(lk) as Record<string, unknown>
          const v = msgs?.[i18nKey]
          if (typeof v === "string" && v.trim()) labels.add(v.trim())
        } catch {
          /* ignore */
        }
      }
      const fallback = [
        ...AREA_TYPES,
        ...ROUNDABOUTS_SUBTYPES,
        ...DISTRICT_TYPES,
        ...ROAD_TYPES,
        ...PUBLIC_SPACE_TYPES,
        ...PUBLIC_BUILDING_SECTORS.flatMap((s) => s.buildings),
      ].find((x) => x.key === sk)?.label
      if (fallback) labels.add(fallback)
      for (const c of [...labels].sort((a, b) => b.length - a.length)) {
        const cl = c.toLowerCase()
        if (
          r === cl ||
          r.startsWith(cl + " ") ||
          r.startsWith(cl + ":") ||
          r.startsWith(cl + "-")
        ) {
          return sk
        }
      }
    }
  }
  return undefined
}

function namingPanelTypeOrSubtypeLabel(data: FeatureData): string | null {
  const key = namingPanelPhaseKey(data)
  if (!key) return null
  const direct = resolvedSubtypeLabel(key, data)
  if (direct) return direct
  const inferredSubtype = inferSubtypeKeyFromLabel(key, data)
  if (inferredSubtype) {
    const i18nKey = `featureTypes.${inferredSubtype}`
    const resolved = t(i18nKey)
    if (resolved && resolved !== i18nKey) return resolved
    const all = [
      ...AREA_TYPES,
      ...ROUNDABOUTS_SUBTYPES,
      ...DISTRICT_TYPES,
      ...ROAD_TYPES,
      ...PUBLIC_SPACE_TYPES,
      ...PUBLIC_BUILDING_SECTORS.flatMap((s) => s.buildings),
    ]
    const fallback = all.find((x) => x.key === inferredSubtype)?.label
    if (fallback) return fallback
  }
  return parentLabelForPhase(key)
}

function preferredLabelRaw(data: FeatureData): string {
  if (currentLang.value === "ar") {
    return data.labelAr && String(data.labelAr).trim() !== "" ? data.labelAr : data.label
  }
  if (currentLang.value === "fr") {
    return data.labelFr && String(data.labelFr).trim() !== ""
      ? data.labelFr
      : data.labelLatin && String(data.labelLatin).trim() !== ""
        ? data.labelLatin
        : data.label
  }
  return data.labelEn && String(data.labelEn).trim() !== ""
    ? data.labelEn
    : data.labelLatin && String(data.labelLatin).trim() !== ""
      ? data.labelLatin
      : data.label
}

function stripTypePrefix(raw: string, typeLabels: string[]): string {
  let out = raw.trim()
  const labels = [...new Set([...typeLabels, ...getAllTypePrefixes()])]
    .filter((v) => typeof v === "string" && v.trim().length > 0)
    .sort((a, b) => b.length - a.length)
  // Run multiple passes to remove stacked prefixes like "Road Street X"
  for (let pass = 0; pass < 3; pass++) {
    let changed = false
    for (const label of labels) {
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      const leading = new RegExp(`^(?:${escaped})(?:[\\s:\\-–—]+)(?=[\\S])`, "iu")
      const next = out.replace(leading, "")
      if (next !== out) {
        out = next
        changed = true
      }
    }
    if (!changed) break
  }
  return out.trim()
}

/** Naming panels show both the source name and its type/subtype. */
export function namingPanelDisplayLabel(data: FeatureData, rawLabel?: string): string {
  const typeLabel = namingPanelTypeOrSubtypeLabel(data)
  const raw = sanitizeApiText(rawLabel ?? preferredLabelRaw(data)).trim()
  if (!typeLabel) return raw || t("phase_namingPanels_label") || data.label || "namingPanels"
  const parentLabel = namingPanelTypeLabel(data)
  const name = stripTypePrefix(
    raw,
    [typeLabel, parentLabel].filter((v): v is string => !!v),
  )
  return name ? `${typeLabel} ${name}` : typeLabel
}

export function displayLabelFor(phase: (typeof PHASES)[number], data: FeatureData): string {
  const typeLabel = subtypeLabelFor(phase.key, data)
  const preferredRaw = preferredLabelRaw(data)

  const isZoneType =
    phase.key === "districts" &&
    (data.districtTypeKey === "trad_activities_zone" || data.districtTypeKey === "industry_zone")
  const isRoundabouts = phase.key === "roundabouts"
  const isHouseEntrance = phase.key === "houseEntrances"
  // House entrances are identified by their number only; do not prefix them
  // with the phase/sub-type label (e.g. show "1" instead of "House Entrance 1").
  if (isHouseEntrance) {
    const raw = sanitizeApiText(preferredRaw)
    return raw || typeLabel
  }

  if (phase.key === "namingPanels") {
    return namingPanelDisplayLabel(data, preferredRaw)
  }

  const stripped =
    isZoneType || isRoundabouts ? "" : stripLeadingTypePrefix(sanitizeApiText(preferredRaw))

  return stripped ? `${typeLabel} ${stripped}`.trim() : typeLabel
}
