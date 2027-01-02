import { prepareMechData } from "./data-prep.mjs";
import { logAction, usePPAbility, rollSystemFailure, resolvePendingSystemFailure } from "./actions.mjs";
import { handleDropItem, handleItemRoll, handleItemEdit, handleItemDelete, handleRemoveMechComponent, handleRemoveCrewMember, handleCrewDrop, handleAddMechWeapon, handleAddWeapon, handleWeaponOperatorChange, handleWeaponInstallationChange, handleMechWeaponReload, handleMechWeaponReserveRestore } from "./inventory.mjs";
import { persistMechField, persistPPAbilities, addPPAbility, removePPAbility, resetMechResource, clearActionLog } from "./persistence.mjs";
import { applyMechSheetTheme } from "./mech-themes.mjs";

function updateMechResourceProgress(html, resource) {
  const cardSelector = { hp: ".health", sp: ".shields", pp: ".power" }[resource];
  const card = html?.[0]?.querySelector?.(cardSelector);
  if (!card) return;
  const inputs = card.querySelectorAll('.attribute-value input[type="number"]');
  const current = Number(inputs[0]?.value);
  const maximum = Number(inputs[1]?.value);
  const percent = Number.isFinite(current) && Number.isFinite(maximum) && maximum > 0
    ? Math.max(0, Math.min(100, (current / maximum) * 100))
    : 0;
  const fill = card.querySelector(".mech-resource-progress-fill");
  const progress = card.querySelector(".mech-resource-progress");
  if (fill) {
    fill.style.width = `${percent}%`;
    fill.classList.remove("is-warning", "is-critical");
    if (resource === "hp") {
      // Match the Tech Revolution system-failure thresholds: 2/3 HP is yellow,
      // and 1/3 HP is critical red. Inclusive comparisons match threshold triggers.
      if (percent <= (100 / 3)) fill.classList.add("is-critical");
      else if (percent <= (200 / 3)) fill.classList.add("is-warning");
    } else {
      // Preserve the existing shield/power warning thresholds.
      if (percent < 33) fill.classList.add("is-critical");
      else if (percent < 50) fill.classList.add("is-warning");
    }
  }
  if (progress) {
    progress.setAttribute("aria-valuemax", String(Number.isFinite(maximum) ? maximum : 0));
    progress.setAttribute("aria-valuenow", String(Number.isFinite(current) ? current : 0));
  }
}

const MECH_OVERRIDE_GROUPS = {
  defenses: {
    title: "Armor Class & Saving Throws",
    fields: [
      { key: "eac", label: "EAC", type: "number" },
      { key: "kac", label: "KAC", type: "number" },
      { key: "fortSave", label: "Fortitude", type: "number" },
      { key: "refSave", label: "Reflex", type: "number" }
    ]
  },
  mobility: {
    title: "Mobility & Combat Stats",
    fields: [
      { key: "speeds", label: "Speeds", type: "text", referenceLabel: "Calculated" },
      { key: "bab", label: "Base Attack Bonus", type: "number", referenceLabel: "Tier Base" },
      { key: "initiative", label: "Initiative", type: "number", referenceLabel: "Current / Base" },
      { key: "strMod", label: "Strength Modifier", type: "number", referenceLabel: "Calculated" }
    ]
  }
};

function escapeDialogHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function openMechOverrideDialog(sheet, groupKey) {
  if (!sheet.actor?.isOwner) {
    ui.notifications.warn("You do not have permission to change Mecha stat overrides.");
    return;
  }
  const group = MECH_OVERRIDE_GROUPS[groupKey];
  if (!group) return;
  const mechData = sheet.actor.getFlag("sfrpg-mech-sheet", "mechData") || {};
  const overrides = mechData.overrides && typeof mechData.overrides === "object" ? mechData.overrides : {};
  // The current sheet context contains the calculated reference values from
  // getData(); use the actor's latest prepared sheet data where available.
  const context = sheet._lastMechData || sheet._preparedMechData || {};
  const calculated = context.calculatedStats || {};
  const rows = group.fields.map(field => {
    const value = overrides[field.key] ?? "";
    const calc = calculated[field.key];
    const calculatedText = calc === null || calc === undefined || calc === "" ? "—" : String(calc);
    return `<div class="form-group mech-override-row">
      <label for="mech-override-${field.key}">${field.label}</label>
      <div class="mech-override-controls">
        <span class="mech-override-calculated"><small>${escapeDialogHTML(field.referenceLabel || "Calculated")}</small><strong>${escapeDialogHTML(calculatedText)}</strong></span>
        <input id="mech-override-${field.key}" name="${field.key}" type="${field.type}" ${field.type === "number" ? 'step="1"' : ''} value="${escapeDialogHTML(String(value))}" placeholder="Use calculated value" />
      </div>
    </div>`;
  }).join("");
  const content = `<form class="mech-override-dialog mech-override-theme"><div class="mech-override-intro">Leave an override blank to use the value shown at left. Calculated values update with tier and installed components; BAB uses the tier-based value from Tech Revolution Table 4-3; Initiative retains its current/base value.</div><section class="mech-override-panel"><div class="mech-override-panel-header">${escapeDialogHTML(group.title)} OVERRIDES</div>${rows}</section></form>`;
  new Dialog({
    title: `${group.title} — Overrides`,
    classes: ["sfrpg", "sheet", "actor", "vehicle", "mech-record-sheet", "mech-override-window"],
    content,
    buttons: {
      save: {
        label: "Save Overrides",
        callback: async html => {
          const form = html[0]?.querySelector("form") || html[0];
          const next = { ...overrides };
          for (const field of group.fields) {
            const input = form?.querySelector(`[name="${field.key}"]`);
            const raw = String(input?.value ?? "").trim();
            if (!raw) {
              // Foundry merges nested flag objects when setFlag() is called.
              // Omitting a property therefore does not reliably remove an
              // existing nested override. Store null as an explicit cleared
              // value; data-prep treats null as "use calculated/base value".
              next[field.key] = null;
            } else if (field.type === "number") {
              const value = Number(raw);
              if (Number.isFinite(value)) next[field.key] = value;
            } else {
              next[field.key] = raw;
            }
          }
          await sheet.actor.setFlag("sfrpg-mech-sheet", "mechData.overrides", next);
          await logAction(sheet.actor, `Updated ${group.title} overrides`);
          sheet.render(false);
        }
      },
      cancel: { label: "Cancel" }
    },
    default: "save"
  }).render(true);
}

export function createMechSheetClass() {
  const ActorSheetV2 = foundry.applications.api.HandlebarsApplicationMixin(
    foundry.applications.sheets.ActorSheetV2
  );

  return class MechVehicleRecordSheet extends ActorSheetV2 {
    static DEFAULT_OPTIONS = {
      classes: ["sfrpg", "sheet", "actor", "vehicle", "mech-record-sheet"],
      position: { width: 780, height: 840 },
      window: { resizable: true },
      dragDrop: [{ dragSelector: ".items-list .item", dropSelector: ".sheet-body" }]
    };

    static PARTS = {
      form: {
        template: "modules/sfrpg-mech-sheet/templates/mech-sheet.hbs",
        templates: [
          "modules/sfrpg-mech-sheet/templates/header.hbs",
          "modules/sfrpg-mech-sheet/templates/tab-details.hbs",
          "modules/sfrpg-mech-sheet/templates/tab-systems.hbs",
          "modules/sfrpg-mech-sheet/templates/tab-crew.hbs",
          "modules/sfrpg-mech-sheet/templates/tab-weapons.hbs",
          "modules/sfrpg-mech-sheet/templates/tab-failures.hbs",
          "modules/sfrpg-mech-sheet/templates/tab-notes.hbs"
        ]
      }
    };

    static TABS = {
      primary: {
        initial: "details",
        tabs: [
          { id: "details", label: "Details" },
          { id: "systems", label: "Systems" },
          { id: "crew", label: "Crew" },
          { id: "weapons", label: "Weapons" },
          { id: "failures", label: "Failures" },
          { id: "notes", label: "Notes" }
        ]
      }
    };

    async _prepareContext(options) {
      // Starfinder weapon data normally stores allowedLocations as an array.
      // Some world/custom items (and older imported item data) store the same
      // field as a string or object. The data-preparation routine formats it
      // with .join(), so normalize only the in-memory document data for the
      // duration of preparation. Original values are restored immediately;
      // this never calls update() and never changes the saved Item.
      const restorers = [];
      const visited = new WeakSet();
      const normalizeAllowedLocations = (root) => {
        if (!root || typeof root !== "object" || visited.has(root)) return;
        visited.add(root);
        if (Array.isArray(root)) {
          for (const value of root) normalizeAllowedLocations(value);
          return;
        }
        for (const key of Object.keys(root)) {
          let value;
          try { value = root[key]; } catch { continue; }
          if (key === "allowedLocations" && !Array.isArray(value)) {
            let normalized = [];
            if (typeof value === "string") {
              normalized = value.split(/[,;]/).map((part) => part.trim()).filter(Boolean);
            } else if (value && typeof value === "object") {
              const entries = Object.entries(value);
              normalized = entries.every(([, enabled]) => typeof enabled === "boolean")
                ? entries.filter(([, enabled]) => enabled).map(([location]) => location)
                : Object.values(value).filter((entry) => entry !== null && entry !== undefined).map(String);
            } else if (value !== null && value !== undefined && value !== "") {
              normalized = [String(value)];
            }
            try {
              restorers.push(() => { root[key] = value; });
              root[key] = normalized;
            } catch {
              restorers.pop();
            }
            continue;
          }
          normalizeAllowedLocations(value);
        }
      };

      try {
        for (const item of this.actor?.items ?? []) {
          // Explicitly visit Foundry's prepared system data as well as the
          // document wrapper, since Document getters may be inherited.
          normalizeAllowedLocations(item?.system);
          normalizeAllowedLocations(item?._source?.system);
          normalizeAllowedLocations(item);
        }
        const baseContext = await super._prepareContext(options);
        baseContext.actor = this.actor;
        baseContext.system = this.actor.system;
        baseContext.data = this.actor.system;
        baseContext.cssClass = this.isEditable ? "editable" : "";
        const prepared = await prepareMechData(this, options, baseContext);
        this._lastMechData = prepared?.mech || {};
        return prepared;
      } finally {
        for (let index = restorers.length - 1; index >= 0; index--) {
          try { restorers[index](); } catch (error) {
            console.warn("[sfrpg-mech-sheet] Could not restore temporary allowedLocations normalization:", error);
          }
        }
      }
    }

    async _onRender(context, options) {
      await super._onRender(context, options);
      const html = $(this.element);
      applyMechSheetTheme(this, this.actor);

      // ApplicationV2 is not consistently wiring the primary tab navigation
      // for this legacy-derived template. Delegate clicks explicitly to the
      // native V2 tab controller so tab state and section visibility stay in
      // sync with Foundry's TABS configuration.
      html.off("click.mechPrimaryTabs", ".sheet-navigation [data-tab]");
      html.on("click.mechPrimaryTabs", ".sheet-navigation [data-tab]", (event) => {
        const button = event.currentTarget;
        const tab = button?.dataset?.tab;
        const group = button?.dataset?.group;
        if (!tab || !group || button.classList.contains("active") || event.button !== 0) return;
        event.preventDefault();
        this.changeTab(tab, group, {
          event,
          navElement: button.closest(".tabs")
        });
      });

      // Preserve the legacy profile-image picker behavior under ApplicationV2.
      html.off("click.mechImage", ".sheet-header img.profile");
      html.on("click.mechImage", ".sheet-header img.profile", (event) => {
        event.preventDefault();
        if (!this.actor.isOwner) return;
        new FilePicker({
          type: "image",
          current: this.actor.img,
          callback: path => this.actor.update({ img: path })
        }).render(true);
      });

      // Apply the resource health thresholds immediately on first render.
      for (const resource of ["hp", "sp", "pp"]) updateMechResourceProgress(html, resource);

      // Match the Mecha name to TIER without changing TIER's native styling.
      // Read the rendered TIER label size so this follows the active Foundry theme.
      const header = html[0];
      const tierLabel = header?.querySelector(".header-background .charlevel .level label");
      const mechName = header?.querySelector('.header-background input[name="name"]');
      if (tierLabel && mechName) {
        const tierFontSize = getComputedStyle(tierLabel).fontSize;
        if (tierFontSize) mechName.style.setProperty("font-size", tierFontSize, "important");
      }

      // Reusable card-level override settings. Each group supplies its fields,
      // while persistence remains in the module-owned mechData.overrides flag.
      html.off("click.mechOverrides", ".mech-override-settings");
      html.on("click.mechOverrides", ".mech-override-settings", (event) => {
        event.preventDefault();
        event.stopPropagation();
        openMechOverrideDialog(this, event.currentTarget.dataset.overrideGroup);
      });

      // Persist editable fields and PP abilities across sheet refreshes.
      html.off("change.mechPersistence", ".mech-input[data-field], .mech-input[data-path]");
      html.on("change.mechPersistence", ".mech-input[data-field], .mech-input[data-path]", async (event) => {
        const field = event.currentTarget?.dataset?.field || "";
        await persistMechField(this, event);
        if (field.startsWith("fail")) {
          const systemKey = field.split(".")[0];
          const mechData = this.actor.getFlag("sfrpg-mech-sheet", "mechData") || {};
          const state = mechData[systemKey] || {};
          if (!state.malf && !state.inop) {
            const history = Array.isArray(mechData.failureRollHistory) ? mechData.failureRollHistory : [];
            const updatedHistory = history.filter(entry => entry.systemKey !== systemKey);
            if (updatedHistory.length !== history.length) {
              await this.actor.setFlag("sfrpg-mech-sheet", "mechData.failureRollHistory", updatedHistory);
              const systemLabels = {
                failUpperLimbs: "Upper Limbs", failLowerLimbs: "Lower Limbs",
                failFrame: "Frame", failAux: "Auxiliary System",
                failPowerCore: "Power Core", failCockpit: "Cockpit"
              };
              await logAction(this.actor, `HP Damage System Failure condition cleared: ${systemLabels[systemKey] || systemKey}. Historical entry retained in System Log.`, "hp-cleared");
            }
          }
        }
        const path = event.currentTarget?.dataset?.path || "";
        const resource = field === "spCurrent" || field === "spMax" ? "sp"
          : field === "ppCurrent" || field === "ppMax" ? "pp"
          : path.startsWith("system.attributes.hp.") ? "hp" : null;
        if (resource) updateMechResourceProgress(html, resource);
        if (field.startsWith("fail")) this.render(false);
      });
      html.off("change.mechAbilities", ".pp-cost-input, .pp-action-input, .pp-name-input");
      html.on("change.mechAbilities", ".pp-cost-input, .pp-action-input, .pp-name-input", async () => {
        await persistPPAbilities(this, html);
      });
      // Power Ability controls must be explicitly wired; without these handlers
      // the Add (+) and Remove (X) buttons render but do nothing.
      html.off("click.mechAbilities", ".add-pp-ability-btn");
      html.on("click.mechAbilities", ".add-pp-ability-btn", (event) => addPPAbility(this, event));
      html.off("click.mechAbilities", ".remove-pp-ability-btn");
      html.on("click.mechAbilities", ".remove-pp-ability-btn", (event) => removePPAbility(this, event));
      // Restore HP, SP, or PP to the corresponding maximum.
      html.off("click.mechResources", ".reset-stat-btn");
      html.on("click.mechResources", ".reset-stat-btn", async (event) => {
        await resetMechResource(this, event);
        const resource = event.currentTarget?.dataset?.target;
        if (["hp", "sp", "pp"].includes(resource)) updateMechResourceProgress(html, resource);
      });
      html.find(".clear-log-btn").off("click.mechPersistence").on("click.mechPersistence", (event) => clearActionLog(this, event));

      // Open the Construct Immunities compendium entry directly. This avoids
      // relying solely on Foundry's content-link delegation inside the sheet.
      html.off("click.mechImmunities", ".mech-immunity-value");
      html.on("click.mechImmunities", ".mech-immunity-value", async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const uuid = event.currentTarget.dataset.uuid
          || event.currentTarget.dataset.link;
        if (!uuid) return;
        try {
          const rule = await fromUuid(uuid);
          if (rule?.sheet) await rule.sheet.render(true);
          else ui.notifications.warn("Construct Immunities could not be opened from the Starfinder compendium.");
        } catch (error) {
          console.error("[sfrpg-mech-sheet] Failed to open Construct Immunities compendium entry:", error);
          ui.notifications.error("Unable to open Construct Immunities. Check that the Starfinder universal-creature-rules compendium is available.");
        }
      });

      html.find('.item .rollable').on('click', (e) => handleItemRoll(this, e));
      html.find('.item-edit').on('click', (e) => handleItemEdit(this, e));
      html.off("change.mechWeaponEquipped", ".mech-weapon-equipped");
      html.on("change.mechWeaponEquipped", ".mech-weapon-equipped", async (event) => {
        try {
          const changed = await handleWeaponInstallationChange(this, event);
          if (!changed) await this.render(false);
        } catch (error) {
          console.error("[sfrpg-mech-sheet] Weapon equip state change failed:", error);
          ui.notifications.error("Could not change weapon equip state. Check the console for details.");
          await this.render(false);
        }
      });
      html.off("click.mechWeaponReload", ".weapon-reload-button");
      html.on("click.mechWeaponReload", ".weapon-reload-button", async (event) => {
        try { await handleMechWeaponReload(this, event); }
        catch (error) {
          console.error("[sfrpg-mech-sheet] Mecha weapon reload failed:", error);
          ui.notifications.error("Could not reload this Mecha weapon. Check the console for details.");
        }
      });
      html.off("click.mechWeaponReserveRestore", ".weapon-reserve-restore-button");
      html.on("click.mechWeaponReserveRestore", ".weapon-reserve-restore-button", async (event) => {
        try { await handleMechWeaponReserveRestore(this, event); }
        catch (error) {
          console.error("[sfrpg-mech-sheet] Mecha weapon reserve restoration failed:", error);
          ui.notifications.error("Could not restore this Mecha weapon's reload reserves. Check the console for details.");
        }
      });
      html.find('.item-delete').on('click', (e) => handleItemDelete(this, e));
      // Persist each weapon's firing operator independently. The attack
      // statistic is calculated automatically from that operator's higher BAB
      // or Piloting ranks during preparation and rolls.
      html.off("change.mechWeaponAssignment", ".mech-weapon-operator-select");
      html.on("change.mechWeaponAssignment", ".mech-weapon-operator-select", async (event) => {
        try {
          await handleWeaponOperatorChange(this, event);
        } catch (error) {
          console.error("[sfrpg-mech-sheet] Failed to save weapon operator assignment:", error);
          ui.notifications.error("Could not save the weapon's firing operator. Check the console for details.");
        }
      });
      html.find('.use-pp-ability-btn').on('click', (e) => usePPAbility(this, e));
      html.find('.roll-system-failure-btn').on('click', (e) => rollSystemFailure(this, e));
      html.off("click.mechPendingFailure", ".resolve-pending-failure-btn");
      html.on("click.mechPendingFailure", ".resolve-pending-failure-btn", async (event) => {
        try {
          await resolvePendingSystemFailure(this, event);
        } catch (error) {
          console.error("[sfrpg-mech-sheet] Failed to resolve pending HP system failure:", error);
          ui.notifications.error("Could not resolve this pending system failure. Check the console for details.");
        }
      });
      html.find('.mech-component-remove').on('click', (e) => handleRemoveMechComponent(this, e));
      html.find('.mech-crew-remove').on('click', (e) => handleRemoveCrewMember(this, e));
      html.find('.add-mech-weapon-btn').on('click', (e) => handleAddMechWeapon(this, e));
      html.find('.add-native-weapon-btn').on('click', (e) => handleAddWeapon(this, e));
      html.find('.subnav-notes .item').on('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const selected = event.currentTarget.dataset.tab;
        const notesTab = html.find('.tab.notes[data-tab="notes"]');
        notesTab.find('.subnav-notes .item').removeClass('active');
        $(event.currentTarget).addClass('active');
        notesTab.find('.notes-subtab.text-notes').toggleClass('active', selected === 'text-notes').css('display', selected === 'text-notes' ? 'flex' : 'none');
        notesTab.find('.notes-subtab.action-log').toggleClass('active', selected === 'action-log').css('display', selected === 'action-log' ? 'flex' : 'none');
      });
    }

    // ApplicationV2 resolves dropped documents before dispatching to these
    // handlers. Preserve the Mecha-specific crew and component workflows while
    // allowing ActorSheetV2 to handle ordinary drops and item sorting.
    async _onDropItem(event, item) {
      const getDragData = foundry.applications?.ux?.TextEditor?.implementation?.getDragEventData
        ?? TextEditor.getDragEventData;
      const data = getDragData.call(foundry.applications?.ux?.TextEditor?.implementation ?? TextEditor, event);
      if (!data?.type) return super._onDropItem(event, item);
      return handleDropItem(this, event, data, () => super._onDropItem(event, item));
    }

    async _onDropActor(event, actor) {
      const role = event?.target?.closest?.(".crew-drop-target[data-crew-role]")?.dataset?.crewRole;
      if (role) return handleCrewDrop(this, event, actor.toDragData(), role);
      return super._onDropActor(event, actor);
    }

    async _onDropDocument(event, document) {
      const role = event?.target?.closest?.(".crew-drop-target[data-crew-role]")?.dataset?.crewRole;
      const isToken = document?.documentName === "Token" || document?.constructor?.name === "TokenDocument";
      if (role && isToken) return handleCrewDrop(this, event, document.toDragData(), role);
      return super._onDropDocument(event, document);
    }

    async _logAction(text) {
      return logAction(this.actor, text);
    }
  };
}