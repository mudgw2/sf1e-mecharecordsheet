import { createMechSheetClass } from "./mech-sheet.mjs";
import { processMechHpChange } from "./actions.mjs";
import { registerMechComponentDataModel } from "./mech-component-model.mjs";
import { registerMechWeaponDataModel } from "./mech-weapon-model.mjs";
import { MechWeaponItemSheet } from "./mech-weapon-sheet.mjs";
import { createMechComponentItemSheetClass } from "./mech-component-sheet.mjs";
import { registerActorComponentSync } from "./actor-component-sync.mjs";
import { MECH_SHEET_THEMES } from "./mech-themes.mjs";

const mechHpBeforeUpdate = new Map();

Hooks.once("init", async () => {
  registerMechComponentDataModel();
  registerMechWeaponDataModel();
  Hooks.once("ready", registerActorComponentSync);

  // Dedicated Mech Component sheet; retain the native Goods-derived base model
  // for compatibility while storing all Mech-specific statistics in its own schema.
  const NativeItemSheet = game.sfrpg?.applications?.ItemSheetSFRPG;
  if (!NativeItemSheet) {
    throw new Error("SFRPG Mech Sheet | Native Starfinder Item sheet is unavailable.");
  }
  const MechComponentItemSheet = createMechComponentItemSheetClass(NativeItemSheet);
  foundry.documents.collections.Items.registerSheet(
    "sfrpg-mech-sheet",
    MechComponentItemSheet,
    {
      types: ["sfrpg-mech-sheet.mechComponent"],
      makeDefault: true,
      label: "Mech Component",
      themes: MECH_SHEET_THEMES
    }
  );
  foundry.documents.collections.Items.registerSheet(
    "sfrpg-mech-sheet",
    MechWeaponItemSheet,
    {
      types: ["sfrpg-mech-sheet.mechWeapon"],
      makeDefault: true,
      label: "Mech Weapon",
      themes: MECH_SHEET_THEMES
    }
  );
  Hooks.on("preUpdateActor", (actor, changes) => {
    const hpChanged = foundry.utils.getProperty(changes, "system.attributes.hp.value") !== undefined
      || changes?.system?.attributes?.hp?.value !== undefined;
    if (hpChanged && actor.type === "vehicle") {
      mechHpBeforeUpdate.set(actor.uuid, Number(foundry.utils.getProperty(actor.system, "attributes.hp.value")) || 0);
    }
  });
  Hooks.on("updateActor", async (actor, changes, options, userId) => {
    if (actor.type !== "vehicle" || !actor.getFlag("sfrpg-mech-sheet", "mechData")) return;
    if (userId && userId !== game.user.id) return;
    const changed = foundry.utils.getProperty(changes, "system.attributes.hp.value") !== undefined
      || changes?.system?.attributes?.hp?.value !== undefined;
    if (!changed) return;
    const previous = mechHpBeforeUpdate.get(actor.uuid);
    mechHpBeforeUpdate.delete(actor.uuid);
    if (previous === undefined) return;
    const current = Number(foundry.utils.getProperty(actor.system, "attributes.hp.value")) || 0;
    try {
      await processMechHpChange(actor, previous, current);
    } catch (error) {
      console.error("SFRPG Mech Sheet | Failed to process HP threshold/system failure.", error);
    }
  });
  console.log("SFRPG Mech Sheet | Initializing...");

  const templatePaths = [
    "modules/sfrpg-mech-sheet/templates/header.hbs",
    "modules/sfrpg-mech-sheet/templates/mech-sheet.hbs",
    "modules/sfrpg-mech-sheet/templates/tab-details.hbs",
    "modules/sfrpg-mech-sheet/templates/tab-crew.hbs",
    "modules/sfrpg-mech-sheet/templates/tab-systems.hbs",
    "modules/sfrpg-mech-sheet/templates/tab-weapons.hbs",
    "modules/sfrpg-mech-sheet/templates/tab-failures.hbs",
    "modules/sfrpg-mech-sheet/templates/tab-notes.hbs"
  ];

  await loadTemplates(templatePaths);
  const MechVehicleRecordSheet = createMechSheetClass();
  foundry.applications.apps.DocumentSheetConfig.registerSheet(
    foundry.documents.Actor,
    "sfrpg-mech-sheet",
    MechVehicleRecordSheet,
    {
      types: ["vehicle"],
      label: "Mech Record Sheet (Tech Revolution)",
      makeDefault: false,
      themes: MECH_SHEET_THEMES
    }
  );

  Hooks.once("ready", () => {
    const ItemSheetClass = game.sfrpg?.applications?.ItemSheetSFRPG;
    const prototype = ItemSheetClass?.prototype;
    if (!prototype || prototype._mechCompendiumModifierGuardInstalled) return;

    const guardedHandlers = [
      "_onModifierCreate",
      "_onModifierEdit",
      "_onModifierDelete",
      "_onToggleModifierEnabled"
    ];
    for (const handlerName of guardedHandlers) {
      const original = prototype[handlerName];
      if (typeof original !== "function") continue;
      prototype[handlerName] = function(event, ...args) {
        if (this.item?.pack) {
          event?.preventDefault?.();
          event?.stopPropagation?.();
          ui.notifications.warn("Mech component compendium entries are protected. Drag the component onto a Mech first, then edit the installed actor-owned copy.");
          return false;
        }
        return original.call(this, event, ...args);
      };
    }
    Object.defineProperty(prototype, "_mechCompendiumModifierGuardInstalled", {
      value: true,
      configurable: false,
      enumerable: false
    });
  });
});
