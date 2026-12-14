import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TUYA_LIGHT_DEVICES_STORAGE_KEY,
  saveLightDeviceBinding,
  resolveRoomLightDevice,
  sendTuyaLightCommand
} from './tuyaLightService.js';

function createMemoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key)
  };
}

test('resolveRoomLightDevice prioriza vínculo na sala e faz fallback para storage local', () => {
  const storage = createMemoryStorage();
  saveLightDeviceBinding('sub-lab-01', 'dev-storage-1', 'switch_1', storage);

  const fromStorage = resolveRoomLightDevice({ id: 'sub-lab-01' }, storage);
  assert.deepEqual(fromStorage, { deviceId: 'dev-storage-1', dpCode: 'switch_1' });

  const fromRoom = resolveRoomLightDevice(
    { id: 'sub-lab-01', tuyaLightDeviceId: 'dev-room-9', tuyaLightDpCode: 'switch_led' },
    storage
  );
  assert.deepEqual(fromRoom, { deviceId: 'dev-room-9', dpCode: 'switch_led' });

  saveLightDeviceBinding('sub-lab-01', '', '', storage);
  const raw = JSON.parse(storage.getItem(TUYA_LIGHT_DEVICES_STORAGE_KEY));
  assert.deepEqual(raw, {});
  assert.equal(resolveRoomLightDevice({ id: 'sub-lab-01' }, storage), null);
});

test('sendTuyaLightCommand simula sem vínculo e faz fallback quando .env não está configurado', async () => {
  const simResult = await sendTuyaLightCommand({ id: 'sub-lab-01' }, true, createMemoryStorage());
  assert.deepEqual(simResult, { ok: true, mode: 'simulation', light: true });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    status: 503,
    ok: false,
    json: async () => ({ ok: false, configured: false })
  });

  try {
    const fallbackResult = await sendTuyaLightCommand(
      { id: 'sub-lab-01', tuyaLightDeviceId: 'bf123456' },
      false,
      createMemoryStorage()
    );
    assert.equal(fallbackResult.ok, true);
    assert.equal(fallbackResult.mode, 'simulation-fallback');
    assert.equal(fallbackResult.light, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('sendTuyaLightCommand informa erro quando sala tem vínculo mas o proxy Tuya está offline', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('ECONNREFUSED');
  };

  try {
    const boundResult = await sendTuyaLightCommand(
      { id: 'sub-lab-01', tuyaLightDeviceId: 'bf123456' },
      true,
      createMemoryStorage()
    );
    assert.equal(boundResult.ok, false);
    assert.equal(boundResult.mode, 'tuya-cloud');
    assert.match(boundResult.error, /proxy Tuya/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
