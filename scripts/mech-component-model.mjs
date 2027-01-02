const MODULE_ID = "sfrpg-mech-sheet";
const COMPONENT_TYPE = `${MODULE_ID}.mechComponent`;

/**
 * Structured Mecha Component Item data.
 *
 * The category-specific statistics intentionally live in system.mechComponent.stats.
 * ObjectField preserves the different statistic sets used by frames, limbs, cores,
 * auxiliary systems, and upgrades without flattening them into Description HTML.
 * The legacy module flag remains mirrored during the compatibility period.
 */
export function registerMechComponentDataModel() {
  const GoodsDataModel = CONFIG.Item?.dataModels?.goods;
  const fields = foundry.data?.fields;

  if (!GoodsDataModel || !fields?.SchemaField || !fields?.ObjectField) {
    throw new Error("SFRPG Mech Sheet | Required Starfinder Item data model fields are unavailable.");
  }

  if (CONFIG.Item.dataModels[COMPONENT_TYPE]) {
    console.warn("SFRPG Mech Sheet | Mech Component data model already registered.");
    return;
  }

  class MechComponentDataModel extends GoodsDataModel {
    static defineSchema() {
      return {
        ...super.defineSchema(),
        mechComponent: new fields.SchemaField({
          category: new fields.StringField({ required: false, blank: true, initial: "" }),
          source: new fields.StringField({ initial: "" }),
          summary: new fields.StringField({ initial: "" }),
          componentId: new fields.StringField({ initial: "" }),
          slotGroup: new fields.StringField({ initial: "" }),
          schemaVersion: new fields.NumberField({ integer: true, min: 1, initial: 1 }),
          stats: new fields.ObjectField({ initial: {} }),
          modifiers: new fields.ObjectField({ initial: {} }),
          automationStatus: new fields.StringField({ initial: "reference" }),
          rulesPage: new fields.StringField({ initial: "" }),
          reference: new fields.StringField({ initial: "" }),
          sourceClassification: new fields.StringField({ initial: "" }),
          rules: new fields.ObjectField({ initial: {} }),
          details: new fields.ObjectField({ initial: {} })
        })
      };
    }
  }

  CONFIG.Item.dataModels[COMPONENT_TYPE] = MechComponentDataModel;
  CONFIG.Item.typeIcons ??= {};
  CONFIG.Item.typeIcons[COMPONENT_TYPE] = "fas fa-gears";
  CONFIG.Item.typeLabels ??= {};
  CONFIG.Item.typeLabels[COMPONENT_TYPE] = `TYPES.Item.${COMPONENT_TYPE}`;

  console.log("SFRPG Mech Sheet | Registered structured Mecha Component Item data model.");
}
