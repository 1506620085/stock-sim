import type { AdjustType } from "../settings/api";

export type TrainingOptions = {
  pool: "all" | "watchlist" | "market";
  scene?: "any" | "bull" | "bear" | "flat" | "volatile" | "quiet" | "breakout" | "pullback" | "stop";
  asset_type: "all" | "stock" | "etf";
  adjust_type: AdjustType;
  blind: boolean;
  days: 10 | 20 | 40 | 60;
  history: 20 | 60 | 120;
  starting_cash: number;
  start_from: string | null;
  start_to: string | null;
};

export type TrainingBar = {
  day: number;
  date: string | null;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type TrainingDecision = {
  day: number;
  side: "buy" | "sell" | "hold" | "finish";
  quantity: number;
  note: string;
};

export type DecisionRecord = TrainingDecision & {
  price: number;
  fee: number;
  equity: number;
};

export type TrainingTrade = DecisionRecord & { side: "buy" | "sell" };

export type TrainingSummary = {
  id: number;
  updated_at: string;
  status: "active" | "finished" | "stopped";
  blind: boolean;
  day: number;
  days: number;
  name: string | null;
  symbol: string | null;
  start_date: string | null;
  current_date: string | null;
  starting_cash: number;
  equity: number;
  pnl: number;
  return_pct: number;
  drawdown_pct: number;
  market_pct: number;
  trade_count: number;
};

export type TrainingRun = TrainingSummary & {
  settings: TrainingOptions;
  cash: number;
  position: number;
  max_buy: number;
  fees: number;
  bars: TrainingBar[];
  decisions: DecisionRecord[];
};

export type TrainingList = {
  active: TrainingSummary | null;
  history: TrainingSummary[];
  next_cursor: number | null;
};
