export function weatherCitySelection(cityCode?: string, suggestedCityCode?: string) {
  const provisionalCityCode = cityCode === undefined && suggestedCityCode ? suggestedCityCode : undefined;
  return {
    cityCode: cityCode ?? provisionalCityCode ?? "",
    provisionalCityCode,
  };
}

export function weatherAlertsPatch(enabled: boolean, provisionalCityCode?: string) {
  return enabled && provisionalCityCode
    ? { weatherAlerts: enabled, cityCode: provisionalCityCode }
    : { weatherAlerts: enabled };
}
