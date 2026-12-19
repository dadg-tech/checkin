import { useState } from "react";
import { t } from "../lib/i18n.ts";
import { regional, regions, saveRegional } from "../lib/regional.ts";

export function RegionalSettings() {
  const [next, setNext] = useState(regional);
  const [error, setError] = useState(false);
  return (
    <details>
      <summary className="disclosure-btn">{t("RegionalSettings.regionAndUnits")}</summary>
      <label className="form-cell profile-weather-city">
        {t("RegionalSettings.datesAndNumbers")}
        <select value={next.region} onChange={event => setNext({ ...next, region: event.target.value as typeof next.region })}>
          {regions.map(region => <option key={region} value={region}>{region === "auto" ? t("RegionalSettings.matchLanguage") : region}</option>)}
        </select>
      </label>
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
      <button className="disclosure-btn" type="button" onClick={() => {
        try { saveRegional(next); } catch { setError(true); }
      }}>{t("RegionalSettings.saveAndReload")}</button>
    </details>
  );
}
