/**
 * Mech component schema and native Starfinder modifier integration.
 * Only effects with a confirmed native Starfinder modifier mapping are automated.
 */
export const MECH_COMPONENT_SCHEMA_VERSION = 2;
export const MECH_MODULE_ID = "sfrpg-mech-sheet";
export const REINFORCED_FRAME_MODIFIER_ID = "mech-reinforced-frame-hit-points";

export function getMechComponent(item) {
  return item?.flags?.[MECH_MODULE_ID]?.mechComponent ?? null;
}

const CUSTOM_COMPONENT_CATEGORIES = new Set([
  "frame", "upper limb", "lower limb", "power core", "power core template",
  "auxiliary system", "upgrade", "weapon"
]);

function parseComponentValue(value) {
  const text = String(value ?? "").trim().replace(/\s+/g, " ");
  if (!text) return "";
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return Number(text);
  return text;
}

function canonicalComponentStat(label) {
  const key = String(label ?? "").trim().replace(/\s+/g, "").toLowerCase();
  const names = {
    basehp: "baseHP", hpadvancement: "hpAdvancement", hardness: "hardness",
    eac: "EAC", kac: "KAC", fort: "Fort", fortitude: "Fort",
    ref: "Ref", reflex: "Ref", speed: "speed", strength: "Strength",
    frameslots: "frameSlots", auxslots: "auxSlots", operators: "operators",
    slots: "slots", slotsrequired: "slotsRequired", level: "level",
    weaponlevel: "weaponLevel", capacity: "capacity", range: "range",
    damage: "damage", damagetype: "damageType", usage: "usage",
    cost: "cost", critical: "critical", special: "special"
  };
  return names[key] ?? String(label ?? "").trim();
}

/**
 * Return component metadata from either the module flag or a user-created
 * Starfinder Goods item. Custom Goods are recognized only when their
 * description explicitly declares a supported Category and contains a
 * Component Statistics table. The source document is never modified here.
 */
export function getMechComponentForInstallation(item) {
  const stored = getMechComponent(item);
  if (stored) {
    const component = foundry.utils.deepClone(stored);
    if (!component.componentType && CUSTOM_COMPONENT_CATEGORIES.has(normalizeMechComponentCategory(component.category))) {
      component.componentType = "mech-component";
      component.schemaVersion ??= MECH_COMPONENT_SCHEMA_VERSION;
      component.automationStatus ??= "reference";
      component.componentId ??= `custom-${item.id}`;
    }
    return component;
  }
  if (item?.type !== "goods") return null;

  const description = item.system?.description?.value
    ?? item.system?.description?.chat
    ?? item.system?.description
    ?? "";
  if (!description) return null;

  const parsed = new DOMParser().parseFromString(String(description), "text/html");
  const text = parsed.body?.textContent ?? String(description).replace(/<[^>]*>/g, " ");
  const categoryMatch = text.match(/\bCategory\s*:\s*(Frame|Upper\s+Limb|Lower\s+Limb|Power\s+Core(?:\s+Template)?|Auxiliary\s+System|Upgrade|Weapon)\b/i);
  if (!categoryMatch) return null;
  const category = categoryMatch[1].replace(/\s+/g, " ").replace(/\b\w/g, c => c.toUpperCase());
  if (!CUSTOM_COMPONENT_CATEGORIES.has(normalizeMechComponentCategory(category))) return null;

  const stats = {};
  for (const row of parsed.querySelectorAll("table tr")) {
    const cells = [...row.querySelectorAll("th, td")];
    if (cells.length < 2) continue;
    const label = cells[0].textContent.trim();
    const value = cells.slice(1).map(cell => cell.textContent.trim()).filter(Boolean).join(" ");
    if (!label || !value || /^component statistics$/i.test(label)) continue;
    stats[canonicalComponentStat(label)] = parseComponentValue(value);
  }

  // Also support simple text-based key/value descriptions when a user has
  // entered the statistics without an HTML table.
  if (!Object.keys(stats).length) {
    const statStart = text.search(/Component\s+Statistics/i);
    if (statStart >= 0) {
      const remainder = text.slice(statStart).replace(/^Component\s+Statistics/i, "");
      for (const line of remainder.split(/[\r\n]+/)) {
        const match = line.match(/^\s*([A-Za-z][A-Za-z0-9 ]{1,30})\s*[:=]\s*([^\r\n]+?)\s*$/);
        if (match) stats[canonicalComponentStat(match[1])] = parseComponentValue(match[2]);
      }
    }
  }
  if (!Object.keys(stats).length) return null;

  const sourceText = text.match(/\bSource\s*:\s*([^\n\r]+)/i)?.[1]?.trim() ?? "Custom";
  return {
    category,
    source: sourceText,
    summary: item.name,
    stats,
    kind: "component",
    schemaVersion: MECH_COMPONENT_SCHEMA_VERSION,
    componentType: "mech-component",
    slotGroup: normalizeMechComponentCategory(category).replace(/\s+/g, "-"),
    displayType: "Mech Component",
    modifiers: {},
    automationStatus: "reference",
    componentId: `custom-${item.id}`
  };
}

/** Canonical fixed installation slots used by the Systems tab. */
export const MECH_FIXED_COMPONENT_SLOTS = Object.freeze({
  frame: { key: "frame", label: "Frame", categories: ["frame"] },
  upperLimb: { key: "upperLimb", label: "Upper Limbs", categories: ["upper limb", "upperlimb"] },
  lowerLimb: { key: "lowerLimb", label: "Lower Limbs", categories: ["lower limb", "lowerlimb"] },
  powerCore: { key: "powerCore", label: "Power Plant / Core", categories: ["power core", "powercore"] },
  powerCoreTemplate: { key: "powerCoreTemplate", label: "Power Core Template", categories: ["power core template", "powercoretemplate"] }
});

export function normalizeMechComponentCategory(value) {
  return String(value ?? "").trim().toLowerCase().replace(/[\s_-]+/g, " ");
}

export function getMechComponentSlot(componentOrItem) {
  const component = componentOrItem?.flags?.[MECH_MODULE_ID]?.mechComponent ?? componentOrItem ?? {};
  const category = normalizeMechComponentCategory(component.category);
  for (const slot of Object.values(MECH_FIXED_COMPONENT_SLOTS)) {
    if (slot.categories.includes(category)) return { key: slot.key, label: slot.label };
  }
  return null;
}

/**
 * Validate fixed-slot restrictions before installation. This is deliberately
 * limited to the five single-instance Tech Revolution component categories;
 * auxiliary systems and upgrades retain their existing repeatability behavior.
 */
export function validateMechComponentInstallation(actorItems = [], candidate, candidateItemId = null) {
  const component = candidate?.flags?.[MECH_MODULE_ID]?.mechComponent ?? candidate ?? {};
  const slot = getMechComponentSlot(component);
  if (!slot) return { valid: true, slotKey: null, slotLabel: null };

  const conflict = actorItems.find(item => {
    if (candidateItemId && item.id === candidateItemId) return false;
    if (!isInstalledMechComponent(item)) return false;
    const installedSlot = getMechComponentSlot(item);
    return installedSlot?.key === slot.key;
  });

  if (conflict) {
    return {
      valid: false,
      slotKey: slot.key,
      slotLabel: slot.label,
      reason: `The ${slot.label.toLowerCase()} slot is already occupied by ${conflict.name}. Uninstall it before installing ${candidate?.name ?? component.name ?? "this component"}.`,
      conflictingItem: conflict
    };
  }
  return { valid: true, slotKey: slot.key, slotLabel: slot.label };
}

/** Validate auxiliary-system capacity without mutating actor documents. */
export function validateMechAuxiliaryCapacity(actorItems = [], candidate, candidateItemId = null) {
  const component = candidate?.flags?.[MECH_MODULE_ID]?.mechComponent ?? candidate ?? {};
  if (normalizeMechComponentCategory(component.category) !== "auxiliary system") return { valid: true };
  const installed = actorItems.filter(item => item.id !== candidateItemId && isInstalledMechComponent(item) &&
    normalizeMechComponentCategory(getMechComponent(item)?.category) === "auxiliary system");
  const frame = actorItems.find(item => isInstalledMechComponent(item) &&
    normalizeMechComponentCategory(getMechComponent(item)?.category) === "frame");
  const frameStats = getMechComponent(frame)?.stats ?? {};
  const capacity = Number(frameStats.auxSlots);
  if (!frame || !Number.isFinite(capacity)) return { valid: false, reason: "Install a frame with defined auxiliary-slot capacity before installing auxiliary systems." };
  const used = installed.reduce((sum, item) => {
    const stats = getMechComponent(item)?.stats ?? {};
    const slots = Number(stats.auxSlots ?? stats.slotsRequired ?? stats.slots ?? 1);
    return sum + (Number.isFinite(slots) && slots > 0 ? slots : 1);
  }, 0);
  const stats = component.stats ?? {};
  const required = Number(stats.auxSlots ?? stats.slotsRequired ?? stats.slots ?? 1);
  const cost = Number.isFinite(required) && required > 0 ? required : 1;
  if (used + cost > capacity) return { valid: false, used, capacity, required: cost, reason: `Not enough auxiliary slots: ${used} of ${capacity} are used; ${candidate?.name ?? component.name ?? "This system"} requires ${cost}.` };
  return { valid: true, used, capacity, required: cost };
}

/**
 * Validate an explicit weapon installation against the installed frame or limb
 * component's location-specific capacity. Only weapons with installation.installed
 * and a recognized installLocation consume slots; legacy inventory weapons remain
 * uninstalled and do not consume an assumed location.
 */
export function validateMechWeaponInstallation(actorItems = [], weapon, installLocation, candidateItemId = weapon?.id ?? null) {
  const moduleFlags = weapon?.flags?.[MECH_MODULE_ID] ?? {};
  const component = moduleFlags.mechComponent ?? {};
  const reference = moduleFlags.weaponReference ?? {};
  const stats = component.stats ?? reference.editedStats ?? reference.mechStats ?? {};
  const location = normalizeMechComponentCategory(installLocation);
  const locationConfig = {
    frame: { category: "frame", capacityKey: "frameSlots", label: "Frame" },
    "upper limb": { category: "upper limb", capacityKey: "upperLimbSlots", label: "Upper Limb" },
    "lower limb": { category: "lower limb", capacityKey: "lowerLimbSlots", label: "Lower Limb" }
  }[location];
  if (!locationConfig) return { valid: false, reason: "Choose a valid installation location." };

  const allowedRaw = stats.allowedSlotLocations ?? stats.slotTypes ?? stats.slotType ?? "";
  const allowed = (Array.isArray(allowedRaw) ? allowedRaw : String(allowedRaw).split(/\\s+or\\s+|[,;]/))
    .map(normalizeMechComponentCategory).filter(Boolean);
  if (!allowed.includes(location)) {
    return { valid: false, reason: `${weapon?.name ?? "This weapon"} is not permitted in the ${locationConfig.label.toLowerCase()} location.` };
  }

  const host = actorItems.find(item => isInstalledMechComponent(item) &&
    normalizeMechComponentCategory(getMechComponent(item)?.category) === locationConfig.category);
  if (!host) {
    return { valid: false, reason: `Install a ${locationConfig.label.toLowerCase()} component with defined weapon-slot capacity first.` };
  }
  const capacity = Number(getMechComponent(host)?.stats?.[locationConfig.capacityKey]);
  if (!Number.isInteger(capacity) || capacity < 0) {
    return { valid: false, reason: `${host.name} does not define a valid ${locationConfig.label.toLowerCase()} weapon-slot capacity.` };
  }

  const used = actorItems.reduce((sum, item) => {
    if (item.id === candidateItemId) return sum;
    const installation = item.flags?.[MECH_MODULE_ID]?.weaponInstallation;
    if (item.type !== "weapon" || installation?.installed !== true ||
      normalizeMechComponentCategory(installation.installLocation) !== location) return sum;
    const itemComponent = getMechComponent(item);
    const itemReference = item.flags?.[MECH_MODULE_ID]?.weaponReference ?? {};
    const itemStats = itemComponent?.stats ?? itemReference.editedStats ?? itemReference.mechStats ?? {};
    const slots = Number(itemStats.slotCount ?? itemStats.slotsRequired ?? 1);
    return sum + (Number.isInteger(slots) && slots > 0 ? slots : 1);
  }, 0);
  const required = Number(stats.slotCount ?? stats.slotsRequired ?? 1);
  const cost = Number.isInteger(required) && required > 0 ? required : 1;
  if (used + cost > capacity) {
    return {
      valid: false, location, used, capacity, required: cost,
      reason: `Not enough ${locationConfig.label.toLowerCase()} slots: ${used} of ${capacity} are used; ${weapon?.name ?? "This weapon"} requires ${cost}.`
    };
  }
  return { valid: true, location, used, capacity, required: cost, hostItemId: host.id };
}

export function isInstalledMechComponent(item) {
  return Boolean(
    getMechComponent(item) &&
    item.flags?.[MECH_MODULE_ID]?.installation?.installed === true
  );
}

export function getMechTier(tierValue) {
  const match = String(tierValue ?? "").match(/-?\d+(?:\.\d+)?/);
  return Math.max(0, Number(match?.[0]) || 0);
}

/**
 * Calculate display information from installed components. This function does not
 * write actor data; actual HP changes are handled by the native SFRPG modifier API.
 */
export function calculateMechComponentEffects(items = [], tierValue = 0, nativeModifierItemIds = null) {
  const tier = getMechTier(tierValue);
  const totals = {
    hpBaseBonus: 0,
    hpAdvancementBonus: 0,
    hpMaxBonus: 0,
    activeEffects: [],
    referenceOnly: []
  };

  for (const item of items) {
    if (!isInstalledMechComponent(item)) continue;
    const component = getMechComponent(item) ?? {};
    const modifiers = component.modifiers ?? {};
    const hp = modifiers.hitPoints;
    const supportedEffects = [];
    const isSupportedReinforcedFrame = component.componentId === "reinforcedframe0" && hp &&
      (nativeModifierItemIds === null || nativeModifierItemIds.has(item.id));

    if (isSupportedReinforcedFrame) {
      const base = Number(hp.base) || 0;
      const advancement = Number(hp.advancement) || 0;
      const bonus = base + advancement * tier;
      totals.hpBaseBonus += base;
      totals.hpAdvancementBonus += advancement;
      totals.hpMaxBonus += bonus;
      supportedEffects.push(`${base >= 0 ? "+" : ""}${base} base HP and ${advancement >= 0 ? "+" : ""}${advancement} HP per tier (${bonus >= 0 ? "+" : ""}${bonus} at tier ${tier})`);
    }

    const movement = Number(modifiers.movement?.allSpeeds);
    if (Number.isFinite(movement) && movement !== 0) {
      supportedEffects.push(`${movement > 0 ? "+" : ""}${movement} ft. to all movement speeds`);
    }
    for (const [key, label] of [["eac", "EAC"], ["kac", "KAC"]]) {
      const value = Number(modifiers.defenses?.[key]);
      if (Number.isFinite(value) && value !== 0) supportedEffects.push(`${value > 0 ? "+" : ""}${value} ${label}`);
    }
    for (const [key, label] of [["fortitude", "Fortitude"], ["reflex", "Reflex"]]) {
      const value = Number(modifiers.savingThrows?.[key]);
      if (Number.isFinite(value) && value !== 0) supportedEffects.push(`${value > 0 ? "+" : ""}${value} ${label}`);
    }

    if (supportedEffects.length) {
      totals.activeEffects.push({
        id: item.id,
        name: item.name ?? "Mech component",
        category: component.category ?? "Component",
        summary: `Automated profile effect: ${supportedEffects.join("; ")}.`
      });
    } else {
      totals.referenceOnly.push({
        id: item.id,
        name: item.name ?? "Mech component",
        category: component.category ?? "Component",
        summary: component.summary ?? "This component's mechanical effects are not automated yet."
      });
    }
  }

  return totals;
}

/**
 * Synchronize the module-owned Reinforced Frame modifier on an actor-owned Item.
 * The modifier is created/updated through Starfinder's native Item.addModifier API.
 * It is never written to a compendium document.
 */
export async function synchronizeNativeComponentModifier(item, tierValue, installed = true) {
  const component = getMechComponent(item);
  if (!component || component.componentId !== "reinforcedframe0" || !item?.actor) return false;

  if (item.pack) {
    console.warn("SFRPG Mech Sheet | Refusing to modify a compendium component source.");
    return false;
  }

  const hp = component.modifiers?.hitPoints;
  if (!hp) return false;
  const actorHp = foundry.utils.getProperty(item.actor.system, "attributes.hp");
  if (!actorHp || typeof actorHp !== "object") {
    console.warn(`SFRPG Mech Sheet | ${item.name} remains reference-only because this vehicle has no native system.attributes.hp data.`);
    return false;
  }

  const tier = getMechTier(tierValue);
  const modifierValue = (Number(hp.base) || 0) + (Number(hp.advancement) || 0) * tier;
  const modifiers = foundry.utils.deepClone(item.system?.modifiers ?? []);
  const existingIndex = modifiers.findIndex(modifier =>
    modifier.id === REINFORCED_FRAME_MODIFIER_ID || modifier._id === REINFORCED_FRAME_MODIFIER_ID
  );

  if (existingIndex >= 0) {
    const existing = modifiers[existingIndex];
    const changed = Number(existing.modifier) !== modifierValue || existing.enabled !== Boolean(installed);
    if (!changed) return true;
    existing.modifier = modifierValue;
    existing.enabled = Boolean(installed);
    existing.name = "Reinforced Frame — Hit Points";
    existing.effectType = "hit-points";
    existing.modifierType = "constant";
    existing.type = "untyped";
    existing.subtab = "permanent";
    existing.source = "Reinforced Frame";
    existing.notes = `Tech Revolution: ${hp.base} base HP and ${hp.advancement} HP per Mecha tier.`;
    try {
      await item.update({ "system.modifiers": modifiers });
      return true;
    } catch (error) {
      console.error("SFRPG Mech Sheet | Could not update native component modifier.", error);
      return false;
    }
  }

  if (!installed) return true;

  if (typeof item.addModifier !== "function") {
    console.error("SFRPG Mech Sheet | This Starfinder Item does not expose addModifier().", item);
    return false;
  }

  try {
    if (!Array.isArray(item.system?.modifiers)) {
      await item.update({ "system.modifiers": [] });
    }
    await item.addModifier({
      id: REINFORCED_FRAME_MODIFIER_ID,
      name: "Reinforced Frame — Hit Points",
      modifier: modifierValue,
      type: "untyped",
      modifierType: "constant",
      effectType: "hit-points",
      subtab: "permanent",
      valueAffected: "",
      enabled: true,
      source: "Reinforced Frame",
      notes: `Tech Revolution: ${hp.base} base HP and ${hp.advancement} HP per Mecha tier.`,
      condition: "",
      limitTo: ""
    });
    return true;
  } catch (error) {
    console.error("SFRPG Mech Sheet | Could not create native component modifier.", error);
    return false;
  }
}

/**
 * Migrate legacy Mecha HP flag values into the native Starfinder vehicle HP fields.
 * Existing non-zero native values always win; current HP is never clamped or reset here.
 */
export async function migrateLegacyMechHitPoints(actor, legacyMechData = {}) {
  const hp = foundry.utils.getProperty(actor?.system, "attributes.hp");
  if (!hp || typeof hp !== "object") return false;

  const nativeMax = Number(hp.max);
  const legacyMax = Number(legacyMechData.hpMax);
  if (nativeMax > 0 || !(legacyMax > 0)) return false;

  const legacyCurrent = Number(legacyMechData.hpCurrent);
  // Update maximum first. Starfinder clamps current HP against the actor's existing
  // maximum during _preUpdate, so writing max and current in one update can clamp
  // legacy current HP to zero when the old native maximum was zero.
  await actor.update({ "system.attributes.hp.max": legacyMax });
  // A zero native maximum indicates this legacy Mecha has not yet been migrated.
  // In that case migrate both legacy values, including a legitimate current HP of 0.
  // Once a non-zero native maximum exists, never overwrite current or maximum HP.
  await actor.update({
    "system.attributes.hp.value": Number.isFinite(legacyCurrent) ? legacyCurrent : legacyMax
  });
  return true;
}
