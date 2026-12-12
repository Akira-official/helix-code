import React from "react";

/* ------------------------------------------------------------------ */
/* A small, deliberate markdown renderer.                              */
/* We render what an engineering assistant actually emits — prose,      */
/* lists, tables, code — and nothing else, so the output stays typeset  */
/* rather than "web page".                                             */
/* ------------------------------------------------------------------ */

const KEYWORDS =
  /\b(const|let|var|function|return|if|else|for|while|class|extends|new|import|from|export|default|async|await|try|catch|finally|throw|typeof|instanceof|interface|type|enum|public|private|readonly|implements|as|in|of|do|switch|case|break|continue|yield|static|super|this|null|undefined|true|false|void|never|any|string|number|boolean|def|elif|lambda|None|True|False|fn|pub|impl|struct|match|use|mut)\b/;

type Tok = { t: string; c?: string };

function tokenize(code: string, lang: string): Tok[] {
  const out: Tok[] = [];
  const isShell = /^(sh|bash|shell|zsh|console|powershell|ps1)$/.test(lang);
  const lineComment = isShell || /^(py|python|yaml|yml|toml|rb)$/.test(lang) ? "#" : "//";
  let i = 0;
  let buf = "";
  const flush = () => { if (buf) { out.push({ t: buf }); buf = ""; } };

  while (i < code.length) {
    const rest = code.slice(i);

    // comments
    if (rest.startsWith(lineComment) || rest.startsWith("<!--")) {
      flush();
      const end = code.indexOf("\n", i);
      const stop = end === -1 ? code.length : end;
      out.push({ t: code.slice(i, stop), c: "c-com" });
      i = stop;
      continue;
    }
    if (rest.startsWith("/*")) {
      flush();
      const end = code.indexOf("*/", i + 2);
      const stop = end === -1 ? code.length : end + 2;
      out.push({ t: code.slice(i, stop), c: "c-com" });
      i = stop;
      continue;
    }
    // strings
    const q = rest[0];
    if (q === '"' || q === "'" || q === "`") {
      flush();
      let j = i + 1;
      while (j < code.length && (code[j] !== q || code[j - 1] === "\\")) j++;
      out.push({ t: code.slice(i, Math.min(j + 1, code.length)), c: "c-str" });
      i = j + 1;
      continue;
    }
    // numbers
    const num = /^\b\d[\d_.]*(px|rem|em|ms|s|%)?\b/.exec(rest);
    if (num && !/[\w$]/.test(code[i - 1] ?? "")) {
      flush();
      out.push({ t: num[0], c: "c-num" });
      i += num[0].length;
      continue;
    }
    // words
    const w = /^[A-Za-z_$@][\w$-]*/.exec(rest);
    if (w) {
      flush();
      const word = w[0];
      const after = code.slice(i + word.length).match(/^\s*\(/);
      const cls = KEYWORDS.test(word) ? "c-kw" : after ? "c-fn" : /^[A-Z]/.test(word) ? "c-type" : undefined;
      out.push({ t: word, c: cls });
      i += word.length;
      continue;
    }
    if (/[{}()[\];:,.<>=+\-*/!&|?]/.test(rest[0])) {
      flush();
      out.push({ t: rest[0], c: "c-punc" });
      i++;
      continue;
    }
    buf += rest[0];
    i++;
  }
  flush();
  return out;
}

export function Code({ code, lang = "" }: { code: string; lang?: string }) {
  const toks = React.useMemo(() => tokenize(code, lang), [code, lang]);
  return (
    <>
      {toks.map((t, i) => (t.c ? <span key={i} className={t.c}>{t.t}</span> : <React.Fragment key={i}>{t.t}</React.Fragment>))}
    </>
  );
}

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = React.useState(false);
  return (
    <div className="code">
      <div className="code__bar">
        <span className="label">{lang || "text"}</span>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() => {
            navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          }}
        >
          {copied ? "copied" : "copy"}
        </button>
      </div>
      <pre><code><Code code={code} lang={lang} /></code></pre>
    </div>
  );
}

/* ---- inline ---- */

function inline(text: string, key: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\n]+\*)|(\[[^\]]+\]\([^)]+\))|((?:[\w./-]+)\.(?:tsx?|jsx?|css|json|md|py|go|rs|html|ya?ml|sh)(?::\d+)?)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const k = `${key}-${n++}`;
    if (m[1]) nodes.push(<code key={k} className="ic">{m[1].slice(1, -1)}</code>);
    else if (m[2]) nodes.push(<strong key={k}>{m[2].slice(2, -2)}</strong>);
    else if (m[3]) nodes.push(<em key={k}>{m[3].slice(1, -1)}</em>);
    else if (m[4]) {
      const [, label, href] = /\[([^\]]+)\]\(([^)]+)\)/.exec(m[4])!;
      nodes.push(<a key={k} href={href} target="_blank" rel="noreferrer">{label}</a>);
    } else if (m[5]) nodes.push(<code key={k} className="ic ic--path">{m[5]}</code>);
    last = m.index + m[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export const Markdown = React.memo(function Markdown({ text }: { text: string }) {
  const blocks = React.useMemo(() => {
    const lines = text.split("\n");
    const out: React.ReactNode[] = [];
    let i = 0;
    let key = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (line.trimStart().startsWith("```")) {
        const lang = line.trim().replace(/^```/, "").trim();
        const body: string[] = [];
        i++;
        while (i < lines.length && !lines[i].trimStart().startsWith("```")) body.push(lines[i++]);
        i++;
        out.push(<CodeBlock key={key++} code={body.join("\n")} lang={lang} />);
        continue;
      }

      const h = /^(#{1,4})\s+(.*)$/.exec(line);
      if (h) {
        const level = h[1].length;
        const Tag = (["h3", "h4", "h5", "h5"] as const)[level - 1];
        out.push(<Tag key={key++} className={`md-h md-h${level}`}>{inline(h[2], `h${key}`)}</Tag>);
        i++;
        continue;
      }

      if (/^\s*(---|___|\*\*\*)\s*$/.test(line)) { out.push(<hr key={key++} className="md-hr" />); i++; continue; }

      if (/^\s*>/.test(line)) {
        const body: string[] = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ""));
        out.push(<blockquote key={key++}>{inline(body.join(" "), `q${key}`)}</blockquote>);
        continue;
      }

      if (/^\s*[-*+]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
        const ordered = /^\s*\d+[.)]\s+/.test(line);
        const items: string[] = [];
        while (i < lines.length && (/^\s*[-*+]\s+/.test(lines[i]) || /^\s*\d+[.)]\s+/.test(lines[i]))) {
          items.push(lines[i].replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ""));
          i++;
        }
        const List = ordered ? "ol" : "ul";
        out.push(
          <List key={key++} className="md-list">
            {items.map((it, n) => <li key={n}>{inline(it, `li${key}-${n}`)}</li>)}
          </List>,
        );
        continue;
      }

      if (line.includes("|") && lines[i + 1] && /^\s*\|?[\s:-]+\|/.test(lines[i + 1])) {
        const rows: string[][] = [];
        while (i < lines.length && lines[i].includes("|")) {
          const cells = lines[i].replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
          if (!/^[\s:-]+$/.test(cells.join(""))) rows.push(cells);
          i++;
        }
        const [head, ...body] = rows;
        out.push(
          <table key={key++} className="md-table">
            <thead><tr>{head.map((c, n) => <th key={n}>{inline(c, `th${n}`)}</th>)}</tr></thead>
            <tbody>{body.map((r, n) => <tr key={n}>{r.map((c, k) => <td key={k}>{inline(c, `td${n}-${k}`)}</td>)}</tr>)}</tbody>
          </table>,
        );
        continue;
      }

      if (!line.trim()) { i++; continue; }

      const para: string[] = [];
      while (i < lines.length && lines[i].trim() && !/^\s*(#{1,4}\s|[-*+]\s|\d+[.)]\s|>|```)/.test(lines[i])) para.push(lines[i++]);
      out.push(<p key={key++}>{inline(para.join(" "), `p${key}`)}</p>);
    }
    return out;
  }, [text]);

  return <div className="md">{blocks}</div>;
});
