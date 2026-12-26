// Test double for the AI provider adapter. Records every request so tests can
// assert exactly what context/prompt was sent (privacy) and script failures.
export function createFakeAiProvider(responder = () => ({ text: "{}", usage: {} })) {
  const calls = [];

  async function suggest(request) {
    calls.push(request);
    const index = calls.length - 1;
    const result = typeof responder === "function" ? responder(request, index) : responder;
    if (result instanceof Error) throw result;
    return result;
  }

  return { calls, suggest };
}

export function suggestionsResponse(groups, usage = { model: "test-model", inputTokens: 120, outputTokens: 45 }) {
  return { text: JSON.stringify(groups), usage };
}
