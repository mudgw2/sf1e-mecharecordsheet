import { applyMechSheetTheme } from "./mech-themes.mjs";

const MODULE_ID = "sfrpg-mech-sheet";
const COMPONENT_FIELDS = {
  "Frame": [
    ["baseHP","Base HP","number"],["hpAdvancement","HP Advancement","number"],["hardness","Hardness","number"],
    ["EAC","EAC","number"],["KAC","KAC","number"],["Fort","Fortitude","number"],["Ref","Reflex","number"],
    ["speed","Speed","text"],["Strength","Strength","number"],["frameSlots","Frame Weapon Slots","number"],
    ["auxSlots","Auxiliary Slots","number"],["operators","Operators","text"],["size","Size","select"],
    ["cost","Cost","decimal"]
  ],
  "Lower Limb": [
    ["baseHP","Base HP","number"],["hpAdvancement","HP Advancement","number"],["EAC","EAC","number"],
    ["KAC","KAC","number"],["Fort","Fortitude","number"],["Ref","Reflex","number"],
    ["lowerLimbSlots","Lower Limb Weapon Slots","number"],["speedModifier","Speed Modifier","number"],
    ["otherMovement","Other Movement","text"],["movementModes","Movement Modes","text"],
    ["ability","Ability","textarea"],["special","Special","textarea"],["cost","Cost","decimal"]
  ],
  "Upper Limb": [
    ["hpAdvancement","HP Advancement","number"],["EAC","EAC","number"],["KAC","KAC","number"],
    ["upperLimbSlots","Upper Limb Weapon Slots","number"],["attackBonuses.melee","Melee Attack Bonus","number"],
    ["attackBonuses.ranged","Ranged Attack Bonus","number"],["ability","Ability","textarea"],
    ["special","Special","textarea"],["cost","Cost","decimal"]
  ],
  "Upgrade": [
    ["effect","Effect","textarea"],["scalingCost","Scaling Cost","textarea"],
    ["cost","Cost","decimal"],["costPerTier","Cost","decimal"]
  ],
  "Auxiliary System": [
    ["rulesStatus","Rules Status","textarea"]
  ],
  "Power Core": [
    ["rate","Rate","number"],["initialPP","Initial PP","number"],["maximumPP","Maximum PP","number"],
    ["costPerTier","Cost","decimal"],["cost","Cost","decimal"]
  ],
  "Power Core Template": [
    ["prerequisite","Prerequisite","text"],["rate","Rate","text"],["initial","Initial","text"],
    ["maximum","Maximum","text"],["cost","Cost","decimal"]
  ]
};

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
      };
      const textEditor = foundry.applications?.ux?.TextEditor?.implementation;
      data.enrichedDescription = textEditor?.enrichHTML
        ? await textEditor.enrichHTML(this.item.system?.description?.value ?? "", { async: true })
        : (this.item.system?.description?.value ?? "");
      data.componentCategories = Object.keys(COMPONENT_FIELDS).map(value => ({
        value, label: value, selected: value === category
      }));
      data.componentFields = (COMPONENT_FIELDS[category] ?? []).map(([path,label,type]) => {
        const storedValue = getPath(data.mechComponent.stats, path) ?? "";
        // Older catalogue entries sometimes stored tier notation in the value
        // (for example, "4 × tier"). The multiplier is now shown beside the
        // label, so the number input must receive only its numeric portion.
        const tierValue = typeof storedValue === "string"
          ? storedValue.trim().match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*[×x]\s*tier$/i)
          : null;
        const value = (type === "number" || type === "decimal") && tierValue
          ? tierValue[1]
          : storedValue;
        return {
          path, label, type,
          isTextarea: type === "textarea",
          isNumeric: type === "number" || type === "decimal",
          isDecimal: type === "decimal",
          isSelect: type === "select",
          suffix: path === "hpAdvancement" || path === "costPerTier" ? "× tier" : "",
          value,
          sizeOptions: type === "select" ? [
            "Fine","Diminutive","Tiny","Small","Medium","Large","Huge","Gargantuan","Colossal"
          ].map(size => ({ value: size, selected: String(getPath(data.mechComponent.stats, path) ?? "Medium") === size })) : []
        };
      });
      data.cssClass = `${data.cssClass || ""} mech-component-item-sheet`.trim();
      data.itemType = "Mech Component";
      return data;
    }

    activateListeners(html) {
      super.activateListeners(html);
      applyMechSheetTheme(this, this.item);
      this._refreshComponentWarnings(html);
      html.find("[data-component-field]").on("input change", () => this._refreshComponentWarnings(html));
      html.find("[name='system.mechComponent.category']").on("change", event => {
        const category = event.currentTarget.value;
        html.find("[data-component-category]").each((_, element) => {
          const active = element.dataset.componentCategory === category;
          element.hidden = !active;
          element.querySelectorAll("input, textarea, select").forEach(control => { control.disabled = !active; });
        });
      });
    }

    _refreshComponentWarnings(html) {
      const warnings = [];
      const activeCategory = html.find("[name='system.mechComponent.category']").val();
      const values = {};
      html.find("[data-component-field]").each((_, element) => {
        const field = element.dataset.componentField;
        values[field] = element.value;
        element.closest(".form-group")?.classList.remove("has-mech-warning");
        const icon = element.closest(".form-group")?.querySelector(".mech-field-warning");
        if (icon) { icon.hidden = true; icon.removeAttribute("title"); }
      });
      const addWarning = (field, message) => {
        const control = html.find(`[data-component-field="${field}"]`).get(0);
        const group = control?.closest(".form-group");
        const icon = group?.querySelector(".mech-field-warning");
        if (!group || !icon) return;
        group.classList.add("has-mech-warning");
        icon.hidden = false;
        icon.title = message;
        icon.setAttribute("aria-label", message);
        warnings.push({ field, message });
      };
      const fields = COMPONENT_FIELDS[activeCategory] ?? [];
      for (const [path, label, type] of fields) {
        const raw = String(values[path] ?? "").trim();
        if (!raw || (type !== "number" && type !== "decimal")) continue;
        const number = Number(raw);
        if (!Number.isFinite(number)) addWarning(path, `${label} must be a valid number.`);
        else if (path === "cost" || path === "costPerTier") {
          if (number < 0) addWarning(path, "Cost cannot normally be negative.");
        } else if (/Slots$/.test(path)) {
          if (number < 0 || !Number.isInteger(number)) addWarning(path, "Slot capacity should be a non-negative whole number.");
        } else if (["baseHP","hpAdvancement","hardness","rate","initialPP","maximumPP"].includes(path) && number < 0) {
          addWarning(path, `${label} is negative. Confirm that this is intentional.`);
        }
      }
      if (activeCategory === "Power Core" && values.initialPP !== "" && values.maximumPP !== "" &&
          Number(values.maximumPP) < Number(values.initialPP)) {
        addWarning("maximumPP", "Maximum PP is lower than Initial PP.");
      }
      return warnings;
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
      const submittedModifiers = expanded.mechComponentModifier ?? {};
      delete expanded.mechComponentModifier;
      component.modifiers = foundry.utils.deepClone(base?.modifiers ?? {});
      for (const [path] of [
        ["hitPoints.base"],["hitPoints.advancement"],["defenses.eac"],["defenses.kac"],
        ["savingThrows.fortitude"],["savingThrows.reflex"],["movement.allSpeeds"]
      ]) {
        const raw = getPath(submittedModifiers, path);
        if (raw === undefined) continue;
        const text = String(raw).trim();
        if (!text) {
          const parts = path.split(".");
          const leaf = parts.pop();
          const parent = parts.reduce((object, key) => object?.[key], component.modifiers);
          if (parent && typeof parent === "object") delete parent[leaf];
          continue;
        }
        const numeric = Number(text);
        if (!Number.isFinite(numeric)) {
          ui.notifications.error(`Enter a valid number for ${path.split(".").pop()}.`);
          return;
        }
        foundry.utils.setProperty(component.modifiers, path, numeric);
      }
      if (!Object.prototype.hasOwnProperty.call(COMPONENT_FIELDS, component.category)) {
        ui.notifications.warn("Choose a valid Mech component category before saving.");
        return;
      }
      component.componentId = component.componentId || legacyData.componentId || `custom-${this.item.id}`;
      component.schemaVersion = 1;
      component.stats ??= {};
      component.modifiers ??= {};
      component.rules ??= {};
      component.details ??= {};
      for (const [path, , type] of Object.values(COMPONENT_FIELDS).flat()) {
        if (type !== "number" && type !== "decimal") continue;
        const value = getPath(component.stats, path);
        const numeric = typeof value === "string" && value.trim() === "" ? NaN : Number(value);
        if (!Number.isFinite(numeric)) {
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

      const existing = foundry.utils.deepClone(this.item.flags?.[MODULE_ID]?.mechComponent ?? {});
      const mirrored = {
        ...existing, ...component,
        stats: component.stats, modifiers: component.modifiers, category: component.category,
        source: component.source, summary: component.summary,
        componentId: component.componentId || existing.componentId || `custom-${this.item.id}`,
        componentType: "mech-component", schemaVersion: 2
      };
      const nextName = String(expanded.name ?? this.item.name).trim();
      if (!nextName) {
        ui.notifications.warn("A component must have a name.");
        return;
      }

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
