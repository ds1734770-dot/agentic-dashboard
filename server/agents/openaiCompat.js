// Any provider that speaks the OpenAI "chat/completions" format:
// OpenAI (ChatGPT), Moonshot (Kimi), and Google Gemini's OpenAI-compatible endpoint.
export function openaiCompatAgent({ apiKey, model, baseUrl, name }) {
  return async function run({ system, prompt, meta = {} }) {
    const messages = [];
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: prompt });

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages }),
      signal: meta.signal ? AbortSignal.any([meta.signal, AbortSignal.timeout(5 * 60_000)]) : AbortSignal.timeout(5 * 60_000),
    });
    if (!res.ok) throw new Error(`${name} API ${res.status}: ${(await res.text()).slice(0, 400)}`);
    const data = await res.json();
    if (data.usage) meta.onInfo?.({ tokensIn: data.usage.prompt_tokens, tokensOut: data.usage.completion_tokens });
    return data.choices?.[0]?.message?.content ?? '';
  };
}
