import { logAction } from "./actions.mjs";
import { getMechComponent, getMechComponentForInstallation, validateMechComponentInstallation, validateMechAuxiliaryCapacity, synchronizeNativeComponentModifier } from "./components.mjs";
import { openMechWeaponSheet } from "./mech-weapon-sheet.mjs";

export async function handleDropItem(sheet, event, data) {
  if (!sheet.actor.isOwner || !data) return false;

  // Crew assignment: accept Actor directory entries and canvas Token documents.
  if (data.type === "Actor" || data.type === "Token" || data.type === "TokenDocument") {
    const target = event.target?.closest?.(".crew-drop-target[data-crew-role]");
    if (target) return handleCrewDrop(sheet, event, data, target.dataset.crewRole);
  }

  // 1. CUSTOM AMMO LOADING: Dragging ammunition onto a weapon
  if (data.type === "Item") {
    const item = await Item.implementation.fromDropData(data);

    // Mech components are installed as actor-owned native Item documents.
    // The source compendium document is never edited or moved.
    const installableComponent = item ? getMechComponentForInstallation(item) : null;
    if (installableComponent?.componentType === "mech-component") {
      return installMechComponent(sheet, item, installableComponent);
    }

    // A dragged Starfinder weapon becomes an actor-owned Mecha weapon instance.
    // Its world/compendium source is preserved and the Mecha editor is used.
    if (item?.type === "weapon") {
      return addMechWeaponReference(sheet, item, true);
    }

    const targetElement = event.target?.closest('.item[data-item-id]');
    const targetWeaponId = targetElement?.dataset?.itemId;
    const targetWeapon = targetWeaponId ? sheet.actor.items.get(targetWeaponId) : null;

    if (item && targetWeapon && ["weapon", "starshipWeapon"].includes(targetWeapon.type) && ["ammunition", "goods", "consumable"].includes(item.type)) {
      let ammoItem = item;

      if (sheet.actor.uuid !== item.parent?.uuid) {
        const created = await sheet.actor.createEmbeddedDocuments("Item", [item.toObject()]);
        ammoItem = created[0];
      }

      if (typeof targetWeapon.reload === "function") {
        await targetWeapon.reload(ammoItem);
      } else {
        const capacityMax = ammoItem.system?.capacity?.max ?? ammoItem.system?.quantity ?? 1;
        const capacityValue = ammoItem.system?.capacity?.value ?? capacityMax;

        await targetWeapon.update({
          "system.container.contents": [{ id: ammoItem.id, type: ammoItem.type }],
          "system.container.gearId": ammoItem.id,
          "system.capacity.max": Number(capacityMax),
          "system.capacity.value": Number(capacityValue)
        });
      }

      ui.notifications.info(`Loaded ${ammoItem.name} into ${targetWeapon.name}.`);
      await logAction(sheet.actor, `Loaded ${ammoItem.name} into ${targetWeapon.name}`);
      return sheet.render(false);
    }
  }

  // 2. DEFAULT FALLBACK: Pass back to native ActorSheet _onDropItem (handles sorting & directory drops)
  const ParentSheet = foundry.appv1?.sheets?.ActorSheet ?? globalThis.ActorSheet;
  return ParentSheet.prototype._onDropItem.call(sheet, event, data);
}


async function installMechComponent(sheet, sourceItem, resolvedComponent = getMechComponentForInstallation(sourceItem)) {
  const actor = sheet.actor;
  const component = foundry.utils.deepClone(resolvedComponent);
  if (!component || component.componentType !== "mech-component") return false;
  const sourceId = sourceItem.id;
  const existing = actor.items.find(candidate => {
    const candidateComponent = getMechComponent(candidate);
    const installation = candidate.flags?.["sfrpg-mech-sheet"]?.installation;
    return candidateComponent?.componentType === "mech-component" &&
      (installation?.sourceComponentId === sourceId || candidateComponent.componentId === component.componentId || candidate.id === sourceId);
  });

  const fixedSlotCheck = validateMechComponentInstallation([...actor.items], component, existing?.id ?? null);
  if (!fixedSlotCheck.valid) {
    ui.notifications.warn(fixedSlotCheck.reason);
    return false;
  }
  const auxiliaryCheck = validateMechAuxiliaryCapacity([...actor.items], component, existing?.id ?? null);
  if (!auxiliaryCheck.valid) {
    ui.notifications.warn(auxiliaryCheck.reason);
    return false;
  }

  if (existing) {
    await existing.update({ "flags.sfrpg-mech-sheet.installation.installed": true });
    const mechData = actor.getFlag("sfrpg-mech-sheet", "mechData") || {};
    await synchronizeNativeComponentModifier(existing, mechData.tier, true);
    ui.notifications.info(`${existing.name} is installed on ${actor.name}.`);
    await logAction(actor, `Installed ${existing.name}`);
    return sheet.render(false);
  }

  const source = sourceItem.toObject();
  delete source._id;
  foundry.utils.setProperty(source, "flags.sfrpg-mech-sheet.mechComponent", component);
  foundry.utils.setProperty(source, "flags.sfrpg-mech-sheet.installation", {
    installed: true,
    sourceComponentId: sourceId,
    sourcePack: sourceItem.pack ?? null,
    installedAt: new Date().toISOString()
  });

  const created = await actor.createEmbeddedDocuments("Item", [source]);
  const installed = created?.[0];
  if (!installed) {
    ui.notifications.error(`Could not install ${sourceItem.name}.`);
    return false;
  }

  const mechData = actor.getFlag("sfrpg-mech-sheet", "mechData") || {};
  await synchronizeNativeComponentModifier(installed, mechData.tier, true);
  ui.notifications.info(`Installed ${installed.name} on ${actor.name}.`);
  await logAction(actor, `Installed ${installed.name}`);
  return sheet.render(false);
}

export async function handleRemoveMechComponent(sheet, event) {
  event.preventDefault();
  event.stopPropagation();
  if (!sheet.actor.isOwner) return;

  const itemId = event.currentTarget?.closest("[data-item-id]")?.dataset?.itemId;
  const item = itemId ? sheet.actor.items.get(itemId) : null;
  if (!item || !getMechComponent(item)) return;

  await item.update({ "flags.sfrpg-mech-sheet.installation.installed": false });
  const mechData = sheet.actor.getFlag("sfrpg-mech-sheet", "mechData") || {};
  await synchronizeNativeComponentModifier(item, mechData.tier, false);
  await logAction(sheet.actor, `Uninstalled ${item.name}`);
  ui.notifications.info(`Uninstalled ${item.name}. The item remains in the Mecha inventory.`);
  sheet.render(false);
}

export async function handleReloadOrUnload(sheet, event) {
  event.preventDefault();
  event.stopPropagation();

  const itemId = $(event.currentTarget).closest('.item').data('item-id');
  const weapon = sheet.actor.items.get(itemId);
  if (!weapon) return;

  if (typeof weapon.reload === "function") {
    await weapon.reload();
    await logAction(sheet.actor, `Reloaded ${weapon.name}`);
  } else {
    await weapon.update({
      "system.container.contents": [],
      "system.container.gearId": null,
      "system.capacity.value": 0
    });
    ui.notifications.info(`Unloaded ammunition from ${weapon.name}.`);
    await logAction(sheet.actor, `Unloaded ammo from ${weapon.name}`);
  }

  sheet.render(true);
}

const MECH_WEAPON_DAMAGE = {
  1:{low:'1d4',medium:'1d6',high:'1d10',extreme:'1d12'},2:{low:'1d6',medium:'1d8',high:'2d6',extreme:'2d8'},
  3:{low:'2d4',medium:'2d6',high:'2d8',extreme:'2d10'},4:{low:'2d6',medium:'2d8',high:'2d10',extreme:'2d12'},
  5:{low:'3d4',medium:'3d6',high:'3d8',extreme:'3d10'},6:{low:'3d6',medium:'3d8',high:'3d10',extreme:'3d12'},
  7:{low:'5d4',medium:'4d6',high:'4d8',extreme:'4d10'},8:{low:'6d4',medium:'5d6',high:'4d10',extreme:'4d12'},
  9:{low:'7d4',medium:'4d8',high:'5d8',extreme:'5d10'},10:{low:'8d4',medium:'6d6',high:'5d10',extreme:'5d12'},
  11:{low:'9d4',medium:'6d8',high:'6d10',extreme:'6d12'},12:{low:'10d4',medium:'9d6',high:'7d10',extreme:'7d12'},
  13:{low:'11d4',medium:'10d6',high:'8d10',extreme:'8d12'},14:{low:'12d4',medium:'9d8',high:'9d10',extreme:'9d12'},
  15:{low:'10d6',medium:'10d8',high:'10d10',extreme:'10d12'},16:{low:'11d6',medium:'11d8',high:'11d10',extreme:'11d12'},
  17:{low:'12d6',medium:'12d8',high:'12d10',extreme:'12d12'},18:{low:'13d6',medium:'13d8',high:'13d10',extreme:'13d12'},
  19:{low:'14d6',medium:'14d8',high:'14d10',extreme:'14d12'},20:{low:'15d6',medium:'15d8',high:'15d10',extreme:'15d12'}
};
const MECH_TIER_ATTACK = {1:8,2:8,3:8,4:8,5:9,6:9,7:9,8:9,9:9,10:10,11:10,12:10,13:10,14:10,15:11,16:11,17:11,18:11,19:11,20:12};

function getMechWeaponStats(item) {
  const component = getMechComponent(item);
  const reference = item.flags?.["sfrpg-mech-sheet"]?.weaponReference ?? {};
  const stats = component?.stats ?? reference.editedStats ?? reference.mechStats ?? null;
  return item.type === "weapon" && stats ? stats : null;
}

function prepareMechWeaponRoll(item, actor, isDamage, operator, attackStatistic) {
  const stats = getMechWeaponStats(item);
  if (!stats) return null;
  const reference = item.flags?.["sfrpg-mech-sheet"]?.weaponReference ?? {};
  const mech = actor.getFlag("sfrpg-mech-sheet", "mechData") ?? {};
  const tier = Math.max(1, Math.min(20, Math.floor(Number(mech.tier) || 1)));
  const level = Math.max(1, Math.min(20, Math.floor(Number(reference.weaponLevel ?? stats.weaponLevel ?? stats.level ?? tier) || tier)));
  const kind = String(stats.weaponType ?? stats.type ?? "ranged").toLowerCase();
  const melee = kind.includes("melee");
  const upperLimbs = [...actor.items].filter(entry => String(getMechComponent(entry)?.category ?? "").toLowerCase() === "upper limb");
  const limbBonus = upperLimbs.reduce((sum, entry) => {
    const limb = getMechComponent(entry)?.stats ?? {};
    return sum + (Number(limb.attackBonus) || 0) + (Number(limb.meleeAttackBonus) || 0) + (Number(limb.rangedAttackBonus) || 0);
  }, 0);
  const operatorBonus = isDamage ? 0 : (attackStatistic === "piloting" ? Number(operator?.stats?.pilotingRanks) : Number(operator?.stats?.bab));
  if (!isDamage && !Number.isFinite(operatorBonus)) return null;
  // Tech Revolution: mech tier BAB + upper-limb bonuses + the acting operator's
  // BAB or Piloting ranks. Operator ability modifiers are deliberately excluded.
  const mechAttack = (MECH_TIER_ATTACK[tier] ?? 8) + operatorBonus + limbBonus;
  const ability = melee ? "str" : "dex";
  const abilityMod = Number(actor.system?.abilities?.[ability]?.mod) || 0;
  const prior = {
    attackBonus: item.system.attackBonus,
    ability: item.system.ability,
    damageParts: foundry.utils.deepClone(item.system.damage?.parts ?? [])
  };
  // Starfinder's native roll adds an ability modifier; offset it so the final
  // total remains the mech calculation and never includes operator abilities.
  item.updateSource({"system.attackBonus": mechAttack - abilityMod, "system.ability": ability});
  if (isDamage) {
    const category = String(stats.damageCategory ?? stats.damage ?? "").toLowerCase();
    const dice = MECH_WEAPON_DAMAGE[level]?.[category];
    if (dice) {
      const strength = melee ? (Number(mech.strMod) || 0) : 0;
      const bonus = tier + strength;
      const formula = `${dice}${bonus >= 0 ? " + " : " - "}${Math.abs(bonus)}`;
      const types = prior.damageParts[0]?.types ?? {};
      item.updateSource({"system.damage.parts": [{name: "Mech weapon damage", formula, group: null, isPrimarySection: false, types: foundry.utils.deepClone(types)}]});
    }
  }
  return () => item.updateSource({"system.attackBonus": prior.attackBonus, "system.ability": prior.ability, "system.damage.parts": prior.damageParts});
}

async function chooseWeaponOperator(sheet, item, currentOperatorUuid = "") {
  const operators = sheet._lastMechData?.crew?.operators ?? [];
  if (!operators.length) {
    ui.notifications.warn("Assign a valid pilot/operator to the Mech before rolling this weapon.");
    return null;
  }
  const DialogV2 = foundry.applications?.api?.DialogV2;
  if (!DialogV2?.input) {
    ui.notifications.error("Foundry DialogV2 is unavailable; assign an operator using the weapon's Operator control.");
    return null;
  }
  const operatorOptions = operators.map(operator =>
    `<option value="${escapeHtml(operator.uuid)}" ${operator.uuid === currentOperatorUuid ? "selected" : ""}>${escapeHtml(operator.name)}${operator.role === "Pilot" ? " (Pilot)" : ""}</option>`
  ).join("");
  const operatorResult = await DialogV2.input({
    window: { title: `Select Firing Operator — ${item.name}` },
    position: { width: 440 },
    content: `<form class="mech-weapon-operator-form"><div class="form-group"><label>Firing operator</label><select name="operatorUuid" required style="width:100%">${operatorOptions}</select></div></form>`,
    ok: { label: "Continue" }, rejectClose: false
  });
  if (!operatorResult?.operatorUuid) return null;
  const selected = operators.find(operator => operator.uuid === operatorResult.operatorUuid);
  if (!selected) return null;

  const availableStats = [
    ...(selected.stats?.bab !== null && selected.stats?.bab !== undefined && Number.isFinite(Number(selected.stats.bab)) ? [["bab", `Base Attack Bonus (+${selected.stats.bab})`]] : []),
    ...(selected.stats?.pilotingRanks !== null && selected.stats?.pilotingRanks !== undefined && Number.isFinite(Number(selected.stats.pilotingRanks)) ? [["piloting", `Piloting ranks (+${selected.stats.pilotingRanks})`]] : [])
  ];
  if (!availableStats.length) {
    ui.notifications.warn(`${selected.name} has neither a readable BAB nor Piloting rank value for mech attacks.`);
    return null;
  }
  const preferred = item.flags?.["sfrpg-mech-sheet"]?.weaponReference?.attackStatistic;
  const selectedStatistic = availableStats.some(([value]) => value === preferred) ? preferred : availableStats[0][0];
  let statistic = selectedStatistic;
  if (availableStats.length > 1) {
    const statisticOptions = availableStats.map(([value, label]) =>
      `<option value="${value}" ${value === selectedStatistic ? "selected" : ""}>${escapeHtml(label)}</option>`
    ).join("");
    const statisticResult = await DialogV2.input({
      window: { title: `Attack Statistic — ${item.name}` },
      position: { width: 440 },
      content: `<form class="mech-weapon-stat-form"><div class="form-group"><label>Use this operator's</label><select name="attackStatistic" required style="width:100%">${statisticOptions}</select><p class="hint">Only raw BAB or Piloting ranks are used. Operator ability modifiers and other personal bonuses are not added.</p></div></form>`,
      ok: { label: "Fire Weapon" }, rejectClose: false
    });
    if (!statisticResult?.attackStatistic) return null;
    statistic = statisticResult.attackStatistic === "piloting" ? "piloting" : "bab";
  }
  await item.update({
    "flags.sfrpg-mech-sheet.weaponReference.operatorUuid": selected.uuid,
    "flags.sfrpg-mech-sheet.weaponReference.attackStatistic": statistic
  });
  return { ...selected, attackStatistic: statistic };
}

export async function handleWeaponOperatorChange(sheet, event) {
  event.preventDefault();
  event.stopPropagation();
  const row = event.currentTarget.closest(".weapon-row");
  const item = row ? sheet.actor.items.get(row.dataset.itemId) : null;
  if (!item || !sheet.actor.isOwner) return;
  const operatorUuid = String(event.currentTarget.value ?? "");
  await item.update({ "flags.sfrpg-mech-sheet.weaponReference.operatorUuid": operatorUuid });
  await logAction(sheet.actor, `${operatorUuid ? "Assigned firing operator" : "Cleared firing operator"} for ${item.name}`);
  sheet.render(false);
}

export async function handleWeaponAttackStatisticChange(sheet, event) {
  event.preventDefault();
  event.stopPropagation();
  const row = event.currentTarget.closest(".weapon-row");
  const item = row ? sheet.actor.items.get(row.dataset.itemId) : null;
  if (!item || !sheet.actor.isOwner) return;
  await item.update({ "flags.sfrpg-mech-sheet.weaponReference.attackStatistic": event.currentTarget.value === "piloting" ? "piloting" : "bab" });
  sheet.render(false);
}

export async function handleItemRoll(sheet, event) {
  event.preventDefault();
  event.stopPropagation();
  const itemId = $(event.currentTarget).closest('.item').data('item-id');
  const item = sheet.actor.items.get(itemId);
  if (!item) return;
  const isDamage = event.currentTarget.classList.contains('damage-tag');
  const mechWeaponStats = getMechWeaponStats(item);
  let operator = null;
  let attackStatistic = "bab";
  if (!isDamage && mechWeaponStats) {
    const reference = item.flags?.["sfrpg-mech-sheet"]?.weaponReference ?? {};
    const operators = sheet._lastMechData?.crew?.operators ?? [];
    operator = operators.find(entry => entry.uuid === reference.operatorUuid) ?? null;
    attackStatistic = reference.attackStatistic === "piloting" ? "piloting" : "bab";
    const selectedValue = attackStatistic === "piloting" ? operator?.stats?.pilotingRanks : operator?.stats?.bab;
    if (!operator || selectedValue === null || selectedValue === undefined || !Number.isFinite(Number(selectedValue))) {
      operator = await chooseWeaponOperator(sheet, item, operator?.uuid ?? reference.operatorUuid ?? "");
      if (!operator) return;
      attackStatistic = operator.attackStatistic;
    }
  }
  await logAction(sheet.actor, `Rolled ${isDamage ? 'Damage' : 'Attack'} for ${item.name}${operator ? ` (operator: ${operator.name}, ${attackStatistic === "piloting" ? "Piloting" : "BAB"})` : ""}`);
  const restore = mechWeaponStats ? prepareMechWeaponRoll(item, sheet.actor, isDamage, operator, attackStatistic) : null;
  if (!isDamage && mechWeaponStats && !restore) {
    ui.notifications.warn("The selected operator's attack statistic could not be applied.");
    return;
  }
  try {
    if (isDamage) return await item.rollDamage({ event });
    return await item.rollAttack({ event });
  } finally {
    restore?.();
  }
}

export function handleItemEdit(sheet, event) {
  event.preventDefault();
  event.stopPropagation();
  const itemId = $(event.currentTarget).closest('.item').data('item-id');
  const item = sheet.actor.items.get(itemId);
  if (!item) return;
  const flags = item.flags?.["sfrpg-mech-sheet"] ?? {};
  const isMechWeapon = item.type === "weapon" && (
    Boolean(flags.weaponReference) || String(flags.mechComponent?.category ?? "").toLowerCase() === "weapon"
  );
  if (isMechWeapon) {
    openMechWeaponSheet(item);
    return;
  }
  item.sheet?.render(true);
}

export async function handleItemDelete(sheet, event) {
  event.preventDefault();
  const itemId = $(event.currentTarget).closest('.item').data('item-id');
  if (itemId) {
    const item = sheet.actor.items.get(itemId);
    if (item) await logAction(sheet.actor, `Deleted item: ${item.name}`);
    await sheet.actor.deleteEmbeddedDocuments("Item", [itemId]);
    sheet.render(true);
  }
}

async function resolveDroppedActor(data) {
  const candidates = [data?.uuid, data?.actorUuid, data?.documentUuid].filter(Boolean);
  for (const uuid of candidates) {
    try {
      const document = await fromUuid(uuid);
      const actor = document?.documentName === "Actor" ? document :
        document?.documentName === "Token" ? document.actor :
        document?.actor ?? null;
      if (actor) return actor;
    } catch (_) { /* try the next supported UUID */ }
  }
  const actorId = data?.actorId ?? data?.id;
  if (actorId && game.actors?.get(actorId)) return game.actors.get(actorId);
  const tokenId = data?.tokenId ?? data?.id;
  const token = tokenId ? canvas.tokens?.get(tokenId)?.document : null;
  if (token?.actor) return token.actor;
  return null;
}

function crewRoleFromEvent(event) {
  return event?.target?.closest?.(".crew-drop-target[data-crew-role]")?.dataset?.crewRole
    ?? event?.currentTarget?.closest?.(".crew-drop-target[data-crew-role]")?.dataset?.crewRole
    ?? null;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

async function addMechWeaponReference(sheet, sourceItem) {
  const source = sourceItem.toObject();
  delete source._id;
  foundry.utils.setProperty(source, "flags.sfrpg-mech-sheet.weaponReference", {
    sourceComponentId: sourceItem.id,
    sourcePack: sourceItem.pack ?? null,
    addedAt: new Date().toISOString()
  });
  const created = await sheet.actor.createEmbeddedDocuments("Item", [source]);
  const added = created?.[0];
  if (!added) {
    ui.notifications.error(`Could not add ${sourceItem.name} to the Mecha.`);
    return false;
  }
  await logAction(sheet.actor, `Added Mech weapon: ${added.name}`);
  ui.notifications.info(`${added.name} added to mounted weapons.`);
  return sheet.render(false);
}

export async function handleAddMechWeapon(sheet, event) {
  event?.preventDefault?.();
  event?.stopPropagation?.();
  if (!sheet.actor.isOwner) return false;
  const pack = game.packs.get("world.mech-components");
  if (!pack || pack.documentName !== "Item") {
    ui.notifications.warn("The Mech Components compendium is not available. You can still drag a Mech weapon from a compendium onto this sheet.");
    return false;
  }
  const index = await pack.getIndex({ fields: ["name", "type"] });
  const choices = [];
  for (const entry of index) {
    if (entry.type !== "weapon") continue;
    const document = await pack.getDocument(entry._id);
    if (document?.type === "weapon" && getMechComponent(document)?.category === "Weapon") choices.push({ id: entry._id, name: entry.name });
  }
  if (!choices.length) {
    ui.notifications.warn("No Mech weapon entries were found in the Mech Components compendium.");
    return false;
  }
  const options = choices.map(choice => `<option value="${escapeHtml(choice.id)}">${escapeHtml(choice.name)}</option>`).join("");
  const DialogV2 = foundry.applications?.api?.DialogV2;
  if (!DialogV2?.input) {
    ui.notifications.error("Foundry DialogV2 is unavailable. Drag a Mech weapon from the Mech Components compendium instead.");
    return false;
  }
  const form = await DialogV2.input({
    window: { title: "Add Mech Weapon", resizable: true },
    position: { width: 520, height: 430 },
    content: `<div class="form-group" style="display:flex;flex-direction:column;gap:6px;min-height:0"><label>Mech weapon</label><select name="componentId" size="10" style="width:100%;min-height:240px;max-height:300px;overflow-y:auto">${options}</select></div>`,
    ok: { label: "Add Weapon" },
    rejectClose: false
  });
  if (!form?.componentId) return false;
  const sourceItem = await pack.getDocument(form.componentId);
  return sourceItem ? addMechWeaponReference(sheet, sourceItem) : false;
}

export async function handleAddWeapon(sheet, event) {
  event?.preventDefault?.();
  event?.stopPropagation?.();
  if (!sheet.actor.isOwner) return false;
  try {
    // Preserve the existing native Starfinder Weapon creation workflow.
    const masterItem = await Item.implementation.createDialog({}, {}, { types: ["weapon"] });
    if (!masterItem) return false;

    // Collect Mecha-specific values separately; the native weapon sheet and its
    // Details/Modifiers tabs remain untouched.
    const DialogV2 = foundry.applications?.api?.DialogV2;
    if (!DialogV2?.input) throw new Error("Foundry DialogV2 is unavailable.");
    const result = await DialogV2.input({
      window: { title: `Mech Weapon Statistics: ${masterItem.name}`, resizable: true },
      position: { width: 680 },
      content: `<form class="mech-new-weapon-stats" style="display:grid;grid-template-columns:1fr 1fr;gap:10px 16px;align-items:start">
        <div class="form-group"><label>Type</label><select name="type" required><option value="melee">Melee</option><option value="ranged" selected>Ranged</option></select></div>
        <div class="form-group"><label>Range</label><input name="range" type="text" value="100 ft." placeholder="e.g. 100 ft."></div>
        <div class="form-group"><label>Damage category</label><select name="damageCategory"><option>low</option><option>medium</option><option value="high" selected>high</option><option>extreme</option></select></div>
        <div class="form-group"><label>Damage type</label><select name="damageType"><option value="A">Acid (A)</option><option value="B">Bludgeoning (B)</option><option value="C">Cold (C)</option><option value="E" selected>Electricity (E)</option><option value="F">Fire (F)</option><option value="P">Piercing (P)</option><option value="S">Slashing (S)</option><option value="So">Sonic (So)</option><option value="E&F">Electricity and fire (E&amp;F)</option></select></div>
        <div class="form-group"><label>Slot count</label><input name="slotCount" type="number" min="1" max="4" step="1" value="1" required></div>
        <div class="form-group"><label>Allowed slot locations</label><select name="allowedSlotLocations" multiple size="3" required><option value="frame" selected>Frame</option><option value="upper limb">Upper limb</option><option value="lower limb">Lower limb</option></select><small>Select all allowed locations.</small></div>
        <div class="form-group"><label>Capacity</label><input name="capacity" type="number" min="0" step="1" value="10"></div>
        <div class="form-group"><label>Cost (as written)</label><input name="cost" type="text" value="4 × tier"></div>
        <div class="form-group"><label>MP cost per tier</label><input name="mpCostPerTier" type="number" min="0" step="0.1" value="2.0" required></div>
        <div class="form-group"><label>Special properties</label><input name="special" type="text" placeholder="Optional"></div>
      </form>`,
      ok: { label: "Save Statistics" }, rejectClose: false
    });
    if (!result) {
      ui.notifications.info("Weapon created; Mech statistics were left at their defaults.");
    }

    const values = result || {
      type: "ranged", range: "100 ft.", damageCategory: "high", damageType: "E",
      slotCount: 1, allowedSlotLocations: ["frame"], capacity: 10,
      cost: "4 × tier", mpCostPerTier: 2, special: ""
    };
    const selectedLocations = Array.isArray(values.allowedSlotLocations)
      ? values.allowedSlotLocations : (values.allowedSlotLocations ? [values.allowedSlotLocations] : []);
    const allowedSlotLocations = [...new Set(selectedLocations.map(v => String(v).toLowerCase()))]
      .filter(v => ["frame", "upper limb", "lower limb"].includes(v));
    const slotCount = Number(values.slotCount);
    const capacity = values.capacity === "" || values.capacity == null ? null : Number(values.capacity);
    const mpCostPerTier = Number(values.mpCostPerTier);
    if (!allowedSlotLocations.length || !Number.isInteger(slotCount) || slotCount < 1 || slotCount > 4 ||
        (capacity !== null && (!Number.isInteger(capacity) || capacity < 0)) || !Number.isFinite(mpCostPerTier) || mpCostPerTier < 0) {
      ui.notifications.warn("Invalid Mech weapon statistics. The weapon was created with default statistics.");
      allowedSlotLocations.splice(0, allowedSlotLocations.length, "frame");
    }
    const safeRange = String(values.range ?? "").trim();
    const safeCost = String(values.cost ?? "").trim();
    const safeType = ["melee", "ranged"].includes(values.type) ? values.type : "ranged";
    const safeDamage = ["low", "medium", "high", "extreme"].includes(values.damageCategory) ? values.damageCategory : "high";
    const safeDamageType = String(values.damageType ?? "E");
    const safeSlotCount = Number.isInteger(slotCount) && slotCount >= 1 && slotCount <= 4 ? slotCount : 1;
    const safeCapacity = capacity !== null && Number.isInteger(capacity) && capacity >= 0 ? capacity : 10;
    const safeMpCost = Number.isFinite(mpCostPerTier) && mpCostPerTier >= 0 ? mpCostPerTier : 2;
    const slotText = `${safeSlotCount} (${allowedSlotLocations.join(", ")})`;
    const stats = {
      type: safeType, range: safeRange, damage: safeDamage, damageCategory: safeDamage,
      damageType: safeDamageType, slots: slotText, capacity: safeCapacity, cost: safeCost,
      slotCount: safeSlotCount, allowedSlotLocations, weaponType: safeType,
      mpCostPerTier: safeMpCost, special: String(values.special ?? "").trim()
    };
    const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
    const description = [
      '<p>Mech weapon reference. Damage is expressed by mech weapon damage category and is resolved using mech tier and the applicable weapon rules, not as a fixed ordinary Starfinder weapon formula.</p>',
      '<p><strong>Category:</strong> Weapon &nbsp; <strong>Source:</strong> Mechageddon!</p>',
      '<table style="width:100%;border-collapse:collapse"><caption style="text-align:left;font-weight:bold;padding:4px 0">Component Statistics</caption>',
      ...Object.entries({ type: stats.type, range: stats.range, damage: stats.damage, damageType: stats.damageType,
        slots: stats.slots, capacity: stats.capacity ?? "—", cost: stats.cost, slotCount: stats.slotCount,
        allowedSlotLocations: JSON.stringify(stats.allowedSlotLocations), weaponType: stats.weaponType,
        damageCategory: stats.damageCategory, mpCostPerTier: stats.mpCostPerTier, special: stats.special || "—" })
        .map(([label, value]) => `<tr><th style="text-align:left;padding:3px 8px 3px 0;vertical-align:top">${escape(label)}</th><td style="padding:3px 0">${escape(value)}</td></tr>`),
      '</table>',
      '<p><em>Mech-specific statistics are recorded in this item’s module data for future sheet calculations. This remains a native Starfinder weapon item.</em></p>'
    ].join("");
    await masterItem.update({
      "system.description.value": description,
      "flags.sfrpg-mech-sheet.weaponReference.mechStats": stats
    });

    const source = masterItem.toObject();
    delete source._id;
    foundry.utils.setProperty(source, "flags.sfrpg-mech-sheet.weaponReference", {
      ...(source.flags?.["sfrpg-mech-sheet"]?.weaponReference ?? {}),
      sourceUuid: masterItem.uuid, sourceItemId: masterItem.id,
      sourcePack: masterItem.pack ?? null, addedAt: new Date().toISOString(), mechStats: stats
    });
    const created = await sheet.actor.createEmbeddedDocuments("Item", [source]);
    if (!created?.[0]) {
      ui.notifications.error(`${masterItem.name} was created in Items, but could not be added to the Mecha sheet.`);
      return false;
    }
    await logAction(sheet.actor, `Added weapon reference: ${created[0].name}`);
    ui.notifications.info(`${masterItem.name} was created in Items and added to the Mecha sheet.`);
    await sheet.render(false);
    return true;
  } catch (error) {
    console.error("SFRPG Mech Sheet | Could not create and add native weapon.", error);
    ui.notifications.error("Could not create the Starfinder weapon or add it to the Mecha sheet. See the console for details.");
    return false;
  }
}

export async function handleAddAmmunition(sheet, event) {
  event?.preventDefault?.();
  event?.stopPropagation?.();
  if (!sheet.actor.isOwner) return false;
  try {
    await Item.implementation.createDialog({}, { parent: sheet.actor }, { types: ["ammunition", "goods", "consumable"] });
    sheet.render(false);
    return true;
  } catch (error) {
    console.error("SFRPG Mech Sheet | Could not open ammunition creation dialog.", error);
    ui.notifications.error("Could not open the Starfinder ammunition / goods creation dialog. See the console for details.");
    return false;
  }
}

export async function handleCrewDrop(sheet, event, data, role) {
  event.preventDefault();
  event.stopPropagation();
  if (!sheet.actor.isOwner) return false;
  role = role || crewRoleFromEvent(event);
  if (!role) return false;
  const actor = await resolveDroppedActor(data);
  const supportedCrewTypes = new Set(["character", "npc", "npc2"]);
  if (!actor || !supportedCrewTypes.has(actor.type)) {
    ui.notifications.warn("Crew assignments require a Starfinder character or NPC actor.");
    return false;
  }
  if (role === "pilot") {
    // Starfinder's canonical skill key is the three-letter abbreviation "pil",
    // not "piloting". The latter is the display/long-form name. NPC2 and
    // character skill entries store their configured skill under system.skills.
    // A present skill entry is sufficient: zero ranks is still a defined skill.
    const skills = foundry.utils.getProperty(actor.system, "skills") ?? {};
    const piloting = skills.pil ?? skills.piloting ?? null;
    const skillDefined = piloting !== null && piloting !== undefined && (
      typeof piloting === "number" ||
      (typeof piloting === "object" && !Array.isArray(piloting) && (
        Object.prototype.hasOwnProperty.call(piloting, "ranks") ||
        Object.prototype.hasOwnProperty.call(piloting, "mod") ||
        Object.prototype.hasOwnProperty.call(piloting, "value")
      ))
    );
    if (!skillDefined) {
      ui.notifications.warn(`${actor.name} cannot be assigned as pilot because no Piloting skill is defined on that actor.`);
      return false;
    }
  }

  const mechData = sheet.actor.getFlag("sfrpg-mech-sheet", "mechData") || {};
  const pilotUuid = String(mechData.pilotActorUuid || "").trim();
  const passengers = Array.isArray(mechData.passengerActorUuids) ? mechData.passengerActorUuids.map(value => String(value).trim()).filter(Boolean) : String(mechData.passengerActorUuids || "").split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  if (pilotUuid === actor.uuid || passengers.includes(actor.uuid)) {
    ui.notifications.info(`${actor.name} is already assigned to this Mecha.`);
    return false;
  }

  if (role === "pilot") {
    if (pilotUuid) {
      ui.notifications.warn("A pilot is already assigned. Remove the current pilot before assigning another.");
      return false;
    }
    await sheet.actor.setFlag("sfrpg-mech-sheet", "mechData.pilotActorUuid", actor.uuid);
  } else if (role === "passenger") {
    passengers.push(actor.uuid);
    await sheet.actor.setFlag("sfrpg-mech-sheet", "mechData.passengerActorUuids", passengers.join("\n"));
  } else {
    return false;
  }

  await logAction(sheet.actor, `Assigned ${actor.name} as ${role === "pilot" ? "pilot" : "passenger / operator"}`);
  ui.notifications.info(`${actor.name} assigned to the Mecha.`);
  await sheet.render(false);
  return true;
}

export async function handleRemoveCrewMember(sheet, event) {
  event.preventDefault();
  event.stopPropagation();
  if (!sheet.actor.isOwner) return false;
  const uuid = event.currentTarget?.dataset?.crewUuid;
  if (!uuid) return false;
  const mechData = sheet.actor.getFlag("sfrpg-mech-sheet", "mechData") || {};
  if (mechData.pilotActorUuid === uuid) {
    await sheet.actor.setFlag("sfrpg-mech-sheet", "mechData.pilotActorUuid", "");
  } else {
    const passengers = String(mechData.passengerActorUuids || "").split(/\r?\n/).map(value => value.trim()).filter(value => value && value !== uuid);
    await sheet.actor.setFlag("sfrpg-mech-sheet", "mechData.passengerActorUuids", passengers.join("\n"));
  }
  const actor = await resolveDroppedActor({ uuid });
  await logAction(sheet.actor, `Removed ${actor?.name || "crew member"} from crew`);
  await sheet.render(false);
  return true;
}
