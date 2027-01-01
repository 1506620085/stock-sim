/**
 * AppDialog
 * 通用确认 / 输入对话框：遮罩、Esc 关闭、取消与确认操作，供各业务页复用。
 */
import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

type AppDialogShellProps = {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  confirm?: boolean;
  className?: string;
  /** 点击遮罩是否关闭，默认 true */
  closeOnBackdrop?: boolean;
  /** 标题栏右侧是否显示关闭按钮，默认 false */
  showCloseButton?: boolean;
  /** 标题栏右侧额外操作（如「恢复默认」） */
  headerActions?: ReactNode;
};

export function AppDialogShell({
  open,
  title,
  onClose,
  children,
  confirm = false,
  className = "",
  closeOnBackdrop = true,
  showCloseButton = false,
  headerActions,
}: AppDialogShellProps) {
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const panel = dialog.current;
    if (!open || !panel) return;
    const previous = document.activeElement;
    const controls = () => Array.from(panel.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex="0"]'
    )).filter(el=>el.getClientRects().length);
    if (!panel.contains(previous)) (controls()[0] ?? panel).focus({preventScroll:true});
    const handleKeyDown = (event: KeyboardEvent) => {
      const dialogs = document.querySelectorAll('.app-dialog[aria-modal="true"]');
      if (event.defaultPrevented || dialogs[dialogs.length-1]!==panel) return;
      if (event.key === "Escape") close.current();
      if (event.key !== "Tab") return;
      const items = controls();
      const first = items[0] ?? panel, last = items[items.length-1] ?? panel;
      if (document.activeElement === (event.shiftKey ? first : last) || document.activeElement === panel) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      if (previous instanceof HTMLElement && !panel.contains(previous)) previous.focus({preventScroll:true});
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="app-dialog-backdrop"
      onClick={closeOnBackdrop ? onClose : undefined}
      role="presentation"
    >
      <div
        aria-labelledby={titleId}
        ref={dialog}
        tabIndex={-1}
        aria-modal="true"
        className={["app-dialog", confirm ? "app-dialog--confirm" : "", className].filter(Boolean).join(" ")}
        onClick={(event) => event.stopPropagation()}
        role="dialog"
      >
        <div className="app-dialog-header">
          <h2 className="app-dialog-title" id={titleId}>
            {title}
          </h2>
          {headerActions || showCloseButton ? (
            <div className="app-dialog-header-actions">
              {headerActions}
              {showCloseButton ? (
                <button aria-label="关闭" className="app-dialog-close" onClick={onClose} type="button">
                  <X aria-hidden="true" size={18} strokeWidth={2} />
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        {children}
      </div>
    </div>
  );
}

export type AppConfirmDialogProps = {
  open: boolean;
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

export function AppConfirmDialog({
  open,
  title,
  message,
  confirmLabel = "确定",
  cancelLabel = "取消",
  danger = false,
  onConfirm,
  onCancel,
}: AppConfirmDialogProps) {
  return (
    <AppDialogShell confirm open={open} onClose={onCancel} title={title}>
      <div className="app-dialog-copy">{message}</div>
      <div className="app-dialog-actions">
        <button className="secondary-button" onClick={onCancel} type="button">
          {cancelLabel}
        </button>
        <button className={`primary-button${danger ? " danger-confirm-button" : ""}`} onClick={onConfirm} type="button">
          {confirmLabel}
        </button>
      </div>
    </AppDialogShell>
  );
}

export type AppPromptDialogProps = {
  open: boolean;
  title: string;
  label?: string;
  value: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onChange: (value: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
};

export function AppPromptDialog({
  open,
  title,
  label = "名称",
  value,
  placeholder,
  confirmLabel = "确定",
  cancelLabel = "取消",
  onChange,
  onConfirm,
  onCancel,
}: AppPromptDialogProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  return (
    <AppDialogShell open={open} onClose={onCancel} title={title}>
      <label className="app-dialog-field">
        {label}
        <input
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              onConfirm();
            }
          }}
          placeholder={placeholder}
          ref={inputRef}
          type="text"
          value={value}
        />
      </label>
      <div className="app-dialog-actions">
        <button className="secondary-button" onClick={onCancel} type="button">
          {cancelLabel}
        </button>
        <button className="primary-button" onClick={onConfirm} type="button">
          {confirmLabel}
        </button>
      </div>
    </AppDialogShell>
  );
}

export type AppDialogCheckProps = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
};

/** 对话框内复选/勾选项：横向排列，避免全局 input width:100% 把文案挤成竖排 */
export function AppDialogCheck({ checked, onChange, children, disabled = false }: AppDialogCheckProps) {
  return (
    <label className="app-dialog-check">
      <input
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        type="checkbox"
      />
      <span>{children}</span>
    </label>
  );
}
