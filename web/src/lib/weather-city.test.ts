import assert from "node:assert/strict";
import test from "node:test";
import { weatherAlertsPatch, weatherCitySelection } from "./weather-city.ts";

test("the BMW Club city appears provisionally and is included when enabling weather alerts", () => {
  const selection = weatherCitySelection(undefined, "kazan");
  assert.deepEqual(selection, { cityCode: "kazan", provisionalCityCode: "kazan" });
  assert.deepEqual(weatherAlertsPatch(true, selection.provisionalCityCode), {
    weatherAlerts: true,
    cityCode: "kazan",
  });
  assert.deepEqual(weatherAlertsPatch(false, selection.provisionalCityCode), { weatherAlerts: false });
});

test("saved and explicitly cleared cities take precedence over a suggestion", () => {
  for (const cityCode of ["moscow", ""]) {
    const selection = weatherCitySelection(cityCode, "kazan");
    assert.deepEqual(selection, { cityCode, provisionalCityCode: undefined });
    assert.deepEqual(weatherAlertsPatch(true, selection.provisionalCityCode), { weatherAlerts: true });
  }
});
