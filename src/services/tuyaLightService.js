// ============================================================================
// SERVIÇO DE INTEGRAÇÃO DE LUZES — SMART LIFE / API CLOUD TUYA
// ============================================================================

const TUYA_PROXY_URL = (
  import.meta.env?.VITE_TUYA_PROXY_URL || 'http://localhost:3001'
).replace(/\/$/, '');

export const TUYA_LIGHT_DEVICES_STORAGE_KEY = 'autocet_tuya_light_devices';

function getSafeStorage(storage) {
  if (storage) return storage;
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

/**
 * Lê o mapeamento opcional salvo no navegador:
 * { "sub-lab-01": { "deviceId": "bf123456...", "dpCode": "switch_led" } }
 */
export function loadStoredLightBindings(storage) {
  const store = getSafeStorage(storage);
  if (!store) return {};
  try {
    const raw = store.getItem(TUYA_LIGHT_DEVICES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Permite vincular ou remover um Device ID da Tuya / Smart Life para a luz de uma sala.
 */
export function saveLightDeviceBinding(roomId, deviceId, dpCode = '', storage) {
  const current = loadStoredLightBindings(storage);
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

  const store = getSafeStorage(storage);
  if (store) {
    store.setItem(
      TUYA_LIGHT_DEVICES_STORAGE_KEY,
      JSON.stringify(current)
    );
  }
  return current;
}

/**
 * Resolve o Device ID de iluminação da sala (prioriza o cadastro da sala e faz fallback para o mapa local).
 */
export function resolveRoomLightDevice(room, storage) {
  if (!room) return null;

  if (room.tuyaLightDeviceId) {
    return {
      deviceId: String(room.tuyaLightDeviceId).trim(),
      dpCode: room.tuyaLightDpCode ? String(room.tuyaLightDpCode).trim() : undefined
    };
  }

  const stored = loadStoredLightBindings(storage)[room.id];
  if (stored?.deviceId) {
    return {
      deviceId: String(stored.deviceId).trim(),
      dpCode: stored.dpCode ? String(stored.dpCode).trim() : undefined
    };
  }

  return null;
}

/**
 * Consulta o estado real (online/offline e ligada/desligada) de uma luz na Tuya / Smart Life.
 */
export async function fetchTuyaLightStatus(room, storage) {
  const binding = resolveRoomLightDevice(room, storage);
  if (!binding) {
    return { ok: true, mode: 'simulation', skipped: true };
  }

  const query = binding.dpCode
    ? `?dpCode=${encodeURIComponent(binding.dpCode)}`
    : '';

  const response = await fetch(
    `${TUYA_PROXY_URL}/api/tuya/lights/${encodeURIComponent(binding.deviceId)}/status${query}`
  );
  const data = await response.json();

  if (!response.ok || !data.ok) {
    return {
      ok: false,
      mode: 'tuya-cloud',
      configured: data.configured !== false,
      error: data.error || 'Não foi possível ler o status da iluminação na Tuya.'
    };
  }

  return {
    ok: true,
    mode: 'tuya-cloud',
    online: data.online,
    light: data.on
  };
}

/**
 * Envia comando de ligar (on = true) ou desligar (on = false) para a luz Smart Life / Tuya.
 * Mantém fallback automático para simulação enquanto não houver deviceId ou credenciais .env.
 */
export async function sendTuyaLightCommand(room, on, storage) {
  const binding = resolveRoomLightDevice(room, storage);

  // Sem Device ID vinculado ainda -> segue fluxo normal de simulação
  if (!binding) {
    await new Promise((resolve) => setTimeout(resolve, 360));
    return {
      ok: true,
      mode: 'simulation',
      light: Boolean(on)
    };
  }

  try {
    const response = await fetch(
      `${TUYA_PROXY_URL}/api/tuya/lights/${encodeURIComponent(binding.deviceId)}/command`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          on: Boolean(on),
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
        light: Boolean(on),
        notice: 'Credenciais Tuya pendentes no .env; ação executada em modo simulação.'
      };
    }

    if (!response.ok || !data.ok) {
      return {
        ok: false,
        mode: 'tuya-cloud',
        error: data.error || 'A API da Tuya recusou o comando da iluminação.'
      };
    }

    return {
      ok: true,
      mode: 'tuya-cloud',
      light: Boolean(on)
    };
  } catch {
    return {
      ok: false,
      mode: 'tuya-cloud',
      error: 'Falha de conexão com o proxy Tuya (verifique se node server/tuya-proxy.js está rodando).'
    };
  }
}
