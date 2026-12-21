// Spam guards shared by the contact form (client) and /api/contact (server).
// Keep this module free of secrets: it is bundled into the browser.

/** Turnstile `action` the contact widget sends; the server rejects tokens minted for any other action. */
export const CONTACT_TURNSTILE_ACTION = "contact";

/** Turnstile tokens are at most 2048 characters. */
export const TURNSTILE_TOKEN_MAX_LENGTH = 2048;

// TLDs that show up in spam. A list instead of "any word after a dot" so that
// initials such as "K.Hatanaka" or "Dr.Smith" are still accepted as names.
const SPAM_TLDS = [
  "com", "net", "org", "info", "biz", "io", "co", "jp", "ru", "cn", "su", "ua",
  "kr", "tw", "hk", "in", "us", "uk", "eu", "de", "fr", "nl", "pl", "br",
  "xyz", "top", "site", "online", "shop", "store", "app", "dev", "me", "ai",
  "link", "click", "club", "live", "pro", "vip", "win", "bid", "work", "life",
  "tv", "ws", "cc", "to", "ly", "gl", "tk", "ml", "ga", "cf", "gq", "icu",
  "buzz", "fun", "space", "website", "tech", "today", "loan", "porn", "sex",
];

const URL_PATTERNS = [
  // any scheme: http://, https://, ftp://, …
  /[a-z][a-z0-9+.-]*:\/\//i,
  /\bwww\./i,
  // bare domains such as example.com, bit.ly/xyz, 例え.jp
  new RegExp(`[\\p{L}\\p{N}-]+\\.(?:${SPAM_TLDS.join("|")})(?![\\p{L}\\p{N}-])`, "iu"),
];

/**
 * True when the text looks like it carries a URL or a domain name.
 * NFKC folds full-width forms first, so "ｈｔｔｐｓ：／／" and "ｅｘａｍｐｌｅ．ｃｏｍ" are caught too.
 */
export function containsUrl(value: string): boolean {
  const normalized = value.normalize("NFKC");
  return URL_PATTERNS.some((pattern) => pattern.test(normalized));
}
