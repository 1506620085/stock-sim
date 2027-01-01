import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { Activity, BarChart3, Calculator, CandlestickChart, Dumbbell, NotebookPen, PanelsTopLeft, Settings, Star } from "lucide-react";
import { activeAccount } from "./api/client";
import { LoadState } from "./components/LoadState";

const pages = {
  watchlist: lazy(() => import("./features/watchlist/WatchlistPage").then(m => ({ default: m.WatchlistPage }))),
  replay: lazy(() => import("./features/replay/ReplayPage").then(m => ({ default: m.ReplayPage }))),
  training: lazy(() => import("./features/training/TrainingPage").then(m => ({ default: m.TrainingPage }))),
  calculators: lazy(() => import("./features/calculators/CalculatorsPage").then(m => ({ default: m.CalculatorsPage }))),
  stats: lazy(() => import("./features/stats/StatsPage").then(m => ({ default: m.StatsPage }))),
  notes: lazy(() => import("./features/notes/NotesPage").then(m => ({ default: m.NotesPage }))),
  settings: lazy(() => import("./features/settings/SettingsPage").then(m => ({ default: m.SettingsPage }))),
  business: lazy(() => import("./features/business/Business")),
};
type PageId = keyof typeof pages;

class RouteBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return {failed: true}; }
  render() {
    return this.state.failed ?
      <LoadState message="页面加载失败，请检查网络后重新加载。" retry={() => location.reload()} /> :
      this.props.children;
  }
}

type MenuItem = {
  id: PageId;
  label: string;
  path: string;
  icon: typeof CandlestickChart;
};

const menuItems: MenuItem[] = [
  { id: "watchlist", label: "自选股票", path: "/watchlist", icon: Star },
  { id: "replay", label: "复盘", path: "/replay", icon: CandlestickChart },
  { id: "training", label: "训练", path: "/training", icon: Dumbbell },
  { id: "calculators", label: "交易计算器", path: "/calculators", icon: Calculator },
  { id: "stats", label: "交易统计", path: "/stats", icon: BarChart3 },
  { id: "notes", label: "交易笔记", path: "/notes", icon: NotebookPen },
  { id: "business", label: "业务中心", path: "/business", icon: PanelsTopLeft },
  { id: "settings", label: "系统设置", path: "/settings", icon: Settings },
];

const pageMeta: Record<PageId, { eyebrow: string; title: string; badge: string }> = {
  business: { eyebrow: "Workspace", title: "业务中心", badge: "模拟账户 #" + activeAccount },
  watchlist: { eyebrow: "Watchlist", title: "自选列表", badge: "自选管理" },
  replay: { eyebrow: "Replay", title: "K 线复盘工作台", badge: "默认页面" },
  training: { eyebrow: "Training", title: "复盘训练", badge: "随机训练" },
  calculators: { eyebrow: "Tools", title: "交易计算器", badge: "工具箱" },
  stats: { eyebrow: "Trade Stats", title: "交易统计", badge: "统计面板" },
  notes: { eyebrow: "Journal", title: "交易笔记", badge: "实盘与规则" },
  settings: { eyebrow: "Preferences", title: "系统设置", badge: "设置面板" },
};

function pageFromPath(pathname: string): PageId {
  const match = menuItems.find((item) => item.path === pathname);
  return match?.id ?? "replay";
}

export default function App() {
  const [activePage, setActivePage] = useState<PageId>(() => pageFromPath(window.location.pathname));
  const activeMeta = pageMeta[activePage];

  useEffect(() => {
    const handlePopState = () => setActivePage(pageFromPath(window.location.pathname));
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const CurrentPage = pages[activePage];

  function navigate(item: MenuItem) {
    setActivePage(item.id);
    if (window.location.pathname !== item.path) {
      window.history.pushState({}, "", item.path);
    }
  }

  return (
    <main className="app-shell" data-page={activePage}>
      <nav className="icon-rail" aria-label="主导航">
        <div className="brand-mark" aria-label="Stock Sim">
          <Activity size={24} aria-hidden="true" /><span>模拟 #{activeAccount}</span>
        </div>
        <div className="nav-items">
          {menuItems.map((item) => {
            const Icon = item.icon;
            const isActive = item.id === activePage;
            return (
              <button
                aria-current={isActive ? "page" : undefined}
                aria-label={item.label}
                className={isActive ? "active" : ""}
                key={item.id}
                onClick={() => navigate(item)}
                title={item.label}
                data-short={item.label.replace("交易计算器","计算器").replace("自选股票","自选").replace("系统设置","设置").replace("业务中心","业务").replace("交易","")}
                type="button"
              >
                <Icon aria-hidden="true" size={22} strokeWidth={2} />
                <span className="nav-label">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <section className="workspace">
        {activePage !== "replay" && activePage !== "calculators" && activePage !== "notes" && activePage !== "training" ? (
          <header className="topbar">
            <div className="topbar-title-row">
              <h1>{activeMeta.title}</h1>
              <p className="eyebrow topbar-eyebrow">{activeMeta.eyebrow}</p>
            </div>
            <span className="stage-pill">{activeMeta.badge}</span>
          </header>
        ) : null}

        <RouteBoundary key={activePage}>
          <Suspense fallback={<LoadState message={`正在加载${activeMeta.title}…`} />}>
            <CurrentPage />
          </Suspense>
        </RouteBoundary>
      </section>
    </main>
  );
}
