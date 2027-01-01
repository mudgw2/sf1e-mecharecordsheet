const MODULE_ID = "sfrpg-mech-sheet";
const COMPONENT_TYPE = `${MODULE_ID}.mechComponent`;

export function registerMechComponentDataModel() {
  const GoodsDataModel = CONFIG.Item?.dataModels?.goods;

  if (!GoodsDataModel) {
    throw new Error("SFRPG Mech Sheet | Starfinder Goods data model is unavailable.");
  }

  if (CONFIG.Item.dataModels[COMPONENT_TYPE]) {
    console.warn("SFRPG Mech Sheet | Mech Component data model already registered.");
    return;
  }

  class MechComponentDataModel extends GoodsDataModel {}

  CONFIG.Item.dataModels[COMPONENT_TYPE] = MechComponentDataModel;

  CONFIG.Item.typeIcons ??= {};
  CONFIG.Item.typeIcons[COMPONENT_TYPE] = "fas fa-gears";

  console.log("SFRPG Mech Sheet | Registered dedicated Mech Component Item type.");
}
