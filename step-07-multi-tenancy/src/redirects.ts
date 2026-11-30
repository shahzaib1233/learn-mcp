// Which redirect addresses an AI app may register. After sign-in, the browser is sent
// back to one of these with a one-time code, so an attacker who could register their
// own address would receive that code. We only allow the apps this bootcamp connects.

const ALLOWED_HOST_SUFFIXES = ["claude.ai", "claude.com", "chatgpt.com", "openai.com"];
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

export function isAllowedRedirectUri(value: string): boolean {
  let uri: URL;
  try {
    uri = new URL(value);
  } catch {
    return false;
  }
  if (uri.username || uri.password || uri.hash) return false;
  // Tools running on the learner's own computer (such as the MCP Inspector).
  if (LOCAL_HOSTS.includes(uri.hostname)) return uri.protocol === "http:" || uri.protocol === "https:";
  if (uri.protocol !== "https:") return false;
  return ALLOWED_HOST_SUFFIXES.some((host) => uri.hostname === host || uri.hostname.endsWith(`.${host}`));
}
