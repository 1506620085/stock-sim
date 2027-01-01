import { calculateReviewMetrics } from "./reviewMetrics";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { showError, showInfo, showSuccess } from "../../components/ToastProvider";
import { AppSelect } from "../../components/AppSelect";
import { createTradeReview } from "./api";
import { resolveBarPrice, replayPriceBasisLabel, type ReplayPriceBasis } from "../settings/api";
import { TagSelect } from "../../components/TagSelect";
import { hydrateReviewTagHistoryFromReviews, loadReviewTagHistory, mergeReviewTagHistory, saveReviewTagHistory } from "./reviewTagHistory";
import type { KLineBar, TradeRecord, TradeReview } from "./types";
import { formatNumber, formatPercent } from "./format";

export function TradeReviewPanel({
  bars,
  reviews,
  sellPriceBasis,
  sessionId,
  trades,
  onCreate,
}: {
  bars: KLineBar[];
  reviews: TradeReview[];
  sellPriceBasis: ReplayPriceBasis;
  sessionId: number | null;
  trades: TradeRecord[];
  onCreate: (review: TradeReview) => void;
}) {
  const selectableTrades = useMemo(() => [...trades].sort((a, b) => a.index - b.index || Number(a.id) - Number(b.id)), [trades]);
  const [startTradeId, setStartTradeId] = useState<string>("");
  const [endTradeId, setEndTradeId] = useState<string>("");
  const [title, setTitle] = useState("区间复盘");
  const [tags, setTags] = useState<string[]>([]);
  const [tagHistory, setTagHistory] = useState<string[]>(() => loadReviewTagHistory());
  const [note, setNote] = useState("");

  useEffect(() => {
    setTagHistory(hydrateReviewTagHistoryFromReviews(reviews));
  }, [reviews]);

  useEffect(() => {
    const available = new Set(selectableTrades.map(trade => String(trade.id)));
    if (startTradeId && !available.has(startTradeId)) setStartTradeId("");
    if (endTradeId && !available.has(endTradeId)) setEndTradeId("");
  }, [selectableTrades, startTradeId, endTradeId]);

  const metrics = useMemo(
    () =>
      calculateReviewMetrics(
        selectableTrades,
        bars,
        parseNullableId(startTradeId),
        parseNullableId(endTradeId),
        bar => resolveBarPrice(bar, sellPriceBasis),
      ),
    [selectableTrades, bars, sellPriceBasis, startTradeId, endTradeId],
  );

  async function submitReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sessionId || !metrics.valid) {
      showInfo("请选择有效的起止交易后再保存区间复盘。");
      return;
    }
    if (!title.trim()) {
      showError("请填写标题。");
      return;
    }

    try {
      const nextTags = tags.map((tag) => tag.trim()).filter(Boolean);
      const review = await createTradeReview(sessionId, {
        startTradeId: parseNullableId(startTradeId),
        endTradeId: parseNullableId(endTradeId),
        title: title.trim(),
        note,
        tags: nextTags,
        metricsSnapshot: { ...metrics, sellPriceBasis },
      });
      onCreate(review);
      setTagHistory(mergeReviewTagHistory(nextTags));
      setNote("");
      setTags([]);
      showSuccess("已保存区间复盘。");
    } catch {
      // apiFetch 已弹出错误提示
    }
  }

  return (
    <section className="panel review-panel">
      <div className="section-header">
        <h2>区间复盘</h2>
        <span>{reviews.length}</span>
      </div>
      <form onSubmit={submitReview}>
        <div className="input-grid two-cols">
          <label>
            起点
            <AppSelect
              onChange={setStartTradeId}
              options={[
                { label: "自动", value: "" },
                ...selectableTrades.map((trade) => ({
                  label: `${trade.date} ${trade.side === "buy" ? "买入" : "卖出"}`,
                  value: String(trade.id),
                })),
              ]}
              value={startTradeId}
            />
          </label>
          <label>
            终点
            <AppSelect
              onChange={setEndTradeId}
              options={[
                { label: "自动", value: "" },
                ...selectableTrades.map((trade) => ({
                  label: `${trade.date} ${trade.side === "buy" ? "买入" : "卖出"}`,
                  value: String(trade.id),
                })),
              ]}
              value={endTradeId}
            />
          </label>
        </div>
        {metrics.valid && <p className="pnl-basis-hint">截至 {metrics.endDate}，按{replayPriceBasisLabel(sellPriceBasis)}估值</p>}
        {metrics.valid ? <div className="review-metrics">
          <article><span>期初持仓成本</span><strong>{formatNumber(metrics.openingCost)}</strong></article>
          <article><span>期末持仓市值</span><strong>{formatNumber(metrics.closingValue)}</strong></article>
          <article>
            <span>投入</span>
            <strong>{formatNumber(metrics.invested)}</strong>
          </article>
          <article>
            <span>收入</span>
            <strong>{formatNumber(metrics.proceeds)}</strong>
          </article>
          <article>
            <span>盈亏</span>
            <strong className={metrics.pnl >= 0 ? "positive" : "negative"}>{formatNumber(metrics.pnl)}</strong>
          </article>
          <article>
            <span>收益率</span>
            <strong className={metrics.pnlRate >= 0 ? "positive" : "negative"}>{formatPercent(metrics.pnlRate)}</strong>
          </article>
        </div> : <p className="empty-copy">请选择有效的交易区间</p>}
        <label className="full-field">
          标题
          <input value={title} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <div className="full-field">
          <span>标签</span>
          <TagSelect
            allowClear
            aria-label="区间复盘标签"
            mode="multiple"
            onChange={setTags}
            onOptionsChange={(next) => {
              saveReviewTagHistory(next);
              setTagHistory(next);
            }}
            options={tagHistory}
            placeholder="请输入或选择标签"
            value={tags}
          />
        </div>
        <label className="full-field">
          总结笔记
          <textarea value={note} onChange={(event) => setNote(event.target.value)} rows={4} placeholder="总结这段交易的判断、执行和情绪问题" />
        </label>
        <button className="primary-button" type="submit">
          保存区间复盘
        </button>
      </form>

      <div className="review-list">
        {reviews.slice(0, 3).map((review) => (
          <article key={review.id}>
            <strong>{review.title}</strong>
            <span>{review.tags.join(" / ") || "未标记"}</span>
            <p>{review.note || "未填写总结"}</p>
          </article>
        ))}
      </div>
    </section>
  );
}


function parseNullableId(value: string) {
  return value ? Number(value) : null;
}
