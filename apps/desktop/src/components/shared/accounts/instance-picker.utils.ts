import {
  DEFAULT_PROFILE_LABEL,
  type HarnessInstance,
} from "../../../../shared/accounts";

/** How an account reads in a menu: "Default", "Personal". */
export function accountName(instance: HarnessInstance): string {
  return instance.isDefault ? DEFAULT_PROFILE_LABEL : instance.label;
}
