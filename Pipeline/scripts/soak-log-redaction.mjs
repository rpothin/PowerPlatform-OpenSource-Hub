export function redactSoakLog(text, secrets = []) {
  let result = String(text);
  for (const secret of secrets) {
    if (!secret) continue;
    for (const value of [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)]) {
      result = result.replaceAll(value, "[redacted]");
    }
  }
  return result
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|eyJ[\w-]+\.[\w-]+\.[\w-]+|sb_secret_[\w-]+)/g, "[redacted]")
    .replace(/("[\w-]*(?:authorization|apikey|api[_-]?key|service[_-]?role[_-]?key|password|secret|token)"\s*:\s*")(?:\\.|[^"\\])*(")/gi, "$1[redacted]$2")
    .replace(/\b([\w-]*(?:authorization|apikey|api[_-]?key|service[_-]?role[_-]?key|password|secret|token))(\s*[:=]\s*)(?:Bearer\s+|Basic\s+)?[^\s,;]+/gi, "$1$2[redacted]")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi, "$1 [redacted]")
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, "$1[redacted]@");
}
