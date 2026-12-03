import {
  formatRepoRef,
  type GitHubIssueDetail as IssueDetail,
} from "../../../../shared/git";

/**
 * What "Create card from issue" fills the New issue form with.
 *
 * The issue's link goes first in the body, so the card still points at its
 * source after somebody rewrites the rest. The body is the issue's own
 * markdown; the comments stay on GitHub.
 */
export function cardPrefill(detail: IssueDetail): {
  title: string;
  body: string;
} {
  const source = `[${formatRepoRef(detail.repo)}#${detail.issue.number}](${detail.issue.url})`;
  const body = detail.body.trim();
  return {
    title: detail.issue.title,
    body: body
      ? `From GitHub issue ${source}\n\n${body}`
      : `From GitHub issue ${source}`,
  };
}
