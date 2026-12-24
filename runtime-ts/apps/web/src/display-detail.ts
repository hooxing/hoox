import { useCallback, useEffect, useState } from "react";
import type { DisplayPreferences } from "./api.js";

export type DisplayDetail = DisplayPreferences["displayDetail"];

export interface DisplayPreferencesApi {
  getDisplayPreferences(): Promise<DisplayPreferences>;
  updateDisplayPreferences(input: DisplayPreferences): Promise<DisplayPreferences>;
}

/** 读不到账号设置（接口未部署、个性化关闭或读取失败）时使用的档位。 */
export const DEFAULT_DISPLAY_DETAIL: DisplayDetail = "milestones";

export const DISPLAY_DETAILS: readonly DisplayDetail[] = ["detailed", "milestones", "result"];

export function displayDetailOf(value: DisplayPreferences | undefined): DisplayDetail {
  const detail = value?.displayDetail;
  return detail !== undefined && DISPLAY_DETAILS.includes(detail) ? detail : DEFAULT_DISPLAY_DETAIL;
}

/** 账号级展示档位；api 省略表示个性化已关闭，固定使用默认档。 */
export function useDisplayDetail(api: DisplayPreferencesApi | undefined, accountId: string) {
  const [stored, setStored] = useState<{ accountId: string; value: DisplayDetail }>();
  const apply = useCallback((value: DisplayDetail) => setStored({ accountId, value }), [accountId]);
  useEffect(() => {
    let stopped = false;
    void api?.getDisplayPreferences().then(
      (value) => {
        if (!stopped) apply(displayDetailOf(value));
      },
      // 读取失败时静默使用默认档，不打断对话。
      () => {},
    );
    return () => {
      stopped = true;
    };
  }, [api, apply]);
  return {
    value:
      api !== undefined && stored?.accountId === accountId ? stored.value : DEFAULT_DISPLAY_DETAIL,
    apply,
  };
}
