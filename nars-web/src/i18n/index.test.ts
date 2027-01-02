import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

let t: (key: string, replacements?: Record<string, string | number>) => string
let setLang: (lang: string) => Promise<void>
let applyInitialLang: () => Promise<void>
let currentLang: { value: string }

beforeEach(async () => {
  localStorage.clear()
  const mod = await vi.importActual<typeof import("./index")>("./index")
  t = mod.t
  setLang = mod.setLang
  applyInitialLang = mod.applyInitialLang
  currentLang = mod.currentLang
})

afterEach(() => {
  localStorage.clear()
})

describe("i18n", () => {
  describe("t()", () => {
    it("resolves known English keys from en.json", () => {
      const result = t("phase_areas_label")
      expect(result).toBeTruthy()
      expect(typeof result).toBe("string")
    })

    it("returns humanized fallback for unknown keys", () => {
      const result = t("hello_world")
      expect(result).toBe("World")
    })

    it("returns humanized fallback for single-word unknown keys", () => {
      const result = t("test")
      expect(result).toBe("Test")
    })

    it("handles phase keys with label/hint suffix stripping", () => {
      const result = t("phase_unknown_phase_label")
      expect(result).toBe("Unknown Phase")
    })

    it("humanizes keys where the first word is the prefix", () => {
      const result = t("not_a_real_key")
      expect(result).toBe("A Real Key")
    })

    it("handles decamelized keys via the body part", () => {
      const result = t("camelCase_key")
      expect(result).toBe("Key")
    })

    it("resolves every featureTypes key to a non-humanized string", () => {
      for (const key of [
        "central_urban",
        "secondary_urban",
        "housing_estate",
        "urban_pole",
        "district",
        "trad_activities_zone",
        "industry_zone",
        "boulevard",
        "avenue",
        "street",
        "drive",
        "lane",
        "cul_de_sac",
        "way",
        "dirt_road",
        "garden",
        "square",
        "banking_postal",
        "commerce",
        "culture",
        "defence_security",
        "government_law",
        "healthcare",
        "higher_education",
        "national_education",
        "religious",
        "tourism",
        "transport",
        "vocational_training",
        "youth_sports",
        "bank",
        "post_office",
        "trade_centre",
        "weekly_market",
        "neighbourhood_market",
        "library",
        "museum",
        "theater",
        "borders_guard",
        "customs",
        "fire_station",
        "gendarmes",
        "military_barrack",
        "police_station",
        "administrative_branch",
        "public_hospital",
        "neighborhood_health",
        "specialized_hospital",
        "treatment_room",
        "university_hospital",
        "research_institute",
        "university",
        "university_dormitory",
        "college",
        "primary_school",
        "high_school",
        "cemetery",
        "mosque",
        "hostel",
        "hotel",
        "motel",
        "airport",
        "bus_station",
        "train_station",
        "specialized_vocational_institute",
        "vocational_education_institute",
        "vocational_apprenticeship_center",
        "vocational_training_institute",
        "sports_hall",
        "leisure_center",
        "sports_complex",
        "stadium",
        "swimming_pool",
        "youth_clubs",
        "youth_hostel",
      ]) {
        const result = t(`featureTypes.${key}`)
        expect(result).toBeTruthy()
        expect(result).not.toMatch(/^featureTypes/i)
      }
    })
  })

  describe("currentLang", () => {
    it("defaults to English", () => {
      expect(currentLang.value).toBe("en")
    })
  })

  describe("setLang()", () => {
    it("sets language to English and updates localStorage", async () => {
      await setLang("en")
      expect(currentLang.value).toBe("en")
      expect(localStorage.getItem("nars_lang")).toBe("en")
    })

    it("sets dir to ltr for English", async () => {
      await setLang("en")
      expect(document.documentElement.dir).toBe("ltr")
      expect(document.documentElement.lang).toBe("en")
    })

    it("sets dir to rtl for Arabic", async () => {
      await setLang("ar")
      expect(currentLang.value).toBe("ar")
      expect(document.documentElement.dir).toBe("rtl")
      expect(document.documentElement.lang).toBe("ar")
      expect(localStorage.getItem("nars_lang")).toBe("ar")
    })
  })

  describe("applyInitialLang()", () => {
    it("defaults to en when no localStorage value", async () => {
      await applyInitialLang()
      expect(currentLang.value).toBe("en")
    })

    it("reads existing localStorage value", async () => {
      localStorage.setItem("nars_lang", "fr")
      await applyInitialLang()
      expect(currentLang.value).toBe("fr")
    })
  })
})

describe("locale files", () => {
  type Messages = Record<string, unknown>
  const load = async (): Promise<Record<"en" | "fr" | "ar", Messages>> => ({
    en: (await import("./en.json")).default as Messages,
    fr: (await import("./fr.json")).default as Messages,
    ar: (await import("./ar.json")).default as Messages,
  })

  it("fr and ar define exactly the same keys as en", async () => {
    const { en, fr, ar } = await load()
    const keys = Object.keys(en).sort()
    expect(Object.keys(fr).sort()).toEqual(keys)
    expect(Object.keys(ar).sort()).toEqual(keys)
  })

  it("field-inspection labels are translated, not copied from en", async () => {
    const { en, fr, ar } = await load()
    // label_entrance_field_worker / label_missing_entrance_note are persisted as
    // feature data, so they intentionally stay identical across locales.
    const persisted = new Set(["label_entrance_field_worker", "label_missing_entrance_note"])
    const keys = Object.keys(en).filter(
      (k) => /^(fp_|rif_|eif_|label_)/.test(k) && !persisted.has(k),
    )
    for (const k of keys) {
      // "Email" / "Name" style loanwords are the only acceptable overlap
      if (["label_email"].includes(k)) continue
      expect(fr[k], `fr.${k}`).not.toBe(en[k])
      expect(ar[k], `ar.${k}`).not.toBe(en[k])
    }
  })
})
