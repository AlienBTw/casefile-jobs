/** Appends a JSON Schema object to a system prompt for batch endpoints. */
export function withJsonSchemaText(systemPrompt: string, jsonSchema: Record<string, unknown>): string {
  return `${systemPrompt}\n\nReply with only valid JSON matching this JSON schema, nothing else:\n${JSON.stringify(jsonSchema)}`;
}

/** Parses a JSONL string (ignoring blank lines) into an array of parsed objects. */
export function parseJsonl<T = Record<string, unknown>>(text: string): T[] {
  const out: T[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    out.push(JSON.parse(trimmed) as T);
  }
  return out;
}
