// Starfinder Tech Revolution Table 4-5: base damage by mech weapon level and category.
// Mech tier is added as a flat damage bonus; melee weapons also add mech Strength.
export const MECH_WEAPON_DAMAGE = Object.freeze({
  1:{low:"1d4",medium:"1d6",high:"1d10",extreme:"1d12"},
  2:{low:"1d6",medium:"1d8",high:"2d6",extreme:"2d8"},
  3:{low:"2d4",medium:"2d6",high:"2d8",extreme:"2d10"},
  4:{low:"2d6",medium:"2d8",high:"2d10",extreme:"2d12"},
  5:{low:"3d4",medium:"3d6",high:"3d8",extreme:"3d10"},
  6:{low:"3d6",medium:"3d8",high:"3d10",extreme:"3d12"},
  7:{low:"5d4",medium:"4d6",high:"4d8",extreme:"4d10"},
  8:{low:"6d4",medium:"5d6",high:"4d10",extreme:"4d12"},
  9:{low:"7d4",medium:"4d8",high:"5d8",extreme:"5d10"},
  10:{low:"8d4",medium:"6d6",high:"5d10",extreme:"5d12"},
  11:{low:"9d4",medium:"6d8",high:"6d10",extreme:"6d12"},
  12:{low:"10d4",medium:"9d6",high:"7d10",extreme:"7d12"},
  13:{low:"11d4",medium:"10d6",high:"8d10",extreme:"8d12"},
  14:{low:"12d4",medium:"9d8",high:"9d10",extreme:"9d12"},
  15:{low:"10d6",medium:"10d8",high:"10d10",extreme:"10d12"},
  16:{low:"11d6",medium:"11d8",high:"11d10",extreme:"11d12"},
  17:{low:"12d6",medium:"12d8",high:"12d10",extreme:"12d12"},
  18:{low:"13d6",medium:"13d8",high:"13d10",extreme:"13d12"},
  19:{low:"14d6",medium:"14d8",high:"14d10",extreme:"14d12"},
  20:{low:"15d6",medium:"15d8",high:"15d10",extreme:"15d12"}
});

const clampLevel = value => Math.max(1, Math.min(20, Math.floor(Number(value) || 1)));

export function getMechWeaponDamage(weaponStats = {}, weaponReference = {}, mechTier = 1, strengthModifier = 0) {
  const tier = clampLevel(mechTier);
  const rawLevel = [weaponReference.weaponLevel, weaponStats.weaponLevel, weaponStats.level]
    .find(value => value !== undefined && value !== null && value !== "");
  const level = rawLevel === undefined ? tier : Number(rawLevel);
  const invalidProfile = reason => ({
    level, tier, category: String(weaponStats.damageCategory ?? weaponStats.damage ?? "medium").trim().toLowerCase(),
    melee: String(weaponStats.weaponType ?? weaponStats.type ?? "ranged").toLowerCase().includes("melee"),
    baseDice: null, bonus: 0, formula: null, invalidReason: reason
  });
  if (!Number.isInteger(level) || level < 1 || level > 20) {
    return invalidProfile("Weapon level must be an integer from 1 to 20.");
  }
  if (level > tier + 1) {
    return invalidProfile(`Weapon level ${level} exceeds the maximum permitted level of ${tier + 1} for a tier ${tier} Mecha.`);
  }
  const categoryValue = String(weaponStats.damageCategory ?? weaponStats.damage ?? "medium").trim().toLowerCase();
  const category = ["low", "medium", "high", "extreme"].includes(categoryValue) ? categoryValue : "medium";
  const weaponType = String(weaponStats.weaponType ?? weaponStats.type ?? "ranged").toLowerCase();
  const melee = weaponType.includes("melee");
  const baseDice = MECH_WEAPON_DAMAGE[level]?.[category] ?? null;
  if (!baseDice) return { level, tier, category, melee, baseDice: null, bonus: 0, formula: null };

  const strength = melee ? (Number(strengthModifier) || 0) : 0;
  const bonus = tier + strength;
  const formula = bonus > 0 ? `${baseDice} + ${bonus}` : bonus < 0 ? `${baseDice} - ${Math.abs(bonus)}` : baseDice;
  return { level, tier, category, melee, baseDice, bonus, formula };
}
