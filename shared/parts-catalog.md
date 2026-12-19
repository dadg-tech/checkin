# Connecting a Parts Catalog

The integration point is [parts-catalog.ts](../web/src/lib/parts-catalog.ts) (`partsCatalog = null` by default). The [BMW reference](bmw/README.md) describes trims and the workshop booking pilot fetches vendor quotes; verifying part fitment requires documented constraints that are not yet bundled in this repo. History search and manual saving to the purchase plan work standalone.

## Connecting an approved source

1. Implement `PartsCatalog.search(query, signal)` and assign the instance to `partsCatalog`. The adapter receives only `position` (zone, name, optional side and axle from [PartPosition](types.ts)), plus `sku` and `manufacturer` strings. When both strings are empty, return all candidates for the position. Preserve casing, separators, and leading zeros — the client applies filters and displays original formatting.
2. Use a local reference or an approved server adapter. Send search fields in a POST body to a fixed path, excluding request bodies and query parameters from logs. Enforce a timeout and forward `signal` to `fetch`. Throw on failure; an empty array means a successful search with no matches.
3. Return an array of `CatalogEntry`. Populate `source` (source name and section) and `asOf` (currency date). Copy all source fitment conditions; place conditions that cannot be checked automatically into `fitment.checks` (and note there if condition completeness is unknown).
4. To verify fitment, pass local `VehicleFacts` from verified documents as the fourth argument to `searchPartsCatalog`: `document` (PII-free document title), exact `model`, `trim`, `productionDate`, and known `options`. The app does not currently store this dataset — car name, illustration code, free-text notes, and past installations are not valid proof.

VIN stays outside the adapter interface. The client strips extra fields and aborts the request if a VIN-like string appears in name, SKU, or manufacturer. Any external VIN lookup would require a separate explicit owner-consent flow.

## Sample test-source response

All values are synthetic and suitable for [unit tests](../web/src/lib/parts-catalog.test.ts):

```json
[
  {
    "kind": "original",
    "manufacturer": "Astra",
    "sku": "000-7a.1",
    "source": "Test catalog, table 3",
    "asOf": "2024-06-01",
    "fitment": {
      "zone": "front",
      "name": "Strut",
      "side": "left",
      "axle": "front",
      "model": "Orion 7",
      "trim": "Polar",
      "from": "2023-01-01",
      "until": "2023-12-31",
      "options": { "XX1": true, "XX2": false },
      "checks": []
    }
  }
]
```

`kind` distinguishes OEM (`original`) from aftermarket (`analog`). `side` and `axle` may be `any` only when the source explicitly allows any variant. Date bounds are inclusive. In this example, a car's front-left strut matches only if `model` and `trim` match, `productionDate` is in 2023, option `XX1` is present, and `XX2` is absent. An option missing from vehicle documents remains to be checked; an empty `fitment.options` object means no option restrictions in the source.

In a test component, pass local facts via the `vehicle` prop on [PartFitment](../web/src/components/ownership/PartFitment.tsx) (pass `undefined` after switching cars until verified facts load for that car):

```tsx
const vehicle: VehicleFacts = {
  document: "Test build sheet",
  model: "Orion 7",
  trim: "Polar",
  productionDate: "2023-01-01",
  options: { XX1: true, XX2: false },
};

return <PartFitment {...props} catalog={catalog} vehicle={vehicle} />;
```

Fitment status is computed client-side: `verified` when all required conditions match and `checks` is empty; `unverified` when unknown parameters or manual checks remain; `conflict` when any mismatch or contradiction exists for the same `(manufacturer, sku)` pair (even alongside a positive match; another manufacturer with the same SKU is evaluated separately). Responses with unknown fields or invalid rules are rejected outright. Saving a part to the plan does not lock in fitment verification.
