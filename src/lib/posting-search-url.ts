/**
 * Builds a fixed-host web search URL for a job posting that has no saved link.
 * Returns null when neither title, company, nor place is available.
 */
export function postingSearchUrl(input: {
  title?: string | null;
  company?: string | null;
  place?: string | null;
}): string | null {
  const title = input.title?.trim() ?? "";
  const company = input.company?.trim() ?? "";
  const place = input.place?.trim() ?? "";

  const parts: string[] = [];
  if (title) parts.push(`"${title}"`);
  if (company) parts.push(`"${company}"`);
  if (place) parts.push(place);

  if (parts.length === 0) return null;

  const url = new URL("https://www.google.com/search");
  url.searchParams.set("q", parts.join(" "));
  return url.toString();
}
