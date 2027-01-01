const MODULE_ID = "sfrpg-mech-sheet";
const TEMPLATE = `modules/${MODULE_ID}/templates/mech-weapon-sheet.hbs`;

const DAMAGE_TABLE = {
  1:{low:"1d4",medium:"1d6",high:"1d10",extreme:"1d12"},2:{low:"1d6",medium:"1d8",high:"2d6",extreme:"2d8"},
  3:{low:"2d4",medium:"2d6",high:"2d8",extreme:"2d10"},4:{low:"2d6",medium:"2d8",high:"2d10",extreme:"2d12"},
  5:{low:"3d4",medium:"3d6",high:"3d8",extreme:"3d10"},6:{low:"3d6",medium:"3d8",high:"3d10",extreme:"3d12"},
  7:{low:"5d4",medium:"4d6",high:"4d8",extreme:"4d10"},8:{low:"6d4",medium:"5d6",high:"4d10",extreme:"4d12"},
  9:{low:"7d4",medium:"4d8",high:"5d8",extreme:"5d10"},10:{low:"8d4",medium:"6d6",high:"5d10",extreme:"5d12"},
  11:{low:"9d4",medium:"6d8",high:"6d10",extreme:"6d12"},12:{low:"10d4",medium:"9d6",high:"7d10",extreme:"7d12"},
  13:{low:"11d4",medium:"10d6",high:"8d10",extreme:"8d12"},14:{low:"12d4",medium:"9d8",high:"9d10",extreme:"9d12"},
  15:{low:"10d6",medium:"10d8",high:"10d10",extreme:"10d12"},16:{low:"11d6",medium:"11d8",high:"11d10",extreme:"11d12"},
  17:{low:"12d6",medium:"12d8",high:"12d10",extreme:"12d12"},18:{low:"13d6",medium:"13d8",high:"13d10",extreme:"13d12"},
  19:{low:"14d6",medium:"14d8",high:"14d10",extreme:"14d12"},20:{low:"15d6",medium:"15d8",high:"15d10",extreme:"15d12"}
};
const DAMAGE_TYPES = ["A","B","C","E","F","P","S","So","E&F","F&P","P or S","P&F"];
const SLOT_TYPES = ["frame","upper limb","lower limb"];

function readWeapon(item) {
  const flags = item.flags?.[MODULE_ID] ?? {};
  const component = foundry.utils.deepClone(flags.mechComponent ?? null);
  const reference = foundry.utils.deepClone(flags.weaponReference ?? {});
  const stats = foundry.utils.deepClone(component?.stats ?? reference.editedStats ?? reference.mechStats ?? {});
  const rawCategory = String(stats.damageCategory ?? stats.damage ?? "medium").toLowerCase();
  const category = ["low","medium","high","extreme"].includes(rawCategory) ? rawCategory : "medium";
  const levelCandidates = [reference.weaponLevel, stats.weaponLevel, stats.level];
  const actorTier = Number(item.parent?.getFlag?.(MODULE_ID,"mechData")?.tier);
  const level = levelCandidates.map(Number).find(v => Number.isInteger(v) && v >= 1 && v <= 20)
    ?? (Number.isInteger(actorTier) && actorTier >= 1 && actorTier <= 20 ? actorTier : 1);
  const rawSlotTypes = stats.slotTypes ?? stats.allowedSlotLocations;
  const slotTypes = Array.isArray(rawSlotTypes) ? rawSlotTypes.map(v => String(v).toLowerCase())
    : String(stats.slotType ?? "upper limb").toLowerCase().split(/\s+or\s+/).map(v => v.trim());
  return { component, reference, stats, category, level, slotTypes };
}

export class MechWeaponItemSheet extends foundry.applications.api.HandlebarsApplicationMixin(foundry.applications.sheets.ItemSheetV2) {
  static DEFAULT_OPTIONS = {
    classes: ["sfrpg-mech-weapon-sheet"],
    position: { width: 820, height: 760 },
    window: { resizable: true }
  };
  static PARTS = { form: { template: TEMPLATE } };

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const { stats, reference, category, level, slotTypes } = readWeapon(this.item);
    const description = this.item.system?.description?.value ?? "";
    context.weapon = {
      name: this.item.name, img: this.item.img, description, level, category,
      damageType: String(stats.damageType ?? "A"),
      weaponType: String(stats.weaponType ?? stats.type ?? "ranged").toLowerCase(),
      range: stats.range ?? "", critical: stats.critical ?? "", capacity: stats.capacity ?? "",
      usage: stats.usage ?? "", slots: stats.slotCount ?? stats.slotsRequired ?? (Number.parseInt(stats.slots, 10) || 1),
      multiplier: Number(stats.mpCostMultiplier ?? stats.mpCostPerTier ?? String(stats.cost ?? "2").match(/[\d.]+/)?.[0] ?? 2),
      special: stats.special ?? "", modifiers: reference.modifiersText ?? "",
      slotTypes, damagePreview: DAMAGE_TABLE[level]?.[category] ?? "—"
    };
    context.damageTypes = DAMAGE_TYPES.map(value => ({value, selected:value === context.weapon.damageType}));
    context.damageCategories = ["low","medium","high","extreme"].map(value => ({value,label:value[0].toUpperCase()+value.slice(1),selected:value===category}));
    context.weaponTypes = ["melee","ranged","melee or ranged"].map(value => ({value,label:value.replace(/\b\w/g,c=>c.toUpperCase()),selected:value===context.weapon.weaponType}));
    context.slotOptions = SLOT_TYPES.map(value => ({value,label:value.replace(/\b\w/g,c=>c.toUpperCase()),selected:slotTypes.includes(value)}));
    return context;
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;
    if (!root || root.dataset.mechWeaponBound === "true") return;
    root.dataset.mechWeaponBound = "true";
    const activate = id => {
      root.querySelectorAll(".mech-weapon-tabs [data-tab]").forEach(tab => {
        const active = tab.dataset.tab === id;
        tab.classList.toggle("active", active);
        tab.setAttribute("aria-selected", String(active));
      });
      root.querySelectorAll(".mech-weapon-tab-content [data-tab]").forEach(panel => {
        panel.hidden = panel.dataset.tab !== id;
      });
    };
    root.addEventListener("click", event => {
      const tab = event.target.closest(".mech-weapon-tabs [data-tab]");
      if (!tab || !root.contains(tab)) return;
      event.preventDefault(); event.stopPropagation(); activate(tab.dataset.tab);
    }, true);
    activate("description");

    root.querySelector("[data-action='select-image']")?.addEventListener("click", event => {
      event.preventDefault(); event.stopPropagation();
      new FilePicker({type:"image", current:root.querySelector("[name='img']")?.value,
        callback:path => { const input=root.querySelector("[name='img']"); if(input) input.value=path; const img=root.querySelector(".mech-weapon-art img"); if(img) img.src=path; }
      }).render(true);
    });
    const refreshDamage = () => {
      const level = Number(root.querySelector("[name='weaponLevel']")?.value);
      const category = root.querySelector("[name='damageCategory']")?.value;
      const preview = root.querySelector("[data-damage-preview]");
      if (preview) preview.textContent = DAMAGE_TABLE[level]?.[category] ?? "—";
    };
    root.querySelector("[name='weaponLevel']")?.addEventListener("input", refreshDamage);
    root.querySelector("[name='damageCategory']")?.addEventListener("change", refreshDamage);
    root.querySelector("[data-action='save-weapon']")?.addEventListener("click", event => {
      event.preventDefault(); event.stopPropagation();
      void this.#saveWeapon(root).catch(error => {
        console.error(`${MODULE_ID} | Unexpected weapon save failure`, error);
        ui.notifications.error("Weapon changes could not be saved. See the console for details.");
      });
    });
  }

  async #saveWeapon(root) {
    if (!this.item.isOwner && !this.item.parent?.isOwner) {
      ui.notifications.warn("You do not have permission to edit this weapon."); return;
    }
    const value = name => root.querySelector(`[name="${name}"]`)?.value ?? "";
    const name = value("name").trim();
    const level = Number(value("weaponLevel"));
    const slots = Number(value("slots"));
    const multiplier = Number(value("mpCostMultiplier"));
    const capacityRaw = value("capacity");
    const capacity = capacityRaw === "" ? null : Number(capacityRaw);
    const slotTypes = [...root.querySelectorAll('[name="slotTypes"] option:checked')].map(option => option.value.toLowerCase()).filter(v => SLOT_TYPES.includes(v));
    if (!name || !Number.isInteger(level) || level < 1 || level > 20 || !Number.isInteger(slots) || slots < 1 || slots > 4
      || !slotTypes.length || !Number.isFinite(multiplier) || multiplier < 0
      || (capacity !== null && (!Number.isInteger(capacity) || capacity < 0))) {
      ui.notifications.warn("Check the weapon name, level (1–20), slot count (1–4), allowed locations, capacity and MP multiplier."); return;
    }
    const {component, reference, stats} = readWeapon(this.item);
    const category = value("damageCategory");
    if (!DAMAGE_TABLE[level]?.[category]) { ui.notifications.warn("Choose a valid damage category."); return; }
    const slotSummary = `${slots} (${slotTypes.join(", ")})`;
    const nextStats = {
      ...stats, type:value("weaponType"), weaponType:value("weaponType"), level, weaponLevel:level,
      damage:category, damageCategory:category, damageType:value("damageType"), range:value("range").trim(),
      critical:value("critical").trim(), capacity, usage:value("usage").trim(),
      // Keep both the display summary and the canonical numeric/location fields
      // consumed by the Mech component and installation code.
      slots:slotSummary, slotCount:slots, slotsRequired:slots,
      slotTypes, allowedSlotLocations:slotTypes,
      slotType:slotTypes.join(" or "),
      mpCostMultiplier:multiplier, mpCostPerTier:multiplier, cost:`${multiplier} × level`, special:value("special")
    };
    const update = {name, img:value("img").trim() || this.item.img};
    foundry.utils.setProperty(update, `flags.${MODULE_ID}.weaponReference.weaponLevel`, level);
    foundry.utils.setProperty(update, `flags.${MODULE_ID}.weaponReference.editedStats`, nextStats);
    foundry.utils.setProperty(update, `flags.${MODULE_ID}.weaponReference.modifiersText`, value("modifiers"));
    if (component) { component.stats = nextStats; foundry.utils.setProperty(update, `flags.${MODULE_ID}.mechComponent`, component); }
    const description = root.querySelector("[data-description-editor]");
    if (description) foundry.utils.setProperty(update, "system.description.value", description.innerHTML);
    const saveButton = root.querySelector("[data-action='save-weapon']");
    if (saveButton?.disabled) return;
    if (saveButton) saveButton.disabled = true;
    try {
      await this.item.update(update);
      ui.notifications.info(`${name} saved.`);
    } catch (error) {
      console.error(`${MODULE_ID} | Weapon save failed`, error);
      ui.notifications.error("Weapon changes could not be saved. See the console for details.");
    } finally {
      if (saveButton?.isConnected) saveButton.disabled = false;
    }
  }
}

export function openMechWeaponSheet(item) {
  if (!item || item.type !== "weapon") return false;
  return new MechWeaponItemSheet({document:item}).render({force:true});
}
