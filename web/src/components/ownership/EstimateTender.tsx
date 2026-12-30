import { ledgerLabel } from "../../lib/money.ts";
import { locale, t } from '../../lib/i18n.ts';
import { useLayoutEffect, useRef, useState } from "react";
import { estimateTextLimit } from "../../lib/estimate.ts";
import { compareEstimateTender, tenderTotal, type TenderOffer, type TenderContext } from "../../lib/estimate-tender.ts";
import { formatWrappableKopecks as money } from "../../lib/money.ts";

type Draft = Omit<TenderOffer, "review">;

const quantityFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });

const draft = (number: number, text = ""): Draft => ({ id: String(number), label: t("EstimateTender.workshopNumber", { number: number }), text });

export function EstimateTender({ sourceText, context }: { sourceText: string; context: TenderContext }) {
  const [source, setSource] = useState(sourceText);
  const [drafts, setDrafts] = useState(() => [draft(1, sourceText), draft(2)]);
  const [removed, setRemoved] = useState<Draft>();
  const [checked, setChecked] = useState(false);
  const first = useRef<HTMLTextAreaElement>(null);
  const third = useRef<HTMLTextAreaElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const results = useRef<HTMLHeadingElement>(null);
  const count = drafts.length;
  const previous = useRef(count);
  useLayoutEffect(() => {
    if (previous.current === count) return;
    previous.current = count;
    (count === 3 ? third : add).current?.focus();
  }, [count]);
  function showResults() {
    results.current?.focus({ preventScroll: true });
    results.current?.scrollIntoView({ block: "start" });
  }
  useLayoutEffect(() => { if (checked) showResults(); }, [checked]);
  const comparison = checked ? compareEstimateTender(drafts, ...context) : null;

  function edit(next: Draft[]) {
    setDrafts(next);
    setChecked(false);
  }

  return <div className="own-stack">
    <p className="own-note">{ledgerLabel(t("EstimateTender.pasteTheItemsFromEachEstimateEnterThe"))}</p>
    {source !== sourceText && drafts[0]?.text !== sourceText && <div className="own-card own-stack">
      <strong>{t("EstimateTender.sourceChanged")}</strong>
      <p className="own-note whitespace-pre-wrap wrap-anywhere max-h-40 overflow-y-auto">{sourceText || t("EstimateTender.sourceEmpty")}</p>
      <div className="own-actions">
        {sourceText.trim() && <button type="button" onClick={() => {
          edit(drafts.map((item, index) => index === 0 ? { ...item, text: sourceText } : item));
          setSource(sourceText);
        }}>{t("EstimateTender.updateFirst")}</button>}
        <button type="button" onClick={() => setSource(sourceText)}>{t("EstimateTender.keepFirst")}</button>
      </div>
    </div>}
    {drafts.map((offer, index) => <div className="own-card own-stack" key={offer.id}>
      <label>{offer.label}
        <textarea ref={index === 0 ? first : index === 2 ? third : undefined}
          rows={5} spellCheck={false} maxLength={estimateTextLimit} value={offer.text}
          placeholder={t("EstimateTender.forExampleOilChange2500")} onChange={event =>
            edit(drafts.map(item => item.id === offer.id ? { ...item, text: event.target.value } : item))} />
      </label>
      {index === 2 && <button type="button" onClick={() => {
        setRemoved(offer);
        edit(drafts.slice(0, 2));
      }}>{t("EstimateTender.removeThirdEstimate")}</button>}
    </div>)}
    <div className="own-actions">
      <button type="button" className="own-primary" disabled={drafts.some(item => !item.text.trim())}
        onClick={() => checked ? showResults() : setChecked(true)}>{t("EstimateTender.compareEstimates")}</button>
      {drafts.length === 2 && <button type="button" ref={add} onClick={() => edit([...drafts, removed ?? draft(3)])}>
        {removed?.text ? t("EstimateTender.restoreThird") : t("EstimateTender.addThirdEstimate")}
      </button>}
    </div>
    {comparison && <>
      <div className="own-row">
        <h3 ref={results} tabIndex={-1}>{t("EstimateTender.comparisonResults")}</h3>
        <button type="button" onClick={() => first.current?.focus()}>{t("EstimateTender.editEstimates")}</button>
      </div>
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
