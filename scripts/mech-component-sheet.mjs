const MODULE_ID = "sfrpg-mech-sheet";
const COMPONENT_FIELDS = {
  "Frame": [
    ["baseHP","Base HP","number"],["hpAdvancement","HP Advancement","number"],["hardness","Hardness","number"],
    ["EAC","EAC","number"],["KAC","KAC","number"],["Fort","Fortitude","number"],["Ref","Reflex","number"],
    ["speed","Speed","text"],["Strength","Strength","number"],["frameSlots","Frame Weapon Slots","number"],
    ["auxSlots","Auxiliary Slots","number"],["operators","Operators","text"],["size","Size","text"],["cost","Cost","text"]
  ],
  "Lower Limb": [
    ["baseHP","Base HP","number"],["hpAdvancement","HP Advancement","number"],["EAC","EAC","number"],
    ["KAC","KAC","number"],["Fort","Fortitude","number"],["Ref","Reflex","number"],
    ["lowerLimbSlots","Lower Limb Weapon Slots","number"],["speedModifier","Speed Modifier","text"],
    ["otherMovement","Other Movement","text"],["movementModes","Movement Modes","text"],
    ["ability","Ability","textarea"],["special","Special","textarea"],["cost","Cost","text"]
  ],
  "Upper Limb": [
    ["hpAdvancement","HP Advancement","number"],["EAC","EAC","number"],["KAC","KAC","number"],
    ["upperLimbSlots","Upper Limb Weapon Slots","number"],["attackBonuses.melee","Melee Attack Bonus","number"],
    ["attackBonuses.ranged","Ranged Attack Bonus","number"],["ability","Ability","textarea"],
    ["special","Special","textarea"],["cost","Cost","text"]
  ],
  "Upgrade": [
    ["effect","Effect","textarea"],["scalingCost","Scaling Cost","textarea"],["cost","Cost","text"],["costPerTier","Cost per Tier","number"]
  ],
  "Auxiliary System": [
    ["rulesStatus","Rules Status","textarea"]
  ],
  "Power Core": [
    ["rate","Rate","number"],["initialPP","Initial PP","number"],["maximumPP","Maximum PP","number"],
    ["costPerTier","Cost per Tier","number"],["cost","Cost","text"]
  ],
  "Power Core Template": [
    ["prerequisite","Prerequisite","text"],["rate","Rate","text"],["initial","Initial","text"],
    ["maximum","Maximum","text"],["cost","Cost","text"]
  ]
};

const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, c =>
  ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])
);
const getPath = (object, path) => path.split(".").reduce((value, key) => value?.[key], object);

export function createMechComponentItemSheetClass(NativeItemSheet) {
  if (!NativeItemSheet) throw new Error("SFRPG Mech Sheet | Native Starfinder Item sheet is unavailable.");

  return class MechComponentItemSheet extends NativeItemSheet {
    get template() {
      return "modules/sfrpg-mech-sheet/templates/mech-component-sheet.hbs";
    }

    async getData(options) {
      const data = await super.getData(options);
      const systemData = this.item.system?.mechComponent;
      const legacyData = this.item.flags?.[MODULE_ID]?.mechComponent;
      const hasStructuredData = Boolean(systemData?.componentId || Object.keys(systemData?.stats ?? {}).length);
      const stored = {
        ...foundry.utils.deepClone(legacyData ?? {}),
        ...foundry.utils.deepClone(hasStructuredData ? systemData : {})
      };
      // Do not let the Item data model's old default ("Frame") override the
      // category preserved in the module compatibility metadata.
      stored.category = legacyData?.category || stored.category || "";
      stored.componentId = stored.componentId || legacyData?.componentId || "";
      if (!Object.keys(systemData?.stats ?? {}).length && Object.keys(legacyData?.stats ?? {}).length) {
        stored.stats = foundry.utils.deepClone(legacyData.stats);
      }
      const category = stored.category;
      data.mechComponent = {
        ...stored,
        category,
        source: stored.source ?? this.item.system?.source ?? "",
        summary: stored.summary ?? "",
        stats: stored.stats ?? {},
        details: stored.details ?? {
          abilities: legacyData?.abilities ?? [],
          choices: legacyData?.choices ?? {},
          auxiliarySystem: legacyData?.auxiliarySystem ?? {},
          rulesTextStatus: legacyData?.rulesTextStatus ?? "",
          reference: legacyData?.reference ?? "",
          kind: legacyData?.kind ?? "component",
          missingCatalogueFields: legacyData?.missingCatalogueFields ?? [],
          catalogueCompleteness: legacyData?.catalogueCompleteness ?? ""
        },
        modifiersJson: JSON.stringify(stored.modifiers ?? {}, null, 2),
        detailsJson: JSON.stringify(stored.details ?? {
          abilities: legacyData?.abilities ?? [],
          choices: legacyData?.choices ?? {},
          auxiliarySystem: legacyData?.auxiliarySystem ?? {},
          rulesTextStatus: legacyData?.rulesTextStatus ?? "",
          reference: legacyData?.reference ?? "",
          kind: legacyData?.kind ?? "component",
          missingCatalogueFields: legacyData?.missingCatalogueFields ?? [],
          catalogueCompleteness: legacyData?.catalogueCompleteness ?? ""
        }, null, 2)
      };
      data.componentCategories = Object.keys(COMPONENT_FIELDS).map(value => ({
        value, label: value, selected: value === category
      }));
      // Render only the selected category's controls. Several categories reuse
      // field names (for example ability and special); rendering every category
      // creates duplicate form names and Foundry serializes those as arrays.
      data.componentFields = (COMPONENT_FIELDS[category] ?? []).map(([path,label,type]) => ({
        path, label, type, isTextarea: type === "textarea", isNumber: type === "number",
        value: getPath(data.mechComponent.stats, path) ?? ""
      }));
      data.cssClass = `${data.cssClass || ""} mech-component-item-sheet`.trim();
      data.itemType = "Mecha Component";
      return data;
    }

    activateListeners(html) {
      super.activateListeners(html);
      html.find("[name='system.mechComponent.category']").on("change", event => {
        const category = event.currentTarget.value;
        html.find("[data-component-category]").each((_, element) => {
          const active = element.dataset.componentCategory === category;
          element.hidden = !active;
          element.querySelectorAll("input, textarea").forEach(control => { control.disabled = !active; });
        });
      });
    }

    async _updateObject(event, formData) {
      const expanded = foundry.utils.expandObject(formData);
      const submitted = expanded.system?.mechComponent ?? {};
      const systemData = this.item.system?.mechComponent;
      const legacyData = this.item.flags?.[MODULE_ID]?.mechComponent ?? {};
      const base = {
        ...foundry.utils.deepClone(legacyData),
        ...foundry.utils.deepClone((systemData?.componentId || Object.keys(systemData?.stats ?? {}).length) ? systemData : {})
      };
      base.category = legacyData?.category || base.category || "";
      base.componentId = base.componentId || legacyData?.componentId || "";
      if (!Object.keys(systemData?.stats ?? {}).length && Object.keys(legacyData?.stats ?? {}).length) {
        base.stats = foundry.utils.deepClone(legacyData.stats);
      }
      const component = {
        ...foundry.utils.deepClone(base ?? {}),
        ...submitted,
        stats: {
          ...foundry.utils.deepClone(base?.stats ?? {}),
          ...(submitted.stats ?? {})
        }
      };
      const modifiersText = formData.mechComponentModifiersJson;
      if (modifiersText !== undefined) {
        try {
          const parsed = modifiersText.trim() ? JSON.parse(modifiersText) : {};
          if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") {
            throw new Error("Component modifiers must be a JSON object.");
          }
          component.modifiers = parsed;
        } catch (error) {
          ui.notifications.error("Component modifiers must be valid JSON.");
          throw error;
        }
        delete formData.mechComponentModifiersJson;
        delete expanded.mechComponentModifiersJson;
      }
      const detailsText = formData.mechComponentDetailsJson;
      if (detailsText !== undefined) {
        try {
          const parsed = detailsText.trim() ? JSON.parse(detailsText) : {};
          if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") {
            throw new Error("Additional component data must be a JSON object.");
          }
          component.details = parsed;
        } catch (error) {
          ui.notifications.error("Additional component data must be valid JSON.");
          throw error;
        }
        delete formData.mechComponentDetailsJson;
        delete expanded.mechComponentDetailsJson;
        delete expanded.mechComponentDetailsJson;
      }
      if (!Object.prototype.hasOwnProperty.call(COMPONENT_FIELDS, component.category)) {
        ui.notifications.warn("Choose a valid Mecha component category before saving.");
        return;
      }
      component.componentId = component.componentId || legacyData.componentId || `custom-${this.item.id}`;
      component.schemaVersion = 1;
      component.stats ??= {};
      component.modifiers ??= {};
      component.rules ??= {};
      component.details ??= {};
      for (const [path, , type] of Object.values(COMPONENT_FIELDS).flat()) {
        if (type !== "number") continue;
        const value = getPath(component.stats, path);
        const numeric = typeof value === "string" && value.trim() === "" ? NaN : Number(value);
        if (!Number.isFinite(numeric)) {
          // Foundry's live form submission can turn blank number inputs into NaN,
          // the string "NaN", or another non-finite value. Never let those values
          // poison the structured data. Restore the last saved value when present;
          // otherwise leave this statistic unset.
          const previous = getPath(base?.stats ?? {}, path);
          const previousNumeric = typeof previous === "string" && previous.trim() === "" ? NaN : Number(previous);
          if (previous !== undefined && previous !== null && previous !== "" && Number.isFinite(previousNumeric)) {
            foundry.utils.setProperty(component.stats, path, previousNumeric);
          } else {
            const parts = path.split(".");
            const leaf = parts.pop();
            const parent = parts.reduce((object, key) => object?.[key], component.stats);
            if (parent && typeof parent === "object") delete parent[leaf];
          }
          continue;
        }
        foundry.utils.setProperty(component.stats, path, numeric);
      }
      expanded.system ??= {};
      expanded.system.mechComponent = component;

      // Mirror structured data to the established flag path until all actor-side
      // readers have been migrated to system.mechComponent.
      const existing = foundry.utils.deepClone(this.item.flags?.[MODULE_ID]?.mechComponent ?? {});
      const mirrored = {
        ...existing,
        ...component,
        stats: component.stats,
        modifiers: component.modifiers,
        category: component.category,
        source: component.source,
        summary: component.summary,
        componentId: component.componentId || existing.componentId || `custom-${this.item.id}`,
        componentType: "mech-component",
        schemaVersion: 2
      };
      const nextName = String(expanded.name ?? this.item.name).trim();
      if (!nextName) {
        ui.notifications.warn("A component must have a name.");
        return;
      }

      // Update only the component namespace and the description field exposed by
      // this sheet. Never submit the expanded form wholesale: that can replace
      // unrelated system data or flags on an installed Item.
      const update = { name: nextName };
      for (const [key, value] of Object.entries(component)) {
        foundry.utils.setProperty(update, `system.mechComponent.${key}`, foundry.utils.deepClone(value));
      }
      for (const [key, value] of Object.entries(mirrored)) {
        foundry.utils.setProperty(update, `flags.${MODULE_ID}.mechComponent.${key}`, foundry.utils.deepClone(value));
      }
      if (expanded.system?.description &&
          Object.prototype.hasOwnProperty.call(expanded.system.description, "value")) {
        update["system.description.value"] = expanded.system.description.value;
      }

      await this.item.update(update);
    }
  };
}
