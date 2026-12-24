import { messages } from "./i18n/index.js";

// 命令行默认不输出邮箱。只处理后台响应里固定位置的身份字段；对话正文、轨迹事件原样保留。

/**
 * `run` 处理运行记录上的用户字段，`author` 处理 Agent 版本的创建者姓名，
 * `workspace` 处理空间名称与所有者字段。
 */
export type IdentityShape = "run" | "author" | "workspace";

// 姓名或空间名里只要含邮箱，就整个替换。
const emailPattern = /[^\s@]@[^\s@]/u;

type Fields = Record<string, unknown>;

function fields(value: unknown): Fields | undefined {
  return typeof value === "object" && value !== null ? (value as Fields) : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function nameWithoutEmail(value: unknown): string | undefined {
  const name = text(value)?.trim();
  return name && !emailPattern.test(name) ? name : undefined;
}

/** 在同一批输出内分配互不相同的称呼，编号与后缀避开本批里的真实姓名。 */
function labeler(realNames: Iterable<string | undefined>) {
  const reserved = new Set(realNames);
  const used = new Set<string>();
  const counts = new Map<string, number>();
  const free = (label: string) => !reserved.has(label) && !used.has(label);
  const take = (label: string) => {
    used.add(label);
    return label;
  };
  return {
    numbered(prefix: string) {
      let index = counts.get(prefix) ?? 0;
      let label: string;
      do label = `${prefix} ${++index}`;
      while (!free(label));
      counts.set(prefix, index);
      return take(label);
    },
    named(name: string) {
      let label = name;
      if (used.has(label)) {
        let index = 2;
        do label = messages().identity.duplicate(name, index++);
        while (!free(label));
      }
      return take(label);
    },
  };
}

// 人员字段：邮箱键与姓名键。版本创建者只有姓名，账号没有另设显示名时它可能就是邮箱。
const personKeys: readonly (readonly [email: string | undefined, name: string])[] = [
  ["userEmail", "userDisplayName"],
  ["conversationCreatorEmail", "conversationCreatorDisplayName"],
  [undefined, "createdByDisplayName"],
];

function hidePeople(data: Fields): boolean {
  const items = Array.isArray(data.items) ? data.items.map(fields) : [];
  const records = [
    data,
    fields(data.run),
    fields(data.revision),
    fields(fields(data.runTrace)?.run),
    ...items,
    ...items.map((item) => fields(item?.run)),
    ...items.map((item) => fields(item?.revision)),
  ];
  const assign = labeler(
    records.flatMap((record) => personKeys.map(([, key]) => nameWithoutEmail(record?.[key]))),
  );
  // 同一个人沿用同一称呼。
  const labels = new Map<string, string>();
  let hidden = false;
  for (const record of records) {
    if (!record) continue;
    for (const [emailKey, nameKey] of personKeys) {
      const email = emailKey === undefined ? undefined : text(record[emailKey]);
      const rawName = text(record[nameKey]);
      const identity = (email ?? rawName)?.toLowerCase();
      if (identity === undefined) continue;
      const name = nameWithoutEmail(rawName);
      let label = labels.get(identity);
      if (label === undefined) {
        label = name === undefined ? assign.numbered(messages().identity.user) : assign.named(name);
        labels.set(identity, label);
      }
      hidden ||= email !== undefined || emailPattern.test(rawName ?? "");
      if (emailKey !== undefined) delete record[emailKey];
      record[nameKey] = label;
    }
  }
  return hidden;
}

// 空间的 displayName 可能是邮箱或空字符串，ownerName、apiUserId 也可能是邮箱。
function nameWorkspaces(data: Fields, showEmail: boolean): boolean {
  const items = Array.isArray(data.items) ? data.items.map(fields) : [];
  const assign = labeler(items.map((item) => nameWithoutEmail(item?.displayName)));
  const visible = (value: unknown) =>
    showEmail ? text(value)?.trim() || undefined : nameWithoutEmail(value);
  let hidden = false;
  for (const item of items) {
    if (!item) continue;
    const owner = visible(item.ownerName);
    const apiUser = visible(item.apiUserId);
    if (!visible(item.displayName)) {
      hidden ||= text(item.displayName) !== undefined;
      const team = item.kind === "team";
      const { ownedSpace, apiUser: apiUserLabel, teamSpace, personalSpace } = messages().identity;
      if (!team && owner) item.displayName = assign.named(ownedSpace(owner));
      else if (!team && apiUser) item.displayName = assign.named(apiUserLabel(apiUser));
      else item.displayName = assign.numbered(team ? teamSpace : personalSpace);
    }
    if (showEmail) continue;
    for (const key of ["ownerName", "apiUserId"]) {
      if (emailPattern.test(text(item[key]) ?? "")) {
        delete item[key];
        hidden = true;
      }
    }
  }
  return hidden;
}

/** 原地隐藏邮箱并补齐空间称呼。确有内容被隐藏时返回给调用方看的说明。 */
export function hideEmails(
  shape: IdentityShape,
  data: unknown,
  showEmail: boolean,
): string | undefined {
  const target = fields(data);
  if (!target) return undefined;
  const hidden =
    shape === "workspace" ? nameWorkspaces(target, showEmail) : !showEmail && hidePeople(target);
  return hidden ? messages().identity.hiddenHint : undefined;
}
