// 命令行默认不输出终端用户邮箱。只处理后台响应里固定位置的身份字段；对话正文、轨迹事件原样保留。

/** `run` 处理运行记录上的用户字段，`workspace` 处理以邮箱命名的空间。 */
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

function hideRunUsers(data: Fields): boolean {
  const items = Array.isArray(data.items) ? data.items.map(fields) : [];
  const records = [
    fields(data.run),
    fields(fields(data.runTrace)?.run),
    ...items,
    ...items.map((item) => fields(item?.run)),
  ];
  // 同一批输出内，同一个人沿用同一称呼，不同的人称呼不同。
  const labels = new Map<string, string>();
  const used = new Set<string>();
  let unnamed = 0;
  let hidden = false;
  for (const record of records) {
    if (!record) continue;
    const email = text(record.userEmail);
    const name = text(record.userDisplayName);
    const identity = (email ?? name)?.toLowerCase();
    if (identity === undefined) continue;
    let label = labels.get(identity);
    if (label === undefined) {
      if (name === undefined || emailPattern.test(name)) label = `用户 ${++unnamed}`;
      else {
        label = name;
        for (let index = 2; used.has(label); index += 1) label = `${name}（${index}）`;
      }
      labels.set(identity, label);
      used.add(label);
    }
    hidden ||= email !== undefined || (name !== undefined && emailPattern.test(name));
    delete record.userEmail;
    record.userDisplayName = label;
  }
  return hidden;
}

function hideWorkspaceNames(data: Fields): boolean {
  const counts = { personal: 0, team: 0 };
  for (const item of Array.isArray(data.items) ? data.items.map(fields) : []) {
    if (!item || !emailPattern.test(text(item.displayName) ?? "")) continue;
    const kind = item.kind === "team" ? "team" : "personal";
    item.displayName = `${kind === "team" ? "团队" : "个人"}空间 ${++counts[kind]}`;
  }
  return counts.personal + counts.team > 0;
}

/** 原地隐藏邮箱。确有内容被隐藏时返回给调用方看的说明。 */
export function hideEmails(shape: IdentityShape, data: unknown): string | undefined {
  const target = fields(data);
  if (!target) return undefined;
  const hidden = shape === "run" ? hideRunUsers(target) : hideWorkspaceNames(target);
  return hidden
    ? "邮箱已隐藏，需要时加 --show-email。“用户 N”“个人空间 N”“团队空间 N”这类编号只在本次输出内有效。"
    : undefined;
}
