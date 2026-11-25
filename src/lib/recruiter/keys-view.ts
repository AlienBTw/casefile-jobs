import "server-only";

import { APOLLO_KEY, HUNTER_KEY, secretState, type SecretState } from "@/lib/secrets";
import type { SettingsData } from "@/lib/settings";

export type RecruiterKeysView = {
  hunter: SecretState;
  apollo: SecretState;
};

export function recruiterKeysView(settings: Pick<SettingsData, "hunterKeyEnc" | "apolloKeyEnc">): RecruiterKeysView {
  return {
    hunter: secretState(HUNTER_KEY, settings.hunterKeyEnc),
    apollo: secretState(APOLLO_KEY, settings.apolloKeyEnc),
  };
}
