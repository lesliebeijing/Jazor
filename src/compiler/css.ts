/**
 * Deterministic short hash for scoped CSS attribute (`data-jz-xxxxxx`).
 */
export function hashString(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).slice(0, 6).padStart(6, '0');
}

export function createScopeId(filename: string): string {
  return `data-jz-${hashString(filename)}`;
}

/**
 * Scopes CSS selectors by attaching `[data-jz-xxxxxx]` to the rightmost compound
 * selector segment before pseudo-elements / pseudo-classes.
 * Supports `@media`, `@supports`, `@keyframes` (left untouched), and `:global(...)`.
 */
export function scopeCss(css: string, scopeAttr: string): string {
  const attr = `[${scopeAttr}]`;
  let i = 0;
  const len = css.length;

  function skipWsAndComments(): string {
    let out = '';
    while (i < len) {
      if (/\s/.test(css[i])) {
        out += css[i++];
      } else if (css[i] === '/' && css[i + 1] === '*') {
        const start = i;
        i += 2;
        while (i < len && !(css[i] === '*' && css[i + 1] === '/')) i++;
        if (i < len) i += 2;
        out += css.slice(start, i);
      } else {
        break;
      }
    }
    return out;
  }

  function readBalancedBlock(): string {
    let depth = 0;
    const start = i;
    while (i < len) {
      const ch = css[i];
      if (ch === '"' || ch === "'") {
        const q = ch;
        i++;
        while (i < len && css[i] !== q) {
          if (css[i] === '\\') i++;
          i++;
        }
        if (i < len) i++;
        continue;
      }
      if (ch === '/' && css[i + 1] === '*') {
        i += 2;
        while (i < len && !(css[i] === '*' && css[i + 1] === '/')) i++;
        if (i < len) i += 2;
        continue;
      }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          i++;
          break;
        }
      }
      i++;
    }
    return css.slice(start, i);
  }

  function scopeSingleSelector(sel: string): string {
    const trimmed = sel.trim();
    if (!trimmed) return sel;

    // Support :global(...) escape hatch
    if (trimmed.includes(':global(')) {
      return trimmed.replace(/:global\(([^)]+)\)/g, '$1');
    }

    // Keep :root, html, body unscoped if standalone
    if (/^(:root|html|body)$/.test(trimmed)) return trimmed;

    // Insert [data-jz-xxx] before trailing pseudo-element (::before) or pseudo-class (:hover)
    // of the final simple selector segment
    const match = trimmed.match(/^(.*?)((?:::[a-zA-Z-]+|:[a-zA-Z-]+(?:\([^)]*\))?)*)$/);
    if (!match) return `${trimmed}${attr}`;
    const [, base, pseudos] = match;
    if (!base.trim()) return `${attr}${pseudos}`;
    return `${base}${attr}${pseudos}`;
  }

  function scopeSelectorList(selectorList: string): string {
    // Split on top-level commas (outside parentheses/brackets)
    const parts: string[] = [];
    let current = '';
    let paren = 0;
    let bracket = 0;
    for (let k = 0; k < selectorList.length; k++) {
      const ch = selectorList[k];
      if (ch === '(') paren++;
      else if (ch === ')') paren--;
      else if (ch === '[') bracket++;
      else if (ch === ']') bracket--;
      if (ch === ',' && paren === 0 && bracket === 0) {
        parts.push(scopeSingleSelector(current));
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) parts.push(scopeSingleSelector(current));
    return parts.join(', ');
  }

  function processRules(endAtBrace: boolean): string {
    let out = '';
    while (i < len) {
      out += skipWsAndComments();
      if (i >= len) break;
      if (endAtBrace && css[i] === '}') {
        i++;
        out += '}';
        break;
      }

      if (css[i] === '@') {
        const atStart = i;
        while (i < len && css[i] !== '{' && css[i] !== ';') i++;
        const header = css.slice(atStart, i);
        if (i < len && css[i] === ';') {
          i++;
          out += header + ';';
        } else if (i < len && css[i] === '{') {
          const lower = header.trim().toLowerCase();
          if (lower.startsWith('@media') || lower.startsWith('@supports') || lower.startsWith('@layer') || lower.startsWith('@container')) {
            i++; // consume '{'
            out += header + '{' + processRules(true);
          } else {
            // @keyframes, @font-face, etc. — do not scope inner selectors
            out += header + readBalancedBlock();
          }
        }
        continue;
      }

      const selStart = i;
      while (i < len && css[i] !== '{' && css[i] !== '}') i++;
      if (i >= len || css[i] === '}') {
        out += css.slice(selStart, i);
        if (endAtBrace && css[i] === '}') {
          i++;
          out += '}';
        }
        break;
      }

      const selector = css.slice(selStart, i);
      const block = readBalancedBlock();
      out += scopeSelectorList(selector) + ' ' + block;
    }
    return out;
  }

  return processRules(false);
}
