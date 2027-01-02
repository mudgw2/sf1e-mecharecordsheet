export const MECH_SHEET_THEMES = Object.freeze({
  "voltron-classic": "Classic",
  "voltron-red": "Voltron Red",
  "voltron-blue": "Voltron Blue",
  "voltron-green": "Voltron Green",
  "voltron-black": "Voltron Black",
  "voltron-yellow": "Voltron Yellow"
});

const THEME_CLASSES = Object.keys(MECH_SHEET_THEMES).map(theme => `theme-${theme}`);

/** Apply Foundry's per-document sheet theme to both legacy and ApplicationV2 sheets. */
export function applyMechSheetTheme(application, document) {
  const root = application?.element?.[0] ?? application?.element;
  if (!root?.classList) return;

  for (const className of THEME_CLASSES) root.classList.remove(className);
  const theme = foundry.applications?.apps?.DocumentSheetConfig?.getSheetThemeForDocument?.(document) ?? "";
  if (Object.prototype.hasOwnProperty.call(MECH_SHEET_THEMES, theme)) {
    root.classList.add(`theme-${theme}`);
  }
}
