import { CollectionControls } from "../../inputs/CollectionControls";
import type { FilterFieldDefinition } from "../../inputs/FilterBuilder";
import { useCollectionQuery } from "../../inputs/collectionQuery";
import styles from "./LayoutCalendar.module.css";

export interface CalendarEvent {
  date: number;
  color: string;
  title?: string;
  /** Extra values that filters can read by field id. */
  fields?: Record<string, string | number | string[]>;
}

export interface LayoutCalendarProps {
  month: string;
  year: number;
  startDay?: number;
  daysInMonth?: number;
  events?: CalendarEvent[];
  todayDate?: number;
  onPrev?: () => void;
  onNext?: () => void;
  showControls?: boolean;
  searchPlaceholder?: string;
  filterFields?: readonly FilterFieldDefinition[];
}

function eventValue(event: CalendarEvent, fieldId: string): unknown {
  return event.fields?.[fieldId] ?? event[fieldId as keyof CalendarEvent];
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const MONTH_INDEX: Record<string, number> = {
  January: 0,
  February: 1,
  March: 2,
  April: 3,
  May: 4,
  June: 5,
  July: 6,
  August: 7,
  September: 8,
  October: 9,
  November: 10,
  December: 11,
};

export function LayoutCalendar({
  month,
  year,
  startDay = MONTH_INDEX[month] !== undefined
    ? new Date(year, MONTH_INDEX[month], 1).getDay()
    : 0,
  daysInMonth = MONTH_INDEX[month] !== undefined
    ? new Date(year, MONTH_INDEX[month] + 1, 0).getDate()
    : 30,
  events = [],
  todayDate,
  onPrev,
  onNext,
  showControls = true,
  searchPlaceholder = "Search events…",
  filterFields,
}: LayoutCalendarProps) {
  const query = useCollectionQuery<CalendarEvent>({
    searchText: (event) => [event.title],
    searchPlaceholder,
    filterFields,
    getValue: eventValue,
  });
  const visibleEvents = showControls ? query.apply(events) : events;
  const eventsByDay = new Map<number, CalendarEvent[]>();
  for (const ev of visibleEvents) {
    const list = eventsByDay.get(ev.date) ?? [];
    list.push(ev);
    eventsByDay.set(ev.date, list);
  }

  const cells: { day: number; outside: boolean }[] = [];
  for (let i = 0; i < startDay; i++) {
    cells.push({ day: daysInMonth - startDay + i + 1, outside: true });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({ day: d, outside: false });
  }
  const remaining = 7 - (cells.length % 7);
  if (remaining < 7) {
    for (let i = 1; i <= remaining; i++) {
      cells.push({ day: i, outside: true });
    }
  }

  return (
    <div className={styles.wrapper}>
      {showControls ? (
        <div className={styles.toolbar}>
          <CollectionControls {...query.controls} />
        </div>
      ) : null}
      <div className={styles.root}>
        <div className={styles.header}>
          <span className={styles.monthLabel}>
            {month} {year}
          </span>
          <div className={styles.navGroup}>
            <button
              className={styles.navButton}
              onClick={onPrev}
              aria-label="Previous month"
            >
              <svg
                width={16}
                height={16}
                viewBox="0 0 24 24"
                fill="currentColor"
              >
                <path d="M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z" />
              </svg>
            </button>
            <button
              className={styles.navButton}
              onClick={onNext}
              aria-label="Next month"
            >
              <svg
                width={16}
                height={16}
                viewBox="0 0 24 24"
                fill="currentColor"
              >
                <path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z" />
              </svg>
            </button>
          </div>
        </div>
        <div className={styles.grid}>
          {WEEKDAYS.map((w) => (
            <div key={w} className={styles.weekday}>
              {w}
            </div>
          ))}
          {cells.map((cell, i) => {
            const dayEvents = cell.outside
              ? []
              : (eventsByDay.get(cell.day) ?? []);
            const cls = [
              styles.day,
              cell.outside && styles.outside,
              !cell.outside && cell.day === todayDate && styles.today,
            ]
              .filter(Boolean)
              .join(" ");
            return (
              <div key={i} className={cls}>
                {cell.day}
                {dayEvents.length > 0 && (
                  <div className={styles.dots}>
                    {dayEvents.map((ev, j) => (
                      <span
                        key={j}
                        className={styles.dot}
                        style={{ background: ev.color }}
                        title={ev.title}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
