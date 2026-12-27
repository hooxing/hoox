// @vitest-environment jsdom
import { act } from "react";
import { describe, it, expect, vi } from "vitest";
import { HttpToolForm } from "./http-tool-form.js";
import { render, button, field, enter, select, settle } from "./testing/admin-component.js";

describe("HTTP 工具表单", () => {
  it("地址拆出路径和查询，切换方法保留固定查询，只提供两种来源", async () => {
    const save = vi.fn(async () => {});
    const root = render(<HttpToolForm draft={undefined} onSave={save} back={() => {}} />);
    const url = field<HTMLInputElement>(root, "接口地址");
    enter(url, "https://api.example.invalid/inventory/{id}?sort_key=created");
    act(() => url.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(url.value).toBe("https://api.example.invalid/inventory/{id}");
    expect([...field<HTMLSelectElement>(root, "来源").options].map((o) => o.value)).toEqual([
      "model",
      "fixed",
    ]);
    expect(field<HTMLInputElement>(root, "固定值").value).toBe("created");
    select(field(root, "请求方法"), "POST");
    enter(field(root, "名称"), "更新目录中的条目");
    enter(field(root, "工具说明"), "更新指定条目的显示属性。");
    expect(root.querySelector("details")?.open).toBe(false);
    act(() => button(root, "保存草稿").click());
    await settle();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        serverName: "inventory",
        sideEffect: "write",
        httpSpec: expect.objectContaining({
          method: "POST",
          parameters: [
            { location: "path", name: "id", source: "model", type: "string", required: true },
            {
              location: "query",
              name: "sort_key",
              type: "string",
              source: "fixed",
              value: "created",
            },
          ],
        }),
      }),
    );
  });
  it("鉴权查询参数提示单独填写，无法保存", async () => {
    const save = vi.fn();
    const root = render(<HttpToolForm draft={undefined} onSave={save} back={() => {}} />);
    enter(field(root, "接口地址"), "https://api.example.invalid/items?api_key=placeholder");
    enter(field(root, "名称"), "查看条目");
    enter(field(root, "工具说明"), "查看指定条目的属性。");
    act(() => button(root, "保存草稿").click());
    await settle();
    expect(root.textContent).toContain("密钥请填在「鉴权」里");
    expect(save).not.toHaveBeenCalled();
  });
});
