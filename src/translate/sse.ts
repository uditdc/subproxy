export interface SSEMessage {
  event?: string;
  data: string;
}

export async function* parseSSE(
  body: AsyncIterable<Uint8Array>,
): AsyncIterable<SSEMessage> {
  const decoder = new TextDecoder();
  let buffer = "";

  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });

    let sep: number;
    while ((sep = indexOfBoundary(buffer)) !== -1) {
      const rawEvent = buffer.slice(0, sep);
      buffer = buffer.slice(sep).replace(/^(\r?\n){1,2}/, "");
      const msg = parseEvent(rawEvent);
      if (msg) yield msg;
    }
  }

  const tail = parseEvent(buffer);
  if (tail) yield tail;
}

function indexOfBoundary(s: string): number {
  const lf = s.indexOf("\n\n");
  const crlf = s.indexOf("\r\n\r\n");
  if (lf === -1) return crlf;
  if (crlf === -1) return lf;
  return Math.min(lf, crlf);
}

function parseEvent(raw: string): SSEMessage | undefined {
  let event: string | undefined;
  const dataLines: string[] = [];

  for (const line of raw.split(/\r?\n/)) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
  }

  if (!dataLines.length) return undefined;
  return { event, data: dataLines.join("\n") };
}
