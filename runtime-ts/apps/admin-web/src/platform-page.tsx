import { useUiLocale } from "@hoox/ui-theme/locale";
import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { formatTimestamp } from "./format-time.js";

export const PageActionTarget = createContext<HTMLElement | null>(null);

export function PageAction({ children }: { readonly children: ReactNode }) {
  const target = useContext(PageActionTarget);
  return target ? createPortal(children, target) : children;
}

export function PlatformDate({
  value,
  empty = "—",
}: {
  readonly value?: string | null | undefined;
  readonly empty?: string;
}) {
  const { locale } = useUiLocale();
  if (!value) return empty;
  const date = new Date(value);
  return (
    <time dateTime={value} title={formatTimestamp(value, locale)}>
      {Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(locale)}
    </time>
  );
}
