import { messages } from "./i18n/index.js";

export function guide(topic: string | undefined): string | undefined {
  const { guideTopics, guideIndex, links } = messages().docs;
  if (topic === undefined)
    return guideIndex(
      Object.entries(guideTopics)
        .map(([name, { title }]) => `  ${name.padEnd(10)} ${title}`)
        .join("\n"),
    );
  if (topic === "all")
    return `${Object.values(guideTopics)
      .map(({ body }) => body)
      .join("\n\n")}\n\n${links}\n`;
  const topics: Readonly<Record<string, { body: string }>> = guideTopics;
  return Object.hasOwn(topics, topic) ? `${topics[topic]?.body}\n` : undefined;
}
