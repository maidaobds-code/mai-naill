// Customers have no server-side session. Each order/booking a customer creates
// carries a random access token generated in their browser; the browser keeps
// the token and presents it to read or update only its own records.

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

export function isStrongToken(value) {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
}

export function requestTokens(request, header) {
  return new Set(String(request.headers.get(header) || "").split(",").map((value) => value.trim()).filter(isStrongToken).slice(0, 100));
}

export function cleanText(value, max = 500) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
