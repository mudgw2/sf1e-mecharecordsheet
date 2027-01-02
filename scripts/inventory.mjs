import { logAction } from "./actions.mjs";
import { getMechComponent, getMechComponentForInstallation, validateMechComponentInstallation, validateMechAuxiliaryCapacity, validateMechWeaponInstallation, isInstalledMechComponent, normalizeMechComponentCategory, synchronizeNativeComponentModifier } from "./components.mjs";
import { openMechWeaponSheet } from "./mech-weapon-sheet.mjs";
import { getMechWeaponDamage } from "./mech-weapon-damage.mjs";

export async function handleDropItem(sheet, event, data, fallback = null) {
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
    // Weapons belong in the mounted-weapons workflow, even when their source
    // also carries Mecha component metadata. Keep the source Item untouched.
    if (item && ["weapon", "sfrpg-mech-sheet.mechWeapon"].includes(item.type)) {
      return addMechWeaponReference(sheet, item, false);
    }

    const installableComponent = item ? getMechComponentForInstallation(item) : null;
    if (installableComponent?.componentType === "mech-component") {
      return installMechComponent(sheet, item, installableComponent);
    }

    const targetElement = event.target?.closest('.item[data-item-id]');
    const targetWeaponId = targetElement?.dataset?.itemId;
    const targetWeapon = targetWeaponId ? sheet.actor.items.get(targetWeaponId) : null;

    if (item && targetWeapon && ["weapon", "starshipWeapon"].includes(targetWeapon.type) && ["ammunition", "goods", "consumable"].includes(item.type)) {
      if (getMechWeaponStats(targetWeapon)) {
        ui.notifications.warn("Mecha weapon ammunition tracking is not available in this sheet. Capacity and usage controls have been removed rather than displaying misleading values.");
        return false;
      }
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
  if (typeof fallback === "function") return fallback();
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
  // Set both structured system data and the compatibility flag. Relying on
  // the subtype model's initial defaults here can silently turn every dropped
  // component into a Frame (the model's former default category).
  foundry.utils.setProperty(source, "system.mechComponent", component);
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

export async function handleWeaponInstallationChange(sheet, event) {
  event.preventDefault();
  event.stopPropagation();
  const actor = sheet.actor;
  if (!actor?.isOwner) return false;
  const row = event.currentTarget.closest(".weapon-row");
  const weapon = row ? actor.items.get(row.dataset.itemId) : null;
  if (!weapon || weapon.type !== "weapon") return false;

  const current = weapon.flags?.["sfrpg-mech-sheet"]?.weaponInstallation ?? {};
  if (current.installed === true) {
    await weapon.update({ "flags.sfrpg-mech-sheet.weaponInstallation": {
      installed: false,
      installLocation: current.installLocation ?? null,
      uninstalledAt: new Date().toISOString()
    }});
    await logAction(actor, `Unequipped weapon: ${weapon.name}`);
    ui.notifications.info(`${weapon.name} unequipped. Its inventory record was retained.`);
    await sheet.render(false);
    return true;
  }

  const component = getMechComponent(weapon);
  const reference = weapon.flags?.["sfrpg-mech-sheet"]?.weaponReference ?? {};
  const stats = component?.stats ?? reference.editedStats ?? reference.mechStats ?? {};
  const allowedRaw = stats.allowedSlotLocations ?? stats.slotTypes ?? stats.slotType ?? "";
  const allowed = (Array.isArray(allowedRaw) ? allowedRaw : String(allowedRaw).split(/\s+or\s+|[,;]/))
    .map(normalizeMechComponentCategory).filter(Boolean);
  const locations = [
    ["frame", "Frame"],
    ["upper limb", "Upper Limb"],
    ["lower limb", "Lower Limb"]
  ].filter(([key]) => allowed.includes(key) && actor.items.some(item =>
    isInstalledMechComponent(item) &&
    normalizeMechComponentCategory(getMechComponent(item)?.category) === key
  ));

  if (!locations.length) {
    ui.notifications.warn(`${weapon.name} has no currently available allowed installation location. Install the required frame or limb component first.`);
    return false;
  }
  const options = locations.map(([value, label]) => `<option value="${value}">${label}</option>`).join("");
  const DialogV2 = foundry.applications?.api?.DialogV2;
  if (!DialogV2?.input) {
    ui.notifications.error("Foundry DialogV2 is unavailable; weapon installation cannot be completed.");
    return false;
  }
  const result = await DialogV2.input({
    window: { title: `Equip Weapon — ${weapon.name}` },
    position: { width: 440 },
    content: `<form class="mech-weapon-install-form"><div class="form-group"><label>Mount location</label><select name="installLocation" required style="width:100%">${options}</select><p class="hint">Only mount locations allowed by this weapon and present on the Mecha are listed. Required mount slots are checked before equipping.</p></div></form>`,
    ok: { label: "Equip Weapon" },
    rejectClose: false
  });
  if (!result?.installLocation) { await sheet.render(false); return false; }

  const weaponStats = component?.stats ?? reference.editedStats ?? reference.mechStats ?? {};
  const mechTier = Number(actor.getFlag("sfrpg-mech-sheet", "mechData")?.tier);
  const weaponLevel = Number(reference.weaponLevel ?? weaponStats.weaponLevel ?? weaponStats.level);
  if (Number.isInteger(mechTier) && mechTier >= 1 && mechTier <= 20 &&
      Number.isInteger(weaponLevel) && weaponLevel > mechTier + 1) {
    ui.notifications.warn(`A tier ${mechTier} Mecha cannot install a weapon above level ${mechTier + 1}.`);
    return false;
  }
  const validation = validateMechWeaponInstallation([...actor.items], weapon, result.installLocation, weapon.id);
  if (!validation.valid) {
    ui.notifications.warn(validation.reason);
    return false;
  }
  await weapon.update({ "flags.sfrpg-mech-sheet.weaponInstallation": {
    installed: true,
    installLocation: validation.location,
    hostItemId: validation.hostItemId,
    slotCount: validation.required,
    installedAt: new Date().toISOString()
  }});
  await logAction(actor, `Installed weapon: ${weapon.name} in ${validation.location}`);
  ui.notifications.info(`${weapon.name} equipped in ${validation.location} (${validation.used + validation.required}/${validation.capacity} mount slots used).`);
  await sheet.render(false);
  return true;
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

const MECH_TIER_ATTACK = {1:8,2:8,3:8,4:8,5:9,6:9,7:9,8:9,9:9,10:10,11:10,12:10,13:10,14:10,15:11,16:11,17:11,18:11,19:11,20:12};

function getMechWeaponStats(item) {
  const component = getMechComponent(item);
  const reference = item.flags?.["sfrpg-mech-sheet"]?.weaponReference ?? {};
  const stats = component?.stats ?? reference.editedStats ?? reference.mechStats ?? null;
  return item.type === "weapon" && stats ? stats : null;
}

function prepareMechWeaponRoll(item, actor, isDamage, operator, attackStatistic, effectiveStrengthModifier) {
  const stats = getMechWeaponStats(item);
  if (!stats) return null;
  const reference = item.flags?.["sfrpg-mech-sheet"]?.weaponReference ?? {};
  const mech = actor.getFlag("sfrpg-mech-sheet", "mechData") ?? {};
  const tier = Math.max(1, Math.min(20, Math.floor(Number(mech.tier) || 1)));
  const damageProfile = getMechWeaponDamage(stats, reference, tier, effectiveStrengthModifier ?? mech.strMod);
  if (damageProfile.invalidReason || (isDamage && !damageProfile.formula)) {
    ui.notifications.warn(damageProfile.invalidReason ?? "This Mech weapon does not have a valid damage profile.");
    return null;
  }
  const level = damageProfile.level;
  const melee = damageProfile.melee;
  const attackType = melee ? "melee" : "ranged";
  const upperLimbs = [...actor.items].filter(entry => isInstalledMechComponent(entry) && String(getMechComponent(entry)?.category ?? "").toLowerCase() === "upper limb");
  const limbBonus = upperLimbs.reduce((sum, entry) => {
    const component = getMechComponent(entry) ?? {};
    const limb = component.stats ?? {};
    const structured = Number(limb.attackBonuses?.[attackType]);
    const legacy = Number(limb[attackType === "melee" ? "meleeAttackBonus" : "rangedAttackBonus"] ?? limb.attackBonus);
    let bonus = Number.isFinite(structured) ? structured : (Number.isFinite(legacy) ? legacy : 0);
    const choice = entry.flags?.["sfrpg-mech-sheet"]?.installation?.choices?.attackFocus;
    if (choice === attackType) bonus += Number(component.choices?.attackFocus?.bonus) || 0;
    return sum + bonus;
  }, 0);
  const operatorValues = [operator?.stats?.bab, operator?.stats?.pilotingRanks]
    .filter(value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)))
    .map(Number);
  const operatorBonus = isDamage ? 0 : Math.max(...operatorValues);
  if (!isDamage && !operatorValues.length) return null;
  // Tech Revolution: tier BAB + the firing operator's higher BAB/Piloting
  // ranks + upper-limb bonuses. Apply the attack penalty from the weapon's
  // installed location when that system is malfunctioning.
  const installation = item.flags?.["sfrpg-mech-sheet"]?.weaponInstallation ?? {};
  const location = String(installation.installLocation ?? "").toLowerCase();
  const failureKey = location === "upper limb" ? "failUpperLimbs"
    : location === "lower limb" ? "failLowerLimbs"
    : location === "frame" ? "failFrame" : null;
  const failure = failureKey ? (mech[failureKey] ?? {}) : {};
  if (!isDamage && failure.inop) {
    return null;
  }
  const failurePenalty = !isDamage && failure.malf ? -2 : 0;
  const mechAttack = (MECH_TIER_ATTACK[tier] ?? 8) + operatorBonus + limbBonus + failurePenalty;
  const ability = melee ? "str" : "dex";
  const abilityMod = Number(actor.system?.abilities?.[ability]?.mod) || 0;
  const prior = {
    attackBonus: item.system.attackBonus,
    ability: item.system.ability,
    proficient: item.system.proficient,
    damageParts: foundry.utils.deepClone(item.system.damage?.parts ?? [])
  };
  // Starfinder's native roll adds an ability modifier and applies its normal
  // weapon-proficiency penalty. Mecha attacks use the Tech Revolution attack
  // formula instead, so temporarily suppress both character-weapon mechanics.
  item.updateSource({
    "system.attackBonus": mechAttack - abilityMod,
    "system.ability": ability,
    "system.proficient": true
  });
  if (isDamage && damageProfile.formula) {
    const types = prior.damageParts[0]?.types ?? {};
    item.updateSource({"system.damage.parts": [{name: "Mech weapon damage", formula: damageProfile.formula, group: null, isPrimarySection: false, types: foundry.utils.deepClone(types)}]});
  }
  return () => item.updateSource({
    "system.attackBonus": prior.attackBonus,
    "system.ability": prior.ability,
    "system.proficient": prior.proficient,
    "system.damage.parts": prior.damageParts
  });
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

  const bab = Number(selected.stats?.bab);
  const piloting = Number(selected.stats?.pilotingRanks);
  const hasBab = selected.stats?.bab !== null && selected.stats?.bab !== undefined && Number.isFinite(bab);
  const hasPiloting = selected.stats?.pilotingRanks !== null && selected.stats?.pilotingRanks !== undefined && Number.isFinite(piloting);
  if (!hasBab && !hasPiloting) {
    ui.notifications.warn(`${selected.name} has neither a readable BAB nor Piloting rank value for Mecha attacks.`);
    return null;
  }
  const statistic = hasPiloting && (!hasBab || piloting > bab) ? "piloting" : "bab";
  await item.update({ "flags.sfrpg-mech-sheet.weaponReference.operatorUuid": selected.uuid });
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
    const initialHasBab = operator?.stats?.bab !== null && operator?.stats?.bab !== undefined && Number.isFinite(Number(operator.stats.bab));
    const initialHasPiloting = operator?.stats?.pilotingRanks !== null && operator?.stats?.pilotingRanks !== undefined && Number.isFinite(Number(operator.stats.pilotingRanks));
    if (!operator || (!initialHasBab && !initialHasPiloting)) {
      operator = await chooseWeaponOperator(sheet, item, operator?.uuid ?? reference.operatorUuid ?? "");
      if (!operator) return;
    }
    const bab = Number(operator.stats?.bab);
    const piloting = Number(operator.stats?.pilotingRanks);
    const hasBab = operator.stats?.bab !== null && operator.stats?.bab !== undefined && operator.stats?.bab !== "" && Number.isFinite(bab);
    const hasPiloting = operator.stats?.pilotingRanks !== null && operator.stats?.pilotingRanks !== undefined && operator.stats?.pilotingRanks !== "" && Number.isFinite(piloting);
    attackStatistic = hasPiloting && (!hasBab || piloting > bab) ? "piloting" : "bab";
  }
  if (mechWeaponStats && !isDamage && item.flags?.["sfrpg-mech-sheet"]?.weaponInstallation?.installed !== true) {
    ui.notifications.warn(`${item.name} must be installed in a Mecha slot before it can be fired.`);
    return;
  }
  if (mechWeaponStats && !isDamage) {
    const capacity = Number(mechWeaponStats.capacity);
    if (Number.isInteger(capacity) && capacity > 0) {
      const ammo = item.flags?.["sfrpg-mech-sheet"]?.weaponAmmunition ?? {};
      const current = Number.isInteger(Number(ammo.current)) ? Math.max(0, Math.min(capacity, Number(ammo.current))) : capacity;
      if (current <= 0) { ui.notifications.warn(`${item.name} is out of ammunition. Reload it before firing again.`); return; }
    }
  }
  await logAction(sheet.actor, `Rolled ${isDamage ? 'Damage' : 'Attack'} for ${item.name}${operator ? ` (operator: ${operator.name}, ${attackStatistic === "piloting" ? "Piloting" : "BAB"})` : ""}`);
  const restore = mechWeaponStats ? prepareMechWeaponRoll(item, sheet.actor, isDamage, operator, attackStatistic, sheet._lastMechData?.strMod) : null;
  if (mechWeaponStats && !restore) {
    if (!isDamage) ui.notifications.warn("This weapon cannot be fired with the selected operator or its current system condition.");
    return;
  }
  try {
    if (isDamage) return await item.rollDamage({ event });
    const result = await item.rollAttack({ event });
    if (mechWeaponStats && result !== null && result !== undefined) {
      const capacity = Number(mechWeaponStats.capacity);
      if (Number.isInteger(capacity) && capacity > 0) {
        const ammo = item.flags?.["sfrpg-mech-sheet"]?.weaponAmmunition ?? {};
        const current = Number.isInteger(Number(ammo.current)) ? Math.max(0, Math.min(capacity, Number(ammo.current))) : capacity;
        if (current > 0) await item.update({"flags.sfrpg-mech-sheet.weaponAmmunition": {...ammo, current: current - 1}});
      }
      await sheet.render(false);
    }
    return result;
  } finally {
    restore?.();
  }
}

export async function handleMechWeaponReload(sheet, event) {
  event.preventDefault(); event.stopPropagation();
  const id = event.currentTarget?.dataset?.itemId;
  const weapon = id ? sheet.actor.items.get(id) : null;
  const stats = weapon ? getMechWeaponStats(weapon) : null;
  const capacity = Number(stats?.capacity);
  if (!weapon || !stats || !Number.isInteger(capacity) || capacity <= 0 || !sheet.actor.isOwner) return;
  const ammo = weapon.flags?.["sfrpg-mech-sheet"]?.weaponAmmunition ?? {};
  const current = Number.isInteger(Number(ammo.current)) ? Math.max(0, Math.min(capacity, Number(ammo.current))) : capacity;
  // One or more installed Ammo Reserve systems add two reloads to the
  // Mecha's normal two-reload allowance. Additional copies do not stack.
  const hasAmmoReserve = [...sheet.actor.items].some(entry => isInstalledMechComponent(entry) &&
    String(getMechComponent(entry)?.componentId ?? "").toLowerCase() === "ammoreserve00000");
  const reserveMaximum = hasAmmoReserve ? 4 : 2;
  const spent = Number.isInteger(Number(ammo.reservesSpent)) ? Math.max(0, Math.min(reserveMaximum, Number(ammo.reservesSpent))) : 0;
  if (current >= capacity) { ui.notifications.info(`${weapon.name} is already fully loaded.`); return; }
  if (spent >= reserveMaximum) { ui.notifications.warn(`${weapon.name} has no reload reserves remaining.`); return; }
  await weapon.update({"flags.sfrpg-mech-sheet.weaponAmmunition": {...ammo, current: capacity, reservesSpent: spent + 1}});
  await logAction(sheet.actor, `Reloaded ${weapon.name} (move action; ${spent + 1} of ${reserveMaximum} reloads used)`);
  ui.notifications.info(`${weapon.name} reloaded. One reload reserve was expended (move action).`);
  await sheet.render(false);
}

export async function handleMechWeaponReserveRestore(sheet, event) {
  event.preventDefault(); event.stopPropagation();
  const id = event.currentTarget?.dataset?.itemId;
  const weapon = id ? sheet.actor.items.get(id) : null;
  const stats = weapon ? getMechWeaponStats(weapon) : null;
  const capacity = Number(stats?.capacity);
  if (!weapon || !stats || !Number.isInteger(capacity) || capacity <= 0 || !sheet.actor.isOwner) return;
  const ammo = weapon.flags?.["sfrpg-mech-sheet"]?.weaponAmmunition ?? {};
  const hasAmmoReserve = [...sheet.actor.items].some(entry => isInstalledMechComponent(entry) &&
    String(getMechComponent(entry)?.componentId ?? "").toLowerCase() === "ammoreserve00000");
  const reserveMaximum = hasAmmoReserve ? 4 : 2;
  const spent = Number.isInteger(Number(ammo.reservesSpent))
    ? Math.max(0, Math.min(reserveMaximum, Number(ammo.reservesSpent))) : 0;
  if (spent <= 0) {
    ui.notifications.info(`${weapon.name} already has all reload reserves available.`);
    return;
  }
  await weapon.update({"flags.sfrpg-mech-sheet.weaponAmmunition": {...ammo, reservesSpent: 0}});
  await logAction(sheet.actor, `Restored ${weapon.name} reload reserves (${reserveMaximum} available; rearmed between encounters)`);
  ui.notifications.info(`${weapon.name} reload reserves restored. This is intended for rearming between encounters.`);
  await sheet.render(false);
}

export async function handleItemEdit(sheet, event) {
  event.preventDefault();
  event.stopPropagation();
  const itemId = $(event.currentTarget).closest('.item').data('item-id');
  const item = sheet.actor.items.get(itemId);
  if (!item || !sheet.actor.isOwner) return;
  const flags = item.flags?.["sfrpg-mech-sheet"] ?? {};
  const isMechWeapon = item.type === "weapon" && (
    Boolean(flags.weaponReference) || String(flags.mechComponent?.category ?? "").toLowerCase() === "weapon"
  );
  if (isMechWeapon) {
    openMechWeaponSheet(item);
    return;
  }

  // Purchaser-selected component options belong to the actor-owned installed
  // copy, never to the shared compendium catalogue item.
  const component = getMechComponent(item);
  const choices = component?.choices && typeof component.choices === "object" ? component.choices : {};
  const choiceEntries = Object.entries(choices).filter(([, definition]) =>
    Array.isArray(definition?.options) && definition.options.length
  );
  if (choiceEntries.length) {
    const DialogV2 = foundry.applications?.api?.DialogV2;
    if (!DialogV2?.input) {
      ui.notifications.error("Component choices require Foundry DialogV2.");
      return;
    }
    const currentChoices = flags.installation?.choices ?? {};
    const fields = choiceEntries.map(([key, definition]) => {
      const options = definition.options.map(value =>
        '<option value="' + escapeHtml(value) + '" ' +
        (currentChoices[key] === value ? "selected" : "") + '>' +
        escapeHtml(String(value).replace(/^./, character => character.toUpperCase())) +
        '</option>'
      ).join("");
      return '<div class="form-group"><label>' + escapeHtml(definition.label ?? key) +
        '</label><select name="' + escapeHtml(key) + '" style="width:100%">' +
        '<option value="">Choose...</option>' + options + '</select>' +
        (definition.description ? '<p class="hint">' + escapeHtml(definition.description) + '</p>' : '') +
        '</div>';
    }).join("");
    const result = await DialogV2.input({
      window: { title: "Component Options: " + item.name, resizable: true },
      content: '<form class="mech-component-choice-form">' + fields + '</form>',
      ok: { label: "Save Choices" },
      rejectClose: false
    });
    if (!result) return;
    const installation = foundry.utils.deepClone(flags.installation ?? {});
    installation.choices = { ...(installation.choices ?? {}) };
    for (const [key] of choiceEntries) {
      const selected = String(result[key] ?? "");
      if (selected) installation.choices[key] = selected;
      else delete installation.choices[key];
    }
    await item.update({ "flags.sfrpg-mech-sheet.installation": installation });
    ui.notifications.info("Component choices saved for " + item.name + ".");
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

async function addMechWeaponReference(sheet, sourceItem, openEditor = false) {
  const source = sourceItem.toObject();
  delete source._id;
  // Catalogue Mech Weapons use their own Item type and sheet. Convert the
  // actor-owned installed copy to native Starfinder weapon type so its
  // attack/damage roll methods and existing Mecha combat integration remain.
  if (source.type === "sfrpg-mech-sheet.mechWeapon") source.type = "weapon";
  const priorReference = source.flags?.["sfrpg-mech-sheet"]?.weaponReference ?? {};
  const priorComponent = source.flags?.["sfrpg-mech-sheet"]?.mechComponent ?? {};
  // Custom Starfinder weapons created through Add Weapon must be explicitly
  // marked as Mech weapons before they are copied to the Mecha. Catalogue
  // weapons already carry this metadata and retain their original definition.
  if (!priorComponent.category) {
    foundry.utils.setProperty(source, "flags.sfrpg-mech-sheet.mechComponent", {
      ...priorComponent,
      category: "Weapon",
      componentId: `custom-mech-weapon-${source._id ?? foundry.utils.randomID()}`,
      componentType: "mech-weapon",
      schemaVersion: 2,
      stats: foundry.utils.deepClone(priorComponent.stats ?? priorReference.editedStats ?? priorReference.mechStats ?? {})
    });
  }
  foundry.utils.setProperty(source, "flags.sfrpg-mech-sheet.weaponReference", {
    ...priorReference,
    sourceUuid: sourceItem.uuid,
    sourceComponentId: sourceItem.id,
    sourcePack: sourceItem.pack ?? null,
    sourceKind: sourceItem.pack ? "compendium" : "custom",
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
  if (openEditor) openMechWeaponSheet(added);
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
  return sourceItem ? addMechWeaponReference(sheet, sourceItem, false) : false;
}

export async function handleAddWeapon(sheet, event) {
  event?.preventDefault?.();
  event?.stopPropagation?.();
  if (!sheet.actor.isOwner) return false;
  try {
    // Create the actor-owned Mech weapon directly. Do not launch Foundry's
    // native weapon creation dialog/sheet; the dedicated Mech Weapon sheet is
    // the only editor shown for this workflow.
    const id = foundry.utils.randomID();
    const source = {
      _id: id,
      name: "New Mech Weapon",
      type: "weapon",
      system: {},
      flags: {
        "sfrpg-mech-sheet": {
          mechComponent: {
            category: "Weapon",
            componentId: `custom-mech-weapon-${id}`,
            componentType: "mech-weapon",
            schemaVersion: 2,
            stats: {
              weaponLevel: 1,
              level: 1,
              weaponType: "ranged",
              type: "ranged",
              damageCategory: "medium",
              damage: "medium",
              damageType: "A",
              slotCount: 1,
              slotsRequired: 1,
              slotTypes: ["upper limb"],
              slotType: "upper limb",
              mpCostMultiplier: 2,
              mpCostPerTier: 2
            }
          },
          weaponReference: {
            sourceKind: "custom",
            weaponLevel: 1,
            editedStats: {
              weaponLevel: 1,
              level: 1,
              weaponType: "ranged",
              type: "ranged",
              damageCategory: "medium",
              damage: "medium",
              damageType: "A",
              slotCount: 1,
              slotsRequired: 1,
              slotTypes: ["upper limb"],
              slotType: "upper limb",
              mpCostMultiplier: 2,
              mpCostPerTier: 2
            },
            addedAt: new Date().toISOString()
          }
        }
      }
    };
    const created = await sheet.actor.createEmbeddedDocuments("Item", [source]);
    const added = created?.[0];
    if (!added) {
      ui.notifications.error("Could not create the new Mech weapon.");
      return false;
    }
    await logAction(sheet.actor, `Created new Mech weapon: ${added.name}`);
    openMechWeaponSheet(added);
    await sheet.render(false);
    return true;
  } catch (error) {
    console.error("SFRPG Mech Sheet | Could not create new Mech weapon.", error);
    ui.notifications.error("Could not create the Mech weapon. See the console for details.");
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
