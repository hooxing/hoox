import { createTeamInvitationMailSender } from "@hoox/identity";
import type { IdentityConfigurationRepository } from "@hoox/persistence/admin";
import type { ApiPersistenceRuntime } from "@hoox/persistence/postgres";
import type { FastifyInstance } from "fastify";
import type { ApiDependencies } from "./dependencies.js";

export function createTeamInvitationMail(input: {
  readonly persistence: Pick<ApiPersistenceRuntime, "teamInvitations" | "teamInvitationMailOutbox">;
  readonly configurations: IdentityConfigurationRepository;
  readonly secret: string;
  readonly publicOrigin: string | undefined;
}) {
  const { teamInvitations, teamInvitationMailOutbox } = input.persistence;
  if (!teamInvitations || !teamInvitationMailOutbox) return undefined;
  const loadSender = async () => {
    if (input.publicOrigin === undefined) return undefined;
    try {
      const configured = await input.configurations.read(input.secret);
      return configured === undefined
        ? undefined
        : createTeamInvitationMailSender({ ...configured, publicOrigin: input.publicOrigin });
    } catch {
      // 配置不可读、密钥不匹配都按不可用处理，不泄漏身份配置或 SMTP 机密。
      return undefined;
    }
  };
  const dependencies: NonNullable<ApiDependencies["teamEmailInvitations"]> = {
    repository: teamInvitations,
    configured: async () => (await loadSender()) !== undefined,
  };
  return {
    dependencies,
    start(app: FastifyInstance) {
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let active: Promise<void> = Promise.resolve();
      const schedule = (delayMs: number) => {
        if (stopped) return;
        timer = setTimeout(() => {
          active = teamInvitationMailOutbox.deliverOne(loadSender).then(
            (worked) => schedule(worked ? 200 : 5_000),
            () => {
              app.log.warn("团队邀请投递本轮未完成");
              schedule(10_000);
            },
          );
        }, delayMs).unref();
      };
      app.addHook("onClose", async () => {
        stopped = true;
        clearTimeout(timer);
        await active;
      });
      app.addHook("onReady", async () => schedule(1_000));
    },
  };
}
