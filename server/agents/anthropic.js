// Claude via the Anthropic Messages API.
export function anthropicAgent({ apiKey, model }) {
  return async function run({ system, prompt, meta = {} }) {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 8192,
        ...(system ? { system } : {}),
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: meta.signal ? AbortSignal.any([meta.signal, AbortSignal.timeout(5 * 60_000)]) : AbortSignal.timeout(5 * 60_000),
    });
    if (!res.ok) throw new Error(`Anthropic API ${res.status}: ${(await res.text()).slice(0, 400)}`);
    const data = await res.json();
    if (data.usage) meta.onInfo?.({ tokensIn: data.usage.input_tokens, tokensOut: data.usage.output_tokens });
    return (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  };
}
