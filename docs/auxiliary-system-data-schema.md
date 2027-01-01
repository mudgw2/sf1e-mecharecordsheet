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


## Verified Tech Revolution records

Catalogue version 7 populates the structured records for the 16 auxiliary systems sourced from *Starfinder: Tech Revolution*, pages 106–108. Each of those records uses:

- `rulesVerificationStatus: "verified"`
- `rulesSource` with the book title and page range
- Structured prerequisite, passive-effect, ability, usage-limit, and purchase-selection records
- `automation.status: "reference-only"` for abilities that still need runtime support

Verification means the rule details have been transcribed from the cited rules reference; it does **not** mean the ability is already automated in Foundry. The 16 records are intentionally not marked as mechanically automated.

The structured data preserves distinctions that short catalogue summaries can obscure, including:

- The Cloaker's Fade and Cloak abilities, including the combat-start PP consequence for Fade.
- The three separate EMP Cannon attacks and their individual PP costs and effects.
- Plasma-Shock Circuits' reaction trigger and one-weapon pending damage effect.
- Weapon Core's two distinct energy-type selections at purchase and its two separate abilities.
- The Cargo Hold's transporter-frame prerequisite and two-system maximum.
- The Weapon Rack's combined upper-limb slot capacity and move-action swap.

Four additional-source systems remain `unverified` and are not included in this rules-data pass. No runtime activation, PP spending, condition application, or actor-owned Item migration is performed by this catalogue update.
