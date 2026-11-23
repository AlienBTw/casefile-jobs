const EMAIL = /^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+$/;
/** A web address as people write one: a host with a dot and a top-level domain, maybe a path. A city or a phone number isn't one. */
const WEB_ADDRESS = /^(?:https?:\/\/)?(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?:[:/?#]\S*)?$/iu;
const DOMAIN_HOST = /^(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}]{2,}$/iu;

export const PROFILE_LINK_LABEL_MAX = 60;
export const PROFILE_LINK_URL_MAX = 500;
export const MAX_PROFILE_LINKS = 20;

/**
 * What a contact detail opens on a document (#369): an email address writes
 * to it, a web address opens it; anything else (a phone number, a place, an
 * age) stays text.
 */
export function contactHref(item: string): string | null {
  const value = item.trim();
  if (EMAIL.test(value)) return `mailto:${value}`;
  return WEB_ADDRESS.test(value) ? webHref(value) : null;
}

/** The link a resume can open: http(s) only, with "https://" added when it's missing; null for anything else. */
export function webHref(link: string): string | null {
  const value = link.trim();
  if (!value || /\s/.test(value)) return null;
  const withScheme = /^[a-z][a-z\d+.-]*:/i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withScheme);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** A link as a resume shows it: "https://www.example.com/x/" is "example.com/x". */
export function displayLink(link: string): string {
  return link
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/\/+$/, "");
}

/** Server and client validation for a ProfileLink's label. */
export function validateProfileLinkLabel(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const value = raw.trim();
  if (!value) return { ok: false, error: "Add a label such as GitHub, LinkedIn or Portfolio." };
  if (value.length > PROFILE_LINK_LABEL_MAX) {
    return { ok: false, error: `Keep link labels under ${PROFILE_LINK_LABEL_MAX} characters.` };
  }
  return { ok: true, value };
}

/**
 * Server and client validation for a ProfileLink's URL: http/https only
 * (bare domains get https:// when resolved), no spaces or credentials,
 * valid domain host, and length bounded.
 */
export function validateProfileLinkUrl(raw: string): { ok: true; value: string; href: string } | { ok: false; error: string } {
  const value = raw.trim();
  if (!value) {
    return { ok: false, error: "Enter a web address like https://github.com/name or github.com/name." };
  }
  if (value.length > PROFILE_LINK_URL_MAX) {
    return { ok: false, error: `Keep web addresses under ${PROFILE_LINK_URL_MAX} characters.` };
  }
  if (/\s/.test(value)) {
    return { ok: false, error: "Remove spaces from the web address, e.g. https://github.com/name." };
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(value) && !/^https?:\/\//i.test(value)) {
    return { ok: false, error: "Only http:// and https:// web addresses work here, like https://github.com/name." };
  }
  const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withScheme);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
      return { ok: false, error: "Enter a valid web address without a username or password." };
    }
    if (!DOMAIN_HOST.test(url.hostname)) {
      return { ok: false, error: "Enter a valid web address with a domain, like github.com/name or https://example.com." };
    }
    return { ok: true, value, href: url.href };
  } catch {
    return { ok: false, error: "Enter a valid web address with a domain, like github.com/name or https://example.com." };
  }
}
