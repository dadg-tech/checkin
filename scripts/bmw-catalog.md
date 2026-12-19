# Справочник BMW

Браузер проверяет формат VIN и код производителя, затем ищет [код типа на позициях 4–7](https://www.bimmerarchiv.de/vin/). Для отдельных региональных вариантов ключом служат первые семь символов вместе с кодом производителя. Серийный номер не используется. Совпадение даёт подсказку для профиля, которую владелец проверяет перед сохранением.

## Основная таблица

В открытой версии используются только дополнительные коды. При экспорте основную таблицу исключаем из браузерного и серверного справочников. Перед повторной сборкой и распространением таблицы проверьте [условия использования данных](../THIRD_PARTY_NOTICES.md).

Данные собрали авторы **bimmerarchive.org**. Используется [зеркало BimmerArchive Open Data](https://github.com/alisacorporation/bimmerarchive-open-data/tree/58b012a2a5531f9572b86bcc4b4f86b197da3323). Авторы зеркала [описывают происхождение, возможные ошибки и неопределённость прав на исходную базу](https://github.com/alisacorporation/bimmerarchive-open-data/blob/58b012a2a5531f9572b86bcc4b4f86b197da3323/DATA.md). Лицензия MIT распространяется на код зеркала.

Из корня проекта запустите `node scripts/bmw-catalog.mjs`, чтобы заново собрать [таблицу](../web/src/lib/bmw-archive.ts). Можно передать локальный путь к `production-codes.json` первым аргументом. Скрипт проверяет SHA-256, оставляет легковые BMW с индексом кузова E, F, G или I, исключает обрезанные названия и группирует коды по кузову, модели и двигателю. Для обновления проверьте источник, измените ревизию и контрольную сумму, затем проверьте разницу в таблице и запустите `npm test` из `web/`. Сборка приложения использует готовый файл.

## Дополнительные коды

В [дополнениях](../web/src/lib/bmw-catalog.ts) записаны базовый индекс кузова, модель, семейство двигателя и список точных ключей через пробел. Неизвестный двигатель оставляем пустым. Для гибридов указывается семейство ДВС. Дубликаты ключей приводят к ошибке при загрузке модуля в тестах.

### Европейские модификации

Прайс-листы BMW Group Hellas и соответствующие кузова

- [12.2017](https://www.bmw.gr/content/dam/bmw/marketGR/bmw_gr/footer/explore-bmw/pricelists-archive/2017/model-pricelists/BMW%20Hellas%20%CE%A4%CE%B9%CE%BC%CE%BF%CE%BA%CE%B1%CF%84%CE%AC%CE%BB%CE%BF%CE%B3%CE%BF%CF%82%2012.2017.pdf.asset.1627480445398.pdf) — G30.
- [12.2018](https://www.bmw.gr/content/dam/bmw/marketGR/bmw_gr/footer/explore-bmw/pricelists-archive/2018/optional-equipment/BMW%20Hellas%20%CE%A0%CF%81%CE%BF%CE%B1%CE%B9%CF%81%CE%B5%CF%84%CE%B9%CE%BA%CE%BF%CE%AF%20%CE%95%CE%BE%CE%BF%CF%80%CE%BB%CE%B9%CF%83%CE%BC%CE%BF%CE%AF%2012.2018.pdf) — G01.
- [09.2019](https://www.bmw.gr/content/dam/bmw/marketGR/bmw_gr/footer/explore-bmw/pricelists-archive/2019/options-pricelist/BMW%20Hellas%20%CE%A0%CF%81%CE%BF%CE%B1%CE%B9%CF%81%CE%B5%CF%84%CE%B9%CE%BA%CE%BF%CE%AF%20%CE%95%CE%BE%CE%BF%CF%80%CE%BB%CE%B9%CF%83%CE%BC%CE%BF%CE%AF%2009.2019.pdf.asset.1627480436885.pdf) — G01, G06, G20, G30.
- [12.2019](https://www.bmw.gr/content/dam/bmw/marketGR/bmw_gr/footer/explore-bmw/pricelists-archive/2019/options-pricelist/BMW%20Hellas%20%CE%A0%CF%81%CE%BF%CE%B1%CE%B9%CF%81%CE%B5%CF%84%CE%B9%CE%BA%CE%BF%CE%AF%20%CE%95%CE%BE%CE%BF%CF%80%CE%BB%CE%B9%CF%83%CE%BC%CE%BF%CE%AF%2012.2019.pdf.asset.1627480423316.pdf) — G05, G21.
- [04.2020](https://www.bmw.gr/content/dam/bmw/marketGR/bmw_gr/footer/explore-bmw/pricelists-archive/2020/options-pricelist/BMW%20Hellas%20%CE%A0%CF%81%CE%BF%CE%B1%CE%B9%CF%81%CE%B5%CF%84%CE%B9%CE%BA%CE%BF%CE%AF%20%CE%95%CE%BE%CE%BF%CF%80%CE%BB%CE%B9%CF%83%CE%BC%CE%BF%CE%AF%2004.2020.pdf.asset.1627480460425.pdf) — G07.
- [01.2021](https://www.bmw.gr/content/dam/bmw/marketGR/bmw_gr/footer/explore-bmw/pricelists-archive/2021/options-pricelist/BMW%20Hellas%20%CE%A0%CF%81%CE%BF%CE%B1%CE%B9%CF%81%CE%B5%CF%84%CE%B9%CE%BA%CE%BF%CE%AF%20%CE%95%CE%BE%CE%BF%CF%80%CE%BB%CE%B9%CF%83%CE%BC%CE%BF%CE%AF%2001.2021.pdf.asset.1635174317983.pdf) — G01, G06.
- [04.2021](https://www.bmw.gr/content/dam/bmw/marketGR/bmw_gr/footer/explore-bmw/pricelists-archive/2021/options-pricelist/BMW%20Hellas%20%CE%A0%CF%81%CE%BF%CE%B1%CE%B9%CF%81%CE%B5%CF%84%CE%B9%CE%BA%CE%BF%CE%AF%20%CE%95%CE%BE%CE%BF%CF%80%CE%BB%CE%B9%CF%83%CE%BC%CE%BF%CE%AF%2004.2021.pdf.asset.1635174325882.pdf) — G21.
- [05.2022](https://www.bmw.gr/content/dam/bmw/marketGR/bmw_gr/footer/explore-bmw/pricelists-archive/2022/options-pricelist/BMW_Hellas_%CE%A0%CF%81%CE%BF%CE%B1%CE%B9%CF%81%CE%B5%CF%84%CE%B9%CE%BA%CE%BF%CE%AF_%CE%95%CE%BE%CE%BF%CF%80%CE%BB%CE%B9%CF%83%CE%BC%CE%BF%CE%AF_01.05.2022.pdf.asset.1674208262448.pdf) — G07, G20.
- [07.2022](https://www.bmw.gr/content/dam/bmw/marketGR/bmw_gr/footer/explore-bmw/pricelists-archive/2022/options-pricelist/BMW_Hellas_%CE%A0%CF%81%CE%BF%CE%B1%CE%B9%CF%81%CE%B5%CF%84%CE%B9%CE%BA%CE%BF%CE%AF_%CE%95%CE%BE%CE%BF%CF%80%CE%BB%CE%B9%CF%83%CE%BC%CE%BF%CE%AF_04.07.2022.pdf.asset.1674208234096.pdf) — G05.
- [09.2022](https://www.bmw.gr/content/dam/bmw/marketGR/bmw_gr/footer/explore-bmw/pricelists-archive/2022/options-pricelist/BMW_Hellas_%CE%A0%CF%81%CE%BF%CE%B1%CE%B9%CF%81%CE%B5%CF%84%CE%B9%CE%BA%CE%BF%CE%AF_%CE%95%CE%BE%CE%BF%CF%80%CE%BB%CE%B9%CF%83%CE%BC%CE%BF%CE%AF_01.09.2022.pdf.asset.1674208248169.pdf) — G06.
- [05.2023](https://www.bmw.gr/content/dam/bmw/marketGR/bmw_gr/footer/explore-bmw/pricelists-archive/2023/options-pricelist/BMW_Hellas_%CE%A0%CF%81%CE%BF%CE%B1%CE%B9%CF%81%CE%B5%CF%84%CE%B9%CE%BA%CE%BF%CE%AF_%CE%95%CE%BE%CE%BF%CF%80%CE%BB%CE%B9%CF%83%CE%BC%CE%BF%CE%AF_05.2023.pdf.asset.1709906052303.pdf) — G30.
- [06.2024](https://www.bmw.gr/content/dam/bmw/marketGR/bmw_gr/topics/pricelists-brochures/pricelists/Pricelist%2025.06.2024%20Customer.pdf) — G05, G06, G07, G20, G21.
- [12.2024](https://www.bmw.gr/content/dam/bmw/marketGR/bmw_gr/footer/explore-bmw/pricelists-archive/2024/options-pricelist/BMW_Hellas_Optional_Equipments_12.12.2024.pdf) — G01.
- [10.2026](https://www.bmw.gr/content/dam/bmw/marketGR/bmw_gr/footer/BMW_Group_Hellas_Pricelist_21.10.2026.pdf.asset.1793356710303.pdf) — G20, G21.

Сверка с каталогом Bimer.ru

[G01](https://bimer.ru/etk/to/bmw/g01/) и [LCI](https://bimer.ru/etk/to/bmw/g01n/), [G05](https://bimer.ru/etk/to/bmw/g05/) и [LCI](https://bimer.ru/etk/to/bmw/g05n/), [G06](https://bimer.ru/etk/to/bmw/g06/) и [LCI](https://bimer.ru/etk/to/bmw/g06n/), [G07](https://bimer.ru/etk/to/bmw/g07/) и [LCI](https://bimer.ru/etk/to/bmw/g07n/), [G20](https://bimer.ru/etk/to/bmw/g20/) и [LCI](https://bimer.ru/etk/to/bmw/g20n/), [G21](https://bimer.ru/etk/to/bmw/g21/) и [LCI](https://bimer.ru/etk/to/bmw/g21n/), [G30](https://bimer.ru/etk/to/bmw/g30/) и [LCI](https://bimer.ru/etk/to/bmw/g30n/).

### Модификации для США

Для США вручную сверены отдельные коды из таблиц BMW **Decipherment of VINs in Accordance with Part 565**, опубликованных в NHTSA. Позиции 4–7 записаны как в VIN. Общих замен букв C, G и R на цифры нет.

- [2013, стр. 2–3](https://vpic.nhtsa.dot.gov/mid/home/displayfile/8f31c0b8-4af7-467d-bb40-bd4150cc18da) — 3A5C, 3A5G, 3B3C, 3B5C, 3B5G, 3C1C, 3A9C, 3B9C, XG5C, XH5C, WX7C, WX9C.
- [2016](https://vpic.nhtsa.dot.gov/mid/home/displayfile/e821660b-8026-4173-b9f0-ff9af686d477) — 8A9C, 8A3C, 8B3C, 8B7C, 5A5C, 5A7C.
- [2018](https://vpic.nhtsa.dot.gov/mid/home/displayfile/348dbc81-b4b5-4d83-baf5-b773f8fc37dd) — KR0C, KS4C.
- [2020](https://vpic.nhtsa.dot.gov/mid/home/displayfile/19c23b1a-a600-4798-9bfc-b37d68f7170e) — 5R1C, 5R7C, 5R1R, 5R7R, 5U7C, 5U9C, TY5C, TY9C, CR6C, CW2C.

Индексы кузова и семейства мотора для F-серии сверены по BimmerArchive (рынок USA) и [таблицам BMW NA](https://static.nhtsa.gov/odi/tsbs/2015/MC-10147859-9999.pdf), включая различие [N20 и N26 у 328i SULEV](https://static.nhtsa.gov/odi/tsbs/2021/MC-10201140-9999.pdf). Для G-серии использованы американские спецификации BMW [330i](https://www.press.bmwgroup.com/usa/article/detail/T0285572EN_US/the-all-new-2019-bmw-3-series), [M340i](https://www.press.bmwgroup.com/usa/article/detail/T0286917EN_US/the-all-new-2020-bmw-m340i-and-m340i-xdrive-sedans), [X3](https://www.press.bmwgroup.com/usa/article/detail/T0334902EN_US/the-new-bmw-x3-and-the-new-bmw-x4) и [X5 и X7](https://static.nhtsa.gov/odi/tsbs/2025/MC-11018730-0001.pdf).

### Модификации для российского рынка

В выборке 20 модификаций «Автотора». Используется точная связка WMI X4X и кода модификации на позициях 4–7. Частота встречаемости по парку не оценивалась. Для TH49 семейство двигателя оставлено пустым. Обозначения типов в ОТТС соответствуют поколениям седана 5-й серии G30 (G5L), X3 G01 (G3X), X4 G02 (G4X) и X5 G05 (G5X).

- Для G30 сопоставлены названия, модификации и привод из [ОТТС ТС RU Е-RU.АЯ04.00370.Р1](https://hpt.su/documents/otts/%D1%82%D1%81-ru-e-ru.%D0%B0%D1%8F04.00370.%D1%801.html) и [карточки Базы ОТТС](https://bazaotts.ru/otts/ts-ru-e-ru-aya04-00370-r1).
- Для G01 и G02 использованы [ОТТС ТС RU Е-RU.АЯ04.00316.Р2](https://ruscoc.ru/ru/home/bmw-g3x-g4x-sertifikat-tc-ru-e-ru-aya04-00316/TC%20RU%20%D0%95-RU.%D0%90%D0%AF04.00316.%D0%A02.pdf) со списком по моделям на стр. 1 и описанием VIN на стр. 18, а также [карточка Р1](https://sertauto.ru/otts-card/ts-ru-e-ruaia0400316r1). Спорные при распознавании текста дополнительные коды для X4 пропущены.
- Для G05 сверены [ОТТС ТС RU Е-RU.АЯ04.00368.Р2](https://sertauto.ru/otts-card/ts-ru-e-ruaia0400368r2), [ОТТС ТС RU Е-RU.МТ02.01347](https://hpt.su/documents/otts/%D1%82%D1%81-ru-e-ru.%D0%BC%D1%8202.01347.html) и [декларация ЕАЭС N RU Д-RU.МТ02.В.00192/25](https://xn----7sbajahheyaepn1ca0aveqcb0fxl.xn--p1acf/document/eaes-n-ru-d-rumt02v0019225/).
- Для G20 в [ОТТС ТС RU E-DE.МТ02.00835.Р2](https://sertauto.ru/otts-card/ts-ru-e-demt0200835r2) указан WMI WBA. Восемь дополнительных кодов с этим префиксом сверены с [каталогом G20](https://bimer.ru/etk/to/bmw/g20/).
