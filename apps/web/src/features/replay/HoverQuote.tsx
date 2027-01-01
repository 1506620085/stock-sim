import { memo, useSyncExternalStore } from "react";
import { QuoteSummary } from "./QuoteSummary";
import type { KLineBar } from "./types";

// Each replay owns a cursor. Moving it only invalidates this quote, not the order form or chart.
export function createCursor() {
  let index: number | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => index,
    set(value: number | null) {
      if (value === index) return;
      index = value;
      listeners.forEach(notify => notify());
    },
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
  };
}

export const HoverQuote = memo(function HoverQuote({cursor, bars}: {
  cursor: ReturnType<typeof createCursor>;
  bars: KLineBar[];
}) {
  const index = useSyncExternalStore(cursor.subscribe, cursor.get);
  return <QuoteSummary aria-label="光标行情" barIndex={index} bars={bars} />;
});
