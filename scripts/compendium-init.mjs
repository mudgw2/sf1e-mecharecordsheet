/**
 * Mech Components catalogue migration v3.
 * Adds the ten Tech Revolution power cores and five missing upgrades, refreshes
 * readable component-stat tables, and preserves user-created pack entries.
 * Native Starfinder item type remains goods; actor-owned items are not touched.
 */
Hooks.once("ready", async () => {
  if (!game.user?.isGM || game.system?.id !== "sfrpg") return;
  const MODULE_ID = "sfrpg-mech-sheet";
  const PACK_NAME = "mech-components";
  const CATALOG_VERSION = 4;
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
      if (!source._id || ids.has(source._id) || source.type !== "goods" || !component?.componentId || !component?.category || !component?.stats || component.catalogVersion !== CATALOG_VERSION) throw new Error(`Invalid or duplicate catalogue record: ${source.name ?? source._id ?? "unknown"}.`);
      ids.add(source._id);
    }
    await pack.configure({ locked: false }); unlocked = true; await pack.getIndex();
    const existingIds = new Set(pack.index.keys());
    const missing = catalogue.filter(source => !existingIds.has(source._id));
    const existing = catalogue.filter(source => existingIds.has(source._id));
    let recordsAdded = 0; let recordsUpdated = 0;
    if (missing.length) { const created = await Item.createDocuments(missing, { pack: pack.collection, keepId: true }); recordsAdded = created.length; }
    for (const source of existing) {
      const current = await pack.getDocument(source._id); if (!current) continue;
      const currentComponent = current.flags?.[MODULE_ID]?.mechComponent ?? {};
      if (Number(currentComponent.catalogVersion) >= CATALOG_VERSION) continue;
      await current.update({ name: source.name, img: source.img, "system.description.value": source.system?.description?.value ?? "", "flags.sfrpg-mech-sheet.mechComponent": foundry.utils.deepClone(source.flags[MODULE_ID].mechComponent) });
      recordsUpdated++;
    }
    await pack.getIndex();
    const missingCanonical = catalogue.filter(source => !pack.index.has(source._id));
    if (missingCanonical.length) throw new Error(`Migration incomplete: ${missingCanonical.length} canonical records are missing.`);
    await pack.configure({ locked: true }); unlocked = false;
    console.log(`SFRPG Mech Sheet | Catalogue v${CATALOG_VERSION}: ${catalogue.length} canonical entries; ${recordsAdded} added, ${recordsUpdated} updated; ${pack.index.size - catalogue.length} custom entries preserved.`);
    if (recordsAdded || recordsUpdated) ui.notifications.info(`Mech Components catalogue updated: ${recordsAdded} added, ${recordsUpdated} refreshed.`);
  } catch (error) { console.error("SFRPG Mech Sheet | Mech Components catalogue migration failed", error); ui.notifications.error(`Mech Components catalogue update failed: ${error.message}`); }
  finally { if (pack && unlocked) { try { await pack.configure({ locked: true }); } catch (lockError) { console.error("SFRPG Mech Sheet | Could not relock Mech Components pack", lockError); } } }
});
