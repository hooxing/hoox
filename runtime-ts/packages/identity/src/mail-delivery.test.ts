import { beforeEach, describe, expect, it, vi } from "vitest";

const smtp = vi.hoisted(() => ({
  createTransport: vi.fn(),
  sendMail: vi.fn<(message: { to: string }) => Promise<{ accepted: string[] }>>(),
}));
vi.mock("nodemailer", () => ({
  createTransport: (options: unknown) => {
    smtp.createTransport(options);
    return { sendMail: smtp.sendMail };
  },
}));

import { emptyIdentityConfiguration } from "./index.js";
import { createTeamInvitationMailSender, normalizeTeamInvitationEmail } from "./mail-delivery.js";

const config = {
  configuration: {
    ...emptyIdentityConfiguration(true),
    smtpHost: "smtp.example.invalid",
    smtpPort: 587,
    smtpSecure: false,
    smtpUsername: "mailer@example.invalid",
    emailFromAddress: "no-reply@example.invalid",
  },
  secrets: { providerSecrets: {}, smtpPassword: "synthetic-smtp-password" },
  publicOrigin: "https://app.example.invalid",
};
const invitation = {
  recipient: " Buyer@EXAMPLE.INVALID ",
  teamName: "采购团队\r\n主题注入文本",
  inviterName: "小何",
  token: "a".repeat(42) + "A",
};

beforeEach(() => {
  smtp.createTransport.mockClear();
  smtp.sendMail.mockReset().mockImplementation(async ({ to }) => ({ accepted: [to] }));
});

describe("团队邀请邮件", () => {
  it("复用强制 TLS 的 SMTP；不依赖 OTP 开关，只通过可信 HTTPS 片段传递令牌", async () => {
    expect(config.configuration.emailVerificationEnabled).toBe(false);
    const sender = createTeamInvitationMailSender(config);
    expect(sender).toBeDefined();
    await expect(sender?.send(invitation)).resolves.toBe("sent");
    expect(smtp.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        requireTLS: true,
        secure: false,
        tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
      }),
    );
    expect(smtp.sendMail).toHaveBeenCalledWith({
      from: { name: "Hoox", address: "no-reply@example.invalid" },
      to: "buyer@example.invalid",
      subject: "Hoox 团队邀请",
      text: expect.stringContaining(`https://app.example.invalid/join#invite=${invitation.token}`),
    });
    expect(smtp.sendMail.mock.calls[0]?.[0]).not.toHaveProperty("html");
  });

  it("缺少 SMTP 密码或可信 origin 时不就绪，拒绝多个地址与不规范令牌", async () => {
    expect(createTeamInvitationMailSender({ ...config, secrets: { providerSecrets: {} } })).toBe(
      undefined,
    );
    for (const origin of [undefined, "http://localhost", "https://app.example.invalid/path"]) {
      expect(createTeamInvitationMailSender({ ...config, publicOrigin: origin })).toBe(undefined);
    }
    expect(smtp.createTransport).not.toHaveBeenCalled();
    expect(normalizeTeamInvitationEmail("a@example.invalid,b@example.invalid")).toBeUndefined();
    expect(
      normalizeTeamInvitationEmail("a@example.invalid\r\ncc:b@example.invalid"),
    ).toBeUndefined();
    await expect(
      createTeamInvitationMailSender(config)?.send({ ...invitation, token: "short" }),
    ).resolves.toBe("failed");
    expect(smtp.sendMail).not.toHaveBeenCalled();
  });

  it("确定拒绝和未知投递区分，且不传播 SMTP 错误中的凭据或令牌", async () => {
    const sender = createTeamInvitationMailSender(config);
    smtp.sendMail.mockRejectedValueOnce(
      Object.assign(new Error("synthetic payload from SMTP"), { responseCode: 550 }),
    );
    await expect(sender?.send(invitation)).resolves.toBe("failed");
    smtp.sendMail.mockRejectedValueOnce(new Error("synthetic socket error after DATA"));
    await expect(sender?.send(invitation)).resolves.toBe("unknown");
    expect(smtp.sendMail).toHaveBeenCalledTimes(2);
  });
});
