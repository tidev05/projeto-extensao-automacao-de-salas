import { FLOORS, INITIAL_ROOMS } from './iotApiService.js';

export const ROOM_STORAGE_KEY = 'autocet_room_registry';
export const ROOM_TYPES = [
  { value: 'classroom', label: 'Sala de aula' },
  { value: 'lab', label: 'Laboratório' },
  { value: 'meeting', label: 'Reunião / Auditório' },
  { value: 'storage', label: 'Depósito' }
];
const normalizeName = (name) => name.trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');

export function createRoom(rooms, input, id) {
  const name = String(input.name || '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 80) return { ok: false, error: 'Informe o nome da sala com até 80 caracteres.' };
  if (!FLOORS.includes(input.floor)) return { ok: false, error: 'Selecione um andar válido.' };
  if (!ROOM_TYPES.some((type) => type.value === input.type)) return { ok: false, error: 'Selecione um tipo de ambiente válido.' };
  if (rooms.some((room) => room.floor === input.floor && normalizeName(room.name) === normalizeName(name))) {
    return { ok: false, error: 'Já existe uma sala com esse nome neste andar, inclusive entre as desativadas.' };
  }
  if (!id || rooms.some((room) => room.id === id)) return { ok: false, error: 'Não foi possível identificar a nova sala. Tente novamente.' };

  const tuyaDoorDeviceId = String(input.tuyaDoorDeviceId || '').trim();
  const tuyaDoorDpCode = String(input.tuyaDoorDpCode || '').trim();
  const tuyaLightDeviceId = String(input.tuyaLightDeviceId || '').trim();
  const tuyaLightDpCode = String(input.tuyaLightDpCode || '').trim();

  return {
    ok: true,
    room: {
      id,
      name,
      floor: input.floor,
      type: input.type,
      active: input.active !== false,
      ...(tuyaDoorDeviceId ? { tuyaDoorDeviceId } : {}),
      ...(tuyaDoorDpCode ? { tuyaDoorDpCode } : {}),
      ...(tuyaLightDeviceId ? { tuyaLightDeviceId } : {}),
      ...(tuyaLightDpCode ? { tuyaLightDpCode } : {}),
      online: true,
      light: false,
      doorOpen: false,
      acOn: false,
      acTemp: 22
    }
  };
}

// Persiste o cadastro e os vínculos de dispositivos IoT (porta e luz na Tuya/Smart Life).
export function saveRoomRegistry(storage, rooms) {
  storage.setItem(ROOM_STORAGE_KEY, JSON.stringify(rooms.map(({
    id,
    name,
    floor,
    type,
    active,
    tuyaDoorDeviceId,
    tuyaDoorDpCode,
    tuyaLightDeviceId,
    tuyaLightDpCode
  }) => ({
    id,
    name,
    floor,
    type,
    active: active !== false,
    ...(tuyaDoorDeviceId ? { tuyaDoorDeviceId } : {}),
    ...(tuyaDoorDpCode ? { tuyaDoorDpCode } : {}),
    ...(tuyaLightDeviceId ? { tuyaLightDeviceId } : {}),
    ...(tuyaLightDpCode ? { tuyaLightDpCode } : {})
  }))));
}

export function loadRoomRegistry(storage) {
  const defaults = () => INITIAL_ROOMS.map((room) => ({ ...room, active: true }));
  try {
    const raw = storage.getItem(ROOM_STORAGE_KEY);
    if (raw === null) return defaults();
    const records = JSON.parse(raw);
    if (!Array.isArray(records)) return defaults();
    const loaded = [];
    for (const record of records) {
      if (!record || typeof record.id !== 'string' || typeof record.active !== 'boolean') return defaults();
      const result = createRoom(loaded, record, record.id);
      if (!result.ok) return defaults();
      const seed = INITIAL_ROOMS.find((room) => room.id === record.id);
      loaded.push({
        ...seed, ...result.room, ...(seed ? {
          online: seed.online, light: seed.light, doorOpen: seed.doorOpen, acOn: seed.acOn, acTemp: seed.acTemp
        } : {})
      });
    }
    return loaded;
  } catch {
    return defaults();
  }
}