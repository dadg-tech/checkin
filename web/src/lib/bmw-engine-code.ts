export function bmwEngineFamily(code: string): string | undefined {
  return code.match(/^([BMNS]\d{2})(?:[A-Z][A-Z0-9]*)?$/i)?.[1]?.toUpperCase();
}

export function matchesBmwEngine(code: string, term: string): boolean {
  const engine = code.toUpperCase();
  const expected = term.toUpperCase();
  // A family code in the profile is enough for a candidate. Two different
  // variants of the same family are distinct when both codes are specific.
  return engine === expected || bmwEngineFamily(engine) === expected || bmwEngineFamily(expected) === engine;
}
