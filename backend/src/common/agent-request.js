const { AppError } = require('./errors');

function agentOrigin(env = process.env) {
  if (env.AGENT_HOST) {
    if (!/^[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(env.AGENT_HOST) || env.AGENT_HOST === 'localhost')
      throw new Error('Invalid private Agent host');
    return 'http://' + env.AGENT_HOST + ':3100';
  }
  return (env.AGENT_URL || 'http://localhost:3100').replace(/\/$/, '');
}

// Only server-defined routes and credentials may reach the private agent.
async function agentRequest(path, { key, payload, headers, res, timeoutMs = 30000 }) {
  const controller = new AbortController();
  const close = () => controller.abort();
  res?.once('close', close);
  const timeout = setTimeout(close, timeoutMs);
  let status = 503;
  try {
    const base = agentOrigin();
    const response = await fetch(base + path, {
      method: payload ? 'POST' : 'GET',
      headers: { ...headers, 'Content-Type': 'application/json', 'x-agent-key': key },
      body: payload ? JSON.stringify(payload) : undefined,
      signal: controller.signal, redirect: 'error',
    });
    status = [429, 503].includes(response.status) ? response.status : 502;
    const limit = 1024 * 1024;
    if (!response.ok || Number(response.headers.get('content-length')) > limit) throw new Error();
    let bytes = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > limit) throw new Error();
      chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body?.ok !== true || !body.data || typeof body.data !== 'object' || Array.isArray(body.data)) throw new Error();
    return body.data;
  } catch {
    throw new AppError('AGENT', 'Dịch vụ trợ lý tạm thời không khả dụng.', status);
  } finally {
    clearTimeout(timeout);
    res?.off('close', close);
    close();
  }
}

module.exports = { agentRequest, agentOrigin };
