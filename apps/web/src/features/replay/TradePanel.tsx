import { useState, type FormEvent } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { AppSelect } from "../../components/AppSelect";
import { AppNumberStepper } from "../../components/AppNumberStepper";
import { templateToFeeSettings, feeTemplateLabel, resolveBarPrice, replayPriceBasisLabel, type FeeTemplate, type ReplayPriceBasis } from "../settings/api";
import { calculateTradeFee } from "../calculators/calculations";
import { QuickPositionControls } from "./QuickPositionControls";
import { calculateTradeAmount, formatCurrency, formatShareCount, normalizeTradeQuantity, SHARES_PER_LOT } from "./tradeFunds";
import type { KLineBar, TradeSide } from "./types";
import { formatNumber } from "./format";

export function TradePanel({
  disabled,
  availableCash,
  feeTemplates,
  maxTradeQuantity,
  note,
  priceBasis,
  quantity,
  selectedBar,
  selectedFeeTemplate,
  side,
  onFeeTemplateChange,
  onNoteChange,
  onQuantityChange,
  onSideChange,
  onSubmit,
}: {
  disabled: boolean;
  availableCash: number;
  feeTemplates: FeeTemplate[];
  maxTradeQuantity: number;
  note: string;
  priceBasis: ReplayPriceBasis;
  quantity: number;
  selectedBar?: KLineBar;
  selectedFeeTemplate: FeeTemplate | null;
  side: TradeSide;
  onFeeTemplateChange: (templateId: number) => void;
  onNoteChange: (value: string) => void;
  onQuantityChange: (value: number) => void;
  onSideChange: (value: TradeSide) => void;
  onSubmit: (quantity: number) => void;
}) {
  const [quantityDraft, setQuantityDraft] = useState(String(quantity));
  const price = selectedBar ? resolveBarPrice(selectedBar, priceBasis) : 0;
  const priceLabel = replayPriceBasisLabel(priceBasis);
  const draftNumber = Number(quantityDraft);
  const previewQuantity = Number.isFinite(draftNumber) ? normalizeTradeQuantity(draftNumber) : quantity;
  const cappedPreviewQuantity = Math.min(previewQuantity, maxTradeQuantity);
  const showAdjustHint = Number.isFinite(draftNumber) && draftNumber > 0 && draftNumber !== cappedPreviewQuantity;
  const feeSettings = selectedFeeTemplate ? templateToFeeSettings(selectedFeeTemplate) : null;
  const previewFee =
    feeSettings && cappedPreviewQuantity > 0 && price > 0
      ? Number(calculateTradeFee(side, price, cappedPreviewQuantity, feeSettings).toFixed(2))
      : 0;
  const previewAmount = calculateTradeAmount(side, price, cappedPreviewQuantity, previewFee);
  const tradableLabel = side === "buy" ? "可买" : "可卖";
  const amountToneClass = side === "buy" ? "positive" : "negative";
  const [feeTemplateOpen, setFeeTemplateOpen] = useState(false);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const normalized = Math.min(normalizeTradeQuantity(Number(quantityDraft)), maxTradeQuantity);
    onQuantityChange(normalized);
    onSubmit(normalized);
  }

  return (
    <form className="panel trade-panel" data-side={side} onSubmit={handleSubmit}>
      <div className="section-header">
        <h2>模拟交易</h2>
        <time className="order-date">{selectedBar?.date}</time>
      </div>
      <div className="chart-period-tabs trade-side-tabs" role="tablist" aria-label="交易方向">
        <button
          aria-selected={side === "buy"}
          className={`chart-period-tab${side === "buy" ? " active" : ""}`}
          onClick={() => onSideChange("buy")}
          role="tab"
          type="button"
        >
          买入
        </button>
        <button
          aria-selected={side === "sell"}
          className={`chart-period-tab${side === "sell" ? " active" : ""}`}
          onClick={() => onSideChange("sell")}
          role="tab"
          type="button"
        >
          卖出
        </button>
      </div>
      <div className="quote-box">
        {side === "buy" ? "买入" : "卖出"}按当日{priceLabel}：<strong>{formatNumber(price)}</strong>
      </div>
      <div className="input-grid two-cols trade-qty-fund-grid">
        <div className="trade-qty-field">
          <AppNumberStepper
            decrementAriaLabel="减少 100 股"
            incrementAriaLabel="增加 100 股"
            inputMode="numeric"
            label="数量（股）"
            max={maxTradeQuantity > 0 ? maxTradeQuantity : 0}
            normalizeToStep
            onChange={(value) => onQuantityChange(value ?? 0)}
            onDraftChange={setQuantityDraft}
            step={SHARES_PER_LOT}
            value={quantity}
          />
          <span className="trade-lot-hint">
            {showAdjustHint ? `失焦后将调整为 ${cappedPreviewQuantity.toLocaleString("zh-CN")} 股` : null}
          </span>
        </div>
        <div className="trade-fund-field">
          <div aria-label="资金信息" className="trade-fund-info">
            <div className="trade-fund-row">
              <span className="trade-fund-label">资金：</span>
              <span className="trade-fund-value">{formatCurrency(availableCash)}</span>
            </div>
            <div className="trade-fund-row">
              <span className="trade-fund-label">{tradableLabel}：</span>
              <span className="trade-fund-value">{formatShareCount(maxTradeQuantity)}</span>
            </div>
            <div className="trade-fund-row">
              <span className="trade-fund-label">金额：</span>
              <span className={`trade-fund-value ${amountToneClass}`}>{formatCurrency(previewAmount)}</span>
            </div>
          </div>
        </div>
      </div>
      <div className="quick-position-row">
        <QuickPositionControls
          availableCash={availableCash}
          feeSettings={feeSettings}
          maxTradeQuantity={maxTradeQuantity}
          onApplyQuantity={onQuantityChange}
          price={price}
          side={side}
        />
      </div>
      <div className="trade-fee-template-field">
        <button
          aria-expanded={feeTemplateOpen}
          className="trade-fee-template-toggle"
          onClick={() => setFeeTemplateOpen((open) => !open)}
          type="button"
        >
          <span>费率模板</span>
          <span aria-hidden="true" className="trade-fee-template-caret">
            {feeTemplateOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </span>
        </button>
        {feeTemplateOpen ? (
          <AppSelect
            className="trade-fee-template-select"
            onChange={(value) => {
              onFeeTemplateChange(Number(value));
              setFeeTemplateOpen(false);
            }}
            options={feeTemplates.map((template) => ({
              label: feeTemplateLabel(template),
              value: template.id,
            }))}
            value={selectedFeeTemplate?.id ?? null}
          />
        ) : null}
      </div>
      <label className="full-field">
        交易笔记
        <textarea value={note} onChange={(event) => onNoteChange(event.target.value)} rows={2} placeholder="交易理由或情绪（选填）" />
      </label>
      <div className="order-preview" aria-live="polite">
        <span>{side==="buy"?"买入":"卖出"} {cappedPreviewQuantity.toLocaleString()} 股</span>
        <span>预计费用 {formatCurrency(previewFee)}</span>
      </div>
      <button className="primary-button" disabled={disabled || cappedPreviewQuantity <= 0} type="submit">
        记录买卖点
      </button>
    </form>
  );
}
