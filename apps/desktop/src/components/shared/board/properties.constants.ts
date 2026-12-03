/**
 * The value that means "this field is deliberately empty".
 *
 * NOTE: A sentinel, not `""`. An empty string is how a Select says "nothing is
 * selected", so using it for the real choice "this card has no category"
 * renders the trigger blank instead of saying so.
 */
export const NONE = "__none__";

export const PRIORITY_LABEL: Record<string, string> = {
  [NONE]: "No priority",
  high: "High",
  medium: "Medium",
  low: "Low",
};
