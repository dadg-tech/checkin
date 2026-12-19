import { ledgerLabel } from "../../lib/money.ts";
import { locale, t } from '../../lib/i18n.ts';
import { useState } from "react";
import { estimateTextLimit } from "../../lib/estimate.ts";
import { compareEstimateTender, tenderTotal, type TenderOffer, type TenderContext } from "../../lib/estimate-tender.ts";
import { formatWrappableKopecks as money } from "../../lib/money.ts";

type Draft = Omit<TenderOffer, "review">;

const quantityFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });

const draft = (number: number, text = ""): Draft => ({ id: String(number), label: t("EstimateTender.workshopNumber", { number: number }), text });

export function EstimateTender({ initialText, context }: { initialText: string; context: TenderContext }) {
  const [drafts, setDrafts] = useState(() => [draft(1, initialText), draft(2)]);
  const [checked, setChecked] = useState(false);
  const comparison = checked ? compareEstimateTender(drafts, ...context) : null;

  function edit(next: Draft[]) {
    setDrafts(next);
    setChecked(false);
  }

  return <div className="own-stack">
    <p className="own-note">{ledgerLabel(t("EstimateTender.pasteTheItemsFromEachEstimateEnterThe"))}</p>
    {drafts.map((offer, index) => <div className="own-card own-stack" key={offer.id}>
      <label>{offer.label}
        <textarea rows={5} spellCheck={false} maxLength={estimateTextLimit} value={offer.text}
          placeholder={t("EstimateTender.forExampleOilChange2500")} onChange={event =>
            edit(drafts.map(item => item.id === offer.id ? { ...item, text: event.target.value } : item))} />
      </label>
      {index === 2 && <button type="button" onClick={() => edit(drafts.slice(0, 2))}>{t("EstimateTender.removeThirdEstimate")}</button>}
    </div>)}
    <div className="own-actions">
      <button type="button" className="own-primary" disabled={drafts.some(item => !item.text.trim())}
        onClick={() => setChecked(true)}>{t("EstimateTender.compareEstimates")}</button>
      {drafts.length === 2 && <button type="button" onClick={() => edit([...drafts, draft(3)])}>{t("EstimateTender.addThirdEstimate")}</button>}
    </div>
    {comparison && <>
      <div className="own-stack" role="status">
        {comparison.offers.map(({ id, label, review }) => <div className="own-card own-stack" key={id}>
          <div className="own-row"><strong>{label}</strong>
            {review.rows.length > 0 && <span>{money(tenderTotal(review))}</span>}
            {comparison.cheapestOfferId === id && <strong>{t("EstimateTender.lowestTotal")}</strong>}
          </div>
          {review.warning && <span className="own-error">{review.warning}</span>}
          {review.skipped.length > 0 && <span className="own-note">{t("EstimateTender.excludedLines")} {review.skipped.length}{t("EstimateTender.checkAgainstTheOriginal")}</span>}
          {review.quotedKopecks != null && review.quotedKopecks !== review.totalKopecks &&
            <span className="own-error">{t("EstimateTender.itemSubtotal")} {money(review.totalKopecks)}{t("EstimateTender.checkAgainstTheEstimateTotal")}</span>}
          {review.rows.length > 0 && tenderTotal(review) <= 0 && <span className="own-error">{t("EstimateTender.checkTheTotal")}</span>}
        </div>)}
        {comparison.missingWarnings.map(warning => <section className="own-card own-stack" key={warning.offerId}>
          <strong className="own-error">{warning.offerLabel} {t("EstimateTender.potentialExtraChargesAfterInspection")}</strong>
          <ul>{warning.missingLabels.map((label, index) => <li key={index}>{label}</li>)}</ul>
          <span className="own-note">{t("EstimateTender.basedOnOtherEstimatesTheseItemsCostApproximately")} {money(warning.estimatedExtraKopecks)}.</span>
        </section>)}
      </div>
      {comparison.rows.length > 0 && <>
        <h3>{t("EstimateTender.itemPrices")}</h3>
        {comparison.rows.map(row => <div className="own-card own-stack" key={row.key}>
          <strong>{row.label}</strong>
          {comparison.offers.map(({ id, label }) => {
            const cell = row.cells[id];
            return <div className="own-row" key={id}>
              <span>{label}</span>
              <span>{cell ? money(cell.amountKopecks) : t("EstimateTender.noSeparateLineItem")}
                {cell?.quantity && <> · {quantityFormat.format(cell.quantity.value)} {cell.quantity.unit}</>}
              </span>
            </div>;
          })}
          {row.spreadKopecks > 0 && <span className="own-note">
            {row.unit ? t("EstimateTender.differencePerUnit", { unit: row.unit }) : t("EstimateTender.difference")} · {money(row.spreadKopecks)}
          </span>}
        </div>)}
        <h3>{t("EstimateTender.questionsForWorkshops")}</h3>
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
      setNotice(t("EstimateTender.questionsCopied"));
    } catch {
      setNotice(t("EstimateTender.selectTheQuestionsInTheFieldAndCopy"));
    }
  }
  return <section className="own-card own-stack">
    <label>{t("EstimateTender.questionsFor")} {label}<textarea readOnly rows={4} value={text} /></label>
    <button type="button" onClick={() => void copy()}>{t("EstimateTender.copyQuestionsFor")} {label}</button>
    {notice && <span role="status" className="own-note">{notice}</span>}
  </section>;
}
