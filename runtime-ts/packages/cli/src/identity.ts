// 命令行默认不输出终端用户邮箱。只处理后台响应里固定位置的身份字段；对话正文、轨迹事件原样保留。

/** `run` 处理运行记录上的用户字段，`workspace` 处理空间名称与所有者字段。 */
export type IdentityShape = "run" | "workspace";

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
        do label = `${name}（${index++}）`;
        while (!free(label));
      }
      return take(label);
    },
  };
}

// 运行发起人与团队对话创建者，各是一对邮箱和姓名字段。
const runUserKeys = [
  ["userEmail", "userDisplayName"],
  ["conversationCreatorEmail", "conversationCreatorDisplayName"],
] as const;

function hideRunUsers(data: Fields): boolean {
  const items = Array.isArray(data.items) ? data.items.map(fields) : [];
  const records = [
    fields(data.run),
    fields(fields(data.runTrace)?.run),
    ...items,
    ...items.map((item) => fields(item?.run)),
  ];
  const assign = labeler(
    records.flatMap((record) => runUserKeys.map(([, key]) => nameWithoutEmail(record?.[key]))),
  );
  // 同一个人沿用同一称呼。
  const labels = new Map<string, string>();
  let hidden = false;
  for (const record of records) {
    if (!record) continue;
    for (const [emailKey, nameKey] of runUserKeys) {
      const email = text(record[emailKey]);
      const rawName = text(record[nameKey]);
      const identity = (email ?? rawName)?.toLowerCase();
      if (identity === undefined) continue;
      const name = nameWithoutEmail(rawName);
      let label = labels.get(identity);
      if (label === undefined) {
        label = name === undefined ? assign.numbered("用户") : assign.named(name);
        labels.set(identity, label);
      }
      hidden ||= email !== undefined || emailPattern.test(rawName ?? "");
      delete record[emailKey];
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
      if (!team && owner) item.displayName = assign.named(`${owner}的个人空间`);
      else if (!team && apiUser) item.displayName = assign.named(`接入用户 ${apiUser}`);
      else item.displayName = assign.numbered(team ? "团队空间" : "个人空间");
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
    shape === "workspace" ? nameWorkspaces(target, showEmail) : !showEmail && hideRunUsers(target);
  return hidden
    ? "邮箱已隐藏，需要时加 --show-email。“用户 N”“个人空间 N”“团队空间 N”这类编号只在本次输出内有效。"
    : undefined;
}
