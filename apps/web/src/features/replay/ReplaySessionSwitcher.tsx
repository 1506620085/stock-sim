import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronsUpDown, Plus, Pencil, Trash2, Settings2 } from "lucide-react";
import { AppDialogShell } from "../../components/AppDialog";
import "./sessionTools.css";
import type { ReplaySession } from "./types";
import { formatSessionUpdatedAt } from "./sessionSelection";

type Props = {
  sessions: ReplaySession[];
  activeSessionId: number | null;
  disabled?: boolean;
  creating?: boolean;
  onSelect: (sessionId: number) => void;
  onCreate: () => void;
  onRename: (session: ReplaySession) => void;
  onOrganize: (session: ReplaySession, groupName: string, archived: boolean) => Promise<boolean>;
  onCopy: (session: ReplaySession) => Promise<boolean>;
  onDelete: (session: ReplaySession) => void;
};

export function ReplaySessionSwitcher({
  sessions,
  activeSessionId,
  disabled = false,
  creating = false,
  onSelect,
  onCreate,
  onRename,
  onOrganize,
  onCopy,
  onDelete,
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [archiveView, setArchiveView] = useState(false);
  const [target, setTarget] = useState<ReplaySession | null>(null);
  const [group, setGroup] = useState("");
  const [archived, setArchived] = useState(false);
  const [saving, setSaving] = useState(false);
  const keyword = query.trim().toLowerCase();
  const groups = [...new Set(sessions.map(s => s.groupName).filter(Boolean))];
  const results = sessions.filter(s => s.archived === archiveView &&
    [s.name, s.groupName, "#" + s.id, s.currentDate].some(value => value.toLowerCase().includes(keyword)));

  async function save(copy: boolean) {
    if (!target || saving) return;
    setSaving(true);
    try {
      const ok = copy ? await onCopy(target) : await onOrganize(target, group.trim(), archived);
      if (ok) setTarget(null);
    } finally {
      setSaving(false);
    }
  }
  const rootRef = useRef<HTMLDivElement | null>(null);
  const active = sessions.find((item) => item.id === activeSessionId) ?? sessions[0] ?? null;

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <div className="replay-session-switcher" ref={rootRef}>
      <button
        aria-expanded={open}
        aria-haspopup="listbox"
        className="replay-session-switcher-trigger"
        disabled={disabled || !active}
        onClick={() => {
          setQuery("");
          setArchiveView(!!active?.archived);
          setOpen(value => !value);
        }}
        type="button"
      >
        <span className="replay-session-switcher-copy">
          <strong>{active?.archived ? "已归档 · " : ""}{active?.name ?? "暂无复盘会话"}</strong>
        </span>
        <ChevronsUpDown size={16} strokeWidth={2} />
      </button>

      {open ? (
        <div className="replay-session-switcher-menu" role="listbox">
          <div className="replay-session-switcher-menu-header">
            <span>复盘会话（{sessions.length}）</span>
            <button
              className="text-button"
              disabled={disabled || creating}
              onClick={() => {
                setOpen(false);
                onCreate();
              }}
              type="button"
            >
              <Plus size={15} />
              新建复盘
            </button>
          </div>
          <div className="session-find">
            <input type="search" aria-label="搜索复盘会话" placeholder="名称、分组、编号或日期" value={query}
              onChange={event => setQuery(event.target.value)} />
            <button type="button" onClick={() => setArchiveView(value => !value)}>
              {archiveView ? "看常用" : "看归档"}
            </button>
          </div>
          <div className="replay-session-switcher-list">
            {results.length ? (
              results.map((session) => {
                const selected = session.id === active?.id;
                return (
                  <div className={`replay-session-switcher-item${selected ? " is-active" : ""}`} key={session.id}>
                    <button
                      className="replay-session-switcher-item-main"
                      onClick={() => {
                        onSelect(session.id);
                        setOpen(false);
                      }}
                      role="option"
                      type="button"
                    >
                      <strong>{session.groupName && `[${session.groupName}] `}{session.name}</strong>
                      <em>
                        #{session.id}
                        {session.updatedAt ? ` · ${formatSessionUpdatedAt(session.updatedAt)}` : ""}
                        {` · 复盘日 ${session.currentDate}`}
                      </em>
                    </button>
                    <button type="button" title="分组、归档或复制配置" aria-label={`管理 ${session.name}`}
                      className="replay-session-switcher-action" onClick={() => {
                        setOpen(false);
                        setTarget(session);
                        setGroup(session.groupName);
                        setArchived(session.archived);
                      }}>
                      <Settings2 size={14} />
                    </button>
                    <button
                      aria-label={`重命名 ${session.name}`}
                      className="replay-session-switcher-action"
                      onClick={() => {
                        setOpen(false);
                        onRename(session);
                      }}
                      type="button"
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      aria-label={`删除 ${session.name}`}
                      className="replay-session-switcher-action is-danger"
                      onClick={() => {
                        setOpen(false);
                        onDelete(session);
                      }}
                      type="button"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                );
              })
            ) : (
              <p className="replay-session-switcher-empty">{keyword ? "没有匹配的会话" : archiveView ? "暂无归档会话" : "暂无常用会话"}</p>
            )}
          </div>
        </div>
      ) : null}
      {target && createPortal(<AppDialogShell open title="管理复盘会话" onClose={() => !saving && setTarget(null)} showCloseButton>
        <div className="session-organize">
          <strong>{target?.name}</strong>
          <label>分组名称<input list="session-groups" placeholder="留空取消分组" maxLength={40} disabled={saving}
            value={group} onChange={event => setGroup(event.target.value)} /></label>
          <datalist id="session-groups">{groups.map(name => <option key={name} value={name} />)}</datalist>
          <label><input type="checkbox" checked={archived} disabled={saving} onChange={event => setArchived(event.target.checked)} /> 归档到单独列表</label>
          <small>归档只改变分类，仍可继续复盘，保留全部成交和统计。</small>
          <button type="button" className="primary-button" disabled={saving || disabled} onClick={() => void save(false)}>保存分类</button>
          <small>复制沿用原会话已保存的日期、指标、分组与费率，不复制交易和复盘记录。</small>
          <button className="secondary-button" type="button" disabled={saving || disabled} onClick={() => void save(true)}>复制配置并新建会话</button>
        </div>
      </AppDialogShell>, document.body)}
    </div>
  );
}
