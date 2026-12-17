import { useMemo, useState, type KeyboardEvent } from "react";
import { Button } from "../primitives/Button";
import { FieldShell, type FieldShellState } from "../primitives/FieldShell";
import { IconButton } from "../primitives/IconButton";
import { Input } from "../primitives/Input";
import { Popover } from "../primitives/Popover";
import { Text } from "../primitives/Text";
import styles from "./InputDatetime.module.css";

export interface InputDatetimeProps {
  id?: string;
  value?: string;
  onChange?: (value: string) => void;
  type?: "date" | "datetime" | "time";
  state?: FieldShellState;
  readOnly?: boolean;
  disabled?: boolean;
  small?: boolean;
  placeholder?: string;
  clearable?: boolean;
  invalid?: boolean;
  className?: string;
}

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"] as const;

const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function parseValue(raw: string | undefined, type: "date" | "datetime" | "time"): Date | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  if (type === "time" && /^\d{1,2}:\d{2}(:\d{2})?$/.test(trimmed)) {
    const [h, m, s = 0] = trimmed.split(":").map(Number);
    const d = new Date();
    d.setHours(h, m, s, 0);
    return d;
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatDisplay(
  raw: string | undefined,
  parsed: Date | null,
  type: "date" | "datetime" | "time",
): string {
  if (!raw || !raw.trim()) return "";
  if (!parsed) return raw;
  if (type === "date") {
    return parsed.toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  }
  if (type === "time") {
    return parsed.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  return parsed.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function toOutputValue(date: Date, type: "date" | "datetime" | "time"): string {
  if (type === "date") {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }
  if (type === "time") {
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }
  return date.toISOString();
}

function buildCalendarDays(year: number, month: number): Array<Date | null> {
  const firstDayOfWeek = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: Array<Date | null> = [];
  for (let i = 0; i < firstDayOfWeek; i++) {
    cells.push(null);
  }
  for (let day = 1; day <= daysInMonth; day++) {
    cells.push(new Date(year, month, day));
  }
  while (cells.length % 7 !== 0) {
    cells.push(null);
  }
  return cells;
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function InputDatetime({
  value,
  onChange,
  type = "date",
  state,
  readOnly = false,
  disabled = false,
  small = false,
  placeholder,
  clearable = true,
  invalid = false,
  className,
}: InputDatetimeProps) {
  const resolvedState: FieldShellState =
    state ?? (readOnly ? "readOnly" : "editable");
  const canInteract = resolvedState === "editable" && !disabled;

  const parsed = useMemo(() => parseValue(value, type), [value, type]);
  const today = useMemo(() => new Date(), []);

  const [open, setOpen] = useState(false);
  const [calendarView, setCalendarView] = useState<"days" | "months" | "years">("days");
  const [viewYear, setViewYear] = useState(
    () => (parsed ?? today).getFullYear(),
  );
  const [viewMonth, setViewMonth] = useState(
    () => (parsed ?? today).getMonth(),
  );

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen && !canInteract) return;
    if (nextOpen) {
      const anchor = parsed ?? new Date();
      setViewYear(anchor.getFullYear());
      setViewMonth(anchor.getMonth());
      setCalendarView("days");
    }
    setOpen(nextOpen);
  };

  const yearBlockStart = Math.floor(viewYear / 12) * 12;
  const yearChoices = useMemo(
    () => Array.from({ length: 12 }, (_, i) => yearBlockStart + i),
    [yearBlockStart],
  );

  const days = useMemo(
    () => buildCalendarDays(viewYear, viewMonth),
    [viewYear, viewMonth],
  );

  const hours24 = parsed ? parsed.getHours() : 0;
  const minutes = parsed ? parsed.getMinutes() : 0;
  const isPm = hours24 >= 12;
  const hour12 = hours24 % 12 === 0 ? 12 : hours24 % 12;

  const updateTime = (nextHour12: number, nextMinute: number, nextIsPm: boolean) => {
    const nextHours24 = (nextHour12 % 12) + (nextIsPm ? 12 : 0);
    const base = parsed
      ? new Date(parsed)
      : new Date(viewYear, viewMonth, today.getDate());
    base.setHours(nextHours24, nextMinute, 0, 0);
    onChange?.(toOutputValue(base, type));
  };

  const handleHourInput = (raw: string) => {
    const digits = raw.replace(/\D/g, "").slice(-2);
    if (!digits) return;
    const num = Number(digits);
    if (num >= 1 && num <= 12) {
      updateTime(num, minutes, isPm);
    } else if (num === 0) {
      updateTime(12, minutes, isPm);
    } else if (num <= 23) {
      updateTime(num - 12, minutes, true);
    }
  };

  const handleMinuteInput = (raw: string) => {
    const digits = raw.replace(/\D/g, "").slice(-2);
    if (!digits) return;
    const num = Number(digits);
    if (num >= 0 && num <= 59) {
      updateTime(hour12, num, isPm);
    }
  };

  const handleHourKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowUp") {
      e.preventDefault();
      updateTime(hour12 === 12 ? 1 : hour12 + 1, minutes, isPm);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      updateTime(hour12 === 1 ? 12 : hour12 - 1, minutes, isPm);
    }
  };

  const handleMinuteKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowUp") {
      e.preventDefault();
      updateTime(hour12, (minutes + 1) % 60, isPm);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      updateTime(hour12, (minutes + 59) % 60, isPm);
    }
  };

  const handlePrevNav = () => {
    if (calendarView === "years") {
      setViewYear((y) => y - 12);
    } else if (calendarView === "months") {
      setViewYear((y) => y - 1);
    } else if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear((y) => y - 1);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const handleNextNav = () => {
    if (calendarView === "years") {
      setViewYear((y) => y + 12);
    } else if (calendarView === "months") {
      setViewYear((y) => y + 1);
    } else if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear((y) => y + 1);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const handleSelectDay = (day: Date) => {
    const next = new Date(day);
    if (type === "datetime") {
      if (parsed) {
        next.setHours(parsed.getHours(), parsed.getMinutes(), 0, 0);
      } else {
        const now = new Date();
        next.setHours(now.getHours(), now.getMinutes(), 0, 0);
      }
      onChange?.(toOutputValue(next, type));
    } else {
      onChange?.(toOutputValue(next, type));
      setOpen(false);
    }
  };

  const handleSetNow = () => {
    const now = new Date();
    setViewYear(now.getFullYear());
    setViewMonth(now.getMonth());
    onChange?.(toOutputValue(now, type));
    if (type === "date") {
      setOpen(false);
    }
  };

  const handleClear = () => {
    onChange?.("");
    setOpen(false);
  };

  const displayText = formatDisplay(value, parsed, type);
  const resolvedPlaceholder =
    placeholder ??
    (canInteract
      ? type === "datetime"
        ? "Select date & time…"
        : type === "time"
          ? "Select time…"
          : "Select date…"
      : "—");

  const trigger = (
    <FieldShell
      small={small}
      state={resolvedState}
      interactive={canInteract}
      onTriggerClick={() => handleOpenChange(!open)}
      triggerLabel={type === "datetime" ? "Select date and time" : "Select date"}
      invalid={invalid}
      disabled={disabled}
      className={className}
      actions={
        <>
          <IconButton
            icon={type === "time" ? "clock" : "calendar"}
            size="xs"
            variant="ghost"
            disabled={!canInteract}
            label={type === "datetime" ? "Open date and time picker" : "Open date picker"}
            onClick={() => handleOpenChange(!open)}
          />
          {clearable ? (
            <IconButton
              icon="x"
              size="xs"
              variant="ghost"
              disabled={!canInteract || !value}
              label="Clear date"
              onClick={handleClear}
            />
          ) : null}
        </>
      }
    >
      <div className={styles.valueArea}>
        {displayText ? (
          <span className={styles.valueText} title={value}>
            {displayText}
          </span>
        ) : (
          <span className={styles.placeholderText}>{resolvedPlaceholder}</span>
        )}
      </div>
    </FieldShell>
  );

  return (
    <Popover
      open={open}
      onOpenChange={handleOpenChange}
      trigger={trigger}
      minWidth={268}
      maxHeight={420}
      align="start"
      anchorClassName={styles.anchor}
      panelClassName={styles.panel}
      ariaLabel={type === "datetime" ? "Date and time picker" : "Date picker"}
    >
      <div className={styles.calendar}>
        {type !== "time" ? (
          <>
            <div className={styles.header}>
              <IconButton
                icon="chevron-left"
                size="xs"
                variant="ghost"
                label={
                  calendarView === "years"
                    ? "Previous 12 years"
                    : calendarView === "months"
                      ? "Previous year"
                      : "Previous month"
                }
                onClick={handlePrevNav}
              />
              <div className={styles.headerPickers}>
                <div
                  role="button"
                  tabIndex={0}
                  aria-pressed={calendarView === "months"}
                  className={[
                    styles.headerPill,
                    calendarView === "months" && styles.headerPillActive,
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={() =>
                    setCalendarView((v) => (v === "months" ? "days" : "months"))
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setCalendarView((v) => (v === "months" ? "days" : "months"));
                    }
                  }}
                >
                  {MONTHS_SHORT[viewMonth]}
                </div>
                <div
                  role="button"
                  tabIndex={0}
                  aria-pressed={calendarView === "years"}
                  className={[
                    styles.headerPill,
                    calendarView === "years" && styles.headerPillActive,
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={() =>
                    setCalendarView((v) => (v === "years" ? "days" : "years"))
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setCalendarView((v) => (v === "years" ? "days" : "years"));
                    }
                  }}
                >
                  {calendarView === "years"
                    ? `${yearBlockStart}–${yearBlockStart + 11}`
                    : viewYear}
                </div>
              </div>
              <IconButton
                icon="chevron-right"
                size="xs"
                variant="ghost"
                label={
                  calendarView === "years"
                    ? "Next 12 years"
                    : calendarView === "months"
                      ? "Next year"
                      : "Next month"
                }
                onClick={handleNextNav}
              />
            </div>

            {calendarView === "months" ? (
              <div className={styles.choiceGrid}>
                {MONTHS_SHORT.map((label, idx) => {
                  const selected = idx === viewMonth;
                  return (
                    <div
                      key={label}
                      role="button"
                      tabIndex={0}
                      aria-pressed={selected}
                      className={[
                        styles.choiceCell,
                        selected && styles.daySelected,
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      onClick={() => {
                        setViewMonth(idx);
                        setCalendarView("days");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setViewMonth(idx);
                          setCalendarView("days");
                        }
                      }}
                    >
                      {label}
                    </div>
                  );
                })}
              </div>
            ) : calendarView === "years" ? (
              <div className={styles.choiceGrid}>
                {yearChoices.map((yr) => {
                  const selected = yr === viewYear;
                  const isCurrentYear = yr === today.getFullYear();
                  return (
                    <div
                      key={yr}
                      role="button"
                      tabIndex={0}
                      aria-pressed={selected}
                      className={[
                        styles.choiceCell,
                        isCurrentYear && styles.dayToday,
                        selected && styles.daySelected,
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      onClick={() => {
                        setViewYear(yr);
                        setCalendarView("days");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setViewYear(yr);
                          setCalendarView("days");
                        }
                      }}
                    >
                      {yr}
                    </div>
                  );
                })}
              </div>
            ) : (
              <>
                <div className={styles.weekdays}>
                  {WEEKDAYS.map((wd) => (
                    <span key={wd} className={styles.weekday}>
                      {wd}
                    </span>
                  ))}
                </div>

                <div className={styles.daysGrid}>
                  {days.map((day, idx) => {
                    if (!day) {
                      return <span key={`empty-${idx}`} className={styles.emptyCell} />;
                    }
                    const selected = Boolean(parsed && isSameDay(day, parsed));
                    const isToday = isSameDay(day, today);
                    const cellCls = [
                      styles.dayCell,
                      isToday && styles.dayToday,
                      selected && styles.daySelected,
                    ]
                      .filter(Boolean)
                      .join(" ");

                    return (
                      <div
                        key={day.toISOString()}
                        role="button"
                        tabIndex={0}
                        aria-pressed={selected}
                        className={cellCls}
                        onClick={() => handleSelectDay(day)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            handleSelectDay(day);
                          }
                        }}
                      >
                        {day.getDate()}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </>
        ) : null}

        {type === "datetime" || type === "time" ? (
          <div className={styles.timeRow}>
            <Text preset="label-sm" color="muted">
              Time
            </Text>
            <div className={styles.timeControls}>
              <Input
                small
                inputMode="numeric"
                aria-label="Hour"
                value={pad2(hour12)}
                className={styles.timeSegment}
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={handleHourKeyDown}
                onChange={(e) => handleHourInput(e.target.value)}
              />
              <span className={styles.timeColon}>:</span>
              <Input
                small
                inputMode="numeric"
                aria-label="Minute"
                value={pad2(minutes)}
                className={styles.timeSegment}
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={handleMinuteKeyDown}
                onChange={(e) => handleMinuteInput(e.target.value)}
              />
              <div
                role="button"
                tabIndex={0}
                aria-label="Toggle AM or PM"
                className={styles.ampmToggle}
                onClick={() => updateTime(hour12, minutes, !isPm)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    updateTime(hour12, minutes, !isPm);
                  }
                }}
              >
                {isPm ? "PM" : "AM"}
              </div>
            </div>
          </div>
        ) : null}

        <div className={styles.footer}>
          <Button type="button" small outlined onClick={handleSetNow}>
            {type === "date" ? "Today" : "Now"}
          </Button>
          <Button type="button" small onClick={() => setOpen(false)}>
            Done
          </Button>
        </div>
      </div>
    </Popover>
  );
}
