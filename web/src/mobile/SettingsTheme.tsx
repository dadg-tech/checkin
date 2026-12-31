import { t } from "../lib/i18n.ts";
import { useResolvedTheme } from "../lib/theme.ts";
import { Glyph } from "../ui/Icon.tsx";
import { Menu } from "../ui/Menu.tsx";
import { useWorkspaceSession } from "./context.ts";

export function SettingsTheme() {
  const { themePref, onChangeTheme } = useWorkspaceSession();
  const dark = useResolvedTheme(themePref) === "dark";
  return <Menu
    label={t("More.appearance")} trigger={<Glyph name={dark ? "sun" : "moon"} />}
    value={themePref} onChange={onChangeTheme}
    items={[["system", t("More.system")], ["light", t("App.light")], ["dark", t("App.dark")]] as const}
  />;
}
