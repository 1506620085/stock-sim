import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE, apiFetch, apiJson } from "../../api/client";
import { defaultPreferences, type AppPreferences } from "../settings/api";

type Balance = {
  starting_cash: number;
  settled_cash: number;
  reset_offset: number;
  retained_pnl: number;
  initialized: boolean;
};
type Account = Balance & { realized: number };

export function accountMetrics(account: Account) {
  const capitalBase = account.starting_cash + account.settled_cash + account.reset_offset;
  const currentAssets = capitalBase + account.realized;
  const totalPnl = account.realized + account.settled_cash + account.reset_offset + account.retained_pnl;
  return {
    capitalBase, currentAssets, totalPnl,
    returnRate: currentAssets > 0 ? totalPnl / currentAssets * 100 : 0,
  };
}

export function useAccount<T extends boolean>(includeRealized: T) {
  type Result = T extends true ? Account : Balance;
  const [account, setAccount] = useState<Result | null>(null);
  const [failed, setFailed] = useState(false);
  const version = useRef(0);
  const refreshAccount = useCallback(async () => {
    const request = ++version.current;
    setFailed(false);
    try {
      const data = await apiJson<Result>(API_BASE + "/api/account?include_realized=" + includeRealized);
      if (request === version.current) setAccount(data);
    } catch {
      if (request === version.current) {
        setFailed(true);
        setAccount(null);
      }
    }
  }, [includeRealized]);
  useEffect(() => {
    void refreshAccount();
    const refresh = () => void refreshAccount();
    window.addEventListener("focus", refresh);
    return () => {
      version.current++;
      window.removeEventListener("focus", refresh);
    };
  }, [refreshAccount]);
  return { account, failed, refreshAccount };
}

export function hasLegacyBalance(prefs: AppPreferences) {
  return prefs.startingCash !== defaultPreferences.startingCash || prefs.settledCashAdjustment !== 0 ||
    prefs.equityResetOffset !== 0 || prefs.retainedAccountPnl !== 0;
}

export async function importLegacyBalance(prefs: AppPreferences) {
  await apiFetch(API_BASE + "/api/account/import-legacy", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      starting_cash: prefs.startingCash,
      settled_cash: prefs.settledCashAdjustment,
      reset_offset: prefs.equityResetOffset,
      retained_pnl: prefs.retainedAccountPnl,
    }),
  });
}
