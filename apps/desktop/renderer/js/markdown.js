/**
 * Code Agent — Safe Markdown & Lightweight Syntax Highlighter
 */
(function (global) {
  const CA = (global.CodeAgent = global.CodeAgent || {});

  const KEYWORDS = new Set([
    "const", "let", "var", "function", "return", "if", "else", "for", "while",
    "switch", "case", "break", "continue", "import", "export", "from", "default",
    "class", "extends", "new", "try", "catch", "finally", "throw", "async", "await",
    "typeof", "instanceof", "in", "of", "true", "false", "null", "undefined",
    "interface", "type", "enum", "implements", "public", "private", "readonly",
    "def", "elif", "pass", "lambda", "with", "as", "yield", "None", "True", "False",
    "pub", "fn", "struct", "impl", "match", "use", "mod", "crate", "mut",
  ]);

  CA.highlightCode = (code) => {
    const escaped = CA.escapeHtml(code);
    // Tokenize comments, strings, numbers, and identifiers safely on escaped text
    return escaped.replace(
      /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*)|(&quot;(?:\\.|[^&])*?&quot;|&#39;(?:\\.|[^&])*?&#39;|`[^`]*`)|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b/g,
      (match, comment, str, num, ident) => {
        if (comment) return `<span class="tok-com">${comment}</span>`;
        if (str) return `<span class="tok-str">${str}</span>`;
        if (num) return `<span class="tok-num">${num}</span>`;
        if (ident) {
          if (KEYWORDS.has(ident)) return `<span class="tok-kw">${ident}</span>`;
          if (/^[A-Z]/.test(ident)) return `<span class="tok-type">${ident}</span>`;
          return ident;
        }
        return match;
      },
    );
  };

  function isLikelyFilePath(val) {
    if (!val || /\s/.test(val) || /^https?:\/\//i.test(val)) return false;
    if (!/^[A-Za-z0-9_./@-]+\.[A-Za-z0-9]{1,8}$/.test(val)) return false;
    if (typeof CA.isKnownWorkspaceFile === "function") {
      return CA.isKnownWorkspaceFile(val);
    }
    return true;
  }

  function renderInline(text) {
    let out = CA.escapeHtml(text);
    // Markdown links to local files: [label](file:///path) or [label](relative/path)
    out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, href) => {
      if (/^https?:\/\//i.test(href)) return m;
      const cleanPath = href.replace(/^file:\/\//i, "").replace(/#L\d+(?:-L?\d+)?$/, "");
      if (!cleanPath) return m;
      return `<button type="button" class="inline-code chat-file-link" data-open-file="${cleanPath}" title="Open in Editor / Split View">${label}</button>`;
    });
    // Inline code (clickable when it looks like a file path)
    out = out.replace(/`([^`]+)`/g, (_, code) =>
      isLikelyFilePath(code)
        ? `<button type="button" class="inline-code chat-file-link" data-open-file="${code}" title="Open in Editor / Split View">${code}</button>`
        : `<code class="inline-code">${code}</code>`,
    );
    // Bold
    out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    // Italic
    out = out.replace(/(^|\s)\*([^*]+)\*(?=\s|$|[.,!?:;])/g, "$1<em>$2</em>");
    return out;
  }

  function renderTextSegment(text) {
    const lines = text.split("\n");
    const html = [];
    let inUl = false;
    let inOl = false;

    const closeLists = () => {
      if (inUl) {
        html.push("</ul>");
        inUl = false;
      }
      if (inOl) {
        html.push("</ol>");
        inOl = false;
      }
    };

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        closeLists();
        continue;
      }
      const h3 = trimmed.match(/^###\s+(.+)$/);
      if (h3) {
        closeLists();
        html.push(`<h3>${renderInline(h3[1])}</h3>`);
        continue;
      }
      const h2 = trimmed.match(/^##\s+(.+)$/);
      if (h2) {
        closeLists();
        html.push(`<h2>${renderInline(h2[1])}</h2>`);
        continue;
      }
      const h1 = trimmed.match(/^#\s+(.+)$/);
      if (h1) {
        closeLists();
        html.push(`<h1>${renderInline(h1[1])}</h1>`);
        continue;
      }
      const ul = trimmed.match(/^[-*]\s+(.+)$/);
      if (ul) {
        if (inOl) {
          html.push("</ol>");
          inOl = false;
        }
        if (!inUl) {
          html.push("<ul>");
          inUl = true;
        }
        html.push(`<li>${renderInline(ul[1])}</li>`);
        continue;
      }
      const ol = trimmed.match(/^\d+\.\s+(.+)$/);
      if (ol) {
        if (inUl) {
          html.push("</ul>");
          inUl = false;
        }
        if (!inOl) {
          html.push("<ol>");
          inOl = true;
        }
        html.push(`<li>${renderInline(ol[1])}</li>`);
        continue;
      }
      closeLists();
      html.push(`<p>${renderInline(line)}</p>`);
    }
    closeLists();
    return html.join("");
  }

  CA.renderMarkdown = (text, blockIdPrefix = "cb") => {
    const raw = String(text ?? "");
    const parts = raw.split("```");
    const blocks = [];
    let html = "";

    for (let i = 0; i < parts.length; i += 1) {
      if (i % 2 === 0) {
        html += renderTextSegment(parts[i]);
      } else {
        const segment = parts[i];
        const nlIdx = segment.indexOf("\n");
        let lang = "text";
        let code = segment;
        if (nlIdx !== -1) {
          const firstLine = segment.slice(0, nlIdx).trim();
          if (/^[a-zA-Z0-9_+-]{1,24}$/.test(firstLine)) {
            lang = firstLine;
            code = segment.slice(nlIdx + 1);
          }
        }
        const blockId = `${blockIdPrefix}-${i}`;
        blocks.push({ id: blockId, lang, code });
        html += `
          <div class="code-block" data-code-id="${CA.escapeHtml(blockId)}">
            <div class="code-block-header">
              <span class="mono">${CA.escapeHtml(lang)}</span>
              <div class="code-block-actions">
                <button type="button" class="msg-action-btn" data-action="copy-code" data-code-id="${CA.escapeHtml(blockId)}">Copy</button>
                <button type="button" class="msg-action-btn" data-action="open-code" data-code-id="${CA.escapeHtml(blockId)}">Open in Editor</button>
              </div>
            </div>
            <pre><code>${CA.highlightCode(code)}</code></pre>
          </div>
        `;
      }
    }

    return { html: `<div class="md-content">${html}</div>`, blocks };
  };
})(window);
