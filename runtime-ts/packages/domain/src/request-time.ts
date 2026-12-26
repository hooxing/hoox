import { domainInvariant } from "./errors.js";

const WEEKDAY_MAP: Readonly<Record<string, UserTurnWeekday>> = Object.freeze({
  Sunday: "星期日",
  Monday: "星期一",
  Tuesday: "星期二",
  Wednesday: "星期三",
  Thursday: "星期四",
  Friday: "星期五",
  Saturday: "星期六",
});

const VALID_WEEKDAYS = new Set<string>(Object.values(WEEKDAY_MAP));
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const FORBIDDEN_TIME_ZONE_CHARACTERS = /[\p{Cc}\p{Cf}\p{Cs}]/u;
const MAX_FORMATTER_CACHE = 64;
const formatterCache = new Map<string, Intl.DateTimeFormat>();

export type UserTurnWeekday =
  | "星期日"
  | "星期一"
  | "星期二"
  | "星期三"
  | "星期四"
  | "星期五"
  | "星期六";

/** 单条用户消息发送时的结构化日期事实；写入后冻结，重放、恢复与压缩时保持原值。 */
export interface UserTurnRequestTime {
  readonly date: string;
  readonly weekday: UserTurnWeekday;
  readonly timeZone: string;
}

function requestTimeFormatter(timeZone: string): Intl.DateTimeFormat {
  domainInvariant(typeof timeZone === "string", "INVALID_ARGUMENT", "请求时间时区必须是字符串");
  const normalized = timeZone.trim();
  domainInvariant(
    normalized.length > 0 &&
      Buffer.byteLength(normalized, "utf8") <= 128 &&
      !FORBIDDEN_TIME_ZONE_CHARACTERS.test(normalized),
    "INVALID_ARGUMENT",
    "请求时间时区无效",
  );
  const cached = formatterCache.get(normalized);
  if (cached !== undefined) return cached;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: normalized,
      calendar: "gregory",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "long",
    });
  } catch {
    domainInvariant(false, "INVALID_ARGUMENT", "请求时间时区无效");
  }
  if (formatterCache.size >= MAX_FORMATTER_CACHE) formatterCache.clear();
  formatterCache.set(normalized, formatter);
  return formatter;
}

function assertIsoCalendarDate(value: unknown): string {
  domainInvariant(typeof value === "string", "INVALID_ARGUMENT", "请求日期必须是字符串");
  const match = ISO_DATE.exec(value);
  domainInvariant(match !== null, "INVALID_ARGUMENT", "请求日期格式无效");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  domainInvariant(
    probe.getUTCFullYear() === year &&
      probe.getUTCMonth() + 1 === month &&
      probe.getUTCDate() === day,
    "INVALID_ARGUMENT",
    "请求日期无效",
  );
  return value;
}

/** 按指定 IANA 时区将请求时刻换算为不可变的日期、星期与时区结构。 */
export function buildUserTurnRequestTime(
  instant: string | Date,
  timeZone: string,
): UserTurnRequestTime {
  const parsed = instant instanceof Date ? new Date(instant.getTime()) : new Date(instant);
  domainInvariant(Number.isFinite(parsed.getTime()), "INVALID_ARGUMENT", "请求时间戳无效");
  const normalizedTimeZone = typeof timeZone === "string" ? timeZone.trim() : "";
  const formatter = requestTimeFormatter(normalizedTimeZone);
  const parts = formatter.formatToParts(parsed);
  const year = parts.find((part) => part.type === "year")?.value?.padStart(4, "0");
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  const rawWeekday = parts.find((part) => part.type === "weekday")?.value;
  const weekday = rawWeekday === undefined ? undefined : WEEKDAY_MAP[rawWeekday];
  domainInvariant(
    year !== undefined && month !== undefined && day !== undefined && weekday !== undefined,
    "INVALID_ARGUMENT",
    "请求时间换算失败",
  );
  return Object.freeze({
    date: assertIsoCalendarDate(`${year}-${month}-${day}`),
    weekday,
    timeZone: normalizedTimeZone,
  });
}

export function assertUserTurnRequestTime(value: unknown): UserTurnRequestTime {
  domainInvariant(
    typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype,
    "INVALID_ARGUMENT",
    "请求时间快照必须是普通对象",
  );
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  domainInvariant(
    keys.length === 3 && keys[0] === "date" && keys[1] === "timeZone" && keys[2] === "weekday",
    "INVALID_ARGUMENT",
    "请求时间快照字段无效",
  );
  const date = assertIsoCalendarDate(record.date);
  domainInvariant(
    typeof record.weekday === "string" && VALID_WEEKDAYS.has(record.weekday),
    "INVALID_ARGUMENT",
    "请求星期无效",
  );
  const rawTimeZone = record.timeZone;
  domainInvariant(typeof rawTimeZone === "string", "INVALID_ARGUMENT", "请求时间时区必须是字符串");
  const trimmedTimeZone = rawTimeZone.trim();
  domainInvariant(
    trimmedTimeZone === rawTimeZone,
    "INVALID_ARGUMENT",
    "请求时间时区不能含首尾空白",
  );
  requestTimeFormatter(trimmedTimeZone);
  return Object.freeze({
    date,
    weekday: record.weekday as UserTurnWeekday,
    timeZone: trimmedTimeZone,
  });
}
