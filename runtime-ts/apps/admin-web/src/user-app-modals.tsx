import { Alert, Modal } from "antd";

export function RebindUserAppModal({
  open,
  currentAgentName,
  currentAgentRevision,
  targetAgentName,
  targetAgentRevision,
  confirmLoading,
  error,
  onConfirm,
  onCancel,
}: {
  readonly open: boolean;
  readonly currentAgentName: string;
  readonly currentAgentRevision?: number | undefined;
  readonly targetAgentName: string;
  readonly targetAgentRevision?: number | undefined;
  readonly confirmLoading: boolean;
  readonly error?: string | undefined;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  return (
    <Modal
      open={open}
      destroyOnHidden
      title="确认更换用户端绑定的 Agent？"
      okText={`确认切换为「${targetAgentName}」`}
      cancelText="取消"
      confirmLoading={confirmLoading}
      onOk={onConfirm}
      onCancel={() => {
        if (!confirmLoading) onCancel();
      }}
    >
      <div className="user-app-modal-body">
        <Alert
          type="info"
          showIcon
          title="即将切换用户端（/app）的唯一绑定 Agent"
          description={
            <span>
              <strong>{currentAgentName}</strong>
              {currentAgentRevision !== undefined ? `（第 ${currentAgentRevision} 版）` : ""}
              {" → "}
              <strong>{targetAgentName}</strong>
              {targetAgentRevision !== undefined ? `（第 ${targetAgentRevision} 版）` : ""}
            </span>
          }
        />
        <ul className="user-app-impact-list">
          <li>
            <strong>所有对话（含老对话）都跟随新 Agent：</strong>
            用户新建对话或打开历史对话继续发送消息时，都会直接由「{targetAgentName}」回复。
          </li>
          <li>
            <strong>聊天记录完整保留作为上下文：</strong>
            历史消息保留并交给新 Agent；旧 Agent
            的工具调用记录会自动转为普通文字，若超出新模型上下文长度将自动压缩交接。
          </li>
          <li>
            <strong>旧运行状态作废且不打扰用户：</strong>旧 Agent
            尚未完成的工具调用与运行中状态将作废；界面上不会向终端用户弹出“已更换助手”提示，欢迎页将更新为新
            Agent 的简介与推荐问题。
          </li>
        </ul>
        {error && <Alert type="error" showIcon title={error} />}
      </div>
    </Modal>
  );
}

export function DisableUserAppModal({
  open,
  currentAgentName,
  confirmLoading,
  error,
  onConfirm,
  onCancel,
}: {
  readonly open: boolean;
  readonly currentAgentName: string;
  readonly confirmLoading: boolean;
  readonly error?: string | undefined;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  return (
    <Modal
      open={open}
      destroyOnHidden
      title="确认关闭自带用户端？"
      okText="确认关闭用户端"
      cancelText="保持开启"
      okButtonProps={{ danger: true }}
      confirmLoading={confirmLoading}
      onOk={onConfirm}
      onCancel={() => {
        if (!confirmLoading) onCancel();
      }}
    >
      <div className="user-app-modal-body">
        <Alert
          type="warning"
          showIcon
          title="关闭后，用户端页面（/app）与产品介绍首页（/）将直接返回 HTTP 404"
          description="适用于通过公开 API 自建前端、不需要对外开放 Hoox 自带网页的场景。"
        />
        <ul className="user-app-impact-list">
          <li>
            <strong>用户端与首页不可访问：</strong>
            <code>/app</code> 与根路径 <code>/</code> 及全部用户端公开页面立即返回 404。
          </li>
          <li>
            <strong>后台与 API 完全不受影响：</strong>
            管理后台（<code>/admin</code>）可继续独立登录使用；所有 API Key 调用公开 API（
            <code>/v1/threads</code> 等）继续正常执行。
          </li>
          <li>
            <strong>配置与历史数据保留：</strong>
            当前绑定关系（{currentAgentName}
            ）、历史对话、团队空间与品牌设置都会保留，随时可重新开启。
          </li>
        </ul>
        {error && <Alert type="error" showIcon title={error} />}
      </div>
    </Modal>
  );
}
