import { useAdminCopy } from "./i18n/copy.js";
import cerebras from "../../../vendor/lobe-provider-icons/cerebras.svg?url";
import claude from "../../../vendor/lobe-provider-icons/claude-color.svg?url";
import cloudflare from "../../../vendor/lobe-provider-icons/cloudflare-color.svg?url";
import deepseek from "../../../vendor/lobe-provider-icons/deepseek-color.svg?url";
import fireworks from "../../../vendor/lobe-provider-icons/fireworks-color.svg?url";
import githubCopilot from "../../../vendor/lobe-provider-icons/githubcopilot.svg?url";
import google from "../../../vendor/lobe-provider-icons/google-color.svg?url";
import groq from "../../../vendor/lobe-provider-icons/groq.svg?url";
import huggingFace from "../../../vendor/lobe-provider-icons/huggingface-color.svg?url";
import kimi from "../../../vendor/lobe-provider-icons/kimi.svg?url";
import ling from "../../../vendor/lobe-provider-icons/ling-color.svg?url";
import minimax from "../../../vendor/lobe-provider-icons/minimax-color.svg?url";
import moonshot from "../../../vendor/lobe-provider-icons/moonshot.svg?url";
import nvidia from "../../../vendor/lobe-provider-icons/nvidia-color.svg?url";
import openai from "../../../vendor/lobe-provider-icons/openai.svg?url";
import opencode from "../../../vendor/lobe-provider-icons/opencode.svg?url";
import openrouter from "../../../vendor/lobe-provider-icons/openrouter.svg?url";
import qwen from "../../../vendor/lobe-provider-icons/qwen-color.svg?url";
import together from "../../../vendor/lobe-provider-icons/together-color.svg?url";
import vercel from "../../../vendor/lobe-provider-icons/vercel.svg?url";
import xai from "../../../vendor/lobe-provider-icons/xai.svg?url";
import xiaomi from "../../../vendor/lobe-provider-icons/xiaomimimo.svg?url";
import zai from "../../../vendor/lobe-provider-icons/zai.svg?url";

const colorIcons: ReadonlyMap<string, string> = new Map([
  ["ant-ling", ling],
  ["anthropic", claude],
  ["cloudflare-ai-gateway", cloudflare],
  ["cloudflare-workers-ai", cloudflare],
  ["deepseek", deepseek],
  ["fireworks", fireworks],
  ["google", google],
  ["huggingface", huggingFace],
  ["minimax", minimax],
  ["minimax-cn", minimax],
  ["nvidia", nvidia],
  ["qwen-token-plan", qwen],
  ["qwen-token-plan-cn", qwen],
  ["together", together],
]);

const monochromeIcons: ReadonlyMap<string, string> = new Map([
  ["cerebras", cerebras],
  ["github-copilot", githubCopilot],
  ["groq", groq],
  ["kimi-coding", kimi],
  ["moonshotai", moonshot],
  ["moonshotai-cn", moonshot],
  ["openai", openai],
  ["opencode", opencode],
  ["opencode-go", opencode],
  ["openrouter", openrouter],
  ["vercel-ai-gateway", vercel],
  ["xai", xai],
  ["xiaomi", xiaomi],
  ["xiaomi-token-plan-ams", xiaomi],
  ["xiaomi-token-plan-cn", xiaomi],
  ["xiaomi-token-plan-sgp", xiaomi],
  ["zai", zai],
  ["zai-coding-cn", zai],
]);

export function ModelProviderIcon({
  providerKey,
  displayName,
  isCustom = false,
  className,
}: {
  readonly providerKey: string;
  readonly displayName: string;
  readonly isCustom?: boolean;
  readonly className: string;
}) {
  const { t } = useAdminCopy();
  const colorIcon = isCustom ? undefined : colorIcons.get(providerKey);
  const monochromeIcon = isCustom ? undefined : monochromeIcons.get(providerKey);

  if (colorIcon !== undefined) {
    return (
      <span className={`${className} mc-provider-icon-color`} aria-hidden="true">
        <img className="mc-provider-icon-image" src={colorIcon} alt="" />
      </span>
    );
  }
  if (monochromeIcon !== undefined) {
    return (
      <span className={`${className} mc-provider-icon-monochrome`} aria-hidden="true">
        <span
          className="mc-provider-icon-image"
          style={{ maskImage: `url("${monochromeIcon}")` }}
        />
      </span>
    );
  }
  const initial = Array.from(displayName.trim())[0] ?? (isCustom ? t("customInitial") : "P");
  return (
    <span className={`${className}${isCustom ? " is-custom" : ""}`} aria-hidden="true">
      {initial.toLocaleUpperCase("en-US")}
    </span>
  );
}
