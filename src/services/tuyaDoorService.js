// ============================================================================
// SERVIÇO DE INTEGRAÇÃO DE PORTAS — API CLOUD TUYA (EQUIPE 4 / UNI-CET)
// ============================================================================

const TUYA_PROXY_URL = (
  import.meta.env.VITE_TUYA_PROXY_URL || 'http://localhost:3001'
).replace(/\/$/, '');

export const TUYA_DOOR_DEVICES_STORAGE_KEY = 'autocet_tuya_door_devices';

/**
 * Lê o mapeamento opcional salvo no navegador:
 * { "sub-lab-01": { "deviceId": "bf123456...", "dpCode": "switch_1" } }
 */
export function loadStoredDoorBindings() {
  try {
    const raw = window.localStorage.getItem(TUYA_DOOR_DEVICES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Permite vincular ou remover um Device ID da Tuya a uma sala específica.
 * Pode ser reutilizado pela Equipe 5 na tela de cadastro/exclusão de dispositivos.
 */
export function saveDoorDeviceBinding(roomId, deviceId, dpCode = '') {
  const current = loadStoredDoorBindings();
  const cleanId = String(deviceId || '').trim();
  const cleanDp = String(dpCode || '').trim();

  if (!cleanId) {
    delete current[roomId];
  } else {
    current[roomId] = {
      deviceId: cleanId,
      ...(cleanDp ? { dpCode: cleanDp } : {})
    };
  }

  window.localStorage.setItem(
    TUYA_DOOR_DEVICES_STORAGE_KEY,
    JSON.stringify(current)
  );
  return current;
}

/**
 * Resolve o Device ID da Tuya da sala (prioriza o cadastro da sala e faz fallback para o mapa local).
 */
export function resolveRoomDoorDevice(room) {
  if (!room) return null;

  if (room.tuyaDoorDeviceId) {
    return {
      deviceId: String(room.tuyaDoorDeviceId).trim(),
      dpCode: room.tuyaDoorDpCode ? String(room.tuyaDoorDpCode).trim() : undefined
    };
  }

  const stored = loadStoredDoorBindings()[room.id];
  if (stored?.deviceId) {
    return {
      deviceId: String(stored.deviceId).trim(),
      dpCode: stored.dpCode ? String(stored.dpCode).trim() : undefined
    };
  }

  return null;
}

/**
 * Verifica se o proxy da Tuya está ativo e se a TI já preencheu as chaves no .env.
 */
export async function checkTuyaIntegrationHealth() {
  try {
    const response = await fetch(`${TUYA_PROXY_URL}/api/tuya/health`);
    const data = await response.json();
    return {
      proxyOnline: true,
      configured: Boolean(data.configured),
      mode: data.mode || 'simulation',
      message: data.message || ''
    };
  } catch {
    return {
      proxyOnline: false,
      configured: false,
      mode: 'simulation',
      message: 'Servidor proxy Tuya (porta 3001) offline. Operando em modo simulação.'
    };
  }
}

/**
 * Consulta o estado real (online/offline e aberta/fechada) de uma porta na Tuya.
 */
export async function fetchTuyaDoorStatus(room) {
  const binding = resolveRoomDoorDevice(room);
  if (!binding) {
    return { ok: true, mode: 'simulation', skipped: true };
  }

  const query = binding.dpCode
    ? `?dpCode=${encodeURIComponent(binding.dpCode)}`
    : '';

  const response = await fetch(
    `${TUYA_PROXY_URL}/api/tuya/doors/${encodeURIComponent(binding.deviceId)}/status${query}`
  );
  const data = await response.json();

  if (!response.ok || !data.ok) {
    return {
      ok: false,
      mode: 'tuya-cloud',
      configured: data.configured !== false,
      error: data.error || 'Não foi possível ler o status da porta na Tuya.'
    };
  }

  return {
    ok: true,
    mode: 'tuya-cloud',
    online: data.online,
    doorOpen: data.doorOpen
  };
}

/**
 * Envia comando de abrir (open = true) ou fechar (open = false) para a fechadura Tuya.
 * Mantém fallback automático para simulação enquanto não houver deviceId ou credenciais .env.
 */
export async function sendTuyaDoorCommand(room, open) {
  const binding = resolveRoomDoorDevice(room);

  // Sem Device ID vinculado ainda -> segue fluxo normal de simulação
  if (!binding) {
    await new Promise((resolve) => setTimeout(resolve, 360));
    return {
      ok: true,
      mode: 'simulation',
      doorOpen: Boolean(open)
    };
  }

  try {
    const response = await fetch(
      `${TUYA_PROXY_URL}/api/tuya/doors/${encodeURIComponent(binding.deviceId)}/command`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          open: Boolean(open),
          ...(binding.dpCode ? { dpCode: binding.dpCode } : {})
        })
      }
    );

    const data = await response.json();

    // Proxy ativo, mas a TI ainda não preencheu TUYA_CLIENT_ID / TUYA_CLIENT_SECRET no .env
    if (response.status === 503 && data.configured === false) {
      return {
        ok: true,
        mode: 'simulation-fallback',
        doorOpen: Boolean(open),
        notice: 'Credenciais Tuya pendentes no .env; ação executada em modo simulação.'
      };
    }

    if (!response.ok || !data.ok) {
      return {
        ok: false,
        mode: 'tuya-cloud',
        error: data.error || 'A API da Tuya recusou o comando da porta.'
      };
    }

    return {
      ok: true,
      mode: 'tuya-cloud',
      doorOpen: Boolean(open)
    };
  } catch {
    return {
      ok: false,
      mode: 'tuya-cloud',
      error: 'Falha de conexão com o proxy Tuya (verifique se node server/tuya-proxy.js está rodando).'
    };
  }
}