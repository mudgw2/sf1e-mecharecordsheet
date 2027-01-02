const MODULE_ID = "sfrpg-mech-sheet";
const COMPONENT_TYPE = `${MODULE_ID}.mechComponent`;
const PACK_ID = "world.mech-components";
const CATALOG_VERSION = 7;

let latestPlan = null;

function clone(value) {
  return foundry.utils.deepClone(value);
}

function stableStringify(value) {
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key =>
      JSON.stringify(key) + ":" + stableStringify(value[key])
    ).join(",") + "}";
  }
  return JSON.stringify(value);
}

// Canonical fields win; actor-only extension keys are retained recursively.
// Canonical arrays replace old arrays so removed/changed catalogue selections do
// not linger, while unknown object keys remain available to actor-side extensions.
function mergeDefinition(canonical, actorDefinition) {
  if (Array.isArray(canonical)) return clone(canonical);
  if (!canonical || typeof canonical !== "object") return clone(canonical);
  const existing = actorDefinition && typeof actorDefinition === "object" && !Array.isArray(actorDefinition)
    ? actorDefinition : {};
  const merged = {};
  for (const [key, value] of Object.entries(canonical)) {
    merged[key] = Object.prototype.hasOwnProperty.call(existing, key)
      ? mergeDefinition(value, existing[key])
      : clone(value);
  }
  for (const [key, value] of Object.entries(existing)) {
    if (!Object.prototype.hasOwnProperty.call(canonical, key)) merged[key] = clone(value);
  }
  return merged;
}

function getModuleFlags(item) {
  return clone(item.flags?.[MODULE_ID] ?? {});
}

function getCandidates(actors, canonicalById, packCollection) {
  const candidates = [];
  const skipped = [];
  for (const actor of actors) {
    if (actor.type !== "vehicle" || !actor.getFlag(MODULE_ID, "mechData")) continue;
    for (const item of actor.items) {
      if (item.type !== COMPONENT_TYPE) continue;
      const namespace = item.flags?.[MODULE_ID] ?? {};
      const definition = namespace.mechComponent;
      const installation = namespace.installation;
      if (definition?.componentType !== "mech-component") continue;
      if (!installation?.sourceComponentId || !installation?.sourcePack) {
        skipped.push({ actor: actor.name, actorId: actor.id, item: item.name, itemId: item.id, reason: "Missing source provenance" });
        continue;
      }
      if (installation.sourcePack !== packCollection && installation.sourcePack !== PACK_ID) {
        skipped.push({ actor: actor.name, actorId: actor.id, item: item.name, itemId: item.id, reason: "Source pack is not the canonical world.mech-components pack" });
        continue;
      }
      const canonical = canonicalById.get(installation.sourceComponentId);
      if (!canonical) {
        skipped.push({ actor: actor.name, actorId: actor.id, item: item.name, itemId: item.id, reason: "Source component ID not found in canonical catalogue" });
        continue;
      }
      const canonicalDefinition = canonical.flags?.[MODULE_ID]?.mechComponent;
      const canonicalSystemDefinition = canonical.system?.mechComponent;
      if (!canonicalDefinition || canonicalDefinition.componentType !== "mech-component" ||
          canonicalDefinition.componentId !== definition.componentId) {
        skipped.push({ actor: actor.name, actorId: actor.id, item: item.name, itemId: item.id, reason: "Component identity does not match its recorded source" });
        continue;
      }
      if (Number(definition.catalogVersion) > CATALOG_VERSION) {
        skipped.push({ actor: actor.name, actorId: actor.id, item: item.name, itemId: item.id, reason: "Actor copy is newer than this module catalogue" });
        continue;
      }
      const nextDefinition = mergeDefinition(canonicalDefinition, definition);
      const currentSystemDefinition = item.system?.mechComponent ?? {};
      const nextSystemDefinition = mergeDefinition(
        canonicalSystemDefinition ?? canonicalDefinition,
        currentSystemDefinition
      );
      // Keep the two stores synchronized even when only one is stale. The
      // system definition is authoritative; flags remain a compatibility mirror.
      const systemMatches = stableStringify(nextSystemDefinition) === stableStringify(currentSystemDefinition);
      const flagsMatch = stableStringify(nextDefinition) === stableStringify(definition);
      if (systemMatches && flagsMatch) continue;
      candidates.push({
        actor,
        item,
        oldVersion: Number(definition.catalogVersion) || 0,
        oldDefinition: clone(definition),
        oldSystemDefinition: clone(currentSystemDefinition),
        oldInstallation: clone(installation),
        newDefinition: nextDefinition,
        newSystemDefinition: nextSystemDefinition
      });
    }
  }
  return { candidates, skipped };
}

function makeReport(plan, mode) {
  return {
    mode,
    token: plan.token,
    catalogueVersion: CATALOG_VERSION,
    actorsToUpdate: plan.byActor.length,
    itemsToUpdate: plan.candidates.length,
    skipped: plan.skipped.length,
    items: plan.candidates.map(entry => ({
      actor: entry.actor.name,
      actorId: entry.actor.id,
      item: entry.item.name,
      itemId: entry.item.id,
      oldVersion: entry.oldVersion,
      newVersion: CATALOG_VERSION
    })),
    skippedItems: plan.skipped
  };
}

async function createBackups(byActor, token) {
  const created = [];
  try {
    for (const group of byActor) {
      const itemSnapshots = group.entries.map(entry => ({
        id: entry.item.id,
        type: entry.item.type,
        name: entry.item.name,
        system: clone(entry.item.system),
        flags: clone(entry.item.flags)
      }));
      const backup = await JournalEntry.create({
        name: `Mech Component Sync Backup — ${group.actor.name} — ${token.slice(0, 8)}`,
        ownership: { default: 0 },
        flags: {
          [MODULE_ID]: {
            backupType: "actor-component-definition-sync",
            catalogueVersion: CATALOG_VERSION,
            createdAt: new Date().toISOString(),
            syncToken: token,
            actorId: group.actor.id,
            actorUuid: group.actor.uuid,
            actorName: group.actor.name,
            itemSnapshots
          }
        }
      });
      if (!backup?.id) throw new Error(`Backup JournalEntry was not created for ${group.actor.name}.`);
      created.push({ actor: group.actor, backup });
    }
  } catch (error) {
    for (const entry of created.reverse()) {
      try { await entry.backup.delete(); }
      catch (cleanupError) { console.error("SFRPG Mech Sheet | Could not remove incomplete backup.", cleanupError); }
    }
    throw error;
  }
  return created;
}

function buildGroups(candidates) {
  const byActor = new Map();
  for (const entry of candidates) {
    if (!byActor.has(entry.actor.id)) byActor.set(entry.actor.id, { actor: entry.actor, entries: [] });
    byActor.get(entry.actor.id).entries.push(entry);
  }
  return [...byActor.values()];
}

async function restoreFlags(entry, snapshot) {
  await entry.item.update({
    "system.mechComponent": clone(snapshot.system?.mechComponent ?? {}),
    flags: foundry.data.operators.ForcedReplacement.create(clone(snapshot.flags ?? {}))
  });
}

export function registerActorComponentSync() {
  if (!game.user?.isGM || game.system?.id !== "sfrpg") return;
  game.sfrpgMechSheet ??= {};

  game.sfrpgMechSheet.syncActorComponentDefinitions = async ({ dryRun = true, apply = false, token = null } = {}) => {
    if (!game.user?.isGM) throw new Error("Only a GM can synchronize Mecha component definitions.");
    if (dryRun === false && apply !== true) {
      throw new Error("Use { dryRun: true } to inspect, or { apply: true, token } to apply a reviewed plan.");
    }

    if (apply !== true) {
      const pack = game.packs.get(PACK_ID);
      if (!pack) throw new Error(`Canonical compendium ${PACK_ID} is unavailable.`);
      const canonicalItems = await pack.getDocuments();
      const canonicalById = new Map(canonicalItems
        .filter(item => item.type === COMPONENT_TYPE)
        .map(item => [item.id, item]));
      const { candidates, skipped } = getCandidates(game.actors, canonicalById, pack.collection);
      const plan = {
        token: crypto.randomUUID(),
        candidates,
        skipped,
        byActor: buildGroups(candidates)
      };
      latestPlan = plan;
      const report = makeReport(plan, "dry-run");
      console.group("SFRPG Mech Sheet | Actor component definition sync dry run");
      console.table(report.items);
      if (report.skippedItems.length) console.table(report.skippedItems);
      console.log(report);
      console.groupEnd();
      ui.notifications.info(`Mech component sync dry run: ${report.itemsToUpdate} item(s) across ${report.actorsToUpdate} Mecha. No actors changed.`);
      return report;
    }

    if (!latestPlan || !token || token !== latestPlan.token) {
      throw new Error("No matching dry-run plan. Run dryRun first and pass its exact token to apply.");
    }
    if (!latestPlan.candidates.length) {
      return makeReport(latestPlan, "nothing-to-update");
    }

    const plan = latestPlan;
    const backups = await createBackups(plan.byActor, plan.token);
    const updated = [];
    const failures = [];
    try {
      for (const group of plan.byActor) {
        for (const entry of group.entries) {
          const current = group.actor.items.get(entry.item.id);
          if (!current || current.type !== COMPONENT_TYPE) {
            throw new Error(`Actor Item ${entry.item.id} changed or disappeared after the dry run.`);
          }
          const currentInstallation = clone(current.flags?.[MODULE_ID]?.installation ?? {});
          const currentDefinition = current.flags?.[MODULE_ID]?.mechComponent;
          const currentSystemDefinition = current.system?.mechComponent ?? {};
          if (!currentDefinition ||
              stableStringify(currentDefinition) !== stableStringify(entry.oldDefinition) ||
              stableStringify(currentSystemDefinition) !== stableStringify(entry.oldSystemDefinition) ||
              stableStringify(currentInstallation) !== stableStringify(entry.oldInstallation)) {
            throw new Error(`Actor Item ${current.name} changed after the dry run. Run a new dry run.`);
          }

          const originalSnapshot = {
            id: current.id,
            type: current.type,
            name: current.name,
            system: clone(current.system),
            flags: clone(current.flags)
          };
          const flags = clone(current.flags ?? {});
          const namespace = clone(flags[MODULE_ID] ?? {});
          namespace.mechComponent = clone(entry.newDefinition);
          namespace.installation = currentInstallation;
          flags[MODULE_ID] = namespace;
          await current.update({
            "system.mechComponent": clone(entry.newSystemDefinition),
            flags: foundry.data.operators.ForcedReplacement.create(flags)
          });
          updated.push({
            actor: group.actor, item: current, snapshot: originalSnapshot,
            expectedDefinition: entry.newDefinition,
            expectedSystemDefinition: entry.newSystemDefinition
          });
        }
      }

      const verificationErrors = [];
      for (const entry of updated) {
        const item = entry.actor.items.get(entry.item.id);
        const namespace = item?.flags?.[MODULE_ID] ?? {};
        const originalNamespace = entry.snapshot.flags?.[MODULE_ID] ?? {};
        if (!item || item.id !== entry.snapshot.id || item.type !== entry.snapshot.type ||
            item.name !== entry.snapshot.name ||
            stableStringify(item.system?.mechComponent ?? {}) !== stableStringify(entry.expectedSystemDefinition) ||
            stableStringify(namespace.installation ?? {}) !== stableStringify(originalNamespace.installation ?? {}) ||
            stableStringify(namespace.mechComponent) !== stableStringify(entry.expectedDefinition)) {
          verificationErrors.push(`${entry.actor.name} / ${entry.snapshot.name} (${entry.snapshot.id})`);
        }
      }
      if (verificationErrors.length) {
        throw new Error("Post-sync verification failed: " + verificationErrors.join(", "));
      }
    } catch (error) {
      for (const entry of [...updated].reverse()) {
        try {
          const current = entry.actor.items.get(entry.item.id);
          if (current) await restoreFlags(current, entry.snapshot);
        } catch (rollbackError) {
          failures.push({ actor: entry.actor.name, itemId: entry.item.id, error: rollbackError.message });
          console.error("SFRPG Mech Sheet | Actor component sync rollback failed.", rollbackError);
        }
      }
      console.error("SFRPG Mech Sheet | Actor component sync failed.", error);
      ui.notifications.error(failures.length
        ? `Mech component sync failed; rollback also had ${failures.length} failure(s). Keep the backup JournalEntries and inspect the console.`
        : "Mech component sync failed; all changes made during this run were rolled back.");
      return {
        mode: "failed",
        error: error.message,
        rollbackFailures: failures,
        backups: backups.map(entry => ({ actor: entry.actor.name, journalId: entry.backup.id, journalName: entry.backup.name }))
      };
    }

    latestPlan = null;
    const result = {
      mode: "applied-and-verified",
      catalogueVersion: CATALOG_VERSION,
      actorsUpdated: plan.byActor.length,
      itemsUpdated: updated.length,
      backups: backups.map(entry => ({ actor: entry.actor.name, journalId: entry.backup.id, journalName: entry.backup.name }))
    };
    console.log("SFRPG Mech Sheet | Actor component definition sync verified.", result);
    ui.notifications.info(`Mech component definitions synchronized: ${result.itemsUpdated} Item(s) across ${result.actorsUpdated} Mecha. Backup JournalEntries were created.`);
    return result;
  };


  // Recover actor-owned component identity/category fields from the canonical
  // catalogue. This is deliberately an explicit dry-run/apply operation: it
  // never changes installation flags, actor stats, or unrelated Item data.
  let latestCategoryRepairPlan = null;
  game.sfrpgMechSheet.repairActorComponentCategories = async ({ dryRun = true, apply = false, token = null } = {}) => {
    if (!game.user?.isGM) throw new Error("Only a GM can repair Mecha component categories.");
    if (dryRun === false && apply !== true) {
      throw new Error("Use { dryRun: true } to inspect, or { apply: true, token } to apply a reviewed repair.");
    }
    const pack = game.packs.get(PACK_ID);
    if (!pack) throw new Error(`Canonical compendium ${PACK_ID} is unavailable.`);
    const canonicalItems = await pack.getDocuments();
    const canonicalById = new Map(canonicalItems
      .filter(item => item.type === COMPONENT_TYPE)
      .map(item => [item.id, item]));
    const candidates = [];
    const skipped = [];
    for (const actor of game.actors) {
      if (actor.type !== "vehicle" || !actor.getFlag(MODULE_ID, "mechData")) continue;
      for (const item of actor.items) {
        if (item.type !== COMPONENT_TYPE) continue;
        const namespace = item.flags?.[MODULE_ID] ?? {};
        const installation = namespace.installation ?? {};
        const sourceId = installation.sourceComponentId;
        if (!sourceId) {
          skipped.push({ actor: actor.name, item: item.name, reason: "Missing sourceComponentId; left unchanged." });
          continue;
        }
        const canonical = canonicalById.get(sourceId);
        const canonicalDefinition = canonical?.flags?.[MODULE_ID]?.mechComponent;
        if (!canonicalDefinition || canonicalDefinition.componentType !== "mech-component" ||
            !canonicalDefinition.category || !canonicalDefinition.componentId) {
          skipped.push({ actor: actor.name, item: item.name, sourceId, reason: "No matching canonical component; left unchanged." });
          continue;
        }
        const flagDefinition = namespace.mechComponent ?? {};
        const systemDefinition = item.system?.mechComponent ?? {};
        const needsRepair = flagDefinition.category !== canonicalDefinition.category ||
          systemDefinition.category !== canonicalDefinition.category ||
          flagDefinition.componentId !== canonicalDefinition.componentId ||
          systemDefinition.componentId !== canonicalDefinition.componentId;
        if (!needsRepair) continue;
        candidates.push({
          actor, item, sourceId,
          category: canonicalDefinition.category,
          componentId: canonicalDefinition.componentId,
          snapshot: {
            id: item.id, type: item.type, name: item.name,
            system: clone(item.system), flags: clone(item.flags)
          },
          canonicalSystem: clone(canonical.system?.mechComponent ?? {}),
          canonicalFlags: clone(canonicalDefinition)
        });
      }
    }

    if (apply !== true) {
      const repairToken = crypto.randomUUID();
      latestCategoryRepairPlan = { token: repairToken, candidates };
      const report = {
        mode: "dry-run",
        token: repairToken,
        itemsToRepair: candidates.length,
        skipped: skipped.length,
        items: candidates.map(entry => ({
          actor: entry.actor.name, actorId: entry.actor.id,
          item: entry.item.name, itemId: entry.item.id,
          categoryWillBe: entry.category,
          sourceId: entry.sourceId
        })),
        skippedItems: skipped
      };
      console.group("SFRPG Mech Sheet | Component category repair dry run");
      console.table(report.items);
      if (skipped.length) console.table(skipped);
      console.log(report);
      console.groupEnd();
      ui.notifications.info(`Component category repair dry run: ${candidates.length} Item(s) identified. No actors changed.`);
      return report;
    }

    if (!latestCategoryRepairPlan || !token || token !== latestCategoryRepairPlan.token) {
      throw new Error("No matching category-repair dry run. Run dryRun first and pass its exact token to apply.");
    }
    const plan = latestCategoryRepairPlan;
    if (!plan.candidates.length) return { mode: "nothing-to-repair", itemsRepaired: 0 };
    for (const entry of plan.candidates) {
      const current = entry.actor.items.get(entry.item.id);
      if (!current || current.type !== COMPONENT_TYPE ||
          stableStringify(current.system) !== stableStringify(entry.snapshot.system) ||
          stableStringify(current.flags) !== stableStringify(entry.snapshot.flags)) {
        throw new Error(`Item ${entry.item.name} changed after the dry run. Run a new dry run.`);
      }
    }

    const backups = [];
    const updated = [];
    try {
      const byActor = buildGroups(plan.candidates);
      for (const group of byActor) {
        const backup = await JournalEntry.create({
          name: `Mech Component Category Repair Backup — ${group.actor.name} — ${new Date().toISOString()}`,
          ownership: { default: 0 },
          flags: {
            [MODULE_ID]: {
              backupType: "actor-component-category-repair",
              createdAt: new Date().toISOString(),
              actorId: group.actor.id,
              actorUuid: group.actor.uuid,
              actorName: group.actor.name,
              itemSnapshots: group.entries.map(entry => entry.snapshot)
            }
          }
        });
        if (!backup?.id) throw new Error(`Could not create a repair backup for ${group.actor.name}.`);
        backups.push({ actor: group.actor.name, journalId: backup.id, journalName: backup.name });
      }

      for (const entry of plan.candidates) {
        const item = entry.actor.items.get(entry.item.id);
        const system = clone(item.system ?? {});
        const oldSystemDefinition = system.mechComponent ?? {};
        const oldFlagDefinition = item.flags?.[MODULE_ID]?.mechComponent ?? {};
        const stats = {
          ...(entry.canonicalSystem.stats ?? {}),
          ...(oldSystemDefinition.stats ?? {}),
          ...(oldFlagDefinition.stats ?? {})
        };
        system.mechComponent = {
          ...entry.canonicalSystem,
          ...oldSystemDefinition,
          category: entry.category,
          componentId: entry.componentId,
          stats
        };
        const flags = clone(item.flags ?? {});
        flags[MODULE_ID] ??= {};
        flags[MODULE_ID].mechComponent = {
          ...entry.canonicalFlags,
          ...oldFlagDefinition,
          category: entry.category,
          componentId: entry.componentId,
          componentType: "mech-component"
        };
        // Update only the four identity/category leaves. Replacing the full
        // system/flags objects through ForcedReplacement is not reliable for
        // embedded Item document updates and risks unrelated actor data.
        updated.push(entry);
        await item.update({
          "system.mechComponent.category": entry.category,
          "system.mechComponent.componentId": entry.componentId,
          [`flags.${MODULE_ID}.mechComponent.category`]: entry.category,
          [`flags.${MODULE_ID}.mechComponent.componentId`]: entry.componentId
        });
      }

      const errors = [];
      for (const entry of updated) {
        const item = entry.actor.items.get(entry.item.id);
        const flags = item?.flags?.[MODULE_ID] ?? {};
        if (!item || item.system?.mechComponent?.category !== entry.category ||
            flags.mechComponent?.category !== entry.category ||
            item.system?.mechComponent?.componentId !== entry.componentId ||
            flags.mechComponent?.componentId !== entry.componentId ||
            stableStringify(flags.installation ?? {}) !== stableStringify(entry.snapshot.flags?.[MODULE_ID]?.installation ?? {})) {
          errors.push(`${entry.actor.name} / ${entry.item.name}`);
        }
      }
      if (errors.length) throw new Error("Post-repair verification failed: " + errors.join(", "));
    } catch (error) {
      const rollbackFailures = [];
      for (const entry of [...updated].reverse()) {
        try {
          const current = entry.actor.items.get(entry.item.id);
          if (current) await current.update({
            "system.mechComponent.category": entry.snapshot.system?.mechComponent?.category ?? "",
            "system.mechComponent.componentId": entry.snapshot.system?.mechComponent?.componentId ?? "",
            [`flags.${MODULE_ID}.mechComponent.category`]: entry.snapshot.flags?.[MODULE_ID]?.mechComponent?.category ?? "",
            [`flags.${MODULE_ID}.mechComponent.componentId`]: entry.snapshot.flags?.[MODULE_ID]?.mechComponent?.componentId ?? ""
          });
        } catch (rollbackError) {
          rollbackFailures.push({ actor: entry.actor.name, itemId: entry.item.id, error: rollbackError.message });
        }
      }
      console.error("SFRPG Mech Sheet | Component category repair failed.", error);
      return { mode: "failed", error: error.message, rollbackFailures, backups };
    }

    latestCategoryRepairPlan = null;
    const result = { mode: "applied-and-verified", itemsRepaired: updated.length, backups };
    console.log("SFRPG Mech Sheet | Component category repair verified.", result);
    ui.notifications.info(`Repaired ${updated.length} Mech Component Item(s). Installation flags were preserved; backup JournalEntries were created.`);
    return result;
  };

  console.log("SFRPG Mech Sheet | Component category repair ready. Run game.sfrpgMechSheet.repairActorComponentCategories({dryRun:true}) to inspect; no actors are changed automatically.");

}
