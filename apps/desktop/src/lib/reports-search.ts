/**
 * Reads `?section=` on a project's Reports page and Settings › Reports
 * (PD-13): which one section is shown, so a reload keeps it. Cost when
 * absent or unknown.
 */
export const REPORT_SECTIONS = ["cost", "tokens", "quota", "code"] as const;
export type ReportSectionKey = (typeof REPORT_SECTIONS)[number];
export const DEFAULT_REPORT_SECTION: ReportSectionKey = "cost";

export function reportsSearch(search: Record<string, unknown>): {
  section?: ReportSectionKey;
} {
  return REPORT_SECTIONS.includes(search.section as ReportSectionKey)
    ? { section: search.section as ReportSectionKey }
    : {};
}
