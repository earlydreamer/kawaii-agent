import type { ConnectionSummary } from "../../shared/protocol";
import {
  isHermesFeatureEnabled,
  getHermesFeatureSupport,
  UNSUPPORTED_HERMES_FEATURE_HINT,
} from "../../shared/protocol";

export function useCapabilities(connection: ConnectionSummary) {
  const capabilities = connection.capabilities;
  return {
    capabilities,
    isEnabled: (feature: string) => isHermesFeatureEnabled(capabilities, feature),
    support: (feature: string) => getHermesFeatureSupport(capabilities, feature),
    unsupportedHint: UNSUPPORTED_HERMES_FEATURE_HINT,
  };
}
