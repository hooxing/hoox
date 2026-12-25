# Hoox CLI

`hoox` validates, uploads and exports Agent configuration through the Hoox Admin API, and covers publishing, trial runs, evaluations and run diagnostics. Requires Node.js 20 or later. Help, guides and errors are in English or Chinese, following `HOOX_LANG` or your system locale.

```sh
npm install -g @hooxing/hoox-cli
hoox login https://control.example.invalid
hoox guide
```

`hoox logout` revokes the saved credential and deletes it from your machine.

[CLI guide](https://github.com/hooxing/hoox/blob/main/docs/reference/cli.en.md)

## 中文

`hoox` 通过后台控制 API 校验、上传和导出 Agent 配置，并支持发布、试跑、评测和运行诊断。需要 Node.js 20 或更高版本。

```sh
npm install -g @hooxing/hoox-cli
hoox --version
hoox login https://control.example.invalid
hoox auth status --json
hoox --help
hoox guide
```

在浏览器核对终端显示的授权码和权限。CLI 保存最近登录的后台地址。登录过多个部署时，用 `hoox use <后台地址>` 选择部署。用 `hoox logout` 撤销当前部署的登录凭据并从本机删除。

[源码构建、命令与权限参考](https://github.com/hooxing/hoox/blob/main/docs/reference/cli.md)
