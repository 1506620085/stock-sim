import { createId } from "../../utils/id";
import { apiJson as getRisk, buildApiUrl as riskUrl } from "../../api/client";
import { undoLastTrade } from "./api";
import { hasLegacyBalance, useAccount } from "./account";
import { calculateReviewMetrics, reviewsThrough, sessionTrades } from "./reviewMetrics";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, LocateFixed, CloudCog, FileDown, FileUp } from "lucide-react";
import { showError, showInfo, showSuccess } from "../../components/ToastProvider";
import { AppSelect } from "../../components/AppSelect";
import { AppNumberStepper } from "../../components/AppNumberStepper";
import { AppSwitch } from "../../components/AppSwitch";
import { clearSessionTrades, createReplaySession, createSessionTrade, createTradeReview, importSessionRecords, loadInstrumentKlines, loadReplaySessions, loadSessionTrades, loadTradeReviews, loadWatchlist, syncInstrumentKlines, updateReplaySession } from "./api";
import { KLineChartPanel } from "./KLineChartPanel";
import { QuoteSummary } from "./QuoteSummary";
import { aggregateKlines, findBarIndexByDate, resolveChartReplayDate } from "./aggregateKlines";
import { ChartToolbar } from "./ChartToolbar";
import { defaultChartDisplaySettings } from "./chartDisplay";
import { REPLAY_PENDING_CODE_KEY } from "../watchlist/WatchlistPage";
import { loadInstruments, loadPreferences, loadFeeTemplates, loadFeePreferences, saveFeePreferences, resolveFeeTemplate, templateToFeeSettings, feeTemplateLabel, resolveBarPrice, replayPriceBasisLabel, toTradePriceRule, type FeeTemplate, type ReplayPriceBasis } from "../settings/api";
import { calculateTradeFee } from "../calculators/calculations";
import { QuickPositionControls } from "./QuickPositionControls";
import { AppConfirmDialog, AppPromptDialog } from "../../components/AppDialog";
import { TagSelect } from "../../components/TagSelect";
import {
  buildReplayExcelBlob,
  buildReplayExcelFilename,
  downloadBlob,
  parseReplayExcelFile,
  type ReplayExcelPayload,
} from "./tradeExcel";
import { ReplaySessionSwitcher } from "./ReplaySessionSwitcher";
import {
  buildDefaultSessionName,
  getActiveReplaySessionId,
  setActiveReplaySessionId,
} from "./sessionSelection";
import {
  hydrateReviewTagHistoryFromReviews,
  loadReviewTagHistory,
  mergeReviewTagHistory,
  saveReviewTagHistory,
} from "./reviewTagHistory";

import {
  calculateAvailableCash,
  calculateMaxBuyableShares,
  calculateTradeAmount,
  formatCurrency,
  formatShareCount,
  normalizeTradeQuantity,
  SHARES_PER_LOT,
} from "./tradeFunds";
import { loadMainIndicatorState, normalizeMainIndicatorState, saveMainIndicatorState, type MainIndicatorState } from "./mainIndicators";
import {
  loadSubIndicatorState,
  normalizeSubIndicatorState,
  saveSubIndicatorState,
  setSubChartCount,
  type SubIndicatorState,
} from "./subIndicators";
import type { ChartDisplaySettings, Instrument, IndicatorSettings, KLineBar, KlinePeriod, ReplaySession, TradeRecord, TradeReview, TradeSide } from "./types";

const defaultIndicators: IndicatorSettings = {
  maFast: 5,
  maMid: 10,
  maSlow: 20,
  showMa: true,
  showBoll: true,
  showVolume: true,
  showKdj: true,
  showMacd: true,
};

const formatNumber = (value: number) =>
  value.toLocaleString("zh-CN", {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  });

const adjustLabel = (value: string) => ({ none: "不复权", qfq: "前复权", hfq: "后复权" })[value] ?? value;

export function ReplayPage() {
  const [activeInstrument, setActiveInstrument] = useState<Instrument | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [hideFuture, setHideFuture] = useState(true);
  const [indicators, setIndicators] = useState(defaultIndicators);
  const [mainIndicator, setMainIndicator] = useState<MainIndicatorState>(() => loadMainIndicatorState());
  const [subIndicators, setSubIndicators] = useState<SubIndicatorState>(() => loadSubIndicatorState());
  const [tradeSide, setTradeSide] = useState<TradeSide>("buy");
  const [quantity, setQuantity] = useState(SHARES_PER_LOT * 10);
  const [feeTemplates, setFeeTemplates] = useState<FeeTemplate[]>([]);
  const [selectedFeeTemplateId, setSelectedFeeTemplateId] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [trades, setTrades] = useState<TradeRecord[]>([]);
  const [lastOrder, setLastOrder] = useState<TradeRecord | null>(null);
  const [undoOpen, setUndoOpen] = useState(false);
  const [reviewsBySession, setTradeReviews] = useState<TradeReview[]>([]);
  const [excelBusy, setExcelBusy] = useState(false);
  const [pendingImport, setPendingImport] = useState<(ReplayExcelPayload & { sessionId: number }) | null>(null);
  const excelFileInputRef = useRef<HTMLInputElement | null>(null);
  const [bars, setBars] = useState<KLineBar[]>([]);
  const [replaySession, setReplaySession] = useState<ReplaySession | null>(null);
  const tradeReviews = useMemo(
    () => reviewsBySession.filter(review => review.sessionId === replaySession?.id),
    [reviewsBySession, replaySession?.id],
  );
  const [replaySessions, setReplaySessions] = useState<ReplaySession[]>([]);
  const [creatingSession, setCreatingSession] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [renamingSession, setRenamingSession] = useState<ReplaySession | null>(null);
  const [deletingSession, setDeletingSession] = useState<ReplaySession | null>(null);
  const [deletingSessionBusy, setDeletingSessionBusy] = useState(false);
  const [jumpDate, setJumpDate] = useState("");
  const [loadingBars, setLoadingBars] = useState(false);
  const [syncingBars, setSyncingBars] = useState(false);
  const [loadingSession, setLoadingSession] = useState(false);
  const [loadingWatchlist, setLoadingWatchlist] = useState(true);
  const [recenterToken, setRecenterToken] = useState(0);
  const [viewScrollToken, setViewScrollToken] = useState(0);
  const [viewScrollDate, setViewScrollDate] = useState("");
  const [klinePeriod, setKlinePeriod] = useState<KlinePeriod>("day");
  const [hoveredBarIndex, setHoveredBarIndex] = useState<number | null>(null);
  const [chartDisplay, setChartDisplay] = useState<ChartDisplaySettings>(() => ({
    ...defaultChartDisplaySettings,
    subChartCount: loadSubIndicatorState().count,
  }));
  const [preferences] = useState(() => loadPreferences());
  const { account, refreshAccount } = useAccount(false);
  const [loadedSessionId, setLoadedSessionId] = useState<number | null>(null);
  const buyPriceBasis: ReplayPriceBasis = preferences.replayBuyPriceBasis;
  const sellPriceBasis: ReplayPriceBasis = preferences.replaySellPriceBasis;
  const activePriceBasis = tradeSide === "buy" ? buyPriceBasis : sellPriceBasis;
  const activeCode = activeInstrument?.code ?? "";
  const activeAdjustType = replaySession?.adjustType ?? preferences.adjustType;
  const activeAssetType = activeInstrument?.assetType ?? (activeInstrument?.type === "ETF" ? "etf" : "stock");
  const availableFeeTemplates = useMemo(
    () => feeTemplates.filter((template) => template.assetType === activeAssetType),
    [feeTemplates, activeAssetType],
  );
  const selectedFeeTemplate = useMemo(
    () =>
      resolveFeeTemplate(feeTemplates, activeAssetType, {
        sessionTemplateId: replaySession?.feeTemplateId ?? selectedFeeTemplateId,
        preferredTemplateId: selectedFeeTemplateId,
      }),
    [feeTemplates, activeAssetType, replaySession?.feeTemplateId, selectedFeeTemplateId],
  );

  useEffect(() => {
    let cancelled = false;
    loadFeeTemplates()
      .then((templates) => {
        if (!cancelled) setFeeTemplates(templates);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoadingWatchlist(true);
    Promise.all([loadWatchlist(), loadInstruments()])
      .then(([items, instruments]) => {
        if (cancelled) return;
        const byId = new Map(instruments.filter((item) => item.id).map((item) => [item.id as number, item]));
        const codes: string[] = [];
        const known: Record<string, Instrument> = {};
        for (const item of items) {
          const instrument = byId.get(item.instrument_id);
          if (!instrument) continue;
          codes.push(instrument.code);
          known[instrument.code] = instrument;
        }
        const pendingCode = sessionStorage.getItem(REPLAY_PENDING_CODE_KEY);
        if (pendingCode) {
          sessionStorage.removeItem(REPLAY_PENDING_CODE_KEY);
        }
        const initialCode = pendingCode && known[pendingCode] ? pendingCode : codes[0];
        if (initialCode && known[initialCode]) {
          setActiveInstrument(known[initialCode]);
          setSelectedIndex(0);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoadingWatchlist(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const instrumentId = activeInstrument?.id;

    if (!instrumentId) {
      setBars([]);
      return;
    }

    const id = instrumentId;

    async function loadBars() {
      setLoadingBars(true);
      try {
        let items = await loadInstrumentKlines(id, { adjust: activeAdjustType });
        if (!items.length) {
          try {
            const result = await syncInstrumentKlines(id, { adjust: activeAdjustType });
            items = await loadInstrumentKlines(id, { adjust: activeAdjustType });
            if (!cancelled && items.length) {
              showSuccess(`已同步 ${result.rows_fetched} 条 K 线`);
            } else if (!cancelled) {
              showInfo("暂无 K 线数据，请检查 AKShare 连接或稍后点击同步重试");
            }
          } catch {
            // apiFetch 已弹出错误提示
          }
        }
        if (!cancelled) {
          setBars(items);
          setSelectedIndex((current) => Math.min(current, Math.max(items.length - 1, 0)));
        }
      } catch {
        if (!cancelled) setBars([]);
      } finally {
        if (!cancelled) setLoadingBars(false);
      }
    }

    void loadBars();

    return () => {
      cancelled = true;
    };
  }, [activeAdjustType, activeInstrument?.id]);

  useEffect(() => {
    let cancelled = false;
    const instrumentId = activeInstrument?.id;
    if (!instrumentId || bars.length === 0) {
      setReplaySession(null);
      setReplaySessions([]);
      return;
    }

    setLoadingSession(true);
    loadReplaySessions(instrumentId)
      .then(async (sessions) => {
        if (cancelled) return;
        setReplaySessions(sessions);

        const rememberedId = getActiveReplaySessionId(instrumentId);
        const remembered = rememberedId ? sessions.find((item) => item.id === rememberedId) : undefined;
        const existingSession = remembered ?? sessions.find(s => !s.archived) ?? sessions[0];
        if (existingSession) {
          applyReplaySession(existingSession, bars);
          setActiveReplaySessionId(instrumentId, existingSession.id);
          return;
        }

        const createdSession = await createBlankReplaySession(instrumentId, sessions.length + 1);
        if (!cancelled) {
          setReplaySessions([createdSession]);
          applyReplaySession(createdSession, bars);
          setActiveReplaySessionId(instrumentId, createdSession.id);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReplaySession(null);
          setReplaySessions([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingSession(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeAdjustType, activeInstrument?.id, bars, feeTemplates]);

  async function createBlankReplaySession(instrumentId: number, sequence: number) {
    const instrument = activeInstrument;
    if (!instrument) {
      throw new Error("缺少标的");
    }
    const startDate = bars[0]?.date;
    const currentDate = bars[Math.min(Math.floor(bars.length * 0.6), bars.length - 1)]?.date ?? startDate;
    if (!startDate || !currentDate) {
      throw new Error("缺少 K 线数据");
    }
    const defaultTemplate = resolveFeeTemplate(feeTemplates, instrument.assetType ?? "stock");
    return createReplaySession({
      instrumentId,
      name: buildDefaultSessionName(instrument.code, instrument.name, sequence),
      startDate,
      currentDate,
      hideFuture,
      adjustType: activeAdjustType,
      indicatorConfig: indicators,
      feeTemplateId: defaultTemplate?.id ?? null,
    });
  }

  async function organizeSession(target: ReplaySession, groupName: string, archived: boolean) {
    try {
      const updated = await updateReplaySession(target.id, { groupName, archived });
      setReplaySessions(items => items.map(s => s.id === updated.id ? updated : s));
      setReplaySession(current => current?.id === updated.id ? updated : current);
      showSuccess("会话分类已保存");
      return true;
    } catch {
      showError("会话分类保存失败");
      return false;
    }
  }

  async function copySession(target: ReplaySession) {
    if (target.instrumentId !== activeInstrument?.id || target.adjustType !== activeAdjustType) {
      showInfo("请先切换至原会话对应的标的和复权方式");
      return false;
    }
    setCreatingSession(true);
    try {
      const copy = await createReplaySession({ ...target, name: target.name.slice(0, 120) + " · 副本" });
      setReplaySessions(items => [copy, ...items]);
      applyReplaySession(copy, bars);
      setActiveReplaySessionId(copy.instrumentId, copy.id);
      showSuccess("已复制配置，新会话没有成交记录");
      return true;
    } catch {
      return false;
    } finally {
      setCreatingSession(false);
    }
  }

  async function handleCreateReplaySession() {
    const instrumentId = activeInstrument?.id;
    if (!instrumentId || bars.length === 0) {
      showInfo("请先选择标的并加载 K 线。");
      return;
    }
    setCreatingSession(true);
    try {
      const createdSession = await createBlankReplaySession(instrumentId, replaySessions.length + 1);
      setReplaySessions((current) => [createdSession, ...current]);
      applyReplaySession(createdSession, bars);
      setActiveReplaySessionId(instrumentId, createdSession.id);
      showSuccess("已新建复盘会话，可开始独立复盘。");
    } catch (error) {
      showError(error instanceof Error ? error.message : "新建复盘失败");
    } finally {
      setCreatingSession(false);
    }
  }

  function handleSelectReplaySession(sessionId: number) {
    const instrumentId = activeInstrument?.id;
    const next = replaySessions.find((item) => item.id === sessionId);
    if (!next || !instrumentId) return;
    applyReplaySession(next, bars);
    setActiveReplaySessionId(instrumentId, next.id);
  }

  function openRenameSession(session: ReplaySession) {
    setRenamingSession(session);
    setRenameDraft(session.name);
  }

  async function confirmRenameSession() {
    if (!renamingSession) return;
    const name = renameDraft.trim();
    if (!name) {
      showInfo("请输入复盘会话名称。");
      return;
    }
    try {
      const updated = await updateReplaySession(renamingSession.id, { name });
      setReplaySessions((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      setReplaySession((current) => (current?.id === updated.id ? updated : current));
      setRenamingSession(null);
      showSuccess("复盘会话已重命名");
    } catch {
      showError("重命名失败");
    }
  }

  useEffect(() => {
    setNote("");
  }, [replaySession?.id]);

  const deleteOperation = useRef("");
  function openDeleteSession(session: ReplaySession) {
    deleteOperation.current = createId();
    setDeletingSession(session);
  }

  async function confirmDeleteSession() {
    if (!deletingSession || deletingSessionBusy) return;
    const instrumentId = activeInstrument?.id;
    if (!instrumentId) return;

    if (!account) return showInfo("请等待账户加载完成");
    if (!account.initialized && hasLegacyBalance(preferences)) {
      showInfo("请先在系统设置中导入或重置旧账户。");
      return;
    }
    const target = deletingSession;
    const wasActive = replaySession?.id === target.id;
    setDeletingSessionBusy(true);
    try {
      const result = await clearSessionTrades(target.id, preferences.replaySellPriceBasis, true, deleteOperation.current);
      await refreshAccount();

      const remaining = replaySessions.filter((item) => item.id !== target.id);
      setReplaySessions(remaining);
      setTrades((current) => current.filter((trade) => trade.sessionId !== target.id));
      setDeletingSession(null);

      if (wasActive) {
        setTradeReviews([]);
        if (remaining[0]) {
          applyReplaySession(remaining[0], bars);
          setActiveReplaySessionId(instrumentId, remaining[0].id);
        } else {
          const createdSession = await createBlankReplaySession(instrumentId, 1);
          setReplaySessions([createdSession]);
          applyReplaySession(createdSession, bars);
          setActiveReplaySessionId(instrumentId, createdSession.id);
        }
      }

      const settleHint =
        result.settledQuantity > 0 && result.settlePrice != null
          ? `已按 ${result.settleDate ?? "当前复盘日"} / ${replayPriceBasisLabel(preferences.replaySellPriceBasis)} 卖出 ${result.settledQuantity.toLocaleString("zh-CN")} 股（成交价 ${result.settlePrice.toFixed(2)}）。`
          : "当前无持仓，未产生结算卖出。";
      const pnlHint = `平仓结算资金变动 ${formatCurrency(result.netCashDelta)} 已计入总盈亏，初始资产保持不变。`;
      showSuccess(`已删除复盘会话「${target.name}」。${settleHint}${pnlHint}`);
    } catch {
      // apiFetch 已弹出错误提示
    } finally {
      setDeletingSessionBusy(false);
    }
  }

  function handleFeeTemplateChange(templateId: number) {
    setSelectedFeeTemplateId(templateId);
    if (replaySession) {
      syncReplaySession(replaySession.id, { feeTemplateId: templateId });
    }
  }


  async function refreshSessionRecords() {
    if (!replaySession || !activeInstrument?.id) return;
    const [sessionTrades, reviews] = await Promise.all([
      loadSessionTrades(replaySession.id, activeCode),
      loadTradeReviews(replaySession.id),
    ]);
    const indexedTrades = sessionTrades.map((trade) => ({
      ...trade,
      index: findBarIndexByDate(bars, trade.date),
    }));
    setTrades((current) => [...current.filter((trade) => trade.sessionId !== replaySession.id), ...indexedTrades]);
    setTradeReviews(current => [...current.filter(r => r.sessionId !== replaySession.id), ...reviews]);
  }

  async function handleExportExcel() {
    if (!activeInstrument || !replaySession) {
      showInfo("请先选择标的并进入复盘会话。");
      return;
    }
    setExcelBusy(true);
    try {
      const blob = await buildReplayExcelBlob({
        instrument: activeInstrument,
        sessionId: replaySession.id,
        fullBackup: !hideFuture,
        trades: visibleTrades,
        reviews: visibleReviews,
      });
      downloadBlob(blob, buildReplayExcelFilename(activeInstrument.code, !hideFuture));
      showSuccess(`已导出 ${visibleTrades.length} 条买卖、${visibleReviews.length} 条复盘记录`);
    } catch (error) {
      showError(error instanceof Error ? error.message : "导出 Excel 失败");
    } finally {
      setExcelBusy(false);
    }
  }

  function handleImportExcelClick() {
    if (!activeInstrument || !replaySession) {
      showInfo("请先选择标的并进入复盘会话。");
      return;
    }
    excelFileInputRef.current?.click();
  }

  async function handleExcelFileSelected(file: File | null) {
    if (!file || !replaySession) return;
    setExcelBusy(true);
    try {
      const payload = await parseReplayExcelFile(file);
      if (!payload.fullBackup && (activeTrades.length || tradeReviews.length)) {
        showInfo("旧文件未标明导出范围，只能导入空会话。");
        return;
      }
      if (!payload.trades.length) {
        showInfo("Excel 中没有可导入的买卖或复盘记录。");
        return;
      }
      setPendingImport({ ...payload, sessionId: replaySession.id });
    } catch (error) {
      showError(error instanceof Error ? error.message : "解析 Excel 失败");
    } finally {
      setExcelBusy(false);
      if (excelFileInputRef.current) excelFileInputRef.current.value = "";
    }
  }

  async function confirmImportExcel() {
    if (!replaySession || !pendingImport) return;
    if (pendingImport.sessionId !== replaySession.id) {
      setPendingImport(null);
      showInfo("当前会话已变更，请重新选择导入文件");
      return;
    }
    setExcelBusy(true);
    try {
      const result = await importSessionRecords(replaySession.id, {
        replace: true,
        fullBackup: pendingImport.fullBackup,
        trades: pendingImport.trades,
        reviews: pendingImport.reviews,
      });
      await refreshSessionRecords();
      setLastOrder(null);
      setPendingImport(null);
      showSuccess(`已导入 ${result.importedTrades} 条买卖、${result.importedReviews} 条复盘记录`);
    } catch {
      // apiFetch 已弹出错误提示
    } finally {
      setExcelBusy(false);
    }
  }


  useEffect(() => {
    let cancelled = false;
    if (!replaySession || !activeInstrument?.id) {
      return;
    }

    setLoadedSessionId(null);
    Promise.all([loadSessionTrades(replaySession.id, activeCode), loadTradeReviews(replaySession.id)])
      .then(([items, reviews]) => {
        if (cancelled) return;
        const indexed = items.map(trade => ({ ...trade, index: findBarIndexByDate(bars, trade.date) }));
        setTrades(indexed);
        setTradeReviews(reviews);
        setLoadedSessionId(replaySession.id);
      })
      .catch(() => { if (!cancelled) showError("交易记录加载失败，请刷新重试"); });

    return () => {
      cancelled = true;
    };
  }, [replaySession?.id, activeInstrument?.id, activeCode, bars]);

  const normalizedIndex = Math.min(Math.max(selectedIndex, 0), Math.max(bars.length - 1, 0));
  const selectedBar = bars[normalizedIndex] ?? bars[0];
  const tradePrice = selectedBar ? resolveBarPrice(selectedBar, activePriceBasis) : 0;
  // slice 结果必须 memo，否则 chartBars 每轮渲染都换引用，会把 hoveredBarIndex 清掉
  const visibleDailyBars = useMemo(
    () => (hideFuture ? bars.slice(0, normalizedIndex + 1) : bars),
    [bars, hideFuture, normalizedIndex],
  );
  const chartBars = useMemo(() => aggregateKlines(visibleDailyBars, klinePeriod), [visibleDailyBars, klinePeriod]);
  const availableReplayDates = useMemo(() => bars.map((bar) => bar.date), [bars]);
  const chartReplayDate = useMemo(() => resolveChartReplayDate(chartBars, selectedBar?.date), [chartBars, selectedBar?.date]);
  const replaySummaryBarIndex = useMemo(() => {
    if (!chartBars.length) return 0;
    const date = chartReplayDate ?? selectedBar?.date;
    return date ? findBarIndexByDate(chartBars, date) : chartBars.length - 1;
  }, [chartBars, chartReplayDate, selectedBar?.date]);
  const replayBars = useMemo(() => bars.slice(0, normalizedIndex + 1), [bars, normalizedIndex]);
  const recordsReady = !!replaySession && loadedSessionId === replaySession.id;
  const activeTrades = useMemo(
    () => sessionTrades(trades, recordsReady ? replaySession.id : undefined),
    [trades, recordsReady, replaySession?.id],
  );
  const replayTrades = useMemo(
    () => activeTrades.filter(trade => selectedBar && trade.date <= selectedBar.date),
    [activeTrades, selectedBar],
  );
  const visibleTrades = hideFuture ? replayTrades : activeTrades;
  const visibleReviews = useMemo(() => {
    if (!recordsReady) return [];
    if (!hideFuture) return tradeReviews;
    return reviewsThrough(tradeReviews, replayTrades, selectedBar?.date);
  }, [tradeReviews, replayTrades, hideFuture, selectedBar, recordsReady]);
  const [datePending, setDatePending] = useState(false);
  const [dateFailed, setDateFailed] = useState(false);
  const [submittingTrade, setSubmittingTrade] = useState(false);
  const dateRevision = useRef(0);
  const pendingOrder = useRef<{ key: string; id: string } | null>(null);
  const tradeDisabled = !recordsReady || !account || excelBusy || deletingSessionBusy || submittingTrade ||
    loadingBars || syncingBars || loadingSession || datePending || dateFailed || !selectedBar ||
    replaySession?.currentDate !== selectedBar?.date;
  const activeDataSource = activeInstrument?.source ?? (activeInstrument?.id ? "database" : "-");
  const configuredDataSource = preferences.dataSource === "akshare" ? "AKShare" : "Tushare Pro";

  const position = useMemo(
    () => calculatePosition(replayTrades, selectedBar, replayBars, sellPriceBasis),
    [replayBars, replayTrades, selectedBar, sellPriceBasis],
  );
  const availableCash = account && recordsReady
    ? calculateAvailableCash(replayTrades, account.starting_cash, account.settled_cash, account.reset_offset)
    : 0;
  const sellableQuantity = useMemo(() => normalizeTradeQuantity(position.quantity), [position.quantity]);
  const maxBuyableQuantity = useMemo(() => {
    if (!selectedFeeTemplate || tradePrice <= 0) return 0;
    return calculateMaxBuyableShares(availableCash, tradePrice, templateToFeeSettings(selectedFeeTemplate));
  }, [availableCash, selectedFeeTemplate, tradePrice]);
  const maxTradeQuantity = tradeSide === "buy" ? maxBuyableQuantity : sellableQuantity;

  useEffect(() => {
    if (recordsReady && account && quantity > maxTradeQuantity) {
      setQuantity(maxTradeQuantity);
    }
  }, [maxTradeQuantity, quantity, recordsReady, account]);

  // 仅在复盘日/周期/数据范围真正变化时清空，避免数组引用抖动冲掉悬停行情
  const chartBarsRangeKey = `${chartBars.length}:${chartBars[0]?.date ?? ""}:${chartBars[chartBars.length - 1]?.date ?? ""}`;
  useEffect(() => {
    setHoveredBarIndex(null);
  }, [chartReplayDate, chartBarsRangeKey, klinePeriod]);

  useEffect(() => {
    if (!replaySession || !feeTemplates.length) return;
    const resolved = resolveFeeTemplate(feeTemplates, activeAssetType, { sessionTemplateId: replaySession.feeTemplateId });
    if (resolved) {
      setSelectedFeeTemplateId(resolved.id);
    }
  }, [activeAssetType, feeTemplates, replaySession?.feeTemplateId, replaySession?.id]);

  function applyReplaySession(session: ReplaySession, sourceBars: KLineBar[]) {
    setLastOrder(null);
    setUndoOpen(false);
    const index = findBarIndexByDate(sourceBars, session.currentDate);
    dateRevision.current++;
    setDatePending(false);
    setDateFailed(false);
    setReplaySession(session);
    setHideFuture(session.hideFuture);
    setIndicators({ ...defaultIndicators, ...session.indicatorConfig });
    setSelectedIndex(index);
    setJumpDate(sourceBars[index]?.date ?? session.currentDate);
  }

  function syncReplaySession(sessionId: number, payload: Parameters<typeof updateReplaySession>[1]) {
    const revision = payload.currentDate ? ++dateRevision.current : undefined;
    if (revision !== undefined) {
      setDatePending(true);
      setDateFailed(false);
    }
    void updateReplaySession(sessionId, payload)
      .then(updated => {
        setReplaySession(current => current?.id === updated.id ? updated : current);
        setReplaySessions(current => current.map(item => item.id === updated.id ? updated : item));
      })
      .catch(() => {
        if (revision === undefined) showError("复盘状态同步失败");
        else if (revision === dateRevision.current) {
          setDateFailed(true);
          showError("复盘日期未同步，已暂停下单，请重试");
        }
      })
      .finally(() => {
        if (revision === dateRevision.current) setDatePending(false);
      });
  }

  function updateIndicator<K extends keyof IndicatorSettings>(key: K, value: IndicatorSettings[K]) {
    setIndicators((current) => {
      const next = { ...current, [key]: value };
      if (replaySession) {
        syncReplaySession(replaySession.id, { indicatorConfig: next });
      }
      return next;
    });
  }

  function resetIndicators() {
    setIndicators(defaultIndicators);
    if (replaySession) {
      syncReplaySession(replaySession.id, { indicatorConfig: defaultIndicators });
    }
  }

  function updateMainIndicator(next: MainIndicatorState) {
    const normalized = normalizeMainIndicatorState(next);
    setMainIndicator(normalized);
    saveMainIndicatorState(normalized);
  }

  function updateSubIndicators(next: SubIndicatorState) {
    const normalized = normalizeSubIndicatorState(next);
    setSubIndicators(normalized);
    saveSubIndicatorState(normalized);
    setChartDisplay((current) =>
      current.subChartCount === normalized.count ? current : { ...current, subChartCount: normalized.count },
    );
  }

  function updateHideFuture(checked: boolean) {
    setHideFuture(checked);
    if (replaySession) {
      syncReplaySession(replaySession.id, { hideFuture: checked });
    }
  }

  function scrollChartView(date: string) {
    setViewScrollDate(date);
    setViewScrollToken((token) => token + 1);
  }

  function focusReplayDate() {
    if (!selectedBar?.date) return;
    setRecenterToken((token) => token + 1);
  }

  function moveReplayDate(delta: number) {
    commitReplayDate(normalizedIndex + delta);
    setRecenterToken((token) => token + 1);
  }

  const moveReplayDateRef = useRef(moveReplayDate);
  moveReplayDateRef.current = moveReplayDate;

  useEffect(() => {
    let holdDelayId: number | null = null;
    let holdIntervalId: number | null = null;
    let activeKey: "ArrowLeft" | "ArrowRight" | null = null;

    function clearHold() {
      if (holdDelayId != null) window.clearTimeout(holdDelayId);
      if (holdIntervalId != null) window.clearInterval(holdIntervalId);
      holdDelayId = null;
      holdIntervalId = null;
      activeKey = null;
    }

    function isEditableTarget(target: EventTarget | null) {
      if (!(target instanceof HTMLElement)) return false;
      if (target.isContentEditable) return true;
      const tag = target.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
      return Boolean(target.closest("input, textarea, select, [contenteditable='true']"));
    }

    function shouldIgnore(event: KeyboardEvent) {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return true;
      if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return true;
      if (document.querySelector(".app-dialog-backdrop, [aria-modal='true']")) return true;
      return false;
    }

    function step(key: "ArrowLeft" | "ArrowRight") {
      moveReplayDateRef.current(key === "ArrowLeft" ? -1 : 1);
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (shouldIgnore(event)) return;
      event.preventDefault();
      // 自管长按节奏，忽略系统 key repeat，避免与 interval 叠加速移
      if (event.repeat || activeKey === event.key) return;

      activeKey = event.key;
      step(event.key);
      holdDelayId = window.setTimeout(() => {
        holdIntervalId = window.setInterval(() => {
          if (activeKey) step(activeKey);
        }, 120);
      }, 360);
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === activeKey) clearHold();
    };

    const handleWindowBlur = () => clearHold();

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      clearHold();
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, []);

  function updateKlinePeriod(period: KlinePeriod) {
    setKlinePeriod(period);
    setRecenterToken((token) => token + 1);
  }

  function updateChartDisplay<K extends keyof ChartDisplaySettings>(key: K, value: ChartDisplaySettings[K]) {
    setChartDisplay((current) => {
      const next = { ...current, [key]: value };
      if (key === "showVolume") {
        setIndicators((indicators) => {
          const updated = { ...indicators, showVolume: value as boolean };
          if (replaySession) {
            syncReplaySession(replaySession.id, { indicatorConfig: updated });
          }
          return updated;
        });
      }
      if (key === "subChartCount") {
        setSubIndicators((currentSub) => {
          const updated = setSubChartCount(currentSub, Number(value));
          saveSubIndicatorState(updated);
          return updated;
        });
      }
      return next;
    });
  }

  function jumpToFirstDay() {
    if (!chartBars.length) return;
    scrollChartView(chartBars[0].date);
  }

  function jumpToLastDay() {
    if (!chartBars.length) return;
    scrollChartView(chartBars[chartBars.length - 1].date);
  }

  function commitReplayDate(rawIndex: number) {
    if (!bars.length) return;
    const nextIndex = Math.min(Math.max(rawIndex, 0), bars.length - 1);
    const nextDate = bars[nextIndex].date;
    setSelectedIndex(nextIndex);
    setJumpDate(nextDate);
    if (replaySession) {
      syncReplaySession(replaySession.id, { currentDate: nextDate });
    }
  }

  function jumpToDate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!jumpDate) return;
    commitReplayDate(findBarIndexByDate(bars, jumpDate));
    setRecenterToken((token) => token + 1);
  }

  const syncGeneration = useRef(0);
  useLayoutEffect(() => {
    setSyncingBars(false);
    return () => { syncGeneration.current += 1; };
  }, [activeInstrument?.id, activeAdjustType]);

  async function syncCurrentInstrument() {
    if (!activeInstrument?.id) {
      showInfo("请先从自选页选择标的，再同步 K 线。");
      return;
    }

    const generation = ++syncGeneration.current;
    setSyncingBars(true);
    try {
      const result = await syncInstrumentKlines(activeInstrument.id, { adjust: activeAdjustType, incremental: true });
      if (generation !== syncGeneration.current) return;
      if (!result.rows_written) {
        showInfo("本次未获取到可写入的行情，已保留原数据。");
        return;
      }
      const refreshed = await loadInstrumentKlines(activeInstrument.id, { adjust: activeAdjustType });
      if (generation !== syncGeneration.current) return;
      setBars(refreshed);
      if (refreshed.length) {
        showSuccess(`写入 ${result.rows_written} 条（含历史更新），最新交易日 ${result.latest_trade_date ?? "-"}`);
      } else {
        showInfo("同步完成，但未获取到 K 线数据，请检查 AKShare 或稍后重试");
      }
    } catch (error) {
      if (!(error as { notified?: boolean })?.notified) {
        showError(error instanceof Error ? error.message : "K 线同步失败");
      }
    } finally {
      if (generation === syncGeneration.current) setSyncingBars(false);
    }
  }

  async function submitTrade(normalizedQuantity: number) {
    if (!selectedBar || !replaySession || !activeInstrument?.id) {
      showInfo("请先选择标的、同步 K 线并创建复盘 session 后再交易。");
      return;
    }

    if (tradeDisabled) {
      showInfo("请等待账户和复盘日期同步完成后再交易。");
      return;
    }
    if (normalizedQuantity <= 0) {
      showInfo("请输入大于 0 的股数。");
      return;
    }

    if (tradeSide === "buy" && normalizedQuantity > maxBuyableQuantity) {
      showInfo(`资金不足，最多可买 ${maxBuyableQuantity.toLocaleString("zh-CN")} 股。`);
      return;
    }

    if (tradeSide === "sell" && normalizedQuantity > sellableQuantity) {
      showInfo(`持仓不足，最多可卖 ${sellableQuantity.toLocaleString("zh-CN")} 股。`);
      return;
    }

    if (normalizedQuantity !== quantity) {
      setQuantity(normalizedQuantity);
    }

    setSubmittingTrade(true);
    try {
      const limits = await getRisk<{stop?: number; target?: number; max_loss?: number; max_position?: number}>(riskUrl("/api/business/plans/" + replaySession.id));
      const warnings = [
        limits.stop && tradePrice <= limits.stop && "价格已触及止损线",
        limits.target && tradePrice >= limits.target && "价格已触及止盈线",
        tradeSide === "buy" && limits.max_position && "持仓成本上限 " + limits.max_position + "%",
        tradeSide === "buy" && limits.stop && "按止损价估算本单价差损失 " + Math.max(0, (tradePrice - limits.stop) * normalizedQuantity).toFixed(2) + " 元（未含费用）",
      ].filter(Boolean);
      if (warnings.length && !window.confirm([...warnings, "继续提交该笔模拟交易？"].join("\n"))) return;
      const order = {
        expectedDate: selectedBar.date,
        side: tradeSide,
        quantity: normalizedQuantity,
        expectedTemplateId: selectedFeeTemplate?.id,
        note,
        priceRule: toTradePriceRule(tradeSide, activePriceBasis),
      };
      // Reuse the same key if a response was lost and the user retries this order.
      const key = JSON.stringify([replaySession.id, order]);
      if (pendingOrder.current?.key !== key) pendingOrder.current = { key, id: createId() };
      const createdTrade = await createSessionTrade(replaySession.id, activeCode, {
        ...order, requestId: pendingOrder.current.id,
      });
      pendingOrder.current = null;
      setLastOrder(createdTrade);
      setTrades(items => items.some(item => item.id === createdTrade.id) ? items : [
        ...items,
        { ...createdTrade, index: findBarIndexByDate(bars, createdTrade.date) },
      ]);
      setNote("");
      showSuccess(tradeSide === "buy" ? "买入记录已保存" : "卖出记录已保存");
    } catch (error) {
      if (error instanceof Error && error.message.includes("复盘日期已变化")) setDateFailed(true);
    } finally {
      setSubmittingTrade(false);
    }
  }

  const canUndo = lastOrder != null && lastOrder.sessionId === replaySession?.id &&
    lastOrder.date === selectedBar?.date && !tradeDisabled;

  async function confirmUndo() {
    if (!canUndo || !lastOrder || !replaySession) return;
    setSubmittingTrade(true);
    setUndoOpen(false);
    try {
      await undoLastTrade(replaySession.id, lastOrder);
      setTrades(items => items.filter(t => t.id !== lastOrder.id));
      setLastOrder(null);
      showSuccess("已撤销上一笔交易，资金和持仓已更新");
    } catch {
      // apiFetch shows the server's conflict or connection message.
    } finally {
      setSubmittingTrade(false);
    }
  }

  return (
    <section className="replay-page">
      <aside className="replay-sidebar">
        <TradeHistory key={`history-${replaySession?.id}`} trades={visibleTrades}
          onUndo={canUndo ? () => setUndoOpen(true) : undefined} />
        <AppConfirmDialog open={undoOpen && canUndo} danger title="撤销上一笔交易"
          message={lastOrder && `将删除 ${lastOrder.date} 的${lastOrder.side === "buy" ? "买入" : "卖出"}记录（${lastOrder.quantity} 股，单价 ${lastOrder.price}），同时移除该笔手续费与笔记。此操作不可恢复。`}
          onCancel={() => setUndoOpen(false)} onConfirm={() => void confirmUndo()} confirmLabel="确认撤销" />
        <TradeReviewPanel
          key={`review-${replaySession?.id}`}
          bars={visibleDailyBars}
          reviews={visibleReviews}
          sellPriceBasis={sellPriceBasis}
          sessionId={replaySession?.id ?? null}
          trades={visibleTrades}
          onCreate={(review) => setTradeReviews((items) => [review, ...items])}
        />
      </aside>

      <section className="replay-center">
        <div className="panel chart-panel">
          {activeInstrument ? (
            <>
          <div className="chart-toolbar">
            <div className="chart-toolbar-title-block">
              <p className="eyebrow">
                {activeInstrument.market} / {activeInstrument.type}
                （数据源：{activeDataSource}
                {` · 配置源：${configuredDataSource}`}
                {` · 复权：${adjustLabel(activeAdjustType)}`}
                {loadingBars ? " · 加载中" : ""}
                {syncingBars ? " · 同步中" : ""}
                {loadingSession || datePending ? " · 复盘状态同步中" : ""}）
              </p>
              <div className="chart-toolbar-title-row">
                <h2>
                  {activeInstrument.code} {activeInstrument.name}
                </h2>
                <ReplaySessionSwitcher
                  activeSessionId={replaySession?.id ?? null}
                  creating={creatingSession}
                  disabled={loadingSession || !activeInstrument || deletingSessionBusy || datePending || submittingTrade || creatingSession || excelBusy}
                  onOrganize={organizeSession}
                  onCopy={copySession}
                  onCreate={() => void handleCreateReplaySession()}
                  onDelete={openDeleteSession}
                  onRename={openRenameSession}
                  onSelect={handleSelectReplaySession}
                  sessions={replaySessions}
                />
              </div>
            </div>
            <div className="day-controls">
              <TooltipWrap placement="bottom" tip={hideFuture ? "仅导出截至复盘日的记录，完整备份请先关闭隐藏未来" : "导出当前会话全部买卖和复盘记录"}>
                <button
                  aria-label="导出 Excel"
                  className="text-button"
                  disabled={excelBusy || submittingTrade || !recordsReady || !activeInstrument}
                  onClick={() => void handleExportExcel()}
                  type="button"
                >
                  <FileDown size={18} />
                </button>
              </TooltipWrap>
              <TooltipWrap placement="bottom" tip="从 Excel 导入买卖记录与复盘记录（将覆盖当前会话）">
                <button
                  aria-label="导入 Excel"
                  className="text-button"
                  disabled={excelBusy || submittingTrade || !recordsReady || !activeInstrument}
                  onClick={handleImportExcelClick}
                  type="button"
                >
                  <FileUp size={18} />
                </button>
              </TooltipWrap>
              <input
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                hidden
                onChange={(event) => void handleExcelFileSelected(event.target.files?.[0] ?? null)}
                ref={excelFileInputRef}
                type="file"
              />
              <span aria-hidden="true" className="day-controls-divider" />
              <TooltipWrap placement="bottom" tip="增量同步并更新最近 10 个交易日，历史价格变化时自动全量同步">
                <button className="text-button" disabled={syncingBars || loadingBars} onClick={() => void syncCurrentInstrument()} type="button" aria-label="同步 K 线">
                  <CloudCog size={18} className={syncingBars ? "spinning" : undefined} />
                </button>
              </TooltipWrap>
              <TooltipWrap placement="bottom" tip="将图表视口移到最早 K 线（不改变复盘日）">
                <button type="button" disabled={!chartBars.length} onClick={jumpToFirstDay} aria-label="最早一天">
                  <ChevronsLeft size={18} />
                </button>
              </TooltipWrap>
              <TooltipWrap placement="bottom" tip="复盘日向前一天">
                <button type="button" disabled={!bars.length || normalizedIndex === 0} onClick={() => moveReplayDate(-1)} aria-label="上一天">
                  <ChevronLeft size={18} />
                </button>
              </TooltipWrap>
              <TooltipWrap placement="bottom" tip="将图表视口定位到当前复盘日">
                <button type="button" onClick={focusReplayDate} aria-label="回到复盘日">
                  <LocateFixed size={18} />
                </button>
              </TooltipWrap>
              <TooltipWrap placement="bottom" tip="复盘日向后一天">
                <button type="button" disabled={!bars.length || normalizedIndex >= bars.length - 1} onClick={() => moveReplayDate(1)} aria-label="下一天">
                  <ChevronRight size={18} />
                </button>
              </TooltipWrap>
              <TooltipWrap placement="bottom" tip={hideFuture ? "将图表视口移到当前可见范围内最新 K 线（不改变复盘日）" : "将图表视口移到最新 K 线（不改变复盘日）"}>
                <button type="button" disabled={!chartBars.length} onClick={jumpToLastDay} aria-label="最新一天">
                  <ChevronsRight size={18} />
                </button>
              </TooltipWrap>
              <TooltipWrap placement="bottom" tip="仅显示复盘日及之前的 K 线，隐藏未来数据">
                <div className="switch hide-future-switch">
                  <AppSwitch
                    aria-label="隐藏未来"
                    checked={hideFuture}
                    checkedChildren="开启"
                    onChange={updateHideFuture}
                    unCheckedChildren="关闭"
                  />
                  <span>隐藏未来</span>
                </div>
              </TooltipWrap>
            </div>
          </div>

          <div className="chart-meta">
            <ChartToolbar
              availableDates={availableReplayDates}
              disabled={!bars.length}
              displaySettings={chartDisplay}
              klinePeriod={klinePeriod}
              onDisplaySettingsChange={updateChartDisplay}
              onPeriodChange={updateKlinePeriod}
              onReplayDateChange={setJumpDate}
              onReplayDateSubmit={jumpToDate}
              onResetIndicators={resetIndicators}
              replayDate={jumpDate}
            />
          </div>

          {!loadingBars && !syncingBars && chartBars.length ? (
            <div className="chart-quote-summary">
              <QuoteSummary
                aria-label="光标行情"
                barIndex={hoveredBarIndex}
                bars={chartBars}
                emptyHint="将鼠标移入K线查看行情"
              />
              <div aria-hidden="true" className="chart-quote-summary-divider" />
              <QuoteSummary aria-label="复盘日行情" barIndex={replaySummaryBarIndex} bars={chartBars} showHelp />
            </div>
          ) : null}

          {loadingBars || syncingBars ? (
            <div className="panel empty-state chart-empty-state chart-loading-state">
              <p className="eyebrow">K 线</p>
              <h2>{syncingBars ? "正在同步行情" : "正在加载行情"}</h2>
              <p className="empty-copy">请稍候，数据将从 AKShare 写入数据库后显示。</p>
            </div>
          ) : bars.length ? (
            <KLineChartPanel
              bars={chartBars}
              chartDisplay={chartDisplay}
              code={activeCode}
              indicators={indicators}
              mainIndicator={mainIndicator}
              onMainIndicatorChange={updateMainIndicator}
              onSubIndicatorsChange={updateSubIndicators}
              onHoveredBarIndexChange={setHoveredBarIndex}
              period={klinePeriod}
              painPoint={{ date: position.worstLowDate, price: position.worstLowPrice }}
              avgCost={position.quantity > 0 ? position.avgCost : null}
              recenterToken={recenterToken}
              viewScrollDate={viewScrollDate}
              viewScrollToken={viewScrollToken}
              selectedDate={chartReplayDate}
              subIndicators={subIndicators}
              trades={visibleTrades}
            />
          ) : (
            <div className="panel empty-state chart-empty-state">
              <p className="eyebrow">K 线</p>
              <h2>暂无行情数据</h2>
              <p className="empty-copy">K 线需从 AKShare 同步到数据库后才会显示。请点击上方云同步按钮，或重新选择该标的触发自动同步。</p>
              <button className="primary-button" disabled={syncingBars} onClick={() => void syncCurrentInstrument()} type="button">
                <CloudCog size={16} className={syncingBars ? "spinning" : undefined} />
                同步 K 线
              </button>
            </div>
          )}
            </>
          ) : loadingWatchlist ? (
            <div className="panel empty-state chart-empty-state">
              <h2>正在加载自选</h2>
              <p className="empty-copy">请稍候...</p>
            </div>
          ) : (
            <div className="panel empty-state chart-empty-state">
              <h2>请选择自选标的</h2>
              <p className="empty-copy">请前往左侧「自选」页搜索并加入标的，点击「去复盘」即可在此开始 K 线复盘。</p>
            </div>
          )}
        </div>
      </section>

      <aside className="trade-column">
        {account && !account.initialized && hasLegacyBalance(preferences) && (
          <p className="settings-hint">发现旧账户金额，当前按数据库余额展示。请在系统设置中核对并导入。</p>
        )}
        {dateFailed && (
          <button className="secondary-button" type="button" onClick={() => commitReplayDate(normalizedIndex)}>
            重新同步复盘日期
          </button>
        )}
        <TradePanel
          key={replaySession?.id}
          disabled={tradeDisabled}
          availableCash={availableCash}
          feeTemplates={availableFeeTemplates}
          maxTradeQuantity={maxTradeQuantity}
          note={note}
          priceBasis={activePriceBasis}
          quantity={quantity}
          selectedBar={selectedBar}
          selectedFeeTemplate={selectedFeeTemplate}
          side={tradeSide}
          onFeeTemplateChange={handleFeeTemplateChange}
          onNoteChange={setNote}
          onQuantityChange={setQuantity}
          onSideChange={setTradeSide}
          onSubmit={submitTrade}
        />
        <PnlPanel position={position} sellPriceBasis={sellPriceBasis} />
      <AppConfirmDialog
        danger
        confirmLabel={excelBusy ? "导入中…" : "确认导入"}
        message={
          pendingImport
            ? `${hideFuture ? "将覆盖当前会话全部记录，包括隐藏的未来记录。" : `当前会话已有买卖 ${activeTrades.length} 条、复盘 ${tradeReviews.length} 条，将全部覆盖。`}导入买卖 ${pendingImport.trades.length} 条、复盘 ${pendingImport.reviews.length} 条。此操作不可撤销。`
            : ""
        }
        onCancel={() => {
          if (!excelBusy) setPendingImport(null);
        }}
        onConfirm={() => void confirmImportExcel()}
        open={pendingImport != null}
        title="导入 Excel"
      />
      <AppPromptDialog
        confirmLabel="保存"
        label="会话名称"
        onCancel={() => setRenamingSession(null)}
        onChange={setRenameDraft}
        onConfirm={() => void confirmRenameSession()}
        open={renamingSession != null}
        placeholder="例如：第二轮突破复盘"
        title="重命名复盘会话"
        value={renameDraft}
      />
      <AppConfirmDialog
        danger
        confirmLabel={deletingSessionBusy ? "删除中…" : "确定删除"}
        message={
          deletingSession
            ? `将删除复盘会话「${deletingSession.name}」。若有持仓，将按当前复盘日与卖出成交价设置平仓结算（与「清除该股票交易记录」相同），并删除该会话全部买卖与复盘记录。此操作不可撤销。`
            : ""
        }
        onCancel={() => {
          if (!deletingSessionBusy) setDeletingSession(null);
        }}
        onConfirm={() => void confirmDeleteSession()}
        open={deletingSession != null}
        title="删除复盘会话"
      />

      </aside>
    </section>
  );
}

function TooltipWrap({
  tip,
  children,
  placement = "top",
}: {
  tip: string;
  children: ReactNode;
  placement?: "top" | "bottom";
}) {
  return (
    <span className={["tooltip-wrap", placement === "bottom" ? "tooltip-wrap--bottom" : ""].filter(Boolean).join(" ")}>
      {children}
      <span aria-hidden="true" className="tooltip-bubble">
        {tip}
      </span>
    </span>
  );
}

function TradePanel({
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
    <form className="panel trade-panel" onSubmit={handleSubmit}>
      <div className="section-header">
        <h2>模拟交易</h2>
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
        <textarea value={note} onChange={(event) => onNoteChange(event.target.value)} rows={4} placeholder="写下买入/卖出理由、情绪状态和事后观察" />
      </label>
      <button className="primary-button" disabled={disabled} type="submit">
        记录买卖点
      </button>
    </form>
  );
}

function PnlPanel({
  position,
  sellPriceBasis,
}: {
  position: ReturnType<typeof calculatePosition>;
  sellPriceBasis: ReplayPriceBasis;
}) {
  const pressurePercent = Math.min(Math.max(position.pressurePercent, 0), 100);
  const markLabel = replayPriceBasisLabel(sellPriceBasis);

  return (
    <section className="panel">
      <div className="section-header">
        <h2>盈亏与压力</h2>
        <span className={position.total >= 0 ? "positive" : "negative"}>{formatNumber(position.total)}</span>
      </div>
      <p className="pnl-basis-hint">浮盈亏与压力按卖出成交价「{markLabel}」估值</p>
      <div className="stat-grid">
        <article>
          <span>持仓</span>
          <strong>{position.quantity.toLocaleString("zh-CN")}</strong>
        </article>
        <article>
          <span>平均成本</span>
          <strong>{position.avgCost ? formatNumber(position.avgCost) : "-"}</strong>
        </article>
        <article>
          <span>已实现</span>
          <strong className={position.realized >= 0 ? "positive" : "negative"}>{formatNumber(position.realized)}</strong>
        </article>
        <article>
          <span>当前浮盈亏</span>
          <strong className={position.floating >= 0 ? "positive" : "negative"}>{formatNumber(position.floating)}</strong>
        </article>
        <article>
          <span>持仓期最大浮亏</span>
          <strong className={position.maxFloatingLoss >= 0 ? "positive" : "negative"}>{formatNumber(position.maxFloatingLoss)}</strong>
        </article>
      </div>
      <div className="pressure-block">
        <div className="pressure-row">
          <span>浮亏压力</span>
          <strong>{pressurePercent.toFixed(0)}%</strong>
        </div>
        <div className="pressure-track">
          <span style={{ width: `${pressurePercent}%` }} />
        </div>
        <p>
          最差估值日：{position.worstLowDate ?? "-"}
          {position.worstLowPrice ? ` / ${formatNumber(position.worstLowPrice)}` : ""}
        </p>
      </div>
      <div className="pain-curve" aria-label={`持仓期间每日按${markLabel}估值的盈亏曲线`}>
        {position.lowPnlCurve.length ? (
          position.lowPnlCurve.map((point) => (
            <span
              className={point.pnl >= 0 ? "positive-bar" : "negative-bar"}
              key={point.date}
              style={{ height: `${Math.max(8, Math.min(100, Math.abs(point.ratio) * 100))}%` }}
              title={`${point.date} ${formatNumber(point.pnl)}`}
            />
          ))
        ) : (
          <em>买入后会显示每日估值压力曲线</em>
        )}
      </div>
    </section>
  );
}

function TradeHistory({ trades, onUndo }: { trades: TradeRecord[]; onUndo?: () => void }) {
  const [activeTradeId, setActiveTradeId] = useState<TradeRecord["id"] | null>(null);
  const historyRef = useRef<HTMLDivElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Map<TradeRecord["id"], HTMLElement>>(new Map());
  const [bubbleStyle, setBubbleStyle] = useState<CSSProperties>({});
  const [tailLeft, setTailLeft] = useState(28);
  const [openUpward, setOpenUpward] = useState(false);

  const orderedTrades = useMemo(() => [...trades].reverse(), [trades]);
  const activeTrade = orderedTrades.find((trade) => trade.id === activeTradeId) ?? null;

  function updateBubblePosition() {
    if (!activeTradeId) return;
    const row = rowRefs.current.get(activeTradeId);
    const bubble = bubbleRef.current;
    if (!row || !bubble) return;

    const rowRect = row.getBoundingClientRect();
    const bubbleRect = bubble.getBoundingClientRect();
    const gap = 8;
    const bubbleWidth = Math.min(Math.max(rowRect.width, 240), 320);
    const spaceBelow = window.innerHeight - rowRect.bottom - gap;
    const shouldOpenUpward = spaceBelow < bubbleRect.height + 16 && rowRect.top > bubbleRect.height + gap;
    const left = Math.min(Math.max(12, rowRect.left), window.innerWidth - bubbleWidth - 12);
    const top = shouldOpenUpward ? rowRect.top - gap - bubbleRect.height : rowRect.bottom + gap;
    const tailCenter = rowRect.left + rowRect.width / 2 - left;

    setOpenUpward(shouldOpenUpward);
    setTailLeft(Math.min(Math.max(tailCenter, 22), bubbleWidth - 22));
    setBubbleStyle({
      position: "fixed",
      top,
      left,
      width: bubbleWidth,
      zIndex: 1100,
    });
  }

  useLayoutEffect(() => {
    if (!activeTradeId) return;
    updateBubblePosition();
    const frame = window.requestAnimationFrame(updateBubblePosition);
    return () => window.cancelAnimationFrame(frame);
  }, [activeTradeId, activeTrade?.note]);

  useEffect(() => {
    if (activeTradeId === null) return;

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (historyRef.current?.contains(target) || bubbleRef.current?.contains(target)) return;
      setActiveTradeId(null);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setActiveTradeId(null);
      }
    };

    const handleWindowChange = () => updateBubblePosition();

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleWindowChange);
    window.addEventListener("scroll", handleWindowChange, true);

    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleWindowChange);
      window.removeEventListener("scroll", handleWindowChange, true);
    };
  }, [activeTradeId]);

  function toggleTradeNote(tradeId: TradeRecord["id"]) {
    setActiveTradeId((current) => (current === tradeId ? null : tradeId));
  }

  const noteBubble =
    activeTrade &&
    createPortal(
      <div
        className={`trade-note-bubble floating${openUpward ? " upward" : ""}`}
        ref={bubbleRef}
        role="note"
        style={{ ...bubbleStyle, ["--tail-left" as string]: `${tailLeft}px` }}
      >
        <p className="trade-note-bubble-title">
          {activeTrade.side === "buy" ? "买入笔记" : "卖出笔记"} · {activeTrade.date}
        </p>
        <p className="trade-note-bubble-body">{activeTrade.note || "未填写笔记"}</p>
      </div>,
      document.body,
    );

  return (
    <section className="panel trade-history-panel">
      <div className="section-header">
        <h2>交易记录</h2>
        {onUndo && <button className="session-undo" type="button" onClick={onUndo}>撤销上一笔</button>}
        <span>{trades.length}</span>
      </div>
      <div className="trade-history" ref={historyRef}>
        {trades.length ? (
          orderedTrades.map((trade) => {
            const active = activeTradeId === trade.id;
            return (
              <article
                aria-expanded={active}
                className={`trade-row ${trade.side}${active ? " active" : ""}`}
                key={trade.id}
                onClick={() => toggleTradeNote(trade.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    toggleTradeNote(trade.id);
                  }
                }}
                ref={(node) => {
                  if (node) rowRefs.current.set(trade.id, node);
                  else rowRefs.current.delete(trade.id);
                }}
                role="button"
                tabIndex={0}
                title="点击查看交易笔记"
              >
                <div className="trade-row-main">
                  <strong>
                    {trade.side === "buy" ? "买入" : "卖出"} {trade.date}
                  </strong>
                  <span>
                    {formatNumber(trade.price)} / {trade.quantity.toLocaleString("zh-CN")} 份
                  </span>
                </div>
              </article>
            );
          })
        ) : (
          <p className="empty-copy">还没有交易记录。选择复盘日后记录买入或卖出。</p>
        )}
      </div>
      {noteBubble}
    </section>
  );
}

function TradeReviewPanel({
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

function calculatePosition(
  trades: TradeRecord[],
  currentBar?: KLineBar,
  replayBars: KLineBar[] = [],
  sellPriceBasis: ReplayPriceBasis = "low",
) {
  const lots: Array<{ quantity: number; unitCost: number; buyIndex: number }> = [];
  let realized = 0;

  for (const trade of [...trades].sort((a, b) => a.index - b.index)) {
    if (trade.side === "buy") {
      lots.push({
        quantity: trade.quantity,
        unitCost: (trade.price * trade.quantity + trade.fee) / trade.quantity,
        buyIndex: trade.index,
      });
    } else {
      let remaining = trade.quantity;
      let consumedCost = 0;
      for (const lot of lots) {
        if (remaining <= 0) break;
        if (lot.quantity <= 0) continue;
        const matched = Math.min(lot.quantity, remaining);
        consumedCost += matched * lot.unitCost;
        lot.quantity -= matched;
        remaining -= matched;
      }
      const soldQuantity = trade.quantity - remaining;
      if (soldQuantity > 0) realized += trade.price * soldQuantity - trade.fee - consumedCost;
    }
  }

  const quantity = lots.reduce((sum, lot) => sum + lot.quantity, 0);
  const cost = lots.reduce((sum, lot) => sum + lot.quantity * lot.unitCost, 0);
  const avgCost = quantity > 0 ? cost / quantity : 0;
  const markPrice = currentBar ? resolveBarPrice(currentBar, sellPriceBasis) : 0;
  const floating = currentBar && quantity > 0 ? (markPrice - avgCost) * quantity : 0;
  // 压力口径：按卖出成交价规则对持仓期逐日估值，取最差一日
  const openLots = lots.filter((lot) => lot.quantity > 0);
  const firstOpenIndex = openLots.length ? Math.min(...openLots.map((lot) => lot.buyIndex)) : -1;
  const holdingBars = firstOpenIndex >= 0 ? replayBars.slice(firstOpenIndex) : [];
  const markedHolding = holdingBars.map((bar) => ({
    bar,
    mark: resolveBarPrice(bar, sellPriceBasis),
  }));
  const currentMarkRow = markedHolding.find((item) => item.bar.date === currentBar?.date) ?? markedHolding[markedHolding.length - 1];
  const floatingLow =
    currentMarkRow && quantity > 0 ? (currentMarkRow.mark - avgCost) * quantity : floating;
  const worstRow = markedHolding.reduce<typeof markedHolding[number] | undefined>(
    (worst, item) => (!worst || item.mark < worst.mark ? item : worst),
    undefined,
  );
  const maxFloatingLoss = worstRow && quantity > 0 ? (worstRow.mark - avgCost) * quantity : 0;
  const lowPnlCurve = buildMarkPnlCurve(holdingBars, avgCost, quantity, sellPriceBasis);
  const pressurePercent = cost > 0 && maxFloatingLoss < 0 ? Math.min(100, (Math.abs(maxFloatingLoss) / cost) * 100) : 0;

  return {
    quantity,
    cost,
    avgCost,
    realized,
    floating,
    floatingLow,
    maxFloatingLoss,
    worstLowDate: worstRow?.bar.date,
    worstLowPrice: worstRow?.mark,
    pressurePercent,
    lowPnlCurve,
    sellPriceBasis,
    total: realized + floating,
  };
}

function parseNullableId(value: string) {
  return value ? Number(value) : null;
}

function formatPercent(value: number) {
  const prefix = value >= 0 ? "+" : "";
  return `${prefix}${value.toFixed(2)}%`;
}

function buildMarkPnlCurve(bars: KLineBar[], avgCost: number, quantity: number, sellPriceBasis: ReplayPriceBasis) {
  if (!bars.length || quantity <= 0 || avgCost <= 0) return [];

  const points = bars.map((bar) => ({
    date: bar.date,
    pnl: (resolveBarPrice(bar, sellPriceBasis) - avgCost) * quantity,
  }));
  const maxAbs = Math.max(...points.map((point) => Math.abs(point.pnl)), 1);
  return points.slice(-48).map((point) => ({
    ...point,
    ratio: point.pnl / maxAbs,
  }));
}
