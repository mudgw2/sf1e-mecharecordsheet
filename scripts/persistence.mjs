import { logAction } from "./actions.mjs";

const FLAG_SCOPE = "sfrpg-mech-sheet";
const FLAG_KEY = "mechData";

function getInputValue(input) {
  if (input.type === "checkbox") return input.checked;
  if (input.type === "number") {
    if (input.value.trim() === "") return null;
    const value = Number(input.value);
    return Number.isFinite(value) ? value : null;
  }
  return input.value;
}

export async function persistMechField(sheet, event) {
  const input = event.currentTarget;
  if (!input || !sheet.actor.isOwner) return;

  const value = getInputValue(input);
  const nativePath = input.dataset.path;
  const flagPath = input.dataset.field;
  if (!nativePath && !flagPath) return;

  try {
    if (nativePath) {
      await sheet.actor.update({ [nativePath]: value });
    } else {
      await sheet.actor.setFlag(FLAG_SCOPE, `${FLAG_KEY}.${flagPath}`, value);
    }
    await logAction(sheet.actor, `Updated ${(nativePath || flagPath).replaceAll(".", " ")}`);
  } catch (error) {
    console.error("SFRPG Mech Sheet | Could not save Mecha field.", error);
    ui.notifications.error(`Could not save ${flagPath || nativePath}. See the console for details.`);
  }
}

function readAbilityRows(html) {
  const root = html?.[0] ?? html;
  if (!root?.querySelectorAll) return [];
  return Array.from(root.querySelectorAll(".pp-ability-row")).map(row => ({
    cost: row.querySelector(".pp-cost-input")?.value?.trim() ?? "",
    action: row.querySelector(".pp-action-input")?.value ?? "NA",
    name: row.querySelector(".pp-name-input")?.value?.trim() ?? ""
  }));
}

async function saveAbilityRows(sheet, rows, actionText = "Updated Power Abilities") {
  if (!sheet.actor.isOwner) return;
  const normalized = rows.map(row => {
    const costText = String(row.cost ?? "").trim();
    const cost = costText === "" ? "" : Number(costText);
    const action = ["NA", "Standard", "Full", "Move"].includes(row.action) ? row.action : "NA";
    return {
      cost: costText !== "" && Number.isFinite(cost) && cost >= 0 ? String(cost) : "",
      action,
      name: String(row.name ?? "").trim()
    };
  }).filter(row => row.cost !== "" || row.action !== "NA" || row.name !== "");
  await sheet.actor.setFlag(FLAG_SCOPE, `${FLAG_KEY}.ppAbilities`, normalized);
  await logAction(sheet.actor, actionText);
}

export async function persistPPAbilities(sheet, html) {
  await saveAbilityRows(sheet, readAbilityRows(html));
}

export async function addPPAbility(sheet, event) {
  event.preventDefault();
  event.stopPropagation();
  if (!sheet.actor.isOwner) return;
  const rows = readAbilityRows(sheet.element);
  rows.push({ cost: "", action: "NA", name: "" });
  await sheet.actor.setFlag(FLAG_SCOPE, `${FLAG_KEY}.ppAbilities`, rows);
  await logAction(sheet.actor, "Added Power Ability");
  sheet.render(false);
}

export async function removePPAbility(sheet, event) {
  event.preventDefault();
  event.stopPropagation();
  if (!sheet.actor.isOwner) return;
  const index = Number(event.currentTarget.dataset.index);
  if (!Number.isInteger(index) || index < 0) return;
  const rows = readAbilityRows(sheet.element);
  if (index >= rows.length) return;
  rows.splice(index, 1);
  await saveAbilityRows(sheet, rows, "Removed Power Ability");
  sheet.render(false);
}

export async function resetMechResource(sheet, event) {
  event.preventDefault();
  event.stopPropagation();
  if (!sheet.actor.isOwner) return;

  const resource = String(event.currentTarget?.dataset?.target ?? "").toLowerCase();
  try {
    if (resource === "hp") {
      // The sheet can display a component-derived Mecha maximum that is higher
      // than the actor's currently stored native HP maximum. Read the maximum
      // from the same visible control the user sees (for example, 142 in 10/142)
      // and synchronize the native maximum before restoring current HP. Starfinder
      // clamps current HP to the stored maximum, so updating value alone can appear
      // to do nothing when the native maximum is stale.
      const valueContainer = event.currentTarget?.closest?.(".attribute-value");
      const hpInputs = valueContainer ? Array.from(valueContainer.querySelectorAll('input[type="number"]')) : [];
      const displayedMaximum = hpInputs.length > 1 ? Number(hpInputs[1].value) : NaN;
      const nativeMaximum = Number(foundry.utils.getProperty(sheet.actor.system, "attributes.hp.max")) || 0;
      const maximum = Number.isFinite(displayedMaximum) && displayedMaximum >= 0
        ? displayedMaximum
        : Math.max(0, nativeMaximum);
      // Two sequential updates are intentional: Starfinder's actor preparation
      // clamps HP value against max during updates.
      await sheet.actor.update({ "system.attributes.hp.max": maximum });
      await sheet.actor.update({ "system.attributes.hp.value": maximum });
      await logAction(sheet.actor, `Restored HP to maximum (${maximum})`);
    } else {
      const fieldMap = { sp: ["spCurrent", "spMax"], pp: ["ppCurrent", "ppMax"] };
      const fields = fieldMap[resource];
      if (!fields) return;
      const mechData = sheet.actor.getFlag(FLAG_SCOPE, FLAG_KEY) || {};
      const maximum = Math.max(0, Number(mechData[fields[1]]) || 0);
      await sheet.actor.setFlag(FLAG_SCOPE, `${FLAG_KEY}.${fields[0]}`, maximum);
      await logAction(sheet.actor, `Restored ${resource.toUpperCase()} to maximum (${maximum})`);
    }
    sheet.render(false);
  } catch (error) {
    console.error(`SFRPG Mech Sheet | Could not restore ${resource.toUpperCase()}.`, error);
    ui.notifications.error(`Could not restore ${resource.toUpperCase()}. See the console for details.`);
  }
}

export async function addPPPerTurn(sheet, event) {
  event.preventDefault();
  event.stopPropagation();
  if (!sheet.actor.isOwner) return;
  const mechData = sheet.actor.getFlag(FLAG_SCOPE, FLAG_KEY) || {};
  const current = Math.max(0, Number(mechData.ppCurrent) || 0);
  const perTurn = Math.max(0, Number(mechData.ppPerTurn) || 0);
  const maximum = Math.max(0, Number(mechData.ppMax) || 0);
  const next = maximum > 0 ? Math.min(maximum, current + perTurn) : current + perTurn;
  await sheet.actor.setFlag(FLAG_SCOPE, `${FLAG_KEY}.ppCurrent`, next);
  await logAction(sheet.actor, `Regenerated ${perTurn} PP (${current} → ${next})`);
  sheet.render(false);
}

export async function clearActionLog(sheet, event) {
  event.preventDefault();
  event.stopPropagation();
  if (!sheet.actor.isOwner) return;
  await sheet.actor.setFlag(FLAG_SCOPE, `${FLAG_KEY}.actionLog`, []);
  sheet.render(false);
}
