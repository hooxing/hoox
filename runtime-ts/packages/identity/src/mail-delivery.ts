import { createTransport } from "nodemailer";
import type { IdentityConfiguration, IdentityConfigurationSecrets } from "./index.js";

export type IdentityMailDelivery = "sent" | "failed" | "unknown";

interface IdentityMailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
}

export function createIdentitySmtpSender(
  configuration: IdentityConfiguration,
  secrets: IdentityConfigurationSecrets,
): ((message: IdentityMailMessage) => Promise<IdentityMailDelivery>) | undefined {
  const { emailFromAddress, emailFromName, smtpHost, smtpPort, smtpSecure, smtpUsername } =
    configuration;
  const { smtpPassword } = secrets;
  if (!emailFromAddress || !smtpHost || !smtpUsername || !smtpPassword) return undefined;
  const transport = createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpSecure,
    requireTLS: !smtpSecure,
    auth: { user: smtpUsername, pass: smtpPassword },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 20_000,
    tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
  });
  return async (message) => {
    try {
      const result = await transport.sendMail({
        ...message,
        from: { address: emailFromAddress, name: emailFromName ?? "Hoox" },
      });
      return result.accepted.length > 0 ? "sent" : "failed";
    } catch (error) {
      // 连接中断可能发生在 SMTP 已接受之后；未知结果不可自动重发，也不传播服务端原始诊断。
      return error instanceof Error &&
        "responseCode" in error &&
        typeof error.responseCode === "number" &&
        error.responseCode >= 400 &&
        error.responseCode < 600
        ? "failed"
        : "unknown";
    }
  };
}

export function normalizeTeamInvitationEmail(value: string): string | undefined {
  const normalized = value.trim().toLocaleLowerCase("en-US");
  const at = normalized.lastIndexOf("@");
  if (at < 1 || at > 64 || normalized.length > 254) return undefined;
  const local = normalized.slice(0, at);
  const domain = normalized.slice(at + 1);
  if (
    !/^[a-z0-9!#$%&'*+\/=?^_`{|}~.-]+$/u.test(local) ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..") ||
    !domain.includes(".") ||
    domain.split(".").some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))
  ) {
    return undefined;
  }
  return normalized;
}

export interface TeamInvitationMailSender {
  send(input: {
    readonly recipient: string;
    readonly teamName: string;
    readonly inviterName: string;
    readonly token: string;
  }): Promise<IdentityMailDelivery>;
}

/** 仅使用部署配置的 HTTPS origin；SMTP 配齐不表示连通或确认送达。 */
export function createTeamInvitationMailSender(input: {
  readonly configuration: IdentityConfiguration;
  readonly secrets: IdentityConfigurationSecrets;
  readonly publicOrigin: string | undefined;
}): TeamInvitationMailSender | undefined {
  const origin = readTeamInvitationPublicOrigin(input.publicOrigin);
  if (origin === undefined) return undefined;
  const send = createIdentitySmtpSender(input.configuration, input.secrets);
  if (send === undefined) return undefined;
  return Object.freeze({
    async send(message: Parameters<TeamInvitationMailSender["send"]>[0]) {
      const to = normalizeTeamInvitationEmail(message.recipient);
      if (!to || !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u.test(message.token)) return "failed";
      const link = new URL("/join", origin);
      link.hash = `invite=${message.token}`;
      return send({
        to,
        subject: "Hoox 团队邀请",
        text: `${singleLine(message.inviterName)} 邀请你加入团队「${singleLine(message.teamName)}」。\n\n请打开此链接确认加入：${link.href}\n\n邀请有效期为 7 天。若非本人预期，请忽略此邮件。`,
      });
    },
  });
}

function singleLine(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ");
}

export function readTeamInvitationPublicOrigin(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === ""
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
}
