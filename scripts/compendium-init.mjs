/**
 * Mech Components catalogue migration v5.
 * Reconciles the 93 canonical records while preserving custom compendium entries,
 * unrelated flags, and user-edited document content where the schema permits.
 */
Hooks.once("ready", async () => {
  if (!game.user?.isGM || game.system?.id !== "sfrpg") return;

  const MODULE_ID = "sfrpg-mech-sheet";
  const PACK_NAME = "mech-components";
  const CATALOG_VERSION = 5;
  let pack = null;
  let unlocked = false;
  const journal = [];
  let recordsAdded = 0;
  let recordsUpdated = 0;
  let recordsRetyped = 0;

  const clone = value => foundry.utils.deepClone(value);

  function mergeCanonicalFlags(existingFlags, source) {
    const flags = clone(existingFlags ?? {});
    const namespace = clone(flags[MODULE_ID] ?? {});
    const previous = clone(namespace.mechComponent ?? {});
    const canonical = source.flags[MODULE_ID].mechComponent;

    // Canonical fields win; unknown extension fields and unrelated module flags survive.
    for (const [key, value] of Object.entries(canonical)) previous[key] = clone(value);
    namespace.mechComponent = previous;
    flags[MODULE_ID] = namespace;
    return flags;
  }

  function validateCatalogue(catalogue) {
    if (!Array.isArray(catalogue) || catalogue.length !== 93) {
      throw new Error(`Catalogue validation failed: expected 93 records, received ${catalogue?.length ?? "invalid data"}.`);
    }
    const ids = new Set();
    for (const source of catalogue) {
      const component = source.flags?.[MODULE_ID]?.mechComponent;
      const expectedType = component?.category === "Weapon" ? "weapon" : "goods";
      if (!source._id || ids.has(source._id) || source.type !== expectedType ||
          !component?.componentId || !component?.category ||
          !component.stats || typeof component.stats !== "object" ||
          component.schemaVersion !== 2 || component.componentType !== "mech-component" ||
          component.catalogVersion !== CATALOG_VERSION) {
        throw new Error(`Invalid or duplicate catalogue record: ${source.name ?? source._id ?? "unknown"}.`);
      }
      ids.add(source._id);
    }
  }

  function componentMatches(actual, canonical) {
    if (!actual) return false;
    const requiredKeys = [
      "componentId", "category", "source", "summary", "stats",
      "schemaVersion", "componentType", "slotGroup", "displayType",
      "modifiers", "automationStatus", "catalogVersion"
    ];
    return requiredKeys.every(key =>
      JSON.stringify(actual[key]) === JSON.stringify(canonical[key])
    );
  }

  async function restoreSnapshot(snapshot) {
    await pack.getIndex();
    let current = await pack.getDocument(snapshot._id);
    if (current && current.type !== snapshot.type) {
      await current.delete();
      current = null;
    }
    if (!current) {
      const [restored] = await Item.createDocuments([clone(snapshot)], {
        pack: pack.collection,
        keepId: true
      });
      if (!restored || restored.id !== snapshot._id || restored.type !== snapshot.type) {
        throw new Error(`Could not restore original compendium record ${snapshot.name} (${snapshot._id}).`);
      }
      return;
    }

    // Restore only fields this migration changes, avoiding unrelated document metadata.
    await current.update({
      name: snapshot.name,
      img: snapshot.img,
      "system.description.value": snapshot.system?.description?.value ?? "",
      "flags": clone(snapshot.flags ?? {})
    });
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
        console.error(`SFRPG Mech Sheet | Rollback failed for ${entry.id}.`, error);
      }
    }
    await pack.getIndex();
    return failures;
  }

  try {
    pack = game.packs.get(`world.${PACK_NAME}`);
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

    const response = await fetch(`modules/${MODULE_ID}/data/mech-components.json`);
    if (!response.ok) throw new Error(`Could not load bundled catalogue (${response.status}).`);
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
        throw new Error(`Only ${created.length} of ${missing.length} missing catalogue records were created.`);
      }
    }

    for (const source of catalogue) {
      // New records are already canonical; existing records are reconciled below.
      if (!existingIds.has(source._id)) continue;

      const current = await pack.getDocument(source._id);
      if (!current) throw new Error(`Could not load existing catalogue record ${source._id}.`);
      const preserved = current.toObject();
      const canonicalComponent = source.flags[MODULE_ID].mechComponent;
      const storedComponent = current.flags?.[MODULE_ID]?.mechComponent;

      // Never downgrade a record written by a newer catalogue migration.
      // A stale module script or cached catalogue may run after a newer version
      // has already updated the world compendium.
      if (Number(storedComponent?.catalogVersion) > Number(canonicalComponent.catalogVersion)) {
        continue;
      }

      const flags = mergeCanonicalFlags(preserved.flags, source);

      if (current.type !== source.type) {
        // Item type is immutable. Preserve document identity and user content while
        // refreshing canonical module metadata and supplying native schema defaults.
        const replacement = clone(source);
        replacement._id = current.id;
        replacement.name = preserved.name || source.name;
        replacement.img = preserved.img || source.img;
        replacement.folder = preserved.folder ?? source.folder ?? null;
        replacement.sort = preserved.sort ?? source.sort ?? 0;
        replacement.flags = flags;
        replacement.system = foundry.utils.mergeObject(
          clone(source.system ?? {}),
          clone(preserved.system ?? {}),
          { inplace: false, overwrite: true }
        );

        // Journal before the first destructive operation so later failures can roll back.
        journal.push({ kind: "snapshot", id: source._id, snapshot: preserved });
        await current.delete();
        const [created] = await Item.createDocuments([replacement], {
          pack: pack.collection,
          keepId: true
        });
        if (!created || created.id !== source._id || created.type !== source.type) {
          throw new Error(`Could not recreate ${source.name} as ${source.type}.`);
        }
        recordsRetyped++;
        continue;
      }

      const needsRefresh =
        Number(current.flags?.[MODULE_ID]?.mechComponent?.catalogVersion) < CATALOG_VERSION ||
        !componentMatches(current.flags?.[MODULE_ID]?.mechComponent, canonicalComponent);

      if (needsRefresh) {
        journal.push({ kind: "snapshot", id: source._id, snapshot: preserved });
        await current.update({
          name: source.name,
          img: source.img,
          "system.description.value": source.system?.description?.value ?? "",
          "flags": flags
        });
        recordsUpdated++;
      }
    }

    await pack.getIndex();
    const missingCanonical = catalogue.filter(source => !pack.index.has(source._id));
    if (missingCanonical.length) {
      throw new Error(`Migration incomplete: ${missingCanonical.length} canonical records are missing.`);
    }

    // Verify every canonical entry after all writes, not just that its ID exists.
    for (const source of catalogue) {
      const item = await pack.getDocument(source._id);
      const canonicalComponent = source.flags[MODULE_ID].mechComponent;
      const storedComponent = item?.flags?.[MODULE_ID]?.mechComponent;
      const newerCatalogueRecord = Number(storedComponent?.catalogVersion) > Number(canonicalComponent.catalogVersion);
      if (!item || (!newerCatalogueRecord && (item.type !== source.type ||
          !componentMatches(storedComponent, canonicalComponent)))) {
        throw new Error(`Post-migration verification failed for ${source.name} (${source._id}).`);
      }
    }

    await pack.configure({ locked: true });
    unlocked = false;

    const customCount = pack.index.size - catalogue.length;
    console.log(
      `SFRPG Mech Sheet | Catalogue v${CATALOG_VERSION} verified: ${catalogue.length} canonical entries; ${recordsAdded} added, ${recordsUpdated} refreshed, ${recordsRetyped} retyped; ${customCount} custom entries preserved.`
    );
    if (recordsAdded || recordsUpdated || recordsRetyped) {
      ui.notifications.info(
        `Mech Components catalogue updated: ${recordsAdded} added, ${recordsUpdated} refreshed, ${recordsRetyped} retyped.`
      );
    }
  } catch (error) {
    console.error("SFRPG Mech Sheet | Mech Components catalogue migration failed.", error);
    if (pack && journal.length) {
      const failures = await rollback();
      if (failures.length) {
        ui.notifications.error(
          `Mech Components migration failed. Rollback also had ${failures.length} failure(s); inspect the console immediately.`
        );
      } else {
        ui.notifications.warn("Mech Components migration failed; changes made during this run were rolled back.");
      }
    }
    ui.notifications.error(`Mech Components catalogue update failed: ${error.message}`);
  } finally {
    if (pack && unlocked) {
      try {
        await pack.configure({ locked: true });
      } catch (lockError) {
        console.error("SFRPG Mech Sheet | Could not relock Mech Components pack.", lockError);
        ui.notifications.error("Could not relock the Mech Components compendium. Check the console.");
      }
    }
  }
});
