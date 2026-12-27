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

### qrcode.react

ISC License

Copyright (c) 2015, Paul O’Shannessy

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.

This product bundles QR Code Generator, which is available under a
"MIT" license. For details, see src/third-party/qrcodegen.

### QR Code generator library (TypeScript)

Copyright (c) Project Nayuki.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
