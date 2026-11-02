// Aliases are explicit ASCII handles. NFKC + lower case gives deterministic matching.
export function parseAliases(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 20 || value.some(alias => typeof alias !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/.test(alias))) throw new Error('Use up to 20 aliases containing letters, numbers, underscores or hyphens, without @.');
  const seen = new Set<string>();
  return value.filter(alias => {
    const key = alias.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}
export function mentionedAliases(comment: string): Set<string> {
  // Do not match inside emails, words, longer handles, or another @ token.
  const matches = comment.normalize('NFKC').toLowerCase().matchAll(/(?<![\p{L}\p{N}\p{M}_@.-])@([a-z0-9_][a-z0-9_-]{0,63})(?![\p{L}\p{N}\p{M}_-])/gu);
  return new Set([...matches].map(match => match[1]));
}
