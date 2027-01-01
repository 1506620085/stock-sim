import { useMemo, useState } from "react";
import { CalendarDays } from "lucide-react";

type Picker = typeof import("../../components/AppDatePicker").AppDatePicker;

type Props = {
  value: string;
  availableDates: string[];
  disabled?: boolean;
  onChange: (date: string) => void;
};

export function ReplayDatePicker({ value, availableDates, disabled = false, onChange }: Props) {
  const [AppDatePicker, setPicker] = useState<Picker>();
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");

  async function openCalendar() {
    setStatus("loading");
    try {
      const module = await import("../../components/AppDatePicker");
      setPicker(() => module.AppDatePicker);
    } catch {
      setStatus("error");
    }
  }

  const bounds = useMemo(
    () => AppDatePicker ? getDateBounds(availableDates) : null,
    [AppDatePicker, availableDates],
  );
  return (
    <div className="replay-day-picker">
      <span className="replay-day-picker-label">当前复盘日</span>
      {!AppDatePicker ? (
        <button
          type="button"
          className="calendar-trigger"
          aria-label={status === "error" ? "重试加载复盘日" : "选择复盘日"}
          aria-haspopup="dialog"
          disabled={disabled || !availableDates.length || status === "loading"}
          onClick={openCalendar}
        >
          {status === "loading" ? "加载中…" : status === "error" ? "点击重试" : value || "选择复盘日"}
          <CalendarDays size={15} />
        </button>
      ) : (
        <AppDatePicker
          defaultOpen
          availableDates={availableDates}
          className="replay-day-picker-input"
          disabled={disabled}
          onChange={onChange}
          placeholder="选择复盘日"
          placement="bottomRight"
          popupClassName="replay-day-picker-popup"
          primaryColor="#f44336"
          value={value}
          renderExtraFooter={() =>
            bounds ? (
              <div className="replay-day-picker-footer">
                <button
                  className="replay-day-picker-quick"
                  onClick={() => onChange(bounds.minDate)}
                  type="button"
                >
                  最早
                </button>
                <button
                  className="replay-day-picker-quick"
                  onClick={() => onChange(bounds.maxDate)}
                  type="button"
                >
                  最新
                </button>
              </div>
            ) : null
          }
        />
      )}
    </div>
  );
}

function getDateBounds(dates: string[]) {
  if (!dates.length) return null;
  let minDate = dates[0];
  let maxDate = dates[0];
  for (const date of dates) {
    if (date < minDate) minDate = date;
    if (date > maxDate) maxDate = date;
  }
  return { minDate, maxDate };
}
