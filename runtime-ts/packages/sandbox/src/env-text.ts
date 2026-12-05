/**
 * 环境变量文本的裁剪规则：空白或缺失视为未配置。E2B 配置与冒烟读取共用此实现，
 * 避免两处对同一键的空值判断分叉。
 */
export function normalizedOptionalText(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized ? normalized : undefined;
}
