import { useId, useState } from "react";
import { language, t } from "../lib/i18n.ts";
import { regional, regionalLocale, regions, saveRegional } from "../lib/regional.ts";
import { Icon } from "../ui/Icon.tsx";

export function RegionalSettings({ initiallyOpen = false }: { initiallyOpen?: boolean }) {
  const [next, setNext] = useState(regional);
  const [error, setError] = useState(false);
  const previewId = useId();
  const locale = regionalLocale(language, next.region);
  return (
    <details open={initiallyOpen}>
      <summary className="disclosure-btn">{t("RegionalSettings.regionAndUnits")}<Icon name="next" size={12} weight="bold" /></summary>
      <label className="form-cell profile-weather-city">
        {t("RegionalSettings.datesAndNumbers")}
        <select aria-describedby={previewId} value={next.region} onChange={event => setNext({ ...next, region: event.target.value as typeof next.region })}>
          {regions.map(region => <option key={region} value={region}>{region === "auto" ? t("RegionalSettings.matchLanguage") : region}</option>)}
        </select>
      </label>
      <span id={previewId} className="sheet-section-note tnum" aria-live="polite" aria-atomic="true">
        {new Date(2026, 11, 29).toLocaleDateString(locale)} · {(1234.56).toLocaleString(locale)}
      </span>
      <label className="form-cell profile-weather-city">
        {t("RegionalSettings.distance")}
        <select value={next.distance} onChange={event => setNext({ ...next, distance: event.target.value as typeof next.distance })}>
          <option value="km">{t("RegionalSettings.kilometers")}</option>
          <option value="mi">{t("RegionalSettings.miles")}</option>
        </select>
      </label>
      <label className="form-cell profile-weather-city">
        {t("RegionalSettings.fuelVolume")}
        <select value={next.volume} onChange={event => setNext({ ...next, volume: event.target.value as typeof next.volume })}>
          <option value="l">{t("RegionalSettings.liters")}</option>
          <option value="us">{t("RegionalSettings.usGallons")}</option>
          <option value="uk">{t("RegionalSettings.imperialGallons")}</option>
        </select>
      </label>
      <label className="form-cell profile-weather-city">
        {t("RegionalSettings.fuelEconomy")}
        <select value={next.economy} onChange={event => setNext({ ...next, economy: event.target.value as typeof next.economy })}>
          <option value="l100">{t("RegionalSettings.l100Km")}</option>
          <option value="km-l">{t("RegionalSettings.kmL")}</option>
          <option value="mpg-us">MPG (US)</option>
          <option value="mpg-uk">MPG (UK)</option>
        </select>
      </label>
      <p className="sheet-section-note">{t("RegionalSettings.theseSettingsApplyOnThisDeviceRecordsUse")}</p>
      {error && <p role="alert">{t("RegionalSettings.allowSiteStorageToSavePreferences")}</p>}
      <button className="disclosure-btn regional-save" type="button" onClick={() => {
        try { saveRegional(next); } catch { setError(true); }
      }}>{t("RegionalSettings.saveAndReload")}</button>
    </details>
  );
}
