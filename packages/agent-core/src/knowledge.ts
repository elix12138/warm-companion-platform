export interface KnowledgeTextChunk {
  content: string;
  startOffset: number;
  endOffset: number;
  pageNumber: number | null;
}

export function chunkKnowledgeText(
  source: string,
  options: { chunkSize?: number; overlap?: number; maxChunks?: number; pageNumber?: number } = {}
): KnowledgeTextChunk[] {
  const text = source.replace(/\r\n?/g, "\n");
  const chunkSize = options.chunkSize ?? 800;
  const overlap = options.overlap ?? 120;
  const maxChunks = options.maxChunks ?? 500;
  if (chunkSize < 100 || overlap < 0 || overlap >= chunkSize / 2) throw new Error("知识分块参数无效");
  const chunks: KnowledgeTextChunk[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    let end = Math.min(text.length, cursor + chunkSize);
    if (end < text.length) {
      const floor = cursor + Math.floor(chunkSize * 0.55);
      const window = text.slice(floor, end);
      const paragraph = window.lastIndexOf("\n\n");
      const newline = window.lastIndexOf("\n");
      const punctuation = Math.max(window.lastIndexOf("。"), window.lastIndexOf("！"), window.lastIndexOf("？"), window.lastIndexOf(". "));
      const breakpoint = paragraph >= 0 ? paragraph + 2 : newline >= 0 ? newline + 1 : punctuation >= 0 ? punctuation + 1 : -1;
      if (breakpoint > 0) end = floor + breakpoint;
    }
    let start = cursor;
    while (start < end && /\s/.test(text[start]!)) start += 1;
    while (end > start && /\s/.test(text[end - 1]!)) end -= 1;
    const content = text.slice(start, end);
    if (content) {
      chunks.push({ content, startOffset: start, endOffset: end, pageNumber: options.pageNumber ?? null });
      if (chunks.length > maxChunks) throw new Error(`单个文档分块不能超过 ${maxChunks}`);
    }
    if (end >= text.length) break;
    const next = Math.max(start + 1, end - overlap);
    if (next <= cursor) throw new Error("知识分块未能向前推进");
    cursor = next;
  }
  return chunks;
}

export function encodeFloat32Vector(vector: number[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(vector.length * 4);
  const view = new DataView(bytes.buffer);
  vector.forEach((value, index) => view.setFloat32(index * 4, value, true));
  return bytes;
}

export function decodeFloat32Vector(bytes: Uint8Array): number[] {
  if (bytes.byteLength % 4 !== 0) throw new Error("Float32 向量字节长度无效");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Array.from({ length: bytes.byteLength / 4 }, (_, index) => view.getFloat32(index * 4, true));
}

export function cosineSimilarity(left: number[], right: number[]): number {
  if (!left.length || left.length !== right.length) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index]! * right[index]!;
    leftNorm += left[index]! ** 2;
    rightNorm += right[index]! ** 2;
  }
  return leftNorm && rightNorm ? dot / Math.sqrt(leftNorm * rightNorm) : 0;
}
