import type { Citation, MessageBlock } from "@warm/contracts";
import { BookOpen } from "lucide-react";

export function MessageBlocks({ blocks }: { blocks: MessageBlock[] }) {
  return <>
    {blocks.map((block, index) => block.type === "code"
      ? <pre className="code-block" key={index}><code><span className="code-language">{block.language}</span>{block.content}</code></pre>
      : <p className="message-text" key={index}>{block.content}</p>)}
  </>;
}

export function CitationCards({ citations }: { citations: Citation[] }) {
  if (!citations.length) return null;
  return <section className="citation-list" aria-label="知识库引用">
    <header><BookOpen size={13} /><strong>知识库引用</strong><span>{citations.length}</span></header>
    <div>{citations.map((citation) => <article className="citation-card" key={citation.id}>
      <header><div><strong>{citation.title}</strong>{citation.pageNumber !== null && <span>第 {citation.pageNumber} 页</span>}</div><small>相似度 {Math.round(citation.score * 100)}%</small></header>
      <p>{citation.snippet}</p>
    </article>)}</div>
  </section>;
}
