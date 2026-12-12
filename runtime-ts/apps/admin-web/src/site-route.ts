const rootMounted =
  typeof document !== "undefined" &&
  document.head.querySelector<HTMLMetaElement>('meta[name="hoox-root-mount"]')?.content === "1";

export const adminBasePath = rootMounted ? "/" : import.meta.env.BASE_URL;
export const adminSignInPath = rootMounted || adminBasePath !== "/" ? adminBasePath : "/admin/";

export function publicSiteHref(): string {
  const origin =
    typeof document !== "undefined" &&
    document.head.querySelector<HTMLMetaElement>('meta[name="hoox-public-origin"]')?.content;
  return origin ? `${origin}/` : "/";
}

export function resolvePublicApiOrigin(): string {
  const origin = typeof window !== "undefined" ? window.location?.origin : undefined;
  if (origin && /^https?:\/\/[^/\s]+$/iu.test(origin)) {
    return `${origin}/api`;
  }
  return "https://your-hoox.example/api";
}
