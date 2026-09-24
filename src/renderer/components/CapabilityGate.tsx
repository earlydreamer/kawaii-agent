import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { UNKNOWN_HERMES_FEATURE_HINT, UNSUPPORTED_HERMES_FEATURE_HINT, type HermesFeatureSupport } from "../../shared/protocol";

export function CapabilityGate({
  enabled,
  support,
  mode = "hide",
  children,
}: {
  enabled?: boolean;
  support?: HermesFeatureSupport;
  mode?: "hide" | "disable";
  children: ReactNode;
}) {
  const state = support ?? (enabled === true ? "supported" : enabled === false ? "unsupported" : "unknown");
  if (state === "supported") {
    return children;
  }
  if (mode === "hide" && state === "unsupported") {
    return null;
  }

  const hint = state === "unsupported" ? UNSUPPORTED_HERMES_FEATURE_HINT : UNKNOWN_HERMES_FEATURE_HINT;
  return (
    <span title={hint} style={{ display: "inline-flex" }}>
      {Children.map(children, (child) => {
        if (!isValidElement(child)) {
          return child;
        }
        return cloneElement(child as ReactElement<{ disabled?: boolean; title?: string }>, {
          disabled: true,
          title: hint,
        });
      })}
    </span>
  );
}
