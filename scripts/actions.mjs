export async function logAction(actor, actionText) {
  if (!actionText || !actor?.isOwner) return;
  const storedFlags = actor.getFlag("sfrpg-mech-sheet", "mechData") || {};
  const logEntries = Array.isArray(storedFlags.actionLog) ? [...storedFlags.actionLog] : [];
  const timestamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

  logEntries.unshift({ timestamp, user: game.user.name, text: String(actionText) });
  if (logEntries.length > 50) logEntries.length = 50;
  await actor.setFlag("sfrpg-mech-sheet", "mechData.actionLog", logEntries);
}

export async function usePPAbility(sheet, event) {
  event.preventDefault();
  event.stopPropagation();
  if (!sheet.actor.isOwner) return;

  const button = $(event.currentTarget);
  const row = button.closest(".pp-ability-row");
  const name = row.find(".pp-name-input").val()?.trim() || "Power Ability";
  const action = row.find(".pp-action-input").val() || "NA";
  const rawCost = row.find(".pp-cost-input").val()?.trim() ?? "";
  const cost = rawCost === "" ? 0 : Number(rawCost);
  if (!Number.isFinite(cost) || cost < 0) {
    ui.notifications.warn("Enter a valid non-negative PP cost before using this ability.");
    return;
  }

  const storedFlags = sheet.actor.getFlag("sfrpg-mech-sheet", "mechData") || {};
  const currentPP = Math.max(0, Number(storedFlags.ppCurrent) || 0);
  if (cost > currentPP) {
    ui.notifications.warn(`Not enough PP to use ${name} (Requires ${cost} PP, Current: ${currentPP}).`);
    return;
  }

  const newPP = currentPP - cost;
  if (cost > 0) await sheet.actor.setFlag("sfrpg-mech-sheet", "mechData.ppCurrent", newPP);

  const description = row.find(".pp-name-input").attr("title") || "";
  const escape = value => foundry.utils.escapeHTML(String(value ?? ""));
  const actionLabel = action === "NA" ? "No Action" : `${action} Action`;
  const ppLabel = cost > 0 ? `${cost} PP spent · ${newPP} PP remaining` : "No PP spent";
  const content = `
    <div class="sfrpg chat-card mech-power-ability-card">
      <header class="card-header flexrow" style="background:#10141d;padding:6px;border-bottom:1px solid #00c4cc;">
        <h3 style="color:#fff;margin:0;font-size:1.05em;font-weight:bold;">${escape(name)}</h3>
      </header>
      <div class="card-content" style="padding:8px;">
        <div><strong>Mech:</strong> ${escape(sheet.actor.name)}</div>
        <div><strong>Used by:</strong> ${escape(game.user.name)}</div>
        <div><strong>Action:</strong> ${escape(actionLabel)}</div>
        <div><strong>Power Points:</strong> ${escape(ppLabel)}</div>
        ${description ? `<div style="margin-top:6px;">${escape(description)}</div>` : ""}
      </div>
    </div>`;

  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: sheet.actor }),
    flavor: `${name} — ${actionLabel}`,
    content
  });
  await logAction(sheet.actor, `Used ${name} (${actionLabel}; ${ppLabel})`);
  sheet.render(false);
}

export async function rollSystemFailure(sheet, event) {
  event.preventDefault();
  event.stopPropagation();

  const roll = await new Roll("1d20").evaluate();
  const total = roll.total;
  const ranges = [
    { min: 1, max: 5, system: "Upper Limbs" },
    { min: 6, max: 10, system: "Lower Limbs" },
    { min: 11, max: 13, system: "Frame" },
    { min: 14, max: 16, system: "Auxiliary System" },
    { min: 17, max: 18, system: "Power Core" },
    { min: 19, max: 20, system: "Cockpit" }
  ];
  const targetSystem = ranges.find(range => total >= range.min && total <= range.max)?.system ?? "Unknown";
  const safeActorName = foundry.utils.escapeHTML(sheet.actor.name);
  const content = `
    <div class="sfrpg chat-card">
      <header class="card-header flexrow" style="background:#10141d;padding:4px;border-bottom:1px solid #00c4cc;">
        <h3 style="color:#ff6b6b;margin:0;font-size:1.05em;font-weight:bold;">SYSTEM FAILURE ROLL</h3>
      </header>
      <div class="card-content" style="padding:8px 4px;">
        <div><strong>Mech:</strong> ${safeActorName}</div>
        <div><strong>Result:</strong> ${total}</div>
        <div style="margin-top:4px;color:#00c4cc;font-weight:bold;">Target System: ${targetSystem}</div>
        <div style="margin-top:4px;font-size:0.9em;">Apply the appropriate malfunction or inoperable status using the tracker.</div>
      </div>
    </div>`;

  await roll.toMessage({
    speaker: ChatMessage.getSpeaker({ actor: sheet.actor }),
    flavor: `System Failure Check: ${targetSystem}`,
    content
  });
  await logAction(sheet.actor, `System failure roll ${total}: ${targetSystem}`);
}
