// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { HttpToolForm } from "./http-tool-form.js";
import { button, enter, field, render, select, settle } from "./testing/admin-component.js";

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
  it("可为正文新增对象和字段，再次打开草稿时保留字段定义", async () => {
    const save = vi.fn<Parameters<typeof HttpToolForm>[0]["onSave"]>().mockResolvedValue(undefined);
    const root = render(<HttpToolForm draft={undefined} onSave={save} back={() => {}} />);
    enter(field(root, "名称"), "授信试算");
    enter(field(root, "工具说明"), "计算授信金额。");
    enter(field(root, "接口地址"), "https://lending.example.invalid/estimate");
    act(() => button(root, "添加参数").click());
    expect(
      [...field<HTMLSelectElement>(root, "类型").options].map((option) => option.value),
    ).not.toContain("object");
    select(field(root, "请求方法"), "POST");
    enter(field(root, "参数名"), "data");
    select(field(root, "类型"), "object");
    act(() => button(root, "添加字段").click());
    const nested = root.querySelector(".http-param-children");
    if (!nested) throw new Error("缺少内层参数");
    enter(field(nested, "参数名"), "amount");
    select(field(nested, "类型"), "integer");
    enter(field(nested, "说明"), "申请金额");
    act(() => button(root, "保存草稿").click());
    await settle();
    const settings = save.mock.calls[0]?.[0];
    expect(settings?.httpSpec.parameters).toEqual([
      {
        name: "data",
        location: "body",
        source: "model",
        type: "object",
        required: true,
        fields: [
          { name: "amount", required: true, shape: { type: "integer", description: "申请金额" } },
        ],
      },
    ]);
    if (!settings) throw new Error("草稿未保存");
    const edited = render(
      <HttpToolForm
        draft={{
          ...settings,
          draftId: "http_estimate",
          generation: 0,
          credentialConfigured: false,
          candidateVersionId: "etv_estimate",
        }}
        onSave={save}
        back={() => {}}
      />,
    );
    const reopened = edited.querySelector(".http-param-children");
    if (!reopened) throw new Error("缺少保存的内层参数");
    expect(field(reopened, "参数名").value).toBe("amount");
    expect(field(reopened, "类型").value).toBe("integer");
  });

  it("新建 HTTP 工具默认选中无需鉴权，已保存草稿保持原鉴权方式", () => {
    const fresh = render(<HttpToolForm draft={undefined} onSave={vi.fn()} back={() => {}} />);
    expect(field<HTMLSelectElement>(fresh, "鉴权").value).toBe("none");
    const saved = render(
      <HttpToolForm
        draft={{
          draftId: "http_existing",
          generation: 1,
          displayName: "查询订单",
          serverName: "orders",
          endpoint: "https://api.example.invalid",
          timeoutMs: 10000,
          maxResponseBytes: 65536,
          sideEffect: "read_only",
          credentialConfigured: true,
          candidateVersionId: "etv_orders",
          httpSpec: {
            format: 1,
            method: "GET",
            pathTemplate: "/orders",
            description: "查询订单",
            auth: { kind: "bearer" },
            parameters: [],
            resultPaths: [],
          },
        }}
        onSave={vi.fn()}
        back={() => {}}
      />,
    );
    expect(field<HTMLSelectElement>(saved, "鉴权").value).toBe("bearer");
  });
});
