/** Split a unified diff into chunks of whole files, each no bigger than `size`, at most `maxChunks` of them. Files that do not fit are named in `omitted`. */
export function chunkDiff(diff: string, size: number, maxChunks: number): { chunks: string[]; omitted: string[] } {
  if (diff.length <= size) return { chunks: [diff], omitted: [] };
  const name = (f: string) => /^diff --git a\/(\S+)/.exec(f)?.[1] ?? '(unknown file)';
  const chunks: string[] = []; const omitted: string[] = [];
  let cur = '';
  for (let f of diff.split(/^(?=diff --git )/m)) {
    if (f.length > size) f = `${f.slice(0, size - 60)}\n[rest of this file's diff cut]\n`; // one huge file must not hide the rest
    if (cur && cur.length + f.length > size) { chunks.push(cur); cur = ''; }
    if (chunks.length >= maxChunks) { omitted.push(name(f)); continue; }
    cur += f;
  }
  if (cur) chunks.push(cur);
  return { chunks, omitted };
}
