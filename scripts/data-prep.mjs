import { DAMAGE_TYPE_ABBR } from "./constants.mjs";
import { getMechWeaponDamage } from "./mech-weapon-damage.mjs";
import { getMechComponent, isInstalledMechComponent, calculateMechComponentEffects, synchronizeNativeComponentModifier, migrateLegacyMechHitPoints } from "./components.mjs";

// Normalize Starfinder/custom item location metadata for display. The system
// normally stores these as arrays, but world/imported Goods may contain strings
// or keyed objects. This is display-only: it never mutates the source Item.
function normalizeLocationList(value) {
  if (Array.isArray(value)) return value.map(entry => String(entry ?? '').trim()).filter(Boolean);
  if (typeof value === 'string') return value.split(/[,;\n]/).map(entry => entry.trim()).filter(Boolean);
  if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.every(([, enabled]) => typeof enabled === 'boolean')) {
      return entries.filter(([, enabled]) => enabled).map(([location]) => location);
    }
    return Object.values(value).flatMap(entry => normalizeLocationList(entry));
  }
  return [];
}

export async function prepareMechData(sheetInstance, options, baseContext = null) {
  const actor = sheetInstance.actor;
  const legacyMechData = actor.getFlag("sfrpg-mech-sheet", "mechData") || {};

  // Tech Revolution universal abilities and special actions. The PP amount and
  // action type are separate fields so players can adjust variable costs (such
  // as Called Shot) without changing the action requirement.
  const universalPPAbilities = [
    { cost: "1", action: "NA", name: "Aim" },
    { cost: "3", action: "NA", name: "Devastating Hit" },
    { cost: "1", action: "NA", name: "Maneuver" },
    { cost: "2", action: "NA", name: "Replenish" },
    { cost: "1", action: "NA", name: "Resist" },
    { cost: "1", action: "Standard", name: "Called Shot" },
    { cost: "", action: "Full", name: "Hurl" },
    { cost: "", action: "Move", name: "Scan" }
  ];
  const normalizeAbility = (row) => {
    const name = String(row?.name ?? "").trim();
    let action = String(row?.action ?? "").trim();
    let cost = String(row?.cost ?? "").trim();
    // Migrate the combined action labels used by 1.0.81/1.0.82.
    if (!action && row?.actionCost) {
      const legacy = String(row.actionCost);
      action = /^standard/i.test(legacy) ? "Standard" : /^full/i.test(legacy) ? "Full" : /^move/i.test(legacy) ? "Move" : "NA";
      if (name === "Called Shot" && !cost) cost = "1";
    }
    if (!action) action = "NA";
    if (!["NA", "Standard", "Full", "Move"].includes(action)) action = "NA";
    return { cost, action, name };
  };
  if (!Object.prototype.hasOwnProperty.call(legacyMechData, "ppAbilities")) {
    await actor.setFlag("sfrpg-mech-sheet", "mechData.ppAbilities", universalPPAbilities);
  } else if (Array.isArray(legacyMechData.ppAbilities)) {
    const existing = legacyMechData.ppAbilities.map(normalizeAbility);
    const existingNames = new Set(existing.map(row => row.name.toLowerCase()));
    const merged = [...existing];
    for (const defaultRow of universalPPAbilities) {
      if (!existingNames.has(defaultRow.name.toLowerCase())) merged.push(defaultRow);
    }
    // Preserve user-entered PP values, but migrate the old combined action field
    // into the new Actions column and give Called Shot its adjustable 1 PP default.
    const normalized = merged.map(row => {
      const original = legacyMechData.ppAbilities.find(item => String(item?.name ?? "").trim().toLowerCase() === row.name.toLowerCase());
      const result = normalizeAbility(original ?? row);
      if (result.name === "Called Shot" && result.cost === "") result.cost = "1";
      return result;
    });
    if (JSON.stringify(normalized) !== JSON.stringify(legacyMechData.ppAbilities)) {
      await actor.setFlag("sfrpg-mech-sheet", "mechData.ppAbilities", normalized);
    }
  }

  await migrateLegacyMechHitPoints(actor, legacyMechData);
  const data = baseContext ?? await super_getData(sheetInstance, options);

  const defaultMech = {
    size: "", tier: "", operators: "", strScore: "", strMod: "",
    hpCurrent: 0, hpMax: 0, spCurrent: 0, spMax: 0, hardness: 0,
    eac: 0, kac: 0, fortSave: "", refSave: "", initiative: "", ppCurrent: 0, ppMax: 0,
    ppInitial: 0, ppPerTurn: 0, bab: "", frame: "", upperLimbs: "",
    lowerLimbs: "", powerCore: "", speeds: "", auxSystems: "",
    upgrades: "", ppAbilities: "", notes: "", installedComponents: [], componentEffects: {},
    pilotActorUuid: "", passengerActorUuids: "", crew: { entries: [], count: 0, valid: true, message: "" }
  };

  const storedFlags = actor.getFlag("sfrpg-mech-sheet", "mechData") || {};
  data.mech = foundry.utils.mergeObject(defaultMech, storedFlags);
  data.mech.failureThresholds = storedFlags.failureThresholds || { twoThirds: false, oneThird: false };
  data.mech.pendingSystemFailures = Array.isArray(storedFlags.pendingSystemFailures) ? storedFlags.pendingSystemFailures : [];
  const activeFailureKeys = ["failUpperLimbs", "failLowerLimbs", "failFrame", "failAux", "failPowerCore", "failCockpit"];
  data.mech.failureRollHistory = (Array.isArray(storedFlags.failureRollHistory) ? storedFlags.failureRollHistory : [])
    .filter(entry => activeFailureKeys.includes(entry.systemKey) &&
      Boolean(storedFlags[entry.systemKey]?.malf || storedFlags[entry.systemKey]?.inop));
  data.mech.pendingFailureColumns = ["twoThirds", "oneThird"].map((threshold, index) => {
    const label = index === 0 ? "2/3 HP Damage" : "1/3 HP Damage";
    const pending = data.mech.pendingSystemFailures.find(entry => {
      const storedThreshold = String(entry?.threshold ?? "").toLowerCase();
      const storedLabel = String(entry?.label ?? "").toLowerCase();
      return storedThreshold === threshold.toLowerCase() ||
        storedLabel === label.toLowerCase() ||
        (threshold === "twoThirds" && (storedThreshold.includes("2/3") || storedThreshold.includes("twothird"))) ||
        (threshold === "oneThird" && (storedThreshold.includes("1/3") || storedThreshold.includes("onethird")));
    }) ?? null;
    return { threshold, label, pending, hasPending: Boolean(pending) };
  });
  data.mech.showPendingHpFailures = data.mech.pendingSystemFailures.length > 0;
  data.mech.hpFailureConditionMessages = data.mech.failureRollHistory.map(entry =>
    `HP Damage System Failure - ${entry.system}`
  );
  data.mech.wrecked = Boolean(storedFlags.wrecked);
  data.mech.destroyed = Boolean(storedFlags.destroyed);
  const failureDefinitions = [
    { key: "failUpperLimbs", id: "upperLimbs", label: "Upper Limbs" },
    { key: "failLowerLimbs", id: "lowerLimbs", label: "Lower Limbs" },
    { key: "failFrame", id: "frame", label: "Frame" },
    { key: "failAux", id: "auxiliary", label: "Auxiliary System" },
    { key: "failPowerCore", id: "powerCore", label: "Power Core" },
    { key: "failCockpit", id: "cockpit", label: "Cockpit" }
  ];
  const failureStates = failureDefinitions.map(definition => {
    const state = data.mech[definition.key] ?? {};
    const status = state.inop ? "INOPERABLE" : state.malf ? "MALFUNCTIONING" : "OPERATIONAL";
    return { ...definition, status, statusClass: state.inop ? "inoperable" : state.malf ? "malfunction" : "operational" };
  });
  data.mech.failureSystems = Object.fromEntries(failureStates.map(state => [state.id, state]));
  const inoperableCount = failureStates.filter(state => state.status === "INOPERABLE").length;
  const malfunctionCount = failureStates.filter(state => state.status === "MALFUNCTIONING").length;
  data.mech.failureStatus = data.mech.destroyed ? "DESTROYED"
    : data.mech.wrecked ? "WRECKED"
    : inoperableCount ? "INOPERABLE"
    : malfunctionCount ? "MALFUNCTIONING"
    : "OPERATIONAL";
  const failureParts = [];
  if (inoperableCount) failureParts.push(`${inoperableCount} INOPERABLE`);
  if (malfunctionCount) failureParts.push(`${malfunctionCount} MALFUNCTIONING`);
  data.mech.failureSummary = failureParts.length
    ? failureParts.join("  •  ")
    : data.mech.destroyed ? "Mecha destroyed."
    : data.mech.wrecked ? "Mecha wrecked at 0 HP."
    : "No active system failures.";
  data.mech.failureTabStatus = data.mech.destroyed || data.mech.wrecked || inoperableCount
    ? "inoperable" : malfunctionCount ? "malfunction" : "";

  // Older sheet data sometimes stored signed bonuses as strings such as "+2".
  // Normalize numeric fields for number inputs while preserving genuinely textual
  // values (for example, a custom speed description).
  const numericFields = ["tier", "hpCurrent", "hpMax", "spCurrent", "spMax", "ppCurrent", "ppMax", "ppInitial", "ppPerTurn", "fortSave", "refSave", "bab", "initiative", "strMod"];
  for (const key of numericFields) {
    const raw = data.mech[key];
    if (typeof raw === "string") {
      const normalized = raw.trim().replace(/^\+/, "");
      if (normalized !== "" && Number.isFinite(Number(normalized))) data.mech[key] = Number(normalized);
    }
  }

  const nativeHp = foundry.utils.getProperty(actor.system, "attributes.hp");
  if (nativeHp && Number(nativeHp.max) > 0) data.mech.hpMax = Number(nativeHp.max);
  if (nativeHp && nativeHp.value !== undefined && nativeHp.value !== null) data.mech.hpCurrent = Number(nativeHp.value) || 0;

  // Mecha system-failure thresholds are based on maximum HP, not the
  // generic Starfinder vehicle HP threshold field.
  const maximumHp = Number(data.mech.hpMax) || 0;
  data.mech.hpThresholds = maximumHp > 0
    ? {
        twoThirds: Math.floor(maximumHp * 2 / 3),
        oneThird: Math.floor(maximumHp / 3)
      }
    : { twoThirds: 0, oneThird: 0 };

  // These statistics are native vehicle fields. Read them from the same source
  // that the sheet writes to, rather than leaving stale module-flag values visible.
  const nativeStats = {
    threshold: "attributes.hp.threshold",
    hardness: "attributes.hardness",
    eac: "attributes.eac.value",
    kac: "attributes.kac.value"
  };
  for (const [displayKey, systemPath] of Object.entries(nativeStats)) {
    const nativeValue = foundry.utils.getProperty(actor.system, systemPath);
    if (nativeValue !== undefined && nativeValue !== null && nativeValue !== "") {
      data.mech[displayKey] = Number.isFinite(Number(nativeValue)) ? Number(nativeValue) : nativeValue;
    }
  }
  data.mech.actionLog = storedFlags.actionLog || [];

  // Installed component documents are native Starfinder Items with module-owned metadata.
  const actorItems = Array.from(sheetInstance.actor.items ?? []);
  const installedComponentItems = actorItems.filter(item =>
    isInstalledMechComponent(item) && getMechComponent(item)?.category !== "Weapon"
  );
  const tier = Math.max(1, Math.min(20, Math.floor(Number(data.mech.tier) || 1)));
  const strengthModifier = Number(data.mech.strMod) || 0;
  const upperLimbItems = installedComponentItems.filter(item => String(getMechComponent(item)?.category ?? '').toLowerCase() === 'upper limb');
  const upperLimbAttackBonusFor = (item, attackType) => {
    const component = getMechComponent(item) ?? {};
    const stats = component.stats ?? {};
    const structured = Number(stats.attackBonuses?.[attackType]);
    const legacy = Number(stats[attackType === "melee" ? "meleeAttackBonus" : "rangedAttackBonus"] ?? stats.attackBonus);
    let bonus = Number.isFinite(structured) ? structured : (Number.isFinite(legacy) ? legacy : 0);
    const choice = item.flags?.["sfrpg-mech-sheet"]?.installation?.choices?.attackFocus;
    if (choice === attackType) bonus += Number(component.choices?.attackFocus?.bonus) || 0;
    return bonus;
  };
  const upperLimbAttackBonuses = {
    melee: upperLimbItems.reduce((sum, item) => sum + upperLimbAttackBonusFor(item, "melee"), 0),
    ranged: upperLimbItems.reduce((sum, item) => sum + upperLimbAttackBonusFor(item, "ranged"), 0)
  };
  // The operator's BAB or Piloting ranks are applied at roll time for each weapon.


  // Keep the native Starfinder Item modifier in sync with the Mecha tier. The
  // helper is idempotent and only updates the module-owned modifier when needed.
  const nativeModifierItemIds = new Set();
  for (const item of installedComponentItems) {
    const synchronized = await synchronizeNativeComponentModifier(item, data.mech.tier, true);
    if (synchronized) nativeModifierItemIds.add(item.id);
  }
  // Re-read after any native Item modifier updates so the sheet displays the
  // system-prepared maximum rather than a stale pre-modifier value.
  const preparedNativeHp = foundry.utils.getProperty(actor.system, "attributes.hp");
  if (preparedNativeHp && Number(preparedNativeHp.max) > 0) data.mech.hpMax = Number(preparedNativeHp.max);
  if (preparedNativeHp && preparedNativeHp.value !== undefined && preparedNativeHp.value !== null) {
    data.mech.hpCurrent = Number(preparedNativeHp.value) || 0;
  }
  const componentEffects = calculateMechComponentEffects(installedComponentItems, data.mech.tier, nativeModifierItemIds);
  data.mech.componentEffects = componentEffects;
  data.mech.installedComponents = installedComponentItems.map(item => {
    const component = getMechComponent(item) ?? {};
    return {
      id: item.id,
      name: item.name,
      img: item.img,
      category: component.category ?? "Component",
      displayType: component.displayType ?? "Mech Component",
      summary: component.summary ?? item.system?.description?.value ?? "",
      automationStatus: component.automationStatus ?? "reference",
      slotKey: item.flags?.["sfrpg-mech-sheet"]?.installation?.slotKey ?? null,
      slotLabel: item.flags?.["sfrpg-mech-sheet"]?.installation?.slotLabel ?? null,
      hasAutomatedEffect: nativeModifierItemIds.has(item.id) && component.componentId === "reinforcedframe0"
    };
  });

  // Build the automatic construction profile from structured catalogue fields.
  // Calculations are display/preparation values only; no component or actor data is mutated here.
  const componentByCategory = category => installedComponentItems.filter(item =>
    String(getMechComponent(item)?.category ?? '').trim().toLowerCase() === category.toLowerCase()
  );
  const frameItem = componentByCategory('Frame')[0] ?? null;
  const upperItems = componentByCategory('Upper Limb');
  const lowerItems = componentByCategory('Lower Limb');
  const frameComponent = getMechComponent(frameItem) ?? {};
  const frameStats = frameComponent.stats ?? {};
  // Frame size and crew capacity are part of the frame's published details.
  // Prefer structured fields, then read the existing item description as a
  // compatibility fallback for custom/world-created Goods frames.
  const frameDescription = String(frameItem?.system?.description?.value ?? frameItem?.system?.description ?? '');
  const frameText = frameDescription
    .replace(/<\/(?:p|div|tr|li)>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&ndash;|&#8211;/gi, '–')
    .replace(/&mdash;|&#8212;/gi, '—')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ').trim();
  const readFrameDetail = (keys, pattern) => {
    for (const key of keys) {
      const value = frameStats[key] ?? frameComponent[key];
      if (value !== undefined && value !== null && String(value).trim() !== '') return String(value).trim();
    }
    const match = frameText.match(pattern);
    return match?.[1]?.trim() ?? '';
  };
  const sizeText = readFrameDetail(['size', 'frameSize'], /\b(Colossal|Gargantuan|Huge|Large|Medium|Small|Tiny)\b/i);
  const normalizedFrameSize = sizeText
    ? sizeText.charAt(0).toUpperCase() + sizeText.slice(1).toLowerCase() : '';
  const operatorText = readFrameDetail(['operators', 'operatorCapacity', 'crew'], /(?:operators?|crew capacity)\s*:?\s*(\d+\s*(?:[–—-]|to)\s*\d+|\d+)/i);
  const parseOperatorCapacity = value => {
    const text = String(value ?? '').trim().replace(/[—–]/g, '-');
    const range = text.match(/^(\d+)\s*(?:-|to)\s*(\d+)$/i);
    if (range) return { min: Number(range[1]), max: Number(range[2]), display: `${range[1]}–${range[2]}` };
    const single = text.match(/^(\d+)$/);
    if (single) return { min: Number(single[1]), max: Number(single[1]), display: single[1] };
    return { min: null, max: null, display: text };
  };
  const operatorCapacity = parseOperatorCapacity(operatorText);
  if (frameItem) {
    data.mech.frame = frameItem.name;
    data.mech.size = normalizedFrameSize || data.mech.size || '';
    data.mech.operators = operatorCapacity.display || '';
  }
  const numericStat = (items, key) => items.reduce((sum, item) => {
    const value = Number(getMechComponent(item)?.stats?.[key]);
    return sum + (Number.isFinite(value) ? value : 0);
  }, 0);
  const frameNumber = key => {
    const value = Number(frameStats[key]);
    return Number.isFinite(value) ? value : 0;
  };
  const upgradeItems = componentByCategory('Upgrade');
  const sumModifier = (path) => upgradeItems.reduce((sum, item) => {
    const value = Number(foundry.utils.getProperty(getMechComponent(item), path));
    return sum + (Number.isFinite(value) ? value : 0);
  }, 0);
  const reinforced = {
    base: sumModifier('modifiers.hitPoints.base'),
    advancement: sumModifier('modifiers.hitPoints.advancement')
  };
  const profileTier = tier;
  // Table 4-3 sets base SP to 3 + (2 × tier). Enhanced Shields adds
  // one additional SP per tier for each installed copy of that upgrade.
  const shieldPointsPerTier = sumModifier('modifiers.shieldPoints.perTier');
  const calculatedShieldPoints = (3 + 2 * profileTier) + shieldPointsPerTier * profileTier;
  // Tech Revolution Table 4-3: tier-based chassis statistics. These are
  // separate from the frame/limb bonuses stored in the component catalogue.
  const tierProfile = {
    1:[0,14,2,0], 2:[1,15,3,0], 3:[1,16,4,0], 4:[2,18,5,1],
    5:[2,19,5,1], 6:[3,20,6,1], 7:[3,21,7,2], 8:[4,23,8,2],
    9:[4,24,8,2], 10:[5,25,9,3], 11:[5,26,10,3], 12:[6,28,11,3],
    13:[6,29,11,4], 14:[7,30,12,4], 15:[7,31,13,4], 16:[8,33,14,5],
    17:[8,34,14,5], 18:[9,35,15,5], 19:[9,36,16,6], 20:[10,38,17,6]
  };
  const [tierHardnessBonus, tierBaseAC, tierBaseSave, tierStrengthModifier] = tierProfile[tier];
  const tierBaseAttackBonus = {1:8,2:8,3:8,4:8,5:9,6:9,7:9,8:9,9:9,10:10,11:10,12:10,13:10,14:10,15:11,16:11,17:11,18:11,19:11,20:12}[tier];
  const derivedBaseHp = frameNumber('baseHP') + numericStat(lowerItems, 'baseHP') + reinforced.base;
  const derivedHpPerTier = frameNumber('hpAdvancement') + numericStat(lowerItems, 'hpAdvancement') +
    numericStat(upperItems, 'hpAdvancement') + reinforced.advancement;
  const calculatedHP = derivedBaseHp + derivedHpPerTier * profileTier;

  // Defenses and saves include only explicit numeric modifiers in the catalogue.
  const defenseBonuses = {
    eac: sumModifier('modifiers.defenses.eac'),
    kac: sumModifier('modifiers.defenses.kac'),
    fort: sumModifier('modifiers.savingThrows.fortitude'),
    reflex: sumModifier('modifiers.savingThrows.reflex')
  };
  // Table 4-3 base values are tier-based. Frame and limb values are additive
  // bonuses; Fortitude/Reflex receive frame + lower-limb bonuses only.
  const calculatedHardness = frameItem ? frameNumber('hardness') + tierHardnessBonus : null;
  const calculatedEAC = frameItem ? tierBaseAC + frameNumber('EAC') + numericStat(lowerItems, 'EAC') + numericStat(upperItems, 'EAC') + defenseBonuses.eac : null;
  const calculatedKAC = frameItem ? tierBaseAC + frameNumber('KAC') + numericStat(lowerItems, 'KAC') + numericStat(upperItems, 'KAC') + defenseBonuses.kac : null;
  const calculatedFort = frameItem ? tierBaseSave + frameNumber('Fort') + numericStat(lowerItems, 'Fort') + defenseBonuses.fort : null;
  const calculatedReflex = frameItem ? tierBaseSave + frameNumber('Ref') + numericStat(lowerItems, 'Ref') + defenseBonuses.reflex : null;
  const upperLimbStrengthBonus = upperItems.reduce((sum, item) => {
    const value = Number(foundry.utils.getProperty(getMechComponent(item), "modifiers.abilityScores.strength"));
    return sum + (Number.isFinite(value) ? value : 0);
  }, 0);
  const calculatedStrengthModifier = frameItem ? tierStrengthModifier + frameNumber('Strength') + upperLimbStrengthBonus : null;
  const combatManeuverBonuses = lowerItems.reduce((result, item) => {
    const bonuses = getMechComponent(item)?.modifiers?.defenses?.combatManeuvers ?? {};
    for (const [maneuver, raw] of Object.entries(bonuses)) {
      const value = Number(raw);
      if (Number.isFinite(value)) result[maneuver] = (result[maneuver] ?? 0) + value;
    }
    return result;
  }, {});
  const componentAbilities = installedComponentItems.flatMap(item => {
    const abilities = getMechComponent(item)?.abilities;
    if (!Array.isArray(abilities)) return [];
    return abilities.map(ability => ({
      ...ability,
      componentId: item.id,
      componentName: item.name
    }));
  });

  // Lower-limb speed modifiers affect the frame's primary movement speed.
  // Fleet upgrades add their listed bonus to every movement mode.
  const parseFeet = value => {
    const match = String(value ?? '').match(/([+−-]?\s*\d+(?:\.\d+)?)\s*ft\.?/i);
    if (!match) return null;
    return Number(match[1].replace(/[−\s]/g, m => m === '−' ? '-' : ''));
  };
  const movement = new Map();
  const frameSpeedParts = String(frameStats.speed ?? '').split(';').map(part => part.trim()).filter(Boolean);
  for (const part of frameSpeedParts) {
    const match = part.match(/^(?:(walk|land|fly|swim|burrow|climb)\s*)?([+−-]?\s*\d+(?:\.\d+)?)\s*ft\.?\s*(.*)$/i);
    if (!match) continue;
    const mode = (match[1] || 'land').toLowerCase();
    const amount = Number(match[2].replace(/[−\s]/g, m => m === '−' ? '-' : ''));
    if (!Number.isFinite(amount)) continue;
    movement.set(mode, { value: amount, detail: match[3] || '' });
  }
  const lowerSpeedBonus = lowerItems.reduce((sum, item) => sum + (parseFeet(getMechComponent(item)?.stats?.speedModifier) ?? 0), 0);
  const fleetBonus = upgradeItems.reduce((sum, item) => {
    const value = Number(getMechComponent(item)?.modifiers?.movement?.allSpeeds);
    return sum + (Number.isFinite(value) ? value : 0);
  }, 0);
  if (movement.has('land')) movement.get('land').value += lowerSpeedBonus;
  else if (lowerSpeedBonus) movement.set('land', { value: lowerSpeedBonus, detail: '' });

  // Additional movement modes are structured on the component. Retain the
  // legacy text parser for existing actor-owned copies created before this schema.
  for (const item of lowerItems) {
    const stats = getMechComponent(item)?.stats ?? {};
    const modes = Array.isArray(stats.movementModes) ? stats.movementModes : [];
    for (const entry of modes) {
      const mode = String(entry?.mode ?? "").toLowerCase();
      const amount = Number(entry?.speed);
      if (!["fly", "swim", "burrow", "climb"].includes(mode) || !Number.isFinite(amount)) continue;
      const details = [
        entry.maneuverability ? String(entry.maneuverability) + " maneuverability" : "",
        Number.isFinite(Number(entry.maximumElevation)) ? "maximum elevation " + entry.maximumElevation + " ft." : ""
      ].filter(Boolean).join("; ");
      const current = movement.get(mode) ?? { value: 0, detail: details };
      current.value += amount;
      if (!current.detail && details) current.detail = details;
      movement.set(mode, current);
    }
    if (modes.length) continue;
    const other = String(stats.otherMovement ?? "");
    const match = other.match(/\b(fly|swim|burrow|climb)\s*([+−-]?\s*\d+(?:\.\d+)?)\s*ft\.?([^;]*)/i);
    if (!match) continue;
    const mode = match[1].toLowerCase();
    const amount = Number(match[2].replace(/[−\s]/g, m => m === '−' ? '-' : ''));
    if (!Number.isFinite(amount)) continue;
    const current = movement.get(mode) ?? { value: 0, detail: match[3].trim() };
    current.value += amount;
    if (!current.detail && match[3].trim()) current.detail = match[3].trim();
    movement.set(mode, current);
  }
  for (const entry of movement.values()) entry.value += fleetBonus;
  const movementLabels = { land: 'Land', fly: 'Fly', swim: 'Swim', burrow: 'Burrow', climb: 'Climb', walk: 'Land' };
  const calculatedSpeed = Array.from(movement.entries()).map(([mode, entry]) =>
    `${movementLabels[mode] || mode.replace(/^./, c => c.toUpperCase())} ${entry.value} ft.${entry.detail ? ` ${entry.detail}` : ''}`
  ).join('; ') || '—';

  const minOperators = operatorCapacity.min;
  const maxOperators = operatorCapacity.max;
  const crewPassengers = String(data.mech.passengerActorUuids ?? '').split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  const crewEntries = [];
  const resolveCrewActor = async uuid => {
    try { return await fromUuid(uuid); } catch (_) { return null; }
  };
  const readNumber = (...values) => {
    for (const value of values) {
      const number = Number(value);
      if (value !== null && value !== undefined && value !== '' && Number.isFinite(number)) return number;
    }
    return null;
  };
  const getOperatorStats = operator => {
    const system = operator?.system ?? {};
    const attributes = system.attributes ?? {};
    const skills = system.skills ?? {};
    const skillRanks = {};
    for (const [key, skill] of Object.entries(skills)) {
      const ranks = readNumber(skill?.ranks, skill?.rank, typeof skill === 'number' ? skill : null);
      if (ranks !== null) skillRanks[key] = ranks;
    }
    const piloting = skills.pil ?? skills.piloting ?? null;
    const pilotingRanks = readNumber(piloting?.ranks, piloting?.rank, typeof piloting === 'number' ? piloting : null);
    const bab = readNumber(attributes.baseAttackBonus?.value, attributes.baseAttackBonus?.total, attributes.bab?.value, attributes.bab?.total, attributes.bab, system.baseAttackBonus?.value, system.bab?.value, system.bab);
    const initiative = readNumber(attributes.init?.total, attributes.init?.value, attributes.init?.mod, attributes.initiative?.total, attributes.initiative?.value);
    return {
      actorType: operator?.type ?? null,
      bab,
      pilotingRanks,
      initiative,
      skillRanks,
      hasPilotingSkill: piloting !== null && piloting !== undefined
    };
  };
  const pilotUuid = String(data.mech.pilotActorUuid ?? '').trim();
  if (pilotUuid) {
    const pilot = await resolveCrewActor(pilotUuid);
    const stats = getOperatorStats(pilot);
    const valid = Boolean(pilot && ['character', 'npc', 'npc2'].includes(pilot.type) && stats.hasPilotingSkill);
    crewEntries.push({
      role: 'Pilot', uuid: pilotUuid, name: pilot?.name ?? 'Unresolved crew member',
      img: pilot?.img ?? 'icons/svg/mystery-man.svg', valid,
      validationMessage: !pilot ? 'Actor could not be resolved.' : (!stats.hasPilotingSkill ? 'Piloting skill is not defined.' : ''),
      stats
    });
  }
  for (const uuid of crewPassengers) {
    const passenger = await resolveCrewActor(uuid);
    const stats = getOperatorStats(passenger);
    crewEntries.push({
      role: 'Passenger / Operator', uuid, name: passenger?.name ?? 'Unresolved crew member',
      img: passenger?.img ?? 'icons/svg/mystery-man.svg',
      valid: Boolean(passenger && ['character', 'npc', 'npc2'].includes(passenger.type)),
      validationMessage: passenger ? '' : 'Actor could not be resolved.',
      stats
    });
  }
  const crewCount = crewEntries.length;
  const pilotEntry = crewEntries.find(entry => entry.role === 'Pilot') ?? null;
  const crewActorsValid = crewEntries.every(entry => entry.valid);
  const crewValid = crewActorsValid && (!frameItem || (crewCount >= (minOperators ?? 0) && crewCount <= (maxOperators ?? Infinity)));
  data.mech.crew = {
    entries: crewEntries, pilot: pilotEntry, passengers: crewEntries.filter(entry => entry.role !== 'Pilot'),
    operators: crewEntries.filter(entry => entry.valid), count: crewCount, min: minOperators, max: maxOperators,
    capacityText: operatorCapacity.display || 'Install a frame to determine crew capacity.',
    valid: crewValid,
    message: !crewActorsValid ? (pilotEntry && !pilotEntry.valid ? `Pilot invalid: ${pilotEntry.validationMessage}` : 'One or more assigned crew actors are invalid.') :
      (!frameItem ? 'Install a frame to determine operator capacity.' :
        (crewValid ? 'Crew count and operator assignments are valid.' : `This frame supports ${operatorCapacity.display || 'an unspecified number of'} operators; currently assigned: ${crewCount}.`))
  };
  const toSlotComponent = item => item ? ({ id: item.id, name: item.name, img: item.img }) : null;
  const firstByCategory = category => componentByCategory(category)[0] ?? null;
  const additionalComponents = installedComponentItems
    .filter(item => ['Auxiliary System', 'Upgrade'].includes(String(getMechComponent(item)?.category ?? '')))
    .map(item => {
      const component = getMechComponent(item) ?? {};
      const auxiliary = component.auxiliarySystem ?? null;
      const asText = value => {
        if (value === null || value === undefined) return '';
        if (typeof value === 'string' || typeof value === 'number') return String(value);
        return String(value.description ?? value.name ?? value.text ?? value.value ?? '');
      };
      return {
        id: item.id, name: item.name, img: item.img,
        category: component.category ?? 'Component',
        isAuxiliarySystem: component.category === 'Auxiliary System',
        auxiliaryRules: auxiliary ? {
          verificationStatus: auxiliary.rulesVerificationStatus ?? 'unverified',
          sourceTitle: auxiliary.rulesSource?.title ?? component.source ?? '',
          sourcePages: auxiliary.rulesSource?.pages ?? '',
          prerequisites: (auxiliary.prerequisites ?? []).map(asText).filter(Boolean),
          passiveEffects: (auxiliary.passiveEffects ?? []).map(asText).filter(Boolean),
          abilities: (auxiliary.abilities ?? []).map(ability => ({
            name: ability.name ?? ability.id ?? 'Ability',
            action: ability.activation?.action ?? ability.action ?? '',
            cost: ability.cost?.powerPoints !== undefined ? `${ability.cost.powerPoints} PP` : (ability.powerPointCost !== undefined ? `${ability.powerPointCost} PP` : ''),
            duration: ability.duration?.value !== undefined
              ? `${ability.duration.value}${ability.duration.unit ? ` ${ability.duration.unit}` : ''}`
              : '',
            effects: (ability.effects ?? []).map(asText).filter(Boolean),
            automationStatus: ability.automation?.status ?? '',
            automationNotes: ability.automation?.notes ?? ''
          })),
          usageLimits: (auxiliary.usageLimits ?? []).map(asText).filter(Boolean),
          selections: (auxiliary.selections ?? []).map(selection => ({
            name: selection.name ?? selection.id ?? 'Selection',
            description: asText(selection),
            options: (selection.options ?? []).map(asText).filter(Boolean)
          }))
        } : null
      };
    });
  const constructionWarnings = [
    ...(!frameItem ? ['A frame is required to calculate the chassis profile.'] : []),
    ...(frameItem && upperItems.length === 0 ? ['No upper limbs installed.'] : []),
    ...(frameItem && lowerItems.length === 0 ? ['No lower limbs installed.'] : []),
    ...(componentByCategory('Power Core').length === 0 ? ['No standalone power-core component is present in the supplied catalogue; PP core calculations remain manual.'] : []),
    ...(crewCount && crewEntries.some(entry => !entry.valid) ? ['One or more assigned crew members are invalid or missing required Pilot skill data.'] : []),
    ...(frameItem && !crewValid ? [`Crew assignment is outside the ${operatorCapacity.display || 'frame'} operator capacity.`] : [])
  ];
  const failureState = key => {
    const state = data.mech[key] || {};
    return state.inop ? 'inoperable' : state.malf ? 'malfunction' : '';
  };
  const slotGroups = [
    { key: 'frame', label: 'Frame', component: toSlotComponent(firstByCategory('Frame')), failureKey: 'failFrame' },
    { key: 'upperLimb', label: 'Upper Limbs', component: toSlotComponent(firstByCategory('Upper Limb')), failureKey: 'failUpperLimbs' },
    { key: 'lowerLimb', label: 'Lower Limbs', component: toSlotComponent(firstByCategory('Lower Limb')), failureKey: 'failLowerLimbs' },
    { key: 'powerCore', label: 'Power Plant / Core', component: toSlotComponent(firstByCategory('Power Core')), failureKey: 'failPowerCore' },
    { key: 'powerCoreTemplate', label: 'Power Core Template', component: toSlotComponent(firstByCategory('Power Core Template')), failureKey: 'failPowerCore' }
  ].map(slot => ({ ...slot, failureStatus: failureState(slot.failureKey) }));
  const markedAdditionalComponents = additionalComponents.map(component => ({
    ...component,
    failureStatus: failureState('failAux')
  }));
  data.mech.construction = {
    hasFrame: Boolean(frameItem),
    slotGroups,
    additionalComponents: markedAdditionalComponents,
    hasPowerCoreTemplate: componentByCategory('Power Core Template').length > 0,
    frameName: frameItem?.name ?? 'No frame installed',
    size: normalizedFrameSize || null,
    operators: operatorCapacity.display || null,
    frameSlots: frameItem ? frameNumber('frameSlots') : null,
    auxSlots: frameItem ? frameNumber('auxSlots') : null,
    upperLimbSlots: numericStat(upperItems, 'upperLimbSlots'),
    baseHP: derivedBaseHp,
    hpPerTier: derivedHpPerTier,
    calculatedHP,
    hardness: calculatedHardness,
    shieldPoints: calculatedShieldPoints,
    shieldPointsPerTier,
    baseAttackBonus: tierBaseAttackBonus,
    eac: calculatedEAC,
    kac: calculatedKAC,
    fort: calculatedFort,
    reflex: calculatedReflex,
    defenseBonuses,
    strength: calculatedStrengthModifier,
    upperLimbAttackBonuses,
    combatManeuverBonuses,
    componentAbilities,
    speed: calculatedSpeed,
    lowerSpeedBonus,
    fleetBonus,
    powerCoreInstalled: componentByCategory('Power Core').length > 0,
    powerCoreTemplateInstalled: componentByCategory('Power Core Template').length > 0,
    warnings: constructionWarnings
  };

  // Keep automatic calculations separate from optional player overrides.
  // Overrides are module-owned flags and never alter component data or the
  // calculated construction profile. An absent/blank override uses the result.
  const mechOverrides = storedFlags.overrides && typeof storedFlags.overrides === "object"
    ? storedFlags.overrides : {};
  const overrideValue = (key, calculated) => {
    const raw = mechOverrides[key];
    if (raw === null || raw === undefined || String(raw).trim() === "") return calculated;
    if (typeof calculated === "number") {
      const numeric = Number(raw);
      return Number.isFinite(numeric) ? numeric : calculated;
    }
    return String(raw);
  };
  data.mech.calculatedStats = {
    eac: calculatedEAC, kac: calculatedKAC, fortSave: calculatedFort,
    refSave: calculatedReflex, speeds: calculatedSpeed,
    strMod: calculatedStrengthModifier,
    // BAB and Initiative do not currently have an independent chassis formula
    // in this module. Their existing values are the automatic/base references.
    bab: tierBaseAttackBonus, initiative: data.mech.initiative
  };
  data.mech.overrides = { ...mechOverrides };

  // Populate the Details display with effective values. Calculated values remain
  // available to the reusable override dialog even while an override is active.
  if (frameItem) {
    data.mech.hpMax = calculatedHP;
    data.mech.spMax = calculatedShieldPoints;
    data.mech.hardness = data.mech.construction.hardness;
    data.mech.eac = overrideValue("eac", calculatedEAC);
    data.mech.kac = overrideValue("kac", calculatedKAC);
    data.mech.fortSave = overrideValue("fortSave", calculatedFort);
    data.mech.refSave = overrideValue("refSave", calculatedReflex);
    data.mech.speeds = overrideValue("speeds", calculatedSpeed);
    data.mech.strMod = overrideValue("strMod", calculatedStrengthModifier);
    data.mech.bab = overrideValue("bab", tierBaseAttackBonus);
    data.mech.initiative = overrideValue("initiative", data.mech.initiative);
  }

  // Power Abilities use independent editable PP and Actions columns.
  let abilityRows = [];
  if (Array.isArray(data.mech.ppAbilities)) {
    abilityRows = data.mech.ppAbilities.map(row => ({
      cost: String(row?.cost ?? ""),
      action: ["NA", "Standard", "Full", "Move"].includes(row?.action) ? row.action : "NA",
      name: String(row?.name ?? "")
    }));
  } else if (typeof data.mech.ppAbilities === "string") {
    abilityRows = data.mech.ppAbilities.split("\n").filter(line => line.trim()).map(line => {
      const match = line.match(/^\s*\(\s*(\d+(?:\.\d+)?)\s*PP\s*\):\s*(.*)$/i);
      return { cost: match ? match[1] : "", action: "NA", name: match ? match[2].trim() : line.trim() };
    });
  }
  const universalPPDescriptions = {
    "Called Shot": "Standard action. Expend either 1 PP or 3 PP and make an attack against a single mech. If the attack's damage causes system damage, choose which component takes that damage. At 1 PP, the power core and cockpit are excluded; at 3 PP, any component can be selected.",
    "Hurl": "Full action; no PP cost. Grab a nearby object and throw it as a ranged attack with a 30-foot range increment. The largest object is two size categories smaller than the mech. An object of the maximum or next-smallest size deals medium damage; a smaller object deals light damage, using a weapon level equal to the mech's tier. To throw a creature or moving vehicle, first succeed at a grapple combat maneuver. If that maneuver fails, the Hurl action fails but the mech gains a move action (effectively wasting a standard action).",
    "Scan": "Move action. Study one creature, mech, or object observed with a precise sense using the mech's sensors. Against a creature, use the mech's Computers bonus to identify it; on success, gain a +1 insight bonus to the next attack against it before the end of the mech's next turn. Against a mech or object, attempt a Computers check (DC 10 if unattended; otherwise DC 10 + target tier or item level). On success, identify two listed facts, plus one more for every 5 by which the check exceeds the DC. Each additional scan attempt against the same target within 1 hour costs 1 PP for each previous attempt in that hour.",
    "Aim": "No action. Spend 1 PP before an attack roll to roll 1d4 and add it as an insight bonus to the attack roll.",
    "Devastating Hit": "No action. Spend 3 PP after hitting a creature and before damage to increase the weapon's damage value by one step. If already extreme, add 1 damage per damage die. Cannot be used against an intersection.",
    "Maneuver": "No action. Spend 1 PP and choose one skill. Until the beginning of the mech's next turn, operators add applicable insight bonuses to the mech's checks with that skill.",
    "Replenish": "No action. When regaining Shield Points, spend 2 PP to increase SP regained by 1d8, plus another 1d8 at tier 5 and every 5 tiers thereafter.",
    "Resist": "No action. Spend 1 PP before a saving throw to roll 1d4 and add it as a resistance bonus to the save."
  };
  // Use the current PP value prepared from the actor's mechData flag when
  // determining whether an ability's USE button should be disabled.
  const currentPP = Math.max(0, Number(data.mech.ppCurrent) || 0);
  data.mech.ppAbilitiesList = abilityRows.map((ability, index) => {
    const parsedCost = ability.cost.trim() === "" ? 0 : Number(ability.cost);
    const cost = Number.isFinite(parsedCost) && parsedCost >= 0 ? String(parsedCost) : "";
    return {
      cost,
      action: ability.action,
      isNA: ability.action === "NA",
      isStandard: ability.action === "Standard",
      isFull: ability.action === "Full",
      isMove: ability.action === "Move",
      name: ability.name,
      description: universalPPDescriptions[ability.name] ?? "",
      hasCost: cost !== "" && Number(cost) > 0,
      isDisabled: cost !== "" && Number(cost) > currentPP,
      index
    };
  });

  // Items & Weapons processing
  const allItems = sheetInstance.actor.items;
  data.ammunition = allItems.filter(i =>
    ["ammunition", "goods", "consumable"].includes(i.type) && !getMechComponent(i)
  );

  // Called Shot and Scan are Mecha actions, not weapon inventory entries.
  // Their editable definitions remain in the Details tab's Power Abilities list.
  const mechaActionNames = new Set(["called shot", "scan"]);
  data.weapons = allItems.filter(i =>
    ["weapon", "starshipWeapon"].includes(i.type) &&
    !mechaActionNames.has(String(i.name ?? "").trim().toLowerCase())
  ).map(weapon => {
    const wObj = weapon.toObject(false);
    wObj.id = weapon.id;
    wObj.img = weapon.img;
    wObj.system = weapon.system;
    const weaponReference = weapon.flags?.["sfrpg-mech-sheet"]?.weaponReference ?? {};
    const component = getMechComponent(weapon);
    const mechWeaponStats = component?.stats ?? weaponReference.editedStats ?? weaponReference.mechStats ?? null;
    wObj.isMechWeapon = Boolean(weapon.type === "weapon" && mechWeaponStats);
    const weaponInstallation = weapon.flags?.["sfrpg-mech-sheet"]?.weaponInstallation ?? {};
    wObj.mechWeaponInstalled = weaponInstallation.installed === true;
    wObj.mechWeaponInstallLocation = weaponInstallation.installLocation ?? "";
    if (wObj.isMechWeapon) {
      const capacity = Number(mechWeaponStats.capacity);
      if (Number.isInteger(capacity) && capacity > 0) {
        const ammoState = weapon.flags?.["sfrpg-mech-sheet"]?.weaponAmmunition ?? {};
        // Every Mecha has two additional reloads by default. One or more
        // installed Ammo Reserve systems add two more; multiple copies do not stack.
        const hasAmmoReserve = installedComponentItems.some(entry =>
          String(getMechComponent(entry)?.componentId ?? "").toLowerCase() === "ammoreserve00000"
        );
        const reserveMaximum = hasAmmoReserve ? 4 : 2;
        const currentAmmo = Number.isInteger(Number(ammoState.current))
          ? Math.max(0, Math.min(capacity, Number(ammoState.current))) : capacity;
        const spentReserves = Number.isInteger(Number(ammoState.reservesSpent))
          ? Math.max(0, Math.min(reserveMaximum, Number(ammoState.reservesSpent))) : 0;
        wObj.hasAmmoTracker = true;
        wObj.ammoPips = Array.from({length: capacity}, (_, index) => ({loaded: index < currentAmmo}));
        wObj.reservePips = Array.from({length: reserveMaximum}, (_, index) => ({available: index >= spentReserves}));
        wObj.canReload = currentAmmo < capacity && spentReserves < reserveMaximum;
        wObj.canRestoreReserves = spentReserves > 0;
      }
      const operators = data.mech.crew?.operators ?? [];
      const selectedOperator = operators.find(entry => entry.uuid === weaponReference.operatorUuid) ?? null;
      const babRaw = selectedOperator?.stats?.bab;
      const pilotingRaw = selectedOperator?.stats?.pilotingRanks;
      const bab = Number(babRaw);
      const piloting = Number(pilotingRaw);
      const hasBab = babRaw !== null && babRaw !== undefined && babRaw !== "" && Number.isFinite(bab);
      const hasPiloting = pilotingRaw !== null && pilotingRaw !== undefined && pilotingRaw !== "" && Number.isFinite(piloting);
      const bestStatistic = hasPiloting && (!hasBab || piloting > bab)
        ? { label: `Piloting +${piloting}`, value: piloting }
        : hasBab ? { label: `BAB +${bab}`, value: bab } : null;
      wObj.operatorOptions = [
        { value: "", label: "Unassigned", selected: !weaponReference.operatorUuid },
        ...operators.map(entry => ({
          value: entry.uuid,
          label: `${entry.name}${entry.role === "Pilot" ? " (Pilot)" : ""}`,
          selected: entry.uuid === weaponReference.operatorUuid
        }))
      ];
      wObj.attackStatisticLabel = bestStatistic?.label ?? "No BAB or Piloting ranks";
      const weaponKind = String(mechWeaponStats.weaponType ?? mechWeaponStats.type ?? "ranged").toLowerCase();
      const attackType = weaponKind.includes("melee") ? "melee" : "ranged";
      const installLocation = String(weaponInstallation.installLocation ?? "").toLowerCase();
      const failureKey = installLocation === "upper limb" ? "failUpperLimbs"
        : installLocation === "lower limb" ? "failLowerLimbs"
        : installLocation === "frame" ? "failFrame" : null;
      const failure = failureKey ? (data.mech[failureKey] ?? {}) : {};
      const disabledByFailure = failure.inop === true;
      const failurePenalty = failure.malf === true ? -2 : 0;
      // Show the calculated attack value as soon as an operator is assigned,
      // even before installation. The roll handler separately prevents firing
      // an uninstalled weapon.
      const previewBonus = bestStatistic && !disabledByFailure
        ? tierBaseAttackBonus + upperLimbAttackBonuses[attackType] + bestStatistic.value + failurePenalty
        : null;
      wObj.attackBonusDisplay = previewBonus === null ? "—" : `${previewBonus >= 0 ? "+" : ""}${previewBonus}`;
    } else {
      wObj.attackBonusDisplay = weapon.system?.attackBonus ?? "—";
    }

    const parts = weapon.system?.damage?.parts || [];
    if (parts.length > 0) {
      wObj.formattedDamage = parts.map(part => {
        const formula = part.formula || part[0] || "";
        let activeTypes = [];
        if (part.types && typeof part.types === "object") {
          activeTypes = Object.keys(part.types).filter(k => part.types[k]);
        } else if (typeof part[1] === "string") {
          activeTypes = [part[1]];
        } else if (typeof part.damageType === "string") {
          activeTypes = [part.damageType];
        }

        const typeAbbrs = activeTypes
          .map(t => DAMAGE_TYPE_ABBR[t.toLowerCase()] || t.substring(0, 1).toUpperCase())
          .join("/");

        return `${formula} ${typeAbbrs}`.trim();
      }).join(" / ");
    } else {
      wObj.formattedDamage = "Damage";
    }

    // Mech weapons display the complete Tech Revolution damage formula, not
    // the source Item's ordinary Starfinder damage field. Base dice come from
    // weapon level + LOW/MEDIUM/HIGH/EXTREME category; mech tier is added as
    // flat damage, with mech Strength added for melee weapons.
    if (wObj.isMechWeapon) {
      const damageProfile = getMechWeaponDamage(mechWeaponStats, weaponReference, data.mech.tier, data.mech.strMod);
      if (damageProfile.formula) {
        const damageType = String(mechWeaponStats.damageType ?? "").trim();
        wObj.formattedDamage = [damageProfile.formula, damageType].filter(Boolean).join(" ");
        wObj.mechDamageFormula = damageProfile.formula;
      }
    }

    let ammoId = weapon.system?.container?.contents?.[0]?.id 
      || weapon.system?.container?.contents?.[0] 
      || weapon.system?.container?.gearId;

    if (ammoId) wObj.loadedAmmo = allItems.get(ammoId);

    return wObj;
  });

  // Progress-bar widths are presentation-only and always clamped to 0–100%.
  const resourcePercent = (current, maximum) => {
    const max = Number(maximum);
    const value = Number(current);
    if (!Number.isFinite(max) || max <= 0 || !Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(100, (value / max) * 100));
  };
  data.mech.hpPercent = resourcePercent(data.mech.hpCurrent, data.mech.hpMax);
  data.mech.spPercent = resourcePercent(data.mech.spCurrent, data.mech.spMax);
  data.mech.ppPercent = resourcePercent(data.mech.ppCurrent, data.mech.ppMax);

  return data;
}

// Compatibility fallback for callers which do not supply a prepared base context.
async function super_getData(instance, options) {
  const parent = Object.getPrototypeOf(Object.getPrototypeOf(instance));
  if (typeof parent?._prepareContext === "function") return parent._prepareContext.call(instance, options);
  if (typeof parent?.getData === "function") return parent.getData.call(instance, options);
  throw new Error("The parent Actor sheet does not provide a supported context preparation method.");
}