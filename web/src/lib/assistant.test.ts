import test from "node:test";
import assert from "node:assert/strict";
import { garageAnswer, type AssistantReads } from "./assistant.ts";

const today = "2026-12-12";
const signal = new AbortController().signal;
const work = { id: 1, title: "Замена масла", kind: "service", doneDate: "2026-12-02", odometerKm: 83_004, amountKopecks: 230_050, comment: "Личное", attachments: [{ originalName: "секрет.pdf" }] };
const api = {
  async getServiceBook() {
    return {
      car: { name: "BMW 320Li", spec: "G28 B48 2022", vin: "", plate: "Х000ХХ116" },
      works: [work, { ...work, title: "Свечи", doneDate: "2026-04-04" }],
    };
  },
  async getMaintenance() {
    return { odometerKm: 85000, items: [
      { id: 1, title: "Масло", status: "ok", dueDate: "2027-01-15", dueOdometerKm: 90000, expectedAmountKopecks: 900_001 },
      { id: 2, title: "Свечи", status: "ok", dueDate: "2027-07-01", dueOdometerKm: 110000, lastAmountKopecks: 480_000 },
    ] };
  },
  async getOdometer() { return { items: [] }; },
  async getWarranties() {
    return { items: [
      { title: "Рейка", expired: false, startDate: "2026-11-15", endDate: "2027-11-15", endKm: 92000 },
      { title: "АКБ", expired: true, endDate: "2026-11-30", endKm: null },
    ] };
  },
  async getParts() {
    return { items: [{ name: "Рейка", sku: "123-ABC", purchaseUrl: "https://example.test/shop", doneDate: "2026-12-01" }] };
  },
} as unknown as AssistantReads;
const ask = (question: string) => garageAnswer(question, api, today, signal);
const normalize = (text: string) => text.replace(/\s/g," ");
const g20 = { name: "BMW 320i", spec: "G20 B48 2019", vin: "WBA0000000A123456", plate: "Х000ХХ116" };
const housingWork = { ...work, title: "Замена корпуса масляного фильтра", doneDate: "2026-10-05" };
const askG20 = (question: string, withHousingWork: boolean) => garageAnswer(question, {
  ...api,
  getServiceBook: async () => ({ car: g20, works: [
    work,
    ...(withHousingWork ? [
      { ...housingWork, title: housingWork.title + " " + g20.vin + " " + g20.plate },
      { ...work, title: "Замена салонного фильтра" },
    ] : []),
  ] }),
} as unknown as AssistantReads, today, signal);
const housingBulletin = {
  title: "BMW США · SIB 11 10 25",
  url: "https://static.nhtsa.gov/odi/tsbs/2026/MC-11026946-0001.pdf",
};

test("слабые места G20 сначала показывают заметки двигателя, затем кампании с ограничениями", async () => {
  const answer = await askG20("Какие слабые места?", true);
  assert.match(answer.text, /^G20 · 320i · B48 · 2019\n\nЗаметки по двигателю\n[\s\S]*Утечка у корпуса масляного фильтра[\s\S]*Официальные кампании и бюллетени\n[\s\S]*Попадание воды в реле стартера/);
  assert.match(answer.text, /Китай, часть BMW 3-й серии местной сборки с 09\.10\.2018 по 14\.05\.2020/);
  assert.ok(answer.links?.some(link => link.title === "SAMR · Китай · S2025M0176V"));
  assert.ok(answer.links?.some(link => link.url === housingBulletin.url));
  assert.ok(!answer.text.includes(g20.vin) && !answer.text.includes(g20.plate));
});

test("при потере антифриза G20 показывает замену корпуса и ограничение бюллетеня США", async () => {
  const answer = await askG20("Уходит антифриз", true);
  assert.match(answer.text, /Сервисная книжка\nЗамена корпуса масляного фильтра[^\n]* · 5 окт 2026/);
  assert.match(answer.text, /Утечка у корпуса масляного фильтра/);
  assert.match(answer.text, /США, только четырёхцилиндровые B46D, B48P или XB1G \(гибрид\)\. Индекса B48 без уточнения версии недостаточно/);
  assert.deepEqual(answer.links?.find(link => link.url === housingBulletin.url), housingBulletin);
  assert.doesNotMatch(answer.text, /Замена салонного фильтра|Личное|секрет/);
  assert.ok(!answer.text.includes(g20.vin) && !answer.text.includes(g20.plate));
});

for (const withHousingWork of [false, true]) {
  test("мокро у фильтра G20 " + (withHousingWork ? "с заменой корпуса в книжке" : "без замены корпуса в книжке"), async () => {
    const answer = await askG20("У фильтра мокро", withHousingWork);
    assert.match(answer.text, /Утечка у корпуса масляного фильтра/);
    assert.ok(answer.links?.some(link => link.url === "https://www.fcpeuro.com/BMW-parts/b58-engine"));
    assert.equal(answer.text.includes(housingWork.title), withHousingWork);
    assert.doesNotMatch(answer.text, /В истории нет работ|Замена салонного фильтра/);
    assert.ok(!answer.text.includes(g20.vin) && !answer.text.includes(g20.plate));
  });
}

test("краевые случаи симптома у фильтра: N55, не-BMW, гарантия, корпус АКПП и пробелы в VIN/номере", async () => {
  const n55Api = {
    async getServiceBook() {
      return {
        car: { name: "BMW 335i", spec: "F30 · N55 · 2013", vin: "WBA3A91090F123456", plate: "А123ВС77" },
        works: [
          { id: 1, title: "Замена корпуса фильтра АКПП", doneDate: "2026-09-01", odometerKm: 90_000, amountKopecks: 1200_00 },
          { id: 2, title: "Замена корпуса масляного фильтра А 123 ВС 77 WBA 3A910 90F123456", doneDate: "2026-10-01", odometerKm: 92_000, amountKopecks: 2400_00 },
        ],
      };
    },
  } as unknown as AssistantReads;
  const n55 = await garageAnswer("У фильтра течь", n55Api, today, signal);
  assert.match(n55.text, /Масло у корпуса фильтра и на приводном ремне/);
  assert.match(n55.text, /Замена корпуса масляного фильтра \[скрыто\] \[скрыто\]/);
  assert.doesNotMatch(n55.text, /АКПП|123|WBA/);

  const camryApi = {
    async getServiceBook() {
      return {
        car: { name: "Toyota Camry", spec: "XV70 · 2.5 · 2021", vin: "", plate: "" },
        works: [{ id: 1, title: "Замена масляного фильтра", doneDate: "2026-11-01", odometerKm: 50_000, amountKopecks: 1500_00 }],
      };
    },
    async getWarranties() {
      return {
        items: [{ title: "Корпус фильтра", endDate: "2027-01-01", endKm: 100_000, expired: false }],
      };
    },
  } as unknown as AssistantReads;
  const camry = await garageAnswer("У фильтра мокро", camryApi, today, signal);
  assert.equal(camry.source, "Сервисная книжка");
  assert.match(camry.text, /Замена масляного фильтра/);

  const warranty = await garageAnswer("Есть ли гарантия на фильтр, если под капотом мокро?", camryApi, today, signal);
  assert.equal(warranty.source, "Гарантии");
  assert.match(warranty.text, /Корпус фильтра/);
});

test("личная история — только совпавшие работы, без комментариев и названий вложений", async () => {
  const oil = await ask("Когда в последний раз меняли масло?");
  assert.match(normalize(oil.text), /Замена масла · 2 дек 2026 · 83 004 км · 2 300,50 ₽/);
  assert.doesNotMatch(oil.text, /Личное|секрет|Свечи/);
  assert.match((await ask("Когда менял термостат?")).text, /нет работ/);
});

test("ближайшее ТО ограничено пробегом, прогноз учитывает цены и границы года", async () => {
  const plan = await ask("Что предстоит менять до 100 тысяч км?");
  assert.match(normalize(plan.text), /90 000 км/);
  assert.doesNotMatch(plan.text, /Свечи/);
  const quarter = await ask("Сколько отложить на 3 месяца?");
  assert.match(normalize(quarter.text), /9 000,01 ₽.+3 000,01 ₽/);
  assert.match(quarter.text, /Оценка неполная/);
  assert.doesNotMatch((await ask("Сколько отложить до лета?")).text, /Свечи/);
  assert.match((await ask("Сколько нужно на год?")).text, /Свечи/);
});

test("вопрос о прошлом месяце читает только сводку этого периода", async () => {
  const reads = { async getSummary(month: string, period: string) {
    assert.equal(month,"2026-11");
    assert.equal(period,"month");
    return { entryCount:1, totalKopecks:450_000, byCategory:[{ category:"fuel", count:1, totalKopecks:450_000 }] };
  } } as unknown as AssistantReads;
  const answer = await garageAnswer("Сколько потратил за прошлый месяц?", reads, today, signal);
  assert.match(normalize(answer.text), /Топливо · 4 500 ₽/);
});

test("слабые места зависят от модификации, есть ссылки и нет данных паспорта", async () => {
  const guide = await ask("Какие слабые места у моей G28?");
  assert.match(guide.text, /G28 · 320Li · B48 · 2022/);
  assert.doesNotMatch(guide.text, /Х000ХХ116/);
  assert.ok(guide.links?.length && guide.links.every(link => link.url.startsWith("https://")));
  assert.match((await ask("Уходит антифриз")).text, /фильтра/);
});

test("гарантии, артикул и аудит вставленной сметы исключают лишние данные", async () => {
  const warranties = await ask("Что на гарантии?");
  assert.match(warranties.text, /Рейка/);
  assert.doesNotMatch(warranties.text, /АКБ/);
  const part = await ask("Артикул рейки");
  assert.match(part.text, /123-ABC/);
  assert.doesNotMatch(part.text, /example/);
  const estimate = await ask("Смета\nЗамена масла 3000\nЗамена масла 3000\nИтого 7000");
  assert.match(estimate.text, /повтор/);
  assert.match(normalize(estimate.text), /Разница 1 000 ₽/);
  assert.doesNotMatch(estimate.text, /секрет|Личное/);
  assert.equal((await garageAnswer("Обсудить смету", api, today, signal, estimate.text)).text, estimate.text);
});
