# Auxiliary System Data Schema

Canonical location: `flags.sfrpg-mech-sheet.mechComponent.auxiliarySystem`

Schema version 1 establishes a consistent data shape without asserting unverified rules or enabling automation.

| Field | Type | Purpose |
|---|---|---|
| `schemaVersion` | number | Structure version; currently 1. |
| `prerequisites` | array | Verified frame, component, or other installation requirements. |
| `passiveEffects` | array | Verified always-on effects granted while installed. |
| `abilities` | array | Verified activated or triggered abilities. |
| `usageLimits` | array | Per-turn, per-day, recharge, or other verified limits. |
| `selections` | array | Choices made when purchasing or installing the system. |
| `rulesVerificationStatus` | string | Starts as `unverified`; do not automate until the relevant source rules have been checked. |

## Ability record

An ability record should use stable identifiers and explicit fields rather than prose parsing:

- `id`, `name`
- `activation.type` and `activation.action` (or trigger)
- `cost.powerPoints`
- `duration`
- `range`, `target`
- `savingThrow`
- `effects`
- `usageLimitId` when linked to a limit
- `automation.status` and `automation.notes`

Only fields supported by the source rule should be populated. Unknown or unverified details remain absent; do not infer defaults from summaries.

## Actor-owned runtime state

Persistent component definitions remain on each actor-owned Item under `mechComponent.auxiliarySystem`. Runtime state belongs separately under `flags.sfrpg-mech-sheet.auxiliaryState` on the actor-owned Item, for example:

- active duration/expiry
- per-ability usage timestamps or counters
- selected options
- other temporary state required by an ability

Never store activation state in the shared catalogue definition. Updating a component definition must preserve `installation`, `sourceComponentId`, `sourcePack`, `installedAt`, and any existing installation choices.

This initial schema is descriptive only. It does not spend Power Points, apply effects, or change existing actor-owned components.
