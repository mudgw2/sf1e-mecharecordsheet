export async function logAction(actor, actionText, category = "general") {
  if (!actionText || !actor?.isOwner) return;
  const storedFlags = actor.getFlag("sfrpg-mech-sheet", "mechData") || {};
  const logEntries = Array.isArray(storedFlags.actionLog) ? [...storedFlags.actionLog] : [];
  const timestamp = new Date().toLocaleString([], { dateStyle: "short", timeStyle: "medium" });

  logEntries.unshift({ timestamp, user: game.user.name, text: String(actionText), category });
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

const FAILURE_TABLE = [
  { min: 1, max: 5, key: "failUpperLimbs", system: "Upper Limbs" },
  { min: 6, max: 10, key: "failLowerLimbs", system: "Lower Limbs" },
  { min: 11, max: 13, key: "failFrame", system: "Frame" },
  { min: 14, max: 16, key: "failAux", system: "Auxiliary System" },
  { min: 17, max: 18, key: "failPowerCore", system: "Power Core" },
  { min: 19, max: 20, key: "failCockpit", system: "Cockpit" }
];

export async function applySystemFailure(actor, { reason = "Manual system failure", roll = null } = {}) {
  const result = roll ?? await new Roll("1d20").evaluate();
  const total = Number(result.total);
  const target = FAILURE_TABLE.find(entry => total >= entry.min && total <= entry.max);
  if (!target) return null;
  const mechData = actor.getFlag("sfrpg-mech-sheet", "mechData") || {};
  const existing = mechData[target.key] || {};
  const severity = existing.inop ? "inoperable" : existing.malf ? "inoperable" : "malfunctioning";
  const next = severity === "inoperable"
    ? { malf: true, inop: true }
    : { malf: true, inop: false };
  await actor.setFlag("sfrpg-mech-sheet", `mechData.${target.key}`, next);
  const isHpFailure = /HP Damage/i.test(reason);
  const logCategory = isHpFailure
    ? (severity === "inoperable" ? "hp-inoperable" : "hp-malfunction")
    : (severity === "inoperable" ? "failure-inoperable" : "failure-malfunction");
  await logAction(actor, `${reason}: ${target.system} becomes ${severity.toUpperCase()} (d20 ${total})`, logCategory);
  const safeName = foundry.utils.escapeHTML(actor.name);
  const content = `<div class="sfrpg chat-card"><header class="card-header" style="background:#10141d;padding:6px;border-bottom:1px solid #00c4cc;"><h3 style="color:#ff6b6b;margin:0;">SYSTEM FAILURE — ${foundry.utils.escapeHTML(target.system)}</h3></header><div class="card-content" style="padding:8px;"><div><strong>Mech:</strong> ${safeName}</div><div><strong>Cause:</strong> ${foundry.utils.escapeHTML(reason)}</div><div><strong>Roll:</strong> ${total}</div><div><strong>Result:</strong> ${severity.toUpperCase()}</div></div></div>`;
  await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), flavor: `System Failure: ${target.system} — ${severity}`, content });
  return { total, ...target, severity };
}

export async function processMechHpChange(actor, previousHp, currentHp) {
  const mechData = actor.getFlag("sfrpg-mech-sheet", "mechData") || {};
  const maximum = Number(foundry.utils.getProperty(actor.system, "attributes.hp.max")) || Number(mechData.hpMax) || 0;
  if (maximum <= 0 || !Number.isFinite(currentHp)) return;
  const tracker = { ...(mechData.failureThresholds || {}) };
  const thresholds = [
    { key: "twoThirds", value: maximum * (2 / 3), label: "2/3 HP Damage" },
    { key: "oneThird", value: maximum * (1 / 3), label: "1/3 HP Damage" }
  ];
  // Restoring the Mecha to full HP clears active system conditions and rearms both thresholds.
  if (currentHp >= maximum) {
    const failureKeys = ["failUpperLimbs", "failLowerLimbs", "failFrame", "failAux", "failPowerCore", "failCockpit"];
    const updates = {
      "flags.sfrpg-mech-sheet.mechData.failureThresholds": { twoThirds: false, oneThird: false },
      "flags.sfrpg-mech-sheet.mechData.pendingSystemFailures": [],
      "flags.sfrpg-mech-sheet.mechData.failureRollHistory": [],
      "flags.sfrpg-mech-sheet.mechData.wrecked": false
    };
    for (const key of failureKeys) updates[`flags.sfrpg-mech-sheet.mechData.${key}`] = { malf: false, inop: false };
    await actor.update(updates);
    if (mechData.wrecked || failureKeys.some(key => mechData[key]?.malf || mechData[key]?.inop) ||
      (mechData.failureRollHistory || []).length || (mechData.pendingSystemFailures || []).length) {
      await logAction(actor, "Mecha fully repaired; active system failures and pending HP failure rolls cleared", "hp-reset");
    }
    return;
  }
  // Healing above a threshold rearms it for a later downward crossing.
  for (const threshold of thresholds) {
    if (currentHp > threshold.value) tracker[threshold.key] = false;
  }
  await actor.setFlag("sfrpg-mech-sheet", "mechData.failureThresholds", tracker);
  if (currentHp < previousHp) {
    const pending = Array.isArray(mechData.pendingSystemFailures) ? [...mechData.pendingSystemFailures] : [];
    for (const threshold of thresholds) {
      if (previousHp > threshold.value && currentHp <= threshold.value && !tracker[threshold.key]) {
        tracker[threshold.key] = true;
        pending.push({
          id: foundry.utils.randomID(),
          threshold: threshold.key,
          label: threshold.label,
          createdAt: Date.now()
        });
      }
    }
    await actor.setFlag("sfrpg-mech-sheet", "mechData.failureThresholds", tracker);
    if (pending.length !== (Array.isArray(mechData.pendingSystemFailures) ? mechData.pendingSystemFailures.length : 0)) {
      await actor.setFlag("sfrpg-mech-sheet", "mechData.pendingSystemFailures", pending);
      for (const threshold of thresholds) {
        const created = pending.find(entry => entry.threshold === threshold.key &&
          !mechData.pendingSystemFailures?.some(oldEntry => oldEntry.id === entry.id));
        if (created) {
          await logAction(actor, `${created.label}: HP threshold crossed — system-failure roll PENDING`, "hp-pending");
        }
      }
    }
  }
  if (currentHp <= 0 && !mechData.wrecked) {
    await actor.setFlag("sfrpg-mech-sheet", "mechData.wrecked", true);
    await logAction(actor, "Mech became WRECKED at 0 HP");
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor }),
      flavor: "MECH WRECKED",
      content: `<div class="sfrpg chat-card"><h3 style="color:#ff5555;">${foundry.utils.escapeHTML(actor.name)} is WRECKED</h3><p>The mech is nonfunctional until repaired.</p></div>`
    });
  } else if (currentHp > 0 && mechData.wrecked) {
    await actor.setFlag("sfrpg-mech-sheet", "mechData.wrecked", false);
    await logAction(actor, "Wrecked condition cleared after HP was restored above 0");
  }
}

export async function rollSystemFailure(sheet, event) {
  event.preventDefault();
  event.stopPropagation();
  if (!sheet.actor.isOwner) return;
  await applySystemFailure(sheet.actor, { reason: "Manually forced system failure" });
  sheet.render(false);
}

export async function resolvePendingSystemFailure(sheet, event) {
  event.preventDefault();
  event.stopPropagation();
  if (!sheet.actor.isOwner) return;
  const id = event.currentTarget?.dataset?.pendingFailureId;
  const mechData = sheet.actor.getFlag("sfrpg-mech-sheet", "mechData") || {};
  const pending = Array.isArray(mechData.pendingSystemFailures) ? [...mechData.pendingSystemFailures] : [];
  const entry = pending.find(item => item.id === id);
  if (!entry) return;
  const result = await applySystemFailure(sheet.actor, { reason: entry.label });
  if (!result) return;
  const resolvedAt = Date.now();
  const history = Array.isArray(mechData.failureRollHistory) ? [...mechData.failureRollHistory] : [];
  history.unshift({
    id: entry.id,
    label: entry.label,
    roll: result.total,
    system: result.system,
    systemKey: result.key,
    severity: result.severity,
    at: resolvedAt
  });
  if (history.length > 20) history.length = 20;
  const remaining = pending.filter(item => item.id !== id);
  await sheet.actor.setFlag("sfrpg-mech-sheet", "mechData.pendingSystemFailures", remaining);
  await sheet.actor.setFlag("sfrpg-mech-sheet", "mechData.failureRollHistory", history);
  sheet.render(false);
}
