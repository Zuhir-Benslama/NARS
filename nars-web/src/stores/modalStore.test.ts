import { describe, it, expect, beforeEach } from "vitest"
import { createPinia, setActivePinia } from "pinia"
import {
  useModalStore,
  awaitModalResult,
  openModal,
  openEditModal,
  resolveModal,
  resetModalBridge,
} from "./modalStore"
import type { ModalResult } from "../types/modal"
import { useLayerStore } from "./layerStore"

const emptyResult: ModalResult = {
  type: "namingPanels",
  label: "",
  decisionNumber: "",
  decisionDate: "",
}

describe("modalStore", () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  describe("store actions", () => {
    it("openCreate sets visible and phaseIndex", () => {
      const store = useModalStore()
      store.openCreate(2)
      expect(store.visible).toBe(true)
      expect(store.phaseIndex).toBe(2)
      expect(store.isEdit).toBe(false)
      expect(store.editDbId).toBeNull()
    })

    it("openCreate preserves radius extras", () => {
      const store = useModalStore()
      store.openCreate(1, { radius: 500 })
      expect(store.radius).toBe(500)
    })

    it("openCreate forces roundabout when the plain city-center slot is taken", () => {
      const store = useModalStore()
      store.openCreate(2, { plainRoundaboutsUnavailable: true })
      expect(store.plainRoundaboutsUnavailable).toBe(true)
      expect(store.roundaboutsTypeKey).toBe("roundabout")
    })

    it("openCreate defaults to an urban road type inside an urban area", () => {
      const store = useModalStore()
      store.openCreate(3, { roadInUrbanArea: true })
      expect(store.roadInUrbanArea).toBe(true)
      expect(store.roadTypeKey).toBe("street")
    })

    it("openCreate defaults to a dispersed road type outside urban areas", () => {
      const store = useModalStore()
      store.openCreate(3, { roadInUrbanArea: false })
      expect(store.roadInUrbanArea).toBe(false)
      expect(store.roadTypeKey).toBe("communal_road")
    })

    it("openEdit classifies an existing road inside a main urban area", () => {
      const layerStore = useLayerStore()
      layerStore.addFeature("areas", {
        id: "area-1",
        dbId: "area-1",
        type: "polygon",
        data: {
          type: "areas",
          label: "Main",
          areaTypeKey: "central_urban",
          coordinates: [
            { lat: -1, lng: -1 },
            { lat: -1, lng: 1 },
            { lat: 1, lng: 1 },
            { lat: 1, lng: -1 },
          ],
        },
      } as any)

      const store = useModalStore()
      store.openEdit(3, "road-1", {
        type: "roads",
        label: "Rue",
        coordinates: [
          { lat: 0, lng: 0 },
          { lat: 0, lng: 0.5 },
        ],
        roadTypeKey: "street",
      } as any)

      expect(store.roadInUrbanArea).toBe(true)
      expect(store.roadTypeKey).toBe("street")
    })

    it("openEdit classifies an existing road outside urban areas", () => {
      const store = useModalStore()
      store.openEdit(3, "road-2", {
        type: "roads",
        label: "Route",
        coordinates: [
          { lat: 5, lng: 5 },
          { lat: 6, lng: 5 },
        ],
        roadTypeKey: "national_road",
      } as any)

      expect(store.roadInUrbanArea).toBe(false)
      expect(store.roadTypeKey).toBe("national_road")
    })

    it("openEdit keeps a dispersed road connected to an urban road in the dispersed family", () => {
      const layerStore = useLayerStore()
      layerStore.addFeature("areas", {
        id: "area-1",
        dbId: "area-1",
        type: "polygon",
        data: {
          type: "areas",
          label: "Main",
          areaTypeKey: "central_urban",
          coordinates: [
            { lat: -1, lng: -1 },
            { lat: -1, lng: 1 },
            { lat: 1, lng: 1 },
            { lat: 1, lng: -1 },
          ],
        },
      } as any)

      const store = useModalStore()
      store.openEdit(3, "road-3", {
        type: "roads",
        label: "Route",
        // Starts on the urban border (snapped to an urban road) and heads outside.
        coordinates: [
          { lat: -1, lng: 0 },
          { lat: -2, lng: 0 },
        ],
        roadTypeKey: "communal_road",
      } as any)

      expect(store.roadInUrbanArea).toBe(false)
      expect(store.roadTypeKey).toBe("communal_road")
    })

    it("openEdit uses the stored dispersed type even if geometry starts inside an urban area", () => {
      const layerStore = useLayerStore()
      layerStore.addFeature("areas", {
        id: "area-1",
        dbId: "area-1",
        type: "polygon",
        data: {
          type: "areas",
          label: "Main",
          areaTypeKey: "central_urban",
          coordinates: [
            { lat: -1, lng: -1 },
            { lat: -1, lng: 1 },
            { lat: 1, lng: 1 },
            { lat: 1, lng: -1 },
          ],
        },
      } as any)

      const store = useModalStore()
      store.openEdit(3, "road-4", {
        type: "roads",
        label: "Route",
        coordinates: [
          { lat: 0, lng: 0 },
          { lat: -2, lng: 0 },
        ],
        roadTypeKey: "national_road",
      } as any)

      expect(store.roadInUrbanArea).toBe(false)
      expect(store.roadTypeKey).toBe("national_road")
    })

    it("openEdit sets edit mode with existing data", () => {
      const store = useModalStore()
      store.openEdit(0, "db-123", {
        type: "areas",
        label: "Edit Me",
        decisionNumber: "DN-01",
        decisionDate: "2024-01-01",
        areaTypeKey: "peri_urban",
      } as any)
      expect(store.visible).toBe(true)
      expect(store.isEdit).toBe(true)
      expect(store.editDbId).toBe("db-123")
      expect(store.label).toBe("Edit Me")
      expect(store.areaTypeKey).toBe("peri_urban")
    })

    it("close hides the modal", () => {
      const store = useModalStore()
      store.openCreate(0)
      store.close()
      expect(store.visible).toBe(false)
    })
  })

  describe("promise queue", () => {
    it("awaitModalResult resolves when close is called", async () => {
      const store = useModalStore()
      const promise = awaitModalResult()
      store.close({ type: "namingPanels", label: "Done", decisionNumber: "", decisionDate: "" })
      await expect(promise).resolves.toEqual({
        type: "namingPanels",
        label: "Done",
        decisionNumber: "",
        decisionDate: "",
      })
    })

    it("awaitModalResult resolves to null when close is called without result", async () => {
      const store = useModalStore()
      const promise = awaitModalResult()
      store.close()
      await expect(promise).resolves.toBeNull()
    })

    it("second awaitModalResult replaces the first pending promise", async () => {
      const store = useModalStore()
      void awaitModalResult() // first is replaced
      const secondPromise = awaitModalResult()
      store.close(emptyResult)
      await expect(secondPromise).resolves.toEqual(emptyResult)
    })

    it("awaitModalResult resolves immediately with a result cached while no resolver was pending", async () => {
      const store = useModalStore()
      store.close(emptyResult)
      await expect(awaitModalResult()).resolves.toEqual(emptyResult)
    })

    it("resetModalBridge resolves any pending promise with null", async () => {
      const promise = awaitModalResult()
      resetModalBridge()
      await expect(promise).resolves.toBeNull()
    })

    it("resetModalBridge clears a cached result", async () => {
      const store = useModalStore()
      store.close(emptyResult)
      resetModalBridge()
      const promise = awaitModalResult()
      resolveModal(null)
      await expect(promise).resolves.toBeNull()
    })
  })

  describe("legacy wrappers", () => {
    it("openModal sets currentModalFeatureId and opens modal", async () => {
      const promise = openModal(0, "feat-1")
      const store = useModalStore()
      expect(store.visible).toBe(true)
      expect(store.currentModalFeatureId).toBe("feat-1")
      resolveModal(emptyResult)
      await expect(promise).resolves.toEqual(emptyResult)
    })

    it("openModal sets the city-center label for the roundabouts phase", async () => {
      const promise = openModal(2, "feat-cc")
      const store = useModalStore()
      // t() is stubbed to return the key in tests — the assertion proves the
      // roundabouts branch actually calls t() to label the modal.
      expect(store.label).toBe("phase_roundabouts_label")
      resolveModal(emptyResult)
      await expect(promise).resolves.toEqual(emptyResult)
    })

    it("openModal leaves the label empty for non-roundabouts phases", async () => {
      const promise = openModal(0, "feat-1")
      const store = useModalStore()
      expect(store.label).toBe("")
      resolveModal(emptyResult)
      await expect(promise).resolves.toEqual(emptyResult)
    })

    it("openEditModal opens modal in edit mode", async () => {
      const promise = openEditModal(0, "db-e1", {
        type: "roads",
        label: "Edit Road",
        decisionNumber: "",
        decisionDate: "",
      } as any)
      const store = useModalStore()
      expect(store.isEdit).toBe(true)
      expect(store.editDbId).toBe("db-e1")
      resolveModal(null)
      await expect(promise).resolves.toBeNull()
    })

    it("openEditModal disables plain subtype for a roundabout in an occupied area", async () => {
      const layerStore = useLayerStore()
      layerStore.addFeature("areas", {
        id: "area-1",
        dbId: "area-1",
        type: "polygon",
        data: {
          type: "areas",
          label: "Main",
          areaTypeKey: "central_urban",
          coordinates: [
            { lat: -1, lng: -1 },
            { lat: -1, lng: 1 },
            { lat: 1, lng: 1 },
            { lat: 1, lng: -1 },
            { lat: -1, lng: -1 },
          ],
        },
      } as any)
      layerStore.addFeature("roundabouts", {
        id: "cc-1",
        dbId: "cc-1",
        type: "marker",
        data: {
          type: "roundabouts",
          label: "Existing CC",
          lat: 0,
          lng: 0,
          radius: 100,
          roundaboutsTypeKey: "city_center",
        },
      } as any)

      const promise = openEditModal(2, "ra-1", {
        type: "roundabouts",
        label: "Roundabout",
        decisionNumber: "",
        decisionDate: "",
        lat: 0,
        lng: 0,
        radius: 100,
        roundaboutsTypeKey: "roundabout",
      } as any)
      const store = useModalStore()
      expect(store.plainRoundaboutsUnavailable).toBe(true)
      expect(store.roundaboutsTypeKey).toBe("roundabout")
      resolveModal(null)
      await expect(promise).resolves.toBeNull()
    })
  })
})
