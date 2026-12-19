# Third-party notices

## Project artwork

The project owner confirms ownership or permission to redistribute the garage and BMW illustrations, community artwork, application icons, Telegram avatar and bot banner with Check-in. The screenshots and demo show synthetic garage data.

## Bundled assets

- **Manrope** (Latin and Cyrillic WOFF2 subsets). Copyright 2019 The Manrope Project Authors. [SIL Open Font License 1.1](web/public/assets/fonts/Manrope-OFL-1.1.html).
- **Tesseract English and Russian OCR models**. The [source and compression notes](web/public/assets/sts-ocr-8741641/SOURCE.md) identify the exact tessdata_fast revision. [Apache License 2.0](web/public/assets/sts-ocr-8741641/LICENSE).

## Reference data

- **BMW reference data**. The public export omits the BimmerArchive lookup tables, derived server mappings and associated trim records because [upstream data rights](https://github.com/alisacorporation/bimmerarchive-open-data/blob/58b012a2a5531f9572b86bcc4b4f86b197da3323/DATA.md) are unresolved. The mirror's MIT license covers its code. See the [catalog notes](scripts/bmw-catalog.md) for supplemental sources.
- **Vehicle recalls**. The [recall records](shared/recalls) link to the original notices.

## Dependencies

The [web lockfile](web/package-lock.json) pins package versions and records license identifiers. Direct runtime dependencies include React, React DOM, React Hook Form, @hookform/resolvers, TanStack React Query, fflate, Three.js and Zod (MIT), plus PDF.js, Tesseract.js, tesseract.js-core and wasm-feature-detect (Apache-2.0).

The [Go module manifest](server/go.mod) lists backend dependencies. Consult the license and notice files in each pinned package when distributing compiled builds.
