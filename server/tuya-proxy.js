import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

// Carrega variáveis do arquivo .env sem depender de bibliotecas externas
function loadEnvFile() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;

  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

loadEnvFile();

const PORT = Number(process.env.TUYA_PROXY_PORT || 3001);
const BASE_URL = (process.env.TUYA_BASE_URL || 'https://openapi.tuyaus.com').replace(/\/$/, '');
const CLIENT_ID = process.env.TUYA_CLIENT_ID || '';
const CLIENT_SECRET = process.env.TUYA_CLIENT_SECRET || '';
const DEFAULT_DOOR_DP_CODE = process.env.TUYA_DOOR_DP_CODE || 'switch_1';
const DEFAULT_LIGHT_DP_CODE = process.env.TUYA_LIGHT_DP_CODE || 'switch_led';
const ALLOWED_ORIGINS = new Set(
  (process.env.CORS_ALLOWED_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((origin) => origin.trim().replace(/\/$/, ''))
    .filter(Boolean)
);

let cachedToken = {
  accessToken: '',
  expiresAt: 0
};

function isConfigured() {
  return Boolean(CLIENT_ID && CLIENT_SECRET);
}

// Ordena parâmetros da query alfabeticamente conforme exigido pela assinatura Tuya v2.0
function canonicalPath(rawUrl) {
  const [pathname, queryString] = rawUrl.split('?');
  if (!queryString) return pathname;
  const sorted = queryString
    .split('&')
    .filter(Boolean)
    .sort()
    .join('&');
  return sorted ? `${pathname}?${sorted}` : pathname;
}

// Gera assinatura HMAC-SHA256 padrão Tuya OpenAPI
function buildTuyaHeaders(method, rawUrl, bodyStr = '', accessToken = '') {
  const t = Date.now().toString();
  const nonce = crypto.randomUUID();
  const contentHash = crypto.createHash('sha256').update(bodyStr).digest('hex');
  const stringToSign = [
    method.toUpperCase(),
    contentHash,
    '',
    canonicalPath(rawUrl)
  ].join('\n');

  const signPayload = accessToken
    ? `${CLIENT_ID}${accessToken}${t}${nonce}${stringToSign}`
    : `${CLIENT_ID}${t}${nonce}${stringToSign}`;

  const sign = crypto
    .createHmac('sha256', CLIENT_SECRET)
    .update(signPayload)
    .digest('hex')
    .toUpperCase();

  const headers = {
    'client_id': CLIENT_ID,
    'sign': sign,
    't': t,
    'sign_method': 'HMAC-SHA256',
    'nonce': nonce,
    'Content-Type': 'application/json'
  };

  if (accessToken) {
    headers['access_token'] = accessToken;
  }

  return headers;
}

// Obtém e renova automaticamente o Access Token da Tuya
async function getAccessToken() {
  const now = Date.now();
  if (cachedToken.accessToken && now < cachedToken.expiresAt - 60_000) {
    return cachedToken.accessToken;
  }

  const tokenPath = '/v1.0/token?grant_type=1';
  const headers = buildTuyaHeaders('GET', tokenPath);
  const response = await fetch(`${BASE_URL}${tokenPath}`, { method: 'GET', headers });
  const data = await response.json();

  if (!data.success || !data.result?.access_token) {
    throw new Error(data.msg || 'Falha ao autenticar na API Cloud da Tuya.');
  }

  cachedToken = {
    accessToken: data.result.access_token,
    expiresAt: now + (Number(data.result.expire_time || 7200) * 1000)
  };

  return cachedToken.accessToken;
}

// Executa requisições autenticadas na Tuya
async function tuyaRequest(method, apiPath, bodyObj = null) {
  const token = await getAccessToken();
  const bodyStr = bodyObj ? JSON.stringify(bodyObj) : '';
  const headers = buildTuyaHeaders(method, apiPath, bodyStr, token);

  const response = await fetch(`${BASE_URL}${apiPath}`, {
    method,
    headers,
    ...(bodyStr ? { body: bodyStr } : {})
  });

  const data = await response.json();
  if (!data.success) {
    throw new Error(data.msg || `Erro Tuya (${data.code || 'desconhecido'})`);
  }
  return data.result;
}

async function fetchTuyaDeviceBooleanState(deviceId, dpCode) {
  const [info, statusList] = await Promise.all([
    tuyaRequest('GET', `/v1.0/iot-03/devices/${deviceId}`),
    tuyaRequest('GET', `/v1.0/iot-03/devices/${deviceId}/status`)
  ]);

  const targetDp = Array.isArray(statusList)
    ? statusList.find((item) => item.code === dpCode)
    : null;

  return {
    online: Boolean(info?.online),
    value: targetDp ? Boolean(targetDp.value) : null,
    rawStatus: statusList
  };
}

async function sendTuyaDeviceBooleanCommand(deviceId, dpCode, value) {
  return tuyaRequest('POST', `/v1.0/iot-03/devices/${deviceId}/commands`, {
    commands: [{ code: dpCode, value: Boolean(value) }]
  });
}

function resolveCors(req) {
  const origin = req.headers.origin ? String(req.headers.origin).trim().replace(/\/$/, '') : '';
  if (!origin) {
    return { allowed: true, headers: {} };
  }
  if (!ALLOWED_ORIGINS.has(origin)) {
    return { allowed: false, headers: { Vary: 'Origin' } };
  }
  return {
    allowed: true,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Vary': 'Origin',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    }
  };
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders
  });
  res.end(statusCode === 204 ? undefined : JSON.stringify(payload));
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) reject(new Error('Payload muito grande.'));
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('JSON inválido no corpo da requisição.'));
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const cors = resolveCors(req);
  if (!cors.allowed) {
    return sendJson(res, 403, { ok: false, error: 'Origem não autorizada pelo CORS.' }, cors.headers);
  }

  if (req.method === 'OPTIONS') {
    return sendJson(res, 204, {}, cors.headers);
  }

  const respond = (statusCode, payload) => sendJson(res, statusCode, payload, cors.headers);

  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = url.pathname;

  try {
    // 1. Verificação de status da integração (para a TI testar se as chaves funcionam)
    if (req.method === 'GET' && pathname === '/api/tuya/health') {
      if (!isConfigured()) {
        return respond(200, {
          ok: true,
          configured: false,
          mode: 'simulation',
          defaultDpCode: DEFAULT_DOOR_DP_CODE,
          defaultDoorDpCode: DEFAULT_DOOR_DP_CODE,
          defaultLightDpCode: DEFAULT_LIGHT_DP_CODE,
          message: 'Credenciais Tuya ainda não configuradas no arquivo .env.'
        });
      }

      await getAccessToken();
      return respond(200, {
        ok: true,
        configured: true,
        mode: 'tuya-cloud',
        baseUrl: BASE_URL,
        defaultDpCode: DEFAULT_DOOR_DP_CODE,
        defaultDoorDpCode: DEFAULT_DOOR_DP_CODE,
        defaultLightDpCode: DEFAULT_LIGHT_DP_CODE
      });
    }

    // 2. Consulta status real (online/offline e aberta/fechada) de uma porta específica na Tuya
    const doorStatusMatch = pathname.match(/^\/api\/tuya\/doors\/([^/]+)\/status$/);
    if (req.method === 'GET' && doorStatusMatch) {
      const deviceId = decodeURIComponent(doorStatusMatch[1]);
      if (!isConfigured()) {
        return respond(503, { ok: false, configured: false, error: 'Credenciais Tuya ausentes no .env.' });
      }

      const dpCode = url.searchParams.get('dpCode') || DEFAULT_DOOR_DP_CODE;
      const state = await fetchTuyaDeviceBooleanState(deviceId, dpCode);

      return respond(200, {
        ok: true,
        deviceId,
        online: state.online,
        doorOpen: state.value,
        rawStatus: state.rawStatus
      });
    }

    // 5. Envia comando de abrir (true) ou fechar (false) para a porta na Tuya
    const doorCmdMatch = pathname.match(/^\/api\/tuya\/doors\/([^/]+)\/command$/);
    if (req.method === 'POST' && doorCmdMatch) {
      const deviceId = decodeURIComponent(doorCmdMatch[1]);
      if (!isConfigured()) {
        return respond(503, { ok: false, configured: false, error: 'Credenciais Tuya ausentes no .env.' });
      }

      const body = await readRequestBody(req);
      const open = Boolean(body.open);
      const dpCode = body.dpCode || DEFAULT_DOOR_DP_CODE;
      const result = await sendTuyaDeviceBooleanCommand(deviceId, dpCode, open);

      return respond(200, {
        ok: true,
        deviceId,
        open,
        dpCode,
        tuyaResult: result
      });
    }

    // 6. Consulta status real (online/offline e ligada/desligada) de uma luz específica na Tuya / Smart Life
    const lightStatusMatch = pathname.match(/^\/api\/tuya\/lights\/([^/]+)\/status$/);
    if (req.method === 'GET' && lightStatusMatch) {
      const deviceId = decodeURIComponent(lightStatusMatch[1]);
      if (!isConfigured()) {
        return respond(503, { ok: false, configured: false, error: 'Credenciais Tuya ausentes no .env.' });
      }

      const dpCode = url.searchParams.get('dpCode') || DEFAULT_LIGHT_DP_CODE;
      const state = await fetchTuyaDeviceBooleanState(deviceId, dpCode);

      return respond(200, {
        ok: true,
        deviceId,
        online: state.online,
        on: state.value,
        rawStatus: state.rawStatus
      });
    }

    // 7. Envia comando de ligar (true) ou desligar (false) para uma luz na Tuya / Smart Life
    const lightCmdMatch = pathname.match(/^\/api\/tuya\/lights\/([^/]+)\/command$/);
    if (req.method === 'POST' && lightCmdMatch) {
      const deviceId = decodeURIComponent(lightCmdMatch[1]);
      if (!isConfigured()) {
        return respond(503, { ok: false, configured: false, error: 'Credenciais Tuya ausentes no .env.' });
      }

      const body = await readRequestBody(req);
      const on = Boolean(body.on);
      const dpCode = body.dpCode || DEFAULT_LIGHT_DP_CODE;
      const result = await sendTuyaDeviceBooleanCommand(deviceId, dpCode, on);

      return respond(200, {
        ok: true,
        deviceId,
        on,
        dpCode,
        tuyaResult: result
      });
    }

    return respond(404, { ok: false, error: 'Rota não encontrada no proxy Tuya.' });
  } catch (err) {
    return respond(502, {
      ok: false,
      error: err.message || 'Erro de comunicação com a API Tuya.'
    });
  }
});

server.listen(PORT, () => {
  console.log(`[AUTOCET] Servidor API & Proxy Tuya/Smart Life ativo em http://localhost:${PORT}`);
  console.log(`[AUTOCET] Status das chaves .env: ${isConfigured() ? 'CONFIGURADO (Tuya Cloud)' : 'MODO SIMULACAO (aguardando credenciais no .env)'}`);
});