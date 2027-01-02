const MODULE_ID = "sfrpg-mech-sheet";
const MECH_WEAPON_TYPE = `${MODULE_ID}.mechWeapon`;

/**
 * A catalogue Mech Weapon retains Starfinder's native weapon data schema,
 * while using its own Foundry Item type and dedicated Mech Weapon sheet.
 * When installed on a Mecha it is copied as a native weapon Item so the
 * Starfinder weapon roll API remains available to the Mecha combat workflow.
 */
export function registerMechWeaponDataModel() {
  const WeaponDataModel = CONFIG.Item?.dataModels?.weapon;
  if (!WeaponDataModel) {
    throw new Error("SFRPG Mech Sheet | Native Starfinder weapon data model is unavailable.");
  }

  if (!CONFIG.Item.dataModels[MECH_WEAPON_TYPE]) {
    class MechWeaponDataModel extends WeaponDataModel {}
    CONFIG.Item.dataModels[MECH_WEAPON_TYPE] = MechWeaponDataModel;
  }

  CONFIG.Item.typeIcons ??= {};
  CONFIG.Item.typeIcons[MECH_WEAPON_TYPE] = "fas fa-crosshairs";
  CONFIG.Item.typeLabels ??= {};
  CONFIG.Item.typeLabels[MECH_WEAPON_TYPE] = `TYPES.Item.${MECH_WEAPON_TYPE}`;

  console.log("SFRPG Mech Sheet | Registered dedicated Mech Weapon Item type.");
}
