/**
 * Mech Components catalogue migration v8.
 * Reconciles canonical v8 records and safely migrates Goods components to the
 * dedicated Mech Component subtype without deleting/recreating existing Items.
 */
Hooks.once("ready", async () => {
  if (!game.user?.isGM || game.system?.id !== "sfrpg") return;

  const MODULE_ID = "sfrpg-mech-sheet";
  const COMPONENT_TYPE = MODULE_ID + ".mechComponent";
  const PACK_NAME = "mech-components";
  const CATALOG_VERSION = 8;
  let pack = null;
  let unlocked = false;
  const journal = [];
  let recordsAdded = 0;
  let recordsUpdated = 0;
  let recordsRetyped = 0;

  const clone = value => foundry.utils.deepClone(value);
  const forcedSystem = value => foundry.data.operators.ForcedReplacement.create(clone(value ?? {}));

  function stableStringify(value) {
    if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
    if (value && typeof value === "object") {
      return "{" + Object.keys(value).sort().map(key =>
        JSON.stringify(key) + ":" + stableStringify(value[key])
      ).join(",") + "}";
    }
    return JSON.stringify(value);
  }

  function mergeCanonicalFlags(existingFlags, source) {
    const flags = clone(existingFlags ?? {});
    const namespace = clone(flags[MODULE_ID] ?? {});
    for (const [key, value] of Object.entries(source.flags?.[MODULE_ID] ?? {})) {
      namespace[key] = clone(value);
    }
    flags[MODULE_ID] = namespace;
    return flags;
  }

  function mergeCanonicalSystem(sourceSystem, preservedSystem) {
    const merged = foundry.utils.mergeObject(
      clone(sourceSystem ?? {}),
      clone(preservedSystem ?? {}),
      { inplace: false, overwrite: true }
    );
    if (sourceSystem?.description &&
        Object.prototype.hasOwnProperty.call(sourceSystem.description, "value")) {
      merged.description ??= {};
      merged.description.value = clone(sourceSystem.description.value);
    }
    // Canonical component data is authoritative; do not let blank model defaults
    // from existing compendium documents overwrite the structured catalogue data.
    if (sourceSystem?.mechComponent) {
      merged.mechComponent = clone(sourceSystem.mechComponent);
    }
    return merged;
  }

  function validateCatalogue(catalogue) {
    if (!Array.isArray(catalogue) || catalogue.length !== 93) {
      throw new Error("Catalogue validation failed: expected 93 records, received " +
        (catalogue?.length ?? "invalid data") + ".");
    }
    const ids = new Set();
    for (const source of catalogue) {
      const component = source.flags?.[MODULE_ID]?.mechComponent;
      const expectedType = component?.category === "Weapon" ? "weapon" : COMPONENT_TYPE;
      const expectedSchema = expectedType === "weapon" ? 3 : 2;
      const structured = source.system?.mechComponent;
      if (!source._id || ids.has(source._id) || source.type !== expectedType ||
          !component?.componentId || !component?.category ||
          !component.stats || typeof component.stats !== "object" ||
          component.schemaVersion !== expectedSchema ||
          component.componentType !== "mech-component" ||
          component.catalogVersion !== CATALOG_VERSION ||
          (expectedType === COMPONENT_TYPE &&
            (!structured || structured.schemaVersion !== 1 ||
             structured.category !== component.category ||
             !structured.details || typeof structured.details !== "object" ||
             stableStringify(structured.stats) !== stableStringify(component.stats)))) {
        throw new Error("Invalid or duplicate catalogue record: " +
          (source.name ?? source._id ?? "unknown") + ".");
      }
      if (expectedType === "weapon" &&
          source.flags?.[MODULE_ID]?.mechWeapon?.schemaVersion !== 1) {
        throw new Error("Weapon record is missing Mech Weapon metadata: " + source._id);
      }
      ids.add(source._id);
    }
  }

  function moduleFlagsMatch(actualFlags, sourceFlags) {
    const actual = actualFlags?.[MODULE_ID] ?? {};
    const canonical = sourceFlags?.[MODULE_ID] ?? {};
    return Object.entries(canonical).every(([key, value]) =>
      stableStringify(actual[key]) === stableStringify(value)
    );
  }

  async function restoreSnapshot(snapshot) {
    await pack.getIndex();
    const current = await pack.getDocument(snapshot._id);
    if (!current) {
      const [restored] = await Item.createDocuments([clone(snapshot)], {
        pack: pack.collection,
        keepId: true
      });
      if (!restored || restored.id !== snapshot._id || restored.type !== snapshot.type) {
        throw new Error("Could not restore original compendium record " +
          snapshot.name + " (" + snapshot._id + ").");
      }
      return;
    }

    const updateData = {
      name: snapshot.name,
      img: snapshot.img,
      folder: snapshot.folder ?? null,
      sort: snapshot.sort ?? 0,
      system: forcedSystem(snapshot.system),
      effects: clone(snapshot.effects ?? []),
      flags: forcedSystem(snapshot.flags ?? {})
    };
    if (current.type !== snapshot.type) updateData.type = snapshot.type;
    await current.update(updateData);
    if (current.type !== snapshot.type) {
      throw new Error("Rollback restored the wrong Item type for " + snapshot._id);
    }
  }

  async function rollback() {
    const failures = [];
    for (const entry of [...journal].reverse()) {
      try {
        if (entry.kind === "added") {
          await pack.getIndex();
          const created = await pack.getDocument(entry.id);
          if (created) await created.delete();
        } else {
          await restoreSnapshot(entry.snapshot);
        }
      } catch (error) {
        failures.push({ id: entry.id, error });
        console.error("SFRPG Mech Sheet | Rollback failed for " + entry.id + ".", error);
      }
    }
    await pack.getIndex();
    return failures;
  }

  try {
    pack = game.packs.get("world." + PACK_NAME);
    if (!pack) {
      pack = await foundry.documents.collections.CompendiumCollection.createCompendium({
        name: PACK_NAME,
        label: "Mech Components",
        type: "Item",
        package: "world",
        system: "sfrpg",
        ownership: { PLAYER: "OBSERVER", ASSISTANT: "OWNER", GAMEMASTER: "OWNER" }
      });
    }
    if (!pack || pack.documentName !== "Item") {
      throw new Error("The Mech Components pack could not be opened as an Item compendium.");
    }

    const response = await fetch("modules/" + MODULE_ID + "/data/mech-components.json");
    if (!response.ok) throw new Error("Could not load bundled catalogue (" + response.status + ").");
    const catalogue = await response.json();
    validateCatalogue(catalogue);

    await pack.configure({ locked: false });
    unlocked = true;
    await pack.getIndex();

    const existingIds = new Set(pack.index.keys());
    const missing = catalogue.filter(source => !existingIds.has(source._id));
    if (missing.length) {
      const created = await Item.createDocuments(missing, {
        pack: pack.collection,
        keepId: true
      });
      for (const item of created) journal.push({ kind: "added", id: item.id });
      recordsAdded = created.length;
      if (created.length !== missing.length) {
        throw new Error("Only " + created.length + " of " + missing.length +
          " missing catalogue records were created.");
      }
    }

    for (const source of catalogue) {
      if (!existingIds.has(source._id)) continue;
      const current = await pack.getDocument(source._id);
      if (!current) throw new Error("Could not load existing catalogue record " + source._id + ".");

      const preserved = current.toObject();
      const storedComponent = current.flags?.[MODULE_ID]?.mechComponent;
      if (Number(storedComponent?.catalogVersion) > CATALOG_VERSION) continue;

      const flags = mergeCanonicalFlags(preserved.flags, source);
      const system = mergeCanonicalSystem(source.system, preserved.system);
      const typeChanged = current.type !== source.type;
      const needsRefresh = typeChanged ||
        current.name !== source.name ||
        current.img !== source.img ||
        stableStringify(system) !== stableStringify(preserved.system ?? {}) ||
        !moduleFlagsMatch(preserved.flags, source.flags);

      if (!needsRefresh) continue;
      journal.push({ kind: "snapshot", id: source._id, snapshot: preserved });

      const updateData = {
        name: source.name,
        img: source.img,
        folder: preserved.folder ?? source.folder ?? null,
        sort: preserved.sort ?? source.sort ?? 0,
        system: forcedSystem(system),
        flags: forcedSystem(flags)
      };
      if (typeChanged) updateData.type = source.type;

      await current.update(updateData);
      if (current.id !== source._id || current.type !== source.type) {
        throw new Error("Could not update " + source.name + " to canonical type " + source.type + ".");
      }
      if (typeChanged) recordsRetyped++;
      else recordsUpdated++;
    }

    await pack.getIndex();
    const missingCanonical = catalogue.filter(source => !pack.index.has(source._id));
    if (missingCanonical.length) {
      throw new Error("Migration incomplete: " + missingCanonical.length + " canonical records are missing.");
    }

    for (const source of catalogue) {
      const item = await pack.getDocument(source._id);
      const storedComponent = item?.flags?.[MODULE_ID]?.mechComponent;
      const newer = Number(storedComponent?.catalogVersion) > CATALOG_VERSION;
      const structured = item?.system?.mechComponent;
      const structuredMismatch = source.type === COMPONENT_TYPE &&
        (!structured || structured.category !== source.system.mechComponent.category ||
         stableStringify(structured.stats) !== stableStringify(source.system.mechComponent.stats) ||
         stableStringify(structured.details) !== stableStringify(source.system.mechComponent.details));
      if (!item || (!newer &&
          (item.type !== source.type || !moduleFlagsMatch(item.flags, source.flags) || structuredMismatch))) {
        throw new Error("Post-migration verification failed for " +
          source.name + " (" + source._id + ").");
      }
    }

    await pack.configure({ locked: true });
    unlocked = false;
    const customCount = pack.index.size - catalogue.length;
    console.log("SFRPG Mech Sheet | Catalogue v" + CATALOG_VERSION +
      " verified: " + catalogue.length + " canonical entries; " +
      recordsAdded + " added, " + recordsUpdated + " refreshed, " +
      recordsRetyped + " retyped; " + customCount + " custom entries preserved.");

    if (recordsAdded || recordsUpdated || recordsRetyped) {
      ui.notifications.info("Mech Components catalogue updated: " +
        recordsAdded + " added, " + recordsUpdated + " refreshed, " +
        recordsRetyped + " retyped.");
    }
  } catch (error) {
    console.error("SFRPG Mech Sheet | Mech Components catalogue migration failed.", error);
    if (pack && journal.length) {
      const failures = await rollback();
      if (failures.length) {
        ui.notifications.error("Mech Components migration failed. Rollback also had " +
          failures.length + " failure(s); inspect the console immediately.");
      } else {
        ui.notifications.warn("Mech Components migration failed; changes made during this run were rolled back.");
      }
    }
    ui.notifications.error("Mech Components catalogue update failed: " + error.message);
  } finally {
    if (pack && unlocked) {
      try {
        await pack.configure({ locked: true });
      } catch (lockError) {
        console.error("SFRPG Mech Sheet | Could not relock Mech Components compendium.", lockError);
        ui.notifications.error("Could not relock the Mech Components compendium. Check the console.");
      }
    }
  }
});
