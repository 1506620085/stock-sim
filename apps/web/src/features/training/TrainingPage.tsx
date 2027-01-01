import { useEffect, useRef, useState } from "react";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { DEFAULT_STARTING_CASH } from "../replay/tradeFunds";
import { loadPreferences } from "../settings/api";
import { listTraining, loadTraining, startTraining, submitDecision } from "./api";
import { TrainingDesk } from "./TrainingDesk";
import { TrainingLobby } from "./TrainingLobby";
import type { TrainingList, TrainingOptions, TrainingRun } from "./types";
import "./training.css";
import { LoadState } from "../../components/LoadState";

function defaults(): TrainingOptions {
  return {
    pool: "all", asset_type: "all", adjust_type: loadPreferences().adjustType,
    blind: true, days: 20, history: 60, starting_cash: DEFAULT_STARTING_CASH,
    start_from: null, start_to: null,
  };
}

function trainingError(error: unknown) {
  if (!(error instanceof Error)) return "训练请求失败，请稍后重试。";
  if (error.message.includes("training_runs") && error.message.includes("UndefinedTable")) {
    return "训练表尚未创建，请先执行数据库迁移。";
  }
  return error.message;
}

export function TrainingPage() {
  const [options, setOptions] = useState(defaults);
  const [list, setList] = useState<TrainingList | null>(null);
  const [run, setRun] = useState<TrainingRun | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const pending = useRef(false);

  useEffect(() => {
    let ignore = false;
    const requested = Number(new URLSearchParams(location.search).get("run"));
    if (requested > 0) void loadTraining(requested).then(data => { if (!ignore) setRun(data); }).catch(() => undefined);
    void listTraining()
      .then(data => { if (!ignore) setList(data); })
      .catch(reason => { if (!ignore) setError(trainingError(reason)); })
      .finally(() => { if (!ignore) setBusy(false); });
    return () => { ignore = true; };
  }, []);

  async function perform(task: () => Promise<void>) {
    if (pending.current || busy) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (reason) {
      setError(trainingError(reason));
    } finally {
      setBusy(false);
      pending.current = false;
    }
  }

  function home() {
    window.history.replaceState({}, "", "/training");
    void perform(async () => {
      const data = await listTraining();
      setList(data);
      setRun(null);
    });
  }

  function open(request: () => Promise<TrainingRun>) {
    void perform(async () => {
      const data = await request();
      setRun(data);
      if (data.id !== run?.id) window.scrollTo(0, 0);
    });
  }

  function draw(settings: TrainingOptions) {
    open(async () => {
      const data = await startTraining(settings);
      setOptions(settings);
      setList(current => current && { ...current, active: data });
      return data;
    });
  }

  function more() {
    const cursor = list?.next_cursor;
    if (cursor == null) return;
    void perform(async () => {
      const next = await listTraining(cursor);
      setList(current => current && { ...next, history: [...current.history, ...next.history] });
    });
  }

  function refresh() {
    if (run) open(() => loadTraining(run.id));
    else home();
  }

  return (
    <section className="training-page" aria-busy={busy}>
      <header className="topbar">
        <div className="topbar-title-row">
          {run && <button type="button" className="tr-link" disabled={busy} onClick={home}>
            <ArrowLeft size={16} />训练首页
          </button>}
          <h1>{run ? (run.status === "active" ? "逐日训练" : "训练回顾") : "复盘训练"}</h1>
          <span className="eyebrow topbar-eyebrow">{run ? `#${run.id}` : "Training"}</span>
        </div>
        <button type="button" className="tr-link" onClick={refresh} disabled={busy}>
          <RefreshCw size={15} />{busy ? "同步中" : "刷新"}
        </button>
      </header>
      {error && <div role="alert" className="tr-error">
        <span>{error}</span><button className="tr-link" type="button" onClick={refresh} disabled={busy}>重新读取</button>
      </div>}
      {run ? (
        <TrainingDesk key={run.id} run={run} busy={busy} onBack={home}
          canRepeat={!list?.active || list.active.id === run.id}
          onRepeat={() => draw(run.settings)}
          onDecide={decision => open(() => submitDecision(run.id, decision))} />
      ) : list ? (
        <TrainingLobby list={list} options={options} busy={busy} onChange={setOptions}
          onStart={draw} onOpen={id => open(() => loadTraining(id))} onMore={more} />
      ) : busy ? <LoadState message="正在读取训练进度…"/> : null}
    </section>
  );
}
