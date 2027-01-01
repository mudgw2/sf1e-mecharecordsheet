import { createMechSheetClass } from "./mech-sheet.mjs";
import { processMechHpChange } from "./actions.mjs";
import { registerMechComponentDataModel } from "./mech-component-model.mjs";
import { registerActorComponentSync } from "./actor-component-sync.mjs";

const mechHpBeforeUpdate = new Map();

Hooks.once("init", async () => {
  registerMechComponentDataModel();
  Hooks.once("ready", registerActorComponentSync);

  // Give dedicated Mech Component Items the native Goods editor.
  // The native sheet derives its template from Item.type, so override
  // that path without changing the Starfinder system or ordinary Goods.
  const NativeItemSheet = game.sfrpg?.applications?.ItemSheetSFRPG;
  if (!NativeItemSheet) {
    throw new Error("SFRPG Mech Sheet | Native Starfinder Item sheet is unavailable.");
  }

  class MechComponentItemSheet extends NativeItemSheet {
    get template() {
      return "systems/sfrpg/templates/items/goods.hbs";
    }

    async getData(options) {
      const data = await super.getData(options);
      data.cssClass = `${data.cssClass || ""} mech-component-item-sheet`.trim();
      data.itemType = "Mech Component";
      return data;
    }
  }

  foundry.documents.collections.Items.registerSheet(
    "sfrpg-mech-sheet",
    MechComponentItemSheet,
    {
      types: ["sfrpg-mech-sheet.mechComponent"],
      makeDefault: true,
      label: "Mech Component"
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
    // Only the client that initiated the HP update processes its threshold crossing.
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

  // Invoke the factory function to build the sheet class
  const MechVehicleRecordSheet = createMechSheetClass();

  // Register sheet on Actors
  const registerSheet = foundry.documents?.ActorSheetRegistration?.register ?? Actors.registerSheet;
  
  registerSheet.call(Actors, "sfrpg", MechVehicleRecordSheet, {
    types: ["vehicle"],
    label: "Mecha Record Sheet (Tech Revolution)",
    makeDefault: false
  });

  // Starfinder's native Item modifier editor writes directly to its Item document.
  // World compendium source records are locked by design, so guide users to install
  // the component on a Mecha and edit the actor-owned copy instead.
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
          ui.notifications.warn("Mech component compendium entries are protected. Drag the component onto a Mecha first, then edit the installed actor-owned copy.");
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