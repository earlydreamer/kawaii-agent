import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { UNSUPPORTED_HERMES_FEATURE_HINT } from "../../shared/protocol";

export function CapabilityGate({
  enabled,
  mode = "hide",
  children,
}: {
  enabled: boolean;
  mode?: "hide" | "disable";
  children: ReactNode;
}) {
  if (enabled) {
    return children;
  }
  if (mode === "hide") {
    return null;
  }

  return (
    <span title={UNSUPPORTED_HERMES_FEATURE_HINT} style={{ display: "inline-flex" }}>
      {Children.map(children, (child) => {
        if (!isValidElement(child)) {
          return child;
        }
        return cloneElement(child as ReactElement<{ disabled?: boolean; title?: string }>, {
          disabled: true,
          title: UNSUPPORTED_HERMES_FEATURE_HINT,
        });
      })}
    </span>
  );
}
