import { MECH_WEAPON_DAMAGE, getMechWeaponDamage } from "./mech-weapon-damage.mjs";
import { applyMechSheetTheme } from "./mech-themes.mjs";

const MODULE_ID = "sfrpg-mech-sheet";
const TEMPLATE = `modules/${MODULE_ID}/templates/mech-weapon-sheet.hbs`;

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
  const actorStrengthModifier = Number(item.parent?.getFlag?.(MODULE_ID, "mechData")?.strMod) || 0;
  return { component, reference, stats, category, level, slotTypes, actorTier, actorStrengthModifier };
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
    const { stats, reference, category, level, slotTypes, actorTier, actorStrengthModifier } = readWeapon(this.item);
    const description = this.item.system?.description?.value ?? "";
    context.weapon = {
      name: this.item.name, img: this.item.img, description, level, category,
      categoryLabel: category[0].toUpperCase() + category.slice(1),
      weaponTypeLabel: String(stats.weaponType ?? stats.type ?? "ranged").replace(/\b\w/g, c => c.toUpperCase()),
      damageType: String(stats.damageType ?? "A"),
      weaponType: String(stats.weaponType ?? stats.type ?? "ranged").toLowerCase(),
      range: stats.range ?? "", critical: stats.critical ?? "", capacity: stats.capacity ?? "",
      usage: stats.usage ?? "", slots: stats.slotCount ?? stats.slotsRequired ?? (Number.parseInt(stats.slots, 10) || 1),
      multiplier: Number(stats.mpCostMultiplier ?? stats.mpCostPerTier ?? String(stats.cost ?? "2").match(/[\d.]+/)?.[0] ?? 2),
      special: stats.special ?? "", modifiers: reference.modifiersText ?? "",
      slotTypes, mechTier: actorTier || 0, strengthModifier: actorStrengthModifier,
      damagePreview: actorTier ? getMechWeaponDamage(stats, reference, actorTier, actorStrengthModifier).formula : (MECH_WEAPON_DAMAGE[level]?.[category] ?? "—")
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
    if (!root) return;
    applyMechSheetTheme(this, this.item);
    if (root.dataset.mechWeaponBound === "true") return;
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
      if (preview) {
        const tier = Number(preview.dataset.mechTier) || 0;
        const strength = Number(preview.dataset.strengthModifier) || 0;
        const weaponType = root.querySelector('[name="weaponType"]')?.value ?? "ranged";
        const baseDice = MECH_WEAPON_DAMAGE[level]?.[category] ?? null;
        const formula = tier ? getMechWeaponDamage({ level, damageCategory: category, weaponType }, { weaponLevel: level }, tier, strength).formula : baseDice;
        preview.textContent = formula ?? "—";
      }
    };
    root.querySelector("[name='weaponLevel']")?.addEventListener("input", refreshDamage);
    root.querySelector("[name='damageCategory']")?.addEventListener("change", refreshDamage);
    root.querySelector("[name='weaponType']")?.addEventListener("change", refreshDamage);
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
    const actorTier = Number(this.item.parent?.getFlag?.(MODULE_ID, "mechData")?.tier);
    if (Number.isInteger(actorTier) && actorTier >= 1 && actorTier <= 20 && level > actorTier + 1) {
      ui.notifications.warn(`A tier ${actorTier} Mecha cannot use a weapon above level ${actorTier + 1}.`);
      return;
    }
    const slotTypes = [...root.querySelectorAll('[name="slotTypes"]:checked')].map(input => input.value.toLowerCase()).filter(v => SLOT_TYPES.includes(v));
    if (!name || !Number.isInteger(level) || level < 1 || level > 20 || !Number.isInteger(slots) || slots < 1 || slots > 4
      || !slotTypes.length || !Number.isFinite(multiplier) || multiplier < 0) {
      ui.notifications.warn("Check the weapon name, level (1–20), slot count (1–4), allowed locations and MP multiplier."); return;
    }
    const {component, reference, stats} = readWeapon(this.item);
    const category = value("damageCategory");
    if (!MECH_WEAPON_DAMAGE[level]?.[category]) { ui.notifications.warn("Choose a valid damage category."); return; }
    const slotSummary = `${slots} (${slotTypes.join(", ")})`;
    const nextStats = {
      ...stats, type:value("weaponType"), weaponType:value("weaponType"), level, weaponLevel:level,
      damage:category, damageCategory:category, damageType:value("damageType"), range:value("range").trim(),
      critical:value("critical").trim(),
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
    const nextComponent = component ?? {
      category: "Weapon",
      componentId: `custom-mech-weapon-${this.item.id}`,
      componentType: "mech-weapon",
      schemaVersion: 2
    };
    nextComponent.category = "Weapon";
    nextComponent.componentType = "mech-weapon";
    nextComponent.schemaVersion = 2;
    nextComponent.stats = nextStats;
    foundry.utils.setProperty(update, `flags.${MODULE_ID}.mechComponent`, nextComponent);
    const description = root.querySelector("[data-description-editor]");
    if (description) foundry.utils.setProperty(update, "system.description.value", description.innerHTML);
    const saveButton = root.querySelector("[data-action='save-weapon']");
    if (saveButton?.disabled) return;
    if (saveButton) saveButton.disabled = true;
    try {
      await this.item.update(update);

      // A weapon drafted from a Mecha is actor-owned. Saving it should also
      // publish a reusable catalogue Item in the world Items directory.
      // Existing world catalogue entries are updated in place instead.
      if (this.item.parent) {
        const folders = [...game.folders]
          .filter(folder => folder.type === "Item")
          .sort((a, b) => a.name.localeCompare(b.name));
        const folderOptions = ['<option value="">Items root</option>', ...folders.map(folder =>
          `<option value="${foundry.utils.escapeHTML(folder.id)}">${foundry.utils.escapeHTML(folder.name)}</option>`
        )].join("");
        const DialogV2 = foundry.applications?.api?.DialogV2;
        let folder = "";
        if (DialogV2?.input) {
          const choice = await DialogV2.input({
            window: { title: "Save Mech Weapon to Items" },
            content: `<form><div class="form-group"><label>Destination folder</label><select name="folder" style="width:100%">${folderOptions}</select><p class="hint">Choose Items root to save without a folder.</p></div></form>`,
            ok: { label: "Save to Items" },
            rejectClose: false
          });
          if (choice === null || choice === false) {
            ui.notifications.info("Weapon changes saved on the Mecha; world catalogue save cancelled.");
            return;
          }
          folder = choice?.folder ?? "";
        }
        const worldSource = this.item.toObject();
        delete worldSource._id;
        worldSource.type = "sfrpg-mech-sheet.mechWeapon";
        worldSource.folder = folder || null;
        const worldFlags = foundry.utils.deepClone(worldSource.flags?.[MODULE_ID] ?? {});
        worldFlags.mechComponent = foundry.utils.deepClone(nextComponent);
        worldFlags.weaponReference = {
          ...(worldFlags.weaponReference ?? {}),
          weaponLevel: level,
          editedStats: foundry.utils.deepClone(nextStats),
          modifiersText: value("modifiers"),
          sourceKind: "world-catalogue"
        };
        foundry.utils.setProperty(worldSource, `flags.${MODULE_ID}`, worldFlags);
        const existingUuid = this.item.getFlag(MODULE_ID, "worldCatalogueItemUuid");
        const existingWorldItem = existingUuid ? await fromUuid(existingUuid).catch(() => null) : null;
        let savedWorldItem;
        if (existingWorldItem && !existingWorldItem.parent) {
          await existingWorldItem.update({ ...worldSource, _id: existingWorldItem.id });
          savedWorldItem = existingWorldItem;
        } else {
          savedWorldItem = await Item.create(worldSource);
        }
        if (!savedWorldItem) throw new Error("Foundry did not create the world Mech Weapon Item.");
        await this.item.setFlag(MODULE_ID, "worldCatalogueItemUuid", savedWorldItem.uuid);
        ui.notifications.info(`${name} saved to Items${folder ? " folder" : " root"}.`);
      } else {
        ui.notifications.info(`${name} saved.`);
      }
    } catch (error) {
      console.error(`${MODULE_ID} | Weapon save failed`, error);
      ui.notifications.error("Weapon changes could not be saved. See the console for details.");
    } finally {
      if (saveButton?.isConnected) saveButton.disabled = false;
    }
  }
}

export function openMechWeaponSheet(item) {
  if (!item || !["weapon", "sfrpg-mech-sheet.mechWeapon"].includes(item.type)) return false;
  return new MechWeaponItemSheet({document:item}).render({force:true});
}
