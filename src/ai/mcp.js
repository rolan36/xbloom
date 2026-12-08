/**
 * 极简 MCP 客户端（Streamable HTTP 传输），只用来看工具列表和调工具。
 * 智谱 Coding Plan 的联网搜索就是通过这种远程 MCP 提供的：
 * https://open.bigmodel.cn/api/mcp/web_search_prime/mcp
 */

const PROTOCOL_VERSION = '2025-06-18';

export class McpError extends Error {
  constructor(message, { status = 502, detail = null } = {}) {
    super(message);
    this.name = 'McpError';
    this.status = status;
    this.detail = detail;
  }
}

/** 响应可能是 JSON，也可能是 SSE 流（data: {...} 一行一个消息） */
function parseBody(text, id) {
  const messages = [];
  const trimmed = text.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      messages.push(JSON.parse(trimmed));
    } catch {
      return null;
    }
  } else {
    for (const line of trimmed.split('\n')) {
      if (!line.startsWith('data:')) continue;
      try {
        messages.push(JSON.parse(line.slice(5).trim()));
      } catch {
        // 忽略非 JSON 的心跳行
      }
    }
  }

  if (id === null) return messages[0] ?? null;
  return messages.find((message) => message?.id === id) ?? null;
}

class McpSession {
  #url;
  #apiKey;
  #sessionId = null;
  #nextId = 1;

  constructor({ url, apiKey }) {
    this.#url = url;
    this.#apiKey = apiKey;
  }

  async #send(method, params, { notification = false } = {}) {
    const id = notification ? null : this.#nextId++;
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${this.#apiKey}`,
    };
    if (this.#sessionId) headers['Mcp-Session-Id'] = this.#sessionId;

    let response;
    try {
      response = await fetch(this.#url, {
        method: 'POST',
        headers,
        // JSON-RPC 通知不能带 id 字段，带了服务端会直接 400
        body: JSON.stringify(notification ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id, method, params }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw new McpError(`连不上 MCP 服务（${error.message}）`, { status: 504 });
    }

    const sessionId = response.headers.get('mcp-session-id');
    if (sessionId) this.#sessionId = sessionId;

    const text = await response.text();
    if (!response.ok) {
      throw new McpError(`MCP 服务返回 HTTP ${response.status}`, { status: response.status >= 500 ? 502 : 400, detail: text.slice(0, 300) });
    }
    if (notification) return null;

    const message = parseBody(text, id);
    if (!message) throw new McpError('MCP 服务没返回可解析的响应', { detail: text.slice(0, 300) });
    if (message.error) {
      throw new McpError(`MCP 调用失败：${message.error.message ?? '未知错误'}`, { detail: message.error });
    }
    return message.result;
  }

  async initialize() {
    await this.#send('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'xbloom-recipe-maker', version: '0.1.0' },
    });
    await this.#send('notifications/initialized', {}, { notification: true });
  }

  async listTools() {
    const result = await this.#send('tools/list', {});
    return Array.isArray(result?.tools) ? result.tools : [];
  }

  async callTool(name, args) {
    return this.#send('tools/call', { name, arguments: args });
  }
}

/** 把 MCP 返回的 content 块拼成纯文本 */
function readContent(result) {
  if (typeof result?.content === 'string') return result.content;
  if (!Array.isArray(result?.content)) return '';
  return result.content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('\n');
}

/**
 * 按工具的 inputSchema 自动填参数：优先找名字里带 query/search 的字符串字段，
 * 找不到就用第一个字符串字段；可选的条数/语言字段有就带上。
 */
function buildArguments(schema, query, count) {
  const properties = schema?.properties ?? {};
  const names = Object.keys(properties);
  const queryKey =
    names.find((name) => /query|search|keyword|q$/i.test(name) && properties[name]?.type === 'string') ??
    names.find((name) => properties[name]?.type === 'string');

  if (!queryKey) throw new McpError('MCP 工具没有可用的查询参数', { detail: schema });

  const args = { [queryKey]: query };
  for (const name of names) {
    if (name === queryKey) continue;
    if (/count|num|limit|top/i.test(name) && properties[name]?.type === 'number') args[name] = count;
  }
  return args;
}

/**
 * 调一次远程 MCP 的搜索工具。
 * @returns {{ text: string, toolName: string }}
 */
export async function mcpSearch({ url, apiKey, query, count = 8, toolName = 'webSearchPrime' }) {
  const session = new McpSession({ url, apiKey });
  await session.initialize();

  const tools = await session.listTools();
  const tool = tools.find((item) => item.name === toolName) ?? tools[0];
  if (!tool) throw new McpError('MCP 服务没有提供搜索工具');

  const result = await session.callTool(tool.name, buildArguments(tool.inputSchema, query, count));
  if (result?.isError) {
    throw new McpError('MCP 搜索工具返回了错误', { detail: readContent(result).slice(0, 300) });
  }
  return { text: readContent(result), toolName: tool.name };
}
