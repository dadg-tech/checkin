import { useState } from "react";
import { estimateTextLimit } from "../../lib/estimate.ts";
import { compareEstimateTender, tenderTotal, type TenderOffer, type TenderContext } from "../../lib/estimate-tender.ts";
import { formatWrappableKopecks as money } from "../../lib/money.ts";

type Draft = Omit<TenderOffer, "review">;

const quantityFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });

const draft = (number: number, text = ""): Draft => ({ id: String(number), label: `СТО ${number}`, text });

export function EstimateTender({ initialText, context }: { initialText: string; context: TenderContext }) {
  const [drafts, setDrafts] = useState(() => [draft(1, initialText), draft(2)]);
  const [checked, setChecked] = useState(false);
  const comparison = checked ? compareEstimateTender(drafts, ...context) : null;

  function edit(next: Draft[]) {
    setDrafts(next);
    setChecked(false);
  }

  return <div className="own-stack">
    <p className="own-note">Вставьте позиции из каждой сметы. Укажите цену в рублях в конце строки.</p>
    {drafts.map((offer, index) => <div className="own-card own-stack" key={offer.id}>
      <label>{offer.label}
        <textarea rows={5} spellCheck={false} maxLength={estimateTextLimit} value={offer.text}
          placeholder="Например, замена масла 2500" onChange={event =>
            edit(drafts.map(item => item.id === offer.id ? { ...item, text: event.target.value } : item))} />
      </label>
      {index === 2 && <button type="button" onClick={() => edit(drafts.slice(0, 2))}>Убрать третью смету</button>}
    </div>)}
    <div className="own-actions">
      <button type="button" className="own-primary" disabled={drafts.some(item => !item.text.trim())}
        onClick={() => setChecked(true)}>Сравнить сметы</button>
      {drafts.length === 2 && <button type="button" onClick={() => edit([...drafts, draft(3)])}>Добавить третью смету</button>}
    </div>
    {comparison && <>
      <div className="own-stack" role="status">
        {comparison.offers.map(({ id, label, review }) => <div className="own-card own-stack" key={id}>
          <div className="own-row"><strong>{label}</strong>
            {review.rows.length > 0 && <span>{money(tenderTotal(review))}</span>}
            {comparison.cheapestOfferId === id && <strong>Самая низкая сумма</strong>}
          </div>
          {review.warning && <span className="own-error">{review.warning}</span>}
          {review.skipped.length > 0 && <span className="own-note">Строк вне расчёта · {review.skipped.length}. Сверьте с оригиналом.</span>}
          {review.quotedKopecks != null && review.quotedKopecks !== review.totalKopecks &&
            <span className="own-error">По позициям {money(review.totalKopecks)}. Сверьте с итогом сметы.</span>}
          {review.rows.length > 0 && tenderTotal(review) <= 0 && <span className="own-error">Проверьте итоговую сумму.</span>}
        </div>)}
        {comparison.missingWarnings.map(warning => <section className="own-card own-stack" key={warning.offerId}>
          <strong className="own-error">{warning.offerLabel} · риск доплаты на подъёмнике</strong>
          <ul>{warning.missingLabels.map((label, index) => <li key={index}>{label}</li>)}</ul>
          <span className="own-note">По ценам из других смет эти позиции стоят примерно {money(warning.estimatedExtraKopecks)}.</span>
        </section>)}
      </div>
      {comparison.rows.length > 0 && <>
        <h3>Цены по позициям</h3>
        {comparison.rows.map(row => <div className="own-card own-stack" key={row.key}>
          <strong>{row.label}</strong>
          {comparison.offers.map(({ id, label }) => {
            const cell = row.cells[id];
            return <div className="own-row" key={id}>
              <span>{label}</span>
              <span>{cell ? money(cell.amountKopecks) : "Нет отдельной позиции"}
                {cell?.quantity && <> · {quantityFormat.format(cell.quantity.value)} {cell.quantity.unit}</>}
              </span>
            </div>;
          })}
          {row.spreadKopecks > 0 && <span className="own-note">
            {row.unit ? `Разница за 1 ${row.unit}` : "Разница"} · {money(row.spreadKopecks)}
          </span>}
        </div>)}
        <h3>Вопросы сервисам</h3>
        {comparison.offers.map(offer => <TenderQuestions key={offer.id} label={offer.label}
          questions={comparison.questionsByOffer[offer.id] ?? []} />)}
      </>}
    </>}
  </div>;
}

function TenderQuestions({ label, questions }: { label: string; questions: string[] }) {
  const [notice, setNotice] = useState("");
  const text = questions.join("\n");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setNotice("Вопросы скопированы.");
    } catch {
      setNotice("Выделите вопросы в поле и скопируйте вручную.");
    }
  }
  return <section className="own-card own-stack">
    <label>Вопросы для {label}<textarea readOnly rows={4} value={text} /></label>
    <button type="button" onClick={() => void copy()}>Скопировать вопросы для {label}</button>
    {notice && <span role="status" className="own-note">{notice}</span>}
  </section>;
}
