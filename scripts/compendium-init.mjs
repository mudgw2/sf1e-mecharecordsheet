/**
 * Mech Components catalogue migration v5.
 * Migrates the 14 canonical Mech weapon records to native Starfinder weapon Items.
 * All other canonical components remain goods; custom pack entries and actor items are preserved.
 */
Hooks.once("ready", async () => {
  if (!game.user?.isGM || game.system?.id !== "sfrpg") return;
  const MODULE_ID = "sfrpg-mech-sheet";
  const PACK_NAME = "mech-components";
  const CATALOG_VERSION = 5;
  let pack = null; let unlocked = false;
  try {
    pack = game.packs.get(`world.${PACK_NAME}`);
    if (!pack) pack = await foundry.documents.collections.CompendiumCollection.createCompendium({ name: PACK_NAME, label: "Mech Components", type: "Item", package: "world", system: "sfrpg", ownership: { PLAYER: "OBSERVER", ASSISTANT: "OWNER", GAMEMASTER: "OWNER" } });
    if (!pack || pack.documentName !== "Item") throw new Error("The Mech Components pack could not be opened as an Item compendium.");
    const response = await fetch(`modules/${MODULE_ID}/data/mech-components.json`);
    if (!response.ok) throw new Error(`Could not load bundled catalogue (${response.status}).`);
    const catalogue = await response.json();
    if (!Array.isArray(catalogue) || catalogue.length !== 93) throw new Error(`Catalogue validation failed: expected 93 records, received ${catalogue?.length ?? "invalid data"}.`);
    const ids = new Set();
    for (const source of catalogue) {
      const component = source.flags?.[MODULE_ID]?.mechComponent;
      if (!source._id || ids.has(source._id) || source.type !== (component?.category === "Weapon" ? "weapon" : "goods") || !component?.componentId || !component?.category || !component?.stats || component.catalogVersion !== CATALOG_VERSION) throw new Error(`Invalid or duplicate catalogue record: ${source.name ?? source._id ?? "unknown"}.`);
      ids.add(source._id);
    }
    await pack.configure({ locked: false }); unlocked = true; await pack.getIndex();
    const existingIds = new Set(pack.index.keys());
    const missing = catalogue.filter(source => !existingIds.has(source._id));
    const existing = catalogue.filter(source => existingIds.has(source._id));
    let recordsAdded = 0; let recordsUpdated = 0; let recordsRetyped = 0;
    if (missing.length) { const created = await Item.createDocuments(missing, { pack: pack.collection, keepId: true }); recordsAdded = created.length; }
    for (const source of existing) {
      const current = await pack.getDocument(source._id); if (!current) continue;
      const currentComponent = current.flags?.[MODULE_ID]?.mechComponent ?? {};
      if (Number(currentComponent.catalogVersion) >= CATALOG_VERSION && current.type === source.type) continue;
      if (current.type !== source.type) {
        // Item type is immutable in Foundry's document model. Recreate only this
        // canonical entry, retaining its ID and user-edited metadata/content.
        const preserved = current.toObject();
        const replacement = foundry.utils.deepClone(source);
        replacement._id = current.id;
        replacement.name = preserved.name || source.name;
        replacement.img = preserved.img || source.img;
        replacement.folder = preserved.folder ?? source.folder ?? null;
        replacement.sort = preserved.sort ?? source.sort ?? 0;
        replacement.flags = foundry.utils.deepClone(preserved.flags ?? source.flags ?? {});
        const preservedMechComponent = replacement.flags?.[MODULE_ID]?.mechComponent;
        if (preservedMechComponent) preservedMechComponent.catalogVersion = CATALOG_VERSION;
        // Keep every existing system field/value from the old Goods document,
        // while supplying native weapon-schema defaults for fields it lacked.
        replacement.system = foundry.utils.mergeObject(
          foundry.utils.deepClone(source.system ?? {}),
          foundry.utils.deepClone(preserved.system ?? {}),
          { inplace: false }
        );
        await current.delete();
        try {
          const [created] = await Item.createDocuments([replacement], { pack: pack.collection, keepId: true });
          if (!created || created.id !== source._id || created.type !== source.type) throw new Error(`Could not recreate ${source.name} as ${source.type}.`);
          recordsRetyped++;
        } catch (conversionError) {
          // Restore the original record if the type conversion fails.
          await pack.getIndex();
          if (!pack.index.has(source._id)) await Item.createDocuments([preserved], { pack: pack.collection, keepId: true });
          throw conversionError;
        }
        continue;
      }
      await current.update({ name: source.name, img: source.img, "system.description.value": source.system?.description?.value ?? "", "flags.sfrpg-mech-sheet.mechComponent": foundry.utils.deepClone(source.flags[MODULE_ID].mechComponent) });
      recordsUpdated++;
    }
    await pack.getIndex();
    const missingCanonical = catalogue.filter(source => !pack.index.has(source._id));
    if (missingCanonical.length) throw new Error(`Migration incomplete: ${missingCanonical.length} canonical records are missing.`);
    await pack.configure({ locked: true }); unlocked = false;
    console.log(`SFRPG Mech Sheet | Catalogue v${CATALOG_VERSION}: ${catalogue.length} canonical entries; ${recordsAdded} added, ${recordsUpdated} updated; ${pack.index.size - catalogue.length} custom entries preserved.`);
    if (recordsAdded || recordsUpdated || recordsRetyped) ui.notifications.info(`Mech Components catalogue updated: ${recordsAdded} added, ${recordsUpdated} refreshed.`);
  } catch (error) { console.error("SFRPG Mech Sheet | Mech Components catalogue migration failed", error); ui.notifications.error(`Mech Components catalogue update failed: ${error.message}`); }
  finally { if (pack && unlocked) { try { await pack.configure({ locked: true }); } catch (lockError) { console.error("SFRPG Mech Sheet | Could not relock Mech Components pack", lockError); } } }
});
