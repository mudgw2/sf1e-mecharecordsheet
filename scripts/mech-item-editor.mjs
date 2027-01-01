/** Structured editor for actor-owned Mech weapon records. */
const MODULE_ID = "sfrpg-mech-sheet";
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const DAMAGE_TYPES = [
  ["A", "Acid (A)"], ["B", "Bludgeoning (B)"], ["C", "Cold (C)"],
  ["E", "Electricity (E)"], ["F", "Fire (F)"], ["P", "Piercing (P)"],
  ["S", "Slashing (S)"], ["So", "Sonic (So)"], ["E&F", "Electricity and fire (E&F)"],
  ["F&P", "Fire and piercing (F&P)"], ["P or S", "Piercing or slashing (P or S)"]
];
const SLOT_TYPES = [["frame", "Frame"], ["upper limb", "Upper Limb"], ["lower limb", "Lower Limb"]];
const selectOptions = (values, selected) => values.map(([value, label]) => `<option value="${escapeHtml(value)}" ${selected.includes(value) ? "selected" : ""}>${escapeHtml(label)}</option>`).join("");

export async function editMechReferenceItem(item) {
  if (!item || item.pack || (!item.isOwner && !item.parent?.isOwner)) return false;
  const original = foundry.utils.deepClone(item.flags?.[MODULE_ID]?.mechComponent ?? null);
  const weaponReference = item.flags?.[MODULE_ID]?.weaponReference ?? null;
  if (!original && !weaponReference) return false;
  const isWeapon = original?.category === "Weapon" || Boolean(weaponReference);
  if (!isWeapon) {
    ui.notifications.info("This item does not yet have a category-specific editor.");
    return true;
  }

  const stats = foundry.utils.deepClone(original?.stats ?? {});
  const level = Number(weaponReference?.weaponLevel ?? stats.weaponLevel ?? stats.level ?? 1);
  const slotTypes = Array.isArray(stats.slotTypes)
    ? stats.slotTypes.map(v => String(v).toLowerCase())
    : String(stats.slotType ?? "upper limb").toLowerCase().split(/\s+or\s+/).map(v => v.trim());
  const damageCategory = String(stats.damageCategory ?? stats.damage ?? "medium").toLowerCase();
  const damageType = String(stats.damageType ?? "A");
  const mpCostMultiplier = Number(stats.mpCostMultiplier ?? String(stats.cost ?? "2").match(/[\d.]+/)?.[0] ?? 2);
  const DialogV2 = foundry.applications?.api?.DialogV2;
  if (!DialogV2?.input) {
    ui.notifications.error("The Mech weapon editor requires Foundry DialogV2.");
    return true;
  }

  const result = await DialogV2.input({
    window: { title: `Edit Mech Weapon: ${item.name}`, resizable: true },
    position: { width: 760 },
    content: `<form class="mech-weapon-edit-form" style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px 18px;align-items:start">
      <div class="form-group" style="grid-column:1/-1"><label>Weapon name</label><input name="name" type="text" required value="${escapeHtml(item.name)}" style="width:100%;box-sizing:border-box"></div>
      <div class="form-group"><label>Weapon type</label><select name="weaponType" style="width:100%;box-sizing:border-box">${selectOptions([["melee","Melee"],["ranged","Ranged"],["melee or ranged","Melee or ranged"]], [String(stats.type ?? "melee").toLowerCase()])}</select></div>
      <div class="form-group"><label>Weapon level</label><div class="form-fields"><input type="text" value="${escapeHtml(level)}" disabled readonly style="width:5em"><span class="hint">Defined by the source weapon; not editable here.</span></div></div>
      <div class="form-group"><label>Allowed slot locations</label><select name="slotTypes" multiple size="3" required style="width:100%;min-height:5.5em;box-sizing:border-box">${selectOptions(SLOT_TYPES, slotTypes)}</select><small>Select every permitted location.</small></div>
      <div class="form-group"><label>Slots required</label><input name="slots" type="number" min="1" max="4" step="1" required value="${escapeHtml(stats.slots ?? 1)}" style="width:6em"></div>
      <div class="form-group"><label>Damage category</label><select name="damage" style="width:100%;box-sizing:border-box">${selectOptions([["low","Low"],["medium","Medium"],["high","High"],["extreme","Extreme"]], [damageCategory])}</select></div>
      <div class="form-group"><label>Damage type</label><select name="damageType" style="width:100%;box-sizing:border-box">${selectOptions(DAMAGE_TYPES, [damageType])}</select></div>
      <div class="form-group"><label>Range</label><input name="range" type="text" value="${escapeHtml(stats.range ?? "")}" placeholder="e.g. 150 ft." style="width:100%;box-sizing:border-box"></div>
      <div class="form-group"><label>Critical effect</label><input name="critical" type="text" value="${escapeHtml(stats.critical ?? "")}" placeholder="e.g. burn, corrode" style="width:100%;box-sizing:border-box"></div>
      <div class="form-group"><label>Capacity</label><input name="capacity" type="number" min="0" step="1" value="${stats.capacity == null ? "" : escapeHtml(stats.capacity)}" style="width:7em"></div>
      <div class="form-group"><label>Usage</label><input name="usage" type="text" value="${escapeHtml(stats.usage ?? "")}" placeholder="Ammunition or power use" style="width:100%;box-sizing:border-box"></div>
      <div class="form-group"><label>MP cost multiplier × level</label><input name="mpCostMultiplier" type="number" min="0" step="0.1" value="${escapeHtml(mpCostMultiplier)}" style="width:7em"></div>
      <div class="form-group" style="grid-column:1/-1"><label>Special properties / abilities</label><textarea name="special" rows="3" style="width:100%;box-sizing:border-box">${escapeHtml(stats.special ?? "")}</textarea></div>
    </form>`,
    ok: { label: "Save Weapon" }, rejectClose: false
  });
  if (!result) return true;

  const name = String(result.name ?? "").trim();
  const slots = Number(result.slots);
  const selected = Array.isArray(result.slotTypes) ? result.slotTypes : (result.slotTypes ? [result.slotTypes] : []);
  const normalizedSlots = [...new Set(selected.map(v => String(v).toLowerCase()))].filter(v => SLOT_TYPES.some(([key]) => key === v));
  const multiplier = Number(result.mpCostMultiplier);
  const capacity = result.capacity === "" || result.capacity == null ? null : Number(result.capacity);
  if (!name || !Number.isInteger(slots) || slots < 1 || slots > 4 || !normalizedSlots.length || !Number.isFinite(multiplier) || multiplier < 0 || (capacity !== null && (!Number.isInteger(capacity) || capacity < 0))) {
    ui.notifications.warn("Check the weapon name, allowed locations, slot count, capacity, and MP cost multiplier.");
    return true;
  }

  const updatedStats = {
    ...stats,
    type: String(result.weaponType ?? stats.type ?? "melee"),
    level,
    weaponLevel: level,
    slots,
    slotTypes: normalizedSlots,
    slotType: normalizedSlots.join(" or "),
    damage: String(result.damage ?? "medium"),
    damageCategory: String(result.damage ?? "medium"),
    damageType: String(result.damageType ?? "A"),
    range: String(result.range ?? "").trim(),
    critical: String(result.critical ?? "").trim(),
    capacity,
    usage: String(result.usage ?? "").trim(),
    mpCostMultiplier: multiplier,
    cost: `${multiplier} × level`,
    special: String(result.special ?? "")
  };
  const update = { name };
  if (original) {
    original.stats = updatedStats;
    foundry.utils.setProperty(update, `flags.${MODULE_ID}.mechComponent`, original);
  } else {
    foundry.utils.setProperty(update, `flags.${MODULE_ID}.weaponReference.weaponLevel`, level);
    foundry.utils.setProperty(update, `flags.${MODULE_ID}.weaponReference.editedStats`, updatedStats);
  }
  await item.update(update);
  ui.notifications.info(`${name} updated.`);
  return true;
}
