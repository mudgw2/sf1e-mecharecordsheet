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
      if (stableStringify(nextDefinition) === stableStringify(definition)) continue;
      candidates.push({
        actor,
        item,
        oldVersion: Number(definition.catalogVersion) || 0,
        oldDefinition: clone(definition),
        oldInstallation: clone(installation),
        newDefinition: nextDefinition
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
          if (!currentDefinition ||
              stableStringify(currentDefinition) !== stableStringify(entry.oldDefinition) ||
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
            flags: foundry.data.operators.ForcedReplacement.create(flags)
          });
          updated.push({ actor: group.actor, item: current, snapshot: originalSnapshot, expectedDefinition: entry.newDefinition });
        }
      }

      const verificationErrors = [];
      for (const entry of updated) {
        const item = entry.actor.items.get(entry.item.id);
        const namespace = item?.flags?.[MODULE_ID] ?? {};
        const originalNamespace = entry.snapshot.flags?.[MODULE_ID] ?? {};
        if (!item || item.id !== entry.snapshot.id || item.type !== entry.snapshot.type ||
            item.name !== entry.snapshot.name ||
            stableStringify(item.system) !== stableStringify(entry.snapshot.system) ||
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

  console.log("SFRPG Mech Sheet | Actor component definition sync ready. Run game.sfrpgMechSheet.syncActorComponentDefinitions({dryRun:true}) to inspect; no actors are changed automatically.");
}
