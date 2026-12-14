import React, { useState, useMemo, useEffect } from 'react';
import {
  INITIAL_LOGS,
  getCurrentTimestamp
} from '../services/iotApiService';

import { buildRoomCommandBatch } from '../services/roomCommands';
import { createRoom, loadRoomRegistry, saveRoomRegistry } from '../services/roomRegistry';
import {
  sendTuyaDoorCommand,
  fetchTuyaDoorStatus,
  resolveRoomDoorDevice,
  saveDoorDeviceBinding
} from '../services/tuyaDoorService';
import {
  sendTuyaLightCommand,
  fetchTuyaLightStatus,
  resolveRoomLightDevice,
  saveLightDeviceBinding
} from '../services/tuyaLightService';

import { AutomationContext } from './automationState';
import { createId } from '../services/createId';
import { normalizeUserAccess, hasPermission, canAccessScreen as checkScreenAccess, getHomeScreen, validateAccessSettings } from '../services/permissions';
import { RESERVATIONS_STORAGE_KEY, readReservations, saveReservations, createReservation, cancelReservation, canControlReservation } from '../services/reservations';
import { validateUserDetails, updateManagedUser, changeUserActivation, checkUserCredentials } from '../services/userRegistry';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const STORAGE_USERS_KEY = 'autocet_registered_users';
const STORAGE_ACTIVE_USER_KEY = 'autocet_active_user_id';

const AVATAR_PALETTE = ['#086B43', '#16834F', '#0F5132', '#1B4332', '#2D6A4F'];

const getInitialsFromName = (name = '') => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'TI';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

const DEFAULT_REGISTERED_USERS = [
  {
    id: 'ti-user-1',
    name: 'Equipe de TI',
    email: 'ti@unicet.edu.br',
    role: 'Técnico de TI',
    password: 'unicet2026',
    avatarColor: '#086B43',
    avatarInitials: 'TI',
    avatarUrl: '',
    active: true,
    ...normalizeUserAccess({ accountType: 'administrator' })
  },
  {
    id: 'ti-user-2',
    name: 'Carlos Mendes (TI)',
    email: 'carlos.ti@unicet.edu.br',
    role: 'Analista de Infraestrutura',
    password: 'unicet2026',
    avatarColor: '#16834F',
    avatarInitials: 'CM',
    avatarUrl: '',
    active: true,
    ...normalizeUserAccess({ accountType: 'administrator' })
  },
  {
    id: 'ti-user-3',
    name: 'Ana Beatriz (TI)',
    email: 'ana.ti@unicet.edu.br',
    role: 'Especialista IoT / TI',
    password: 'unicet2026',
    avatarColor: '#0F5132',
    avatarInitials: 'AB',
    avatarUrl: '',
    active: true,
    ...normalizeUserAccess({ accountType: 'administrator' })
  }
];

const loadInitialUsers = () => {
  try {
    const raw = window.localStorage.getItem(STORAGE_USERS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((u, idx) => ({
          id: u.id || `ti-user-${idx + 1}`,
          name: u.name || 'Membro TI',
          email: String(u.email || '').trim().toLowerCase(),
          role: u.role || 'Técnico de TI',
          password: u.password || 'unicet2026',
          avatarColor: u.avatarColor || AVATAR_PALETTE[idx % AVATAR_PALETTE.length],
          avatarInitials: u.avatarInitials || getInitialsFromName(u.name),
          avatarUrl: u.avatarUrl || '',
          active: u.active !== false,
          ...normalizeUserAccess(u)
        }));
      }
    }
  } catch {
    // Fallback para usuários padrão caso o localStorage esteja indisponível/corrompido
  }

  try {
    window.localStorage.setItem(
      STORAGE_USERS_KEY,
      JSON.stringify(DEFAULT_REGISTERED_USERS)
    );
  } catch {
    // Ignora erro de escrita se armazenamento estiver bloqueado
  }

  return DEFAULT_REGISTERED_USERS;
};

const toPublicProfile = (user) => ({
  id: user.id,
  name: user.name,
  email: user.email,
  role: user.role,
  active: user.active !== false,
  ...normalizeUserAccess(user),
  avatarColor: user.avatarColor || '#086B43',
  avatarInitials: user.avatarInitials || getInitialsFromName(user.name),
  avatarUrl: user.avatarUrl || ''
});

const loadReservationStore = () => {
  try { return { items: readReservations(window.localStorage), error: '' }; }
  catch { return { items: [], error: 'Não foi possível ler as reservas deste navegador. Verifique o armazenamento antes de reservar.' }; }
};

export function AutomationProvider({ children }) {
  // Navegação principal: 'login' | 'dashboard' | 'floors' | 'room-control' | 'history' | 'profile' | 'rooms' | 'users' | 'reservations'
  const [currentScreen, setCurrentScreen] = useState('login');
  const [authenticatedUserId, setAuthenticatedUserId] = useState(null);
  const [selectedFloor, setSelectedFloor] = useState('Subsolo');
  const [selectedRoomId, setSelectedRoomId] = useState('sub-lab-01');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Usuários autorizados da Equipe de TI (persistidos em localStorage)
  const [registeredUsers, setRegisteredUsers] = useState(loadInitialUsers);

  const currentUser = registeredUsers.find((user) => user.id === authenticatedUserId);
  const can = (permission) => hasPermission(currentUser, permission);
  const canAccessScreen = (screen) => checkScreenAccess(currentUser, screen);
  const homeScreen = getHomeScreen(currentUser);
  const accessDenied = () => ({ ok: false, error: 'Você não tem permissão para realizar esta ação.' });

  // Estado do Usuário Autenticado (Tela 3 - Meu Perfil)
  const [userProfile, setUserProfile] = useState(() => {
    const users = loadInitialUsers();
    try {
      const activeId = window.localStorage.getItem(STORAGE_ACTIVE_USER_KEY);
      if (activeId) {
        const found = users.find((u) => u.id === activeId);
        if (found) return toPublicProfile(found);
      }
    } catch {
      // Fallback para o primeiro usuário cadastrado
    }
    return toPublicProfile(users[0]);
  });

  // Estado dos Ambientes (IoT State)
  const [rooms, setRooms] = useState(() => loadRoomRegistry({ getItem: (key) => window.localStorage.getItem(key) }));
  const activeRooms = useMemo(() => rooms.filter((room) => room.active !== false), [rooms]);
  const [reservationStore, setReservationStore] = useState(loadReservationStore);
  const [logs, setLogs] = useState(INITIAL_LOGS);
  const [lastSync, setLastSync] = useState('10/12/2026 às 14:35');
  const [loadingAction, setLoadingAction] = useState(null); // ex: 'light', 'door', 'ac', 'temp'

  // Estado de busca de ambientes (limpo ao abrir andar pelo Dashboard)
  const [roomSearchQuery, setRoomSearchQuery] = useState('');

  // Modais e Notificações globais
  const [toast, setToast] = useState(null);
  const [confirmModal, setConfirmModal] = useState(null); // { title, description, confirmLabel, onConfirm, danger }
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [architectureModalOpen, setArchitectureModalOpen] = useState(false);

  // Helper para exibir feedback visual (Toast)
  const showToast = (message, type = 'success') => {
    setToast({ message, type, id: createId('toast') });
  };

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3800);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const syncReservations = (event) => {
      if (event.key === RESERVATIONS_STORAGE_KEY || event.key === null) setReservationStore(loadReservationStore());
    };
    window.addEventListener('storage', syncReservations);
    return () => window.removeEventListener('storage', syncReservations);
  }, []);

  useEffect(() => {
    const syncUsers = (event) => {
      if (event.key !== STORAGE_USERS_KEY) return;
      const users = loadInitialUsers();
      setRegisteredUsers(users);
      if (!authenticatedUserId) return;
      const updated = users.find((item) => item.id === authenticatedUserId);
      if (!updated || updated.active === false) {
        setAuthenticatedUserId(null); setCurrentScreen('login'); setConfirmModal(null); setPasswordModalOpen(false); setArchitectureModalOpen(false);
      } else {
        setUserProfile(toPublicProfile(updated));
        if (!checkScreenAccess(updated, currentScreen)) { setCurrentScreen(getHomeScreen(updated)); setConfirmModal(null); setPasswordModalOpen(false); setArchitectureModalOpen(false); }
      }
    };
    window.addEventListener('storage', syncUsers);
    return () => window.removeEventListener('storage', syncUsers);
  }, [authenticatedUserId, currentScreen]);

  // Persiste lista de usuários autorizados no localStorage
  useEffect(() => {
    try {
      window.localStorage.setItem(
        STORAGE_USERS_KEY,
        JSON.stringify(registeredUsers)
      );
    } catch {
      // Evita falha silenciosa caso a imagem exceda o limite do localStorage
    }
  }, [registeredUsers]);

  // Persiste ID do usuário ativo no localStorage
  useEffect(() => {
    if (!userProfile?.id) return;
    try {
      window.localStorage.setItem(STORAGE_ACTIVE_USER_KEY, userProfile.id);
    } catch {
      // Ignora erro de escrita
    }
  }, [userProfile?.id]);

  // Autenticação das contas cadastradas no armazenamento local
  const authenticateUser = (rawEmail, rawPassword) => {
    const result = checkUserCredentials(registeredUsers, rawEmail, rawPassword);
    if (!result.ok) return result;
    const profile = toPublicProfile(result.user);
    setUserProfile(profile);
    setAuthenticatedUserId(result.user.id);
    return { ok: true, user: profile, screen: getHomeScreen(result.user) };
  };

  // Recuperação / redefinição de senha na Tela de Login (BUG-02)
  const resetUserPassword = (rawEmail, newPassword, confirmPassword) => {
    const email = String(rawEmail || '').trim().toLowerCase();
    const nextPwd = String(newPassword || '');
    const confirmPwd = String(confirmPassword || '');

    if (!email || !nextPwd.trim() || !confirmPwd.trim()) {
      return {
        ok: false,
        error: 'Preencha todos os campos obrigatórios para redefinir a senha.'
      };
    }

    if (!EMAIL_REGEX.test(email)) {
      return {
        ok: false,
        error: 'Informe um endereço de e-mail válido.'
      };
    }

    const foundUser = registeredUsers.find(
      (u) => u.email.trim().toLowerCase() === email
    );

    if (!foundUser) {
      return {
        ok: false,
        error:
          'E-mail não encontrado: este endereço não está cadastrado na Equipe de TI da UNI-CET.'
      };
    }

    if (foundUser.active === false) return { ok: false, error: 'Esta conta está desativada. Solicite a reativação à equipe de TI.' };

    if (nextPwd.trim().length < 6) {
      return {
        ok: false,
        error: 'A nova senha deve conter no mínimo 6 caracteres.'
      };
    }

    if (nextPwd !== confirmPwd) {
      return {
        ok: false,
        error: 'A confirmação da nova senha não confere.'
      };
    }

    setRegisteredUsers((prev) =>
      prev.map((u) =>
        u.id === foundUser.id ? { ...u, password: nextPwd } : u
      )
    );

    return { ok: true, email };
  };

  // Alteração de senha pelo usuário logado (Tela 3 - Meu Perfil)
  const changeCurrentUserPassword = (currentPassword, newPassword, confirmPassword) => {
    if (!can('profile')) return accessDenied();
    const currentPwd = String(currentPassword || '');
    const nextPwd = String(newPassword || '');
    const confirmPwd = String(confirmPassword || '');

    if (!currentPwd.trim() || !nextPwd.trim() || !confirmPwd.trim()) {
      return {
        ok: false,
        error: 'Preencha a senha atual, a nova senha e a confirmação.'
      };
    }

    const activeUser = registeredUsers.find((u) => u.id === userProfile.id);
    if (!activeUser || activeUser.password !== currentPwd) {
      return {
        ok: false,
        error: 'A senha atual informada está incorreta.'
      };
    }

    if (nextPwd.trim().length < 6) {
      return {
        ok: false,
        error: 'A nova senha deve conter no mínimo 6 caracteres.'
      };
    }

    if (nextPwd !== confirmPwd) {
      return {
        ok: false,
        error: 'A confirmação da nova senha não confere.'
      };
    }

    setRegisteredUsers((prev) =>
      prev.map((u) =>
        u.id === activeUser.id ? { ...u, password: nextPwd } : u
      )
    );

    return { ok: true };
  };

  const persistManagedUsers = (users) => {
    try {
      window.localStorage.setItem(STORAGE_USERS_KEY, JSON.stringify(users));
      setRegisteredUsers(users);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Não foi possível salvar os usuários neste navegador. Verifique o armazenamento e tente novamente.' };
    }
  };

  const registerTiMember = (input) => {
    if (!can('users')) return accessDenied();
    const access = validateAccessSettings(input);
    if (!access.ok) return access;
    const result = validateUserDetails(registeredUsers, input);
    if (!result.ok) return result;
    const password = String(input.password || '');
    if (password.trim().length < 6) return { ok: false, error: 'A senha inicial deve conter no mínimo 6 caracteres.' };
    const user = {
      ...result.details,
      id: createId('ti-user'),
      password, active: input.active !== false, ...access.access,
      avatarColor: AVATAR_PALETTE[registeredUsers.length % AVATAR_PALETTE.length],
      avatarInitials: getInitialsFromName(result.details.name), avatarUrl: ''
    };
    const saved = persistManagedUsers([...registeredUsers, user]);
    return saved.ok ? { ok: true, user } : saved;
  };

  const editManagedUser = (userId, input) => {
    if (!can('users')) return accessDenied();
    const result = updateManagedUser(registeredUsers, userId, input);
    if (!result.ok) return result;
    const user = { ...result.user, avatarInitials: getInitialsFromName(result.user.name) };
    const saved = persistManagedUsers(result.users.map((item) => item.id === userId ? user : item));
    if (!saved.ok) return saved;
    if (userId === userProfile.id) {
      setUserProfile(toPublicProfile(user));
      if (!checkScreenAccess(user, currentScreen)) { setCurrentScreen(getHomeScreen(user)); setConfirmModal(null); setPasswordModalOpen(false); setArchitectureModalOpen(false); }
    }
    return { ok: true, user };
  };

  const setUserActive = (userId, active) => {
    if (!can('users')) return accessDenied();
    const result = changeUserActivation(registeredUsers, userId, active, userProfile.id);
    if (!result.ok) return result;
    const saved = persistManagedUsers(result.users);
    return saved.ok ? { ok: true, user: result.user } : saved;
  };

  // Atualiza dados cadastrais do perfil ativo e persiste em registeredUsers (BUG-04)
  const updateCurrentUserProfile = ({ name, email, role }) => {
    if (!can('profile')) return accessDenied();
    const cleanName = String(name || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanRole = String(role || '').trim();

    if (!cleanName || !cleanEmail || !cleanRole) {
      return {
        ok: false,
        error: 'Nome, e-mail e cargo não podem ficar vazios.'
      };
    }

    if (!EMAIL_REGEX.test(cleanEmail)) {
      return {
        ok: false,
        error: 'Informe um endereço de e-mail válido.'
      };
    }

    const duplicate = registeredUsers.some(
      (u) =>
        u.id !== userProfile.id &&
        u.email.trim().toLowerCase() === cleanEmail
    );
    if (duplicate) {
      return {
        ok: false,
        error: 'Este e-mail já está em uso por outro membro da Equipe de TI.'
      };
    }

    const initials = getInitialsFromName(cleanName);

    setUserProfile((prev) => ({
      ...prev,
      name: cleanName,
      email: cleanEmail,
      role: cleanRole,
      avatarInitials: initials
    }));

    setRegisteredUsers((prev) =>
      prev.map((u) =>
        u.id === userProfile.id
          ? {
              ...u,
              name: cleanName,
              email: cleanEmail,
              role: cleanRole,
              avatarInitials: initials
            }
          : u
      )
    );

    return { ok: true };
  };

  // Atualiza ou remove foto do perfil ativo e persiste em registeredUsers (BUG-04)
  const updateCurrentUserPhoto = (avatarUrl) => {
    if (!can('profile')) return accessDenied();
    setUserProfile((prev) => ({
      ...prev,
      avatarUrl: avatarUrl || ''
    }));

    setRegisteredUsers((prev) =>
      prev.map((u) =>
        u.id === userProfile.id ? { ...u, avatarUrl: avatarUrl || '' } : u
      )
    );
  };

  // Ambiente selecionado atualmente na Tela 5
  const selectedRoom = useMemo(
    () => activeRooms.find((r) => r.id === selectedRoomId),
    [activeRooms, selectedRoomId]
  );

  // Indicadores calculados em tempo real para o Dashboard (Tela 2)
  const metrics = useMemo(() => {
    const total = activeRooms.length;
    const onlineCount = activeRooms.filter((r) => r.online).length;
    const offlineCount = total - onlineCount;
    const lightsOn = activeRooms.filter((r) => r.light).length;
    const lightsOff = total - lightsOn;
    const doorsClosed = activeRooms.filter((r) => !r.doorOpen).length;
    const doorsOpen = total - doorsClosed;
    const acOn = activeRooms.filter((r) => r.acOn).length;
    const acOff = total - acOn;

    return {
      total,
      onlineCount,
      offlineCount,
      lightsOn,
      lightsOff,
      doorsClosed,
      doorsOpen,
      acOn,
      acOff
    };
  }, [activeRooms]);

  // Registra ação no Histórico e atualiza timestamp do sistema
  const registerAuditLog = (room, equipment, action, status = 'Sucesso') => {
    const timeStr = getCurrentTimestamp();
    const newEntry = {
      id: createId('log'),
      timestamp: timeStr,
      period: '7d',
      user: userProfile.name,
      room: room.name,
      floor: room.floor,
      equipment,
      action,
      status
    };
    setLogs((prev) => [newEntry, ...prev]);
    setLastSync(timeStr.replace(' - ', ' às '));
  };

  // Sincroniza status real (online/offline e aberta/fechada) de uma porta vinculada à Tuya
  const syncRoomDoorStatus = async (roomId) => {
    const targetRoom = rooms.find((r) => r.id === roomId);
    if (!targetRoom || !resolveRoomDoorDevice(targetRoom)) return;
    const status = await fetchTuyaDoorStatus(targetRoom);
    if (!status.ok || status.skipped) return;
    setRooms((prev) =>
      prev.map((r) => {
        if (r.id !== roomId) return r;
        return {
          ...r,
          online: typeof status.online === 'boolean' ? status.online : r.online,
          doorOpen: typeof status.doorOpen === 'boolean' ? status.doorOpen : r.doorOpen
        };
      })
    );
  };

  // Vincula ou remove o Device ID da Tuya de uma sala (uso da Equipe 4 / Equipe 5)
  const bindTuyaDoorDevice = (roomId, deviceId, dpCode = '') => {
    saveDoorDeviceBinding(roomId, deviceId, dpCode);
    const cleanId = String(deviceId || '').trim();
    const cleanDp = String(dpCode || '').trim();
    setRooms((prev) => {
      const updated = prev.map((r) =>
        r.id === roomId
          ? {
              ...r,
              tuyaDoorDeviceId: cleanId || undefined,
              tuyaDoorDpCode: cleanDp || undefined
            }
          : r
      );
      try {
        saveRoomRegistry(window.localStorage, updated);
      } catch {
        // Ignora erro de escrita caso armazenamento esteja bloqueado
      }
      return updated;
    });
  };

  // Sincroniza status real (online/offline e ligada/desligada) de uma luz vinculada à Tuya/Smart Life
  const syncRoomLightStatus = async (roomId) => {
    const targetRoom = rooms.find((r) => r.id === roomId);
    if (!targetRoom || !resolveRoomLightDevice(targetRoom)) return;
    const status = await fetchTuyaLightStatus(targetRoom);
    if (!status.ok || status.skipped) return;
    setRooms((prev) =>
      prev.map((r) => {
        if (r.id !== roomId) return r;
        return {
          ...r,
          online: typeof status.online === 'boolean' ? status.online : r.online,
          light: typeof status.light === 'boolean' ? status.light : r.light
        };
      })
    );
  };

  // Vincula ou remove o Device ID da Tuya/Smart Life para iluminação de uma sala
  const bindTuyaLightDevice = (roomId, deviceId, dpCode = '') => {
    saveLightDeviceBinding(roomId, deviceId, dpCode);
    const cleanId = String(deviceId || '').trim();
    const cleanDp = String(dpCode || '').trim();
    setRooms((prev) => {
      const updated = prev.map((r) =>
        r.id === roomId
          ? {
              ...r,
              tuyaLightDeviceId: cleanId || undefined,
              tuyaLightDpCode: cleanDp || undefined
            }
          : r
      );
      try {
        saveRoomRegistry(window.localStorage, updated);
      } catch {
        // Ignora erro de escrita caso armazenamento esteja bloqueado
      }
      return updated;
    });
  };

  // Executa comando IoT (API Tuya/Smart Life para portas e luzes + simulação para demais casos)
  const executeRoomCommand = (roomId, commandType, nextValue, customLabel) => {
    if (!can('controls')) { showToast(accessDenied().error, 'error'); return; }
    const targetRoom = rooms.find((r) => r.id === roomId);
    if (!targetRoom || targetRoom.active === false) {
      showToast('A sala está desativada ou não está disponível para controle.', 'error');
      return;
    }

    if (!targetRoom.online && commandType !== 'toggleOnline') {
      showToast(
        `Falha de comunicação: ${targetRoom.name} está Offline no momento.`,
        'error'
      );
      registerAuditLog(
        targetRoom,
        customLabel?.equip || 'Dispositivo',
        customLabel?.action || 'Comando remoto',
        'Falha'
      );
      return;
    }

    if (loadingAction) return;

    if (commandType === 'door' || commandType === 'light') {
      const isDoor = commandType === 'door';
      const defaultEquip = isDoor ? 'Porta' : 'Luz';
      const defaultAction = isDoor
        ? (nextValue ? 'Abrir' : 'Fechar')
        : (nextValue ? 'Ligar' : 'Desligar');
      const runner = isDoor ? sendTuyaDoorCommand : sendTuyaLightCommand;

      setLoadingAction(commandType);
      runner(targetRoom, nextValue).then((result) => {
        setLoadingAction(null);
        if (!result.ok) {
          registerAuditLog(
            targetRoom,
            customLabel?.equip || defaultEquip,
            customLabel?.action || defaultAction,
            'Falha'
          );
          showToast(
            result.error || `Falha ao acionar ${defaultEquip.toLowerCase()} de ${targetRoom.name}.`,
            'error'
          );
          return;
        }

        setRooms((prev) =>
          prev.map((r) => {
            if (r.id !== roomId) return r;
            return isDoor
              ? { ...r, doorOpen: result.doorOpen }
              : { ...r, light: result.light };
          })
        );

        const equipLabel = customLabel?.equip || defaultEquip;
        const actionLabel = customLabel?.action || defaultAction;
        registerAuditLog(targetRoom, equipLabel, actionLabel, 'Sucesso');

        const sourceTag = result.mode === 'tuya-cloud' ? '[API Tuya / Smart Life]' : '[Simulação IoT]';
        showToast(
          `${sourceTag} ${equipLabel} — ${actionLabel} em ${targetRoom.name}.`,
          'success'
        );
      });
      return;
    }

    setLoadingAction(commandType);
    setTimeout(() => {
      setRooms((prev) =>
        prev.map((r) => {
          if (r.id !== roomId) return r;
          if (commandType === 'light') return { ...r, light: nextValue };
          if (commandType === 'ac') return { ...r, acOn: nextValue };
          if (commandType === 'temp') return { ...r, acTemp: nextValue };
          if (commandType === 'toggleOnline') return { ...r, online: nextValue };
          return r;
        })
      );
      setLoadingAction(null);

      if (commandType === 'toggleOnline') {
        showToast(
          `${targetRoom.name} agora está ${nextValue ? 'Online' : 'Offline (Simulação)'}.`,
          nextValue ? 'success' : 'warning'
        );
      } else {
        registerAuditLog(
          targetRoom,
          customLabel.equip,
          customLabel.action,
          'Sucesso'
        );
        showToast(
          `[Simulação IoT] ${customLabel.equip} — ${customLabel.action} em ${targetRoom.name}.`,
          'success'
        );
      }
    }, 360);
  };

  // Comandos da tabela: uma atualização compartilhada para todas as salas filtradas.
  const applyRoomCommands = (roomIds, command, enabled) => {
    if (loadingAction) {
      showToast('Aguarde a operação em andamento e tente novamente.', 'info');
      return;
    }

    const ids = new Set(roomIds);
    const affectsDoor = command === 'general' || command === 'door';
    const affectsLight = command === 'general' || command === 'light';
    const tuyaDoorTargets = affectsDoor
      ? rooms.filter(
          (room) =>
            ids.has(room.id) &&
            room.active !== false &&
            room.online &&
            room.doorOpen !== enabled &&
            Boolean(resolveRoomDoorDevice(room))
        )
      : [];
    const tuyaLightTargets = affectsLight
      ? rooms.filter(
          (room) =>
            ids.has(room.id) &&
            room.active !== false &&
            room.online &&
            room.light !== enabled &&
            Boolean(resolveRoomLightDevice(room))
        )
      : [];

    if (!tuyaDoorTargets.length && !tuyaLightTargets.length) {
      const batch = buildRoomCommandBatch(rooms, roomIds, command, enabled);
      if (batch.entries.length) {
        const timestamp = getCurrentTimestamp();
        const batchId = createId('batch');
        setRooms(batch.rooms);
        setLogs((prev) => [
          ...batch.entries.map((entry, index) => ({
            ...entry, id: `log-${batchId}-${index}`, timestamp, period: '7d', user: userProfile.name
          })),
          ...prev
        ]);
        setLastSync(timestamp.replace(' - ', ' às '));
      }
      if (batch.offlineCount) {
        showToast(`${batch.changedCount} dispositivo(s) atualizado(s). ${batch.offlineCount} ambiente(s) offline: comandos não executados.`, 'warning');
      } else {
        showToast(batch.changedCount
          ? `${batch.changedCount} dispositivo(s) ${enabled ? 'ativado(s)' : 'desativado(s)'}.`
          : 'Os dispositivos selecionados já estão no estado solicitado.', 'success');
      }
      return;
    }

    setLoadingAction(affectsLight && !affectsDoor ? 'light' : 'door');
    Promise.all([
      Promise.all(
        tuyaDoorTargets.map(async (room) => ({
          roomId: room.id,
          result: await sendTuyaDoorCommand(room, enabled)
        }))
      ),
      Promise.all(
        tuyaLightTargets.map(async (room) => ({
          roomId: room.id,
          result: await sendTuyaLightCommand(room, enabled)
        }))
      )
    ]).then(([doorResponses, lightResponses]) => {
      setLoadingAction(null);
      const doorOutcomeByRoom = new Map(
        doorResponses.map((item) => [item.roomId, item.result])
      );
      const lightOutcomeByRoom = new Map(
        lightResponses.map((item) => [item.roomId, item.result])
      );

      const batch = buildRoomCommandBatch(rooms, roomIds, command, enabled);
      const failedDoorRoomIds = new Set();
      const failedLightRoomIds = new Set();

      const adjustedEntries = batch.entries.map((entry) => {
        if (entry.status !== 'Sucesso') return entry;
        if (entry.equipment === 'Porta') {
          const matchedRoom = tuyaDoorTargets.find(
            (r) => r.name === entry.room && r.floor === entry.floor
          );
          const outcome = matchedRoom ? doorOutcomeByRoom.get(matchedRoom.id) : null;
          if (outcome && !outcome.ok) {
            failedDoorRoomIds.add(matchedRoom.id);
            return { ...entry, status: 'Falha' };
          }
        }
        if (entry.equipment === 'Luz') {
          const matchedRoom = tuyaLightTargets.find(
            (r) => r.name === entry.room && r.floor === entry.floor
          );
          const outcome = matchedRoom ? lightOutcomeByRoom.get(matchedRoom.id) : null;
          if (outcome && !outcome.ok) {
            failedLightRoomIds.add(matchedRoom.id);
            return { ...entry, status: 'Falha' };
          }
        }
        return entry;
      });

      const adjustedRooms = batch.rooms.map((room) => ({
        ...room,
        ...(failedDoorRoomIds.has(room.id) ? { doorOpen: !enabled } : {}),
        ...(failedLightRoomIds.has(room.id) ? { light: !enabled } : {})
      }));
      const totalFailures = failedDoorRoomIds.size + failedLightRoomIds.size;
      const adjustedChangedCount = Math.max(0, batch.changedCount - totalFailures);

      if (adjustedEntries.length) {
        const timestamp = getCurrentTimestamp();
        const batchId = createId('batch');
        setRooms(adjustedRooms);
        setLogs((prev) => [
          ...adjustedEntries.map((entry, index) => ({
            ...entry,
            id: `log-${batchId}-${index}`,
            timestamp,
            period: '7d',
            user: userProfile.name
          })),
          ...prev
        ]);
        setLastSync(timestamp.replace(' - ', ' às '));
      }

      if (totalFailures || batch.offlineCount) {
        showToast(
          `${adjustedChangedCount} dispositivo(s) atualizado(s). ${totalFailures + batch.offlineCount} falha(s) de comunicação.`,
          'warning'
        );
      } else {
        showToast(
          adjustedChangedCount
            ? `${adjustedChangedCount} dispositivo(s) ${enabled ? 'ativado(s)' : 'desativado(s)'}.`
            : 'Os dispositivos selecionados já estão no estado solicitado.',
          'success'
        );
      }
    });
  };

  const executeRoomCommands = (roomIds, command, enabled) => {
    if (!can('controls')) { showToast(accessDenied().error, 'error'); return; }
    applyRoomCommands(roomIds, command, enabled);
  };

  const persistRoomRegistry = (nextRooms) => {
    try {
      saveRoomRegistry(window.localStorage, nextRooms);
      setRooms(nextRooms);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Não foi possível salvar as salas neste navegador. Verifique o armazenamento disponível e tente novamente.' };
    }
  };

  const registerRoom = (input) => {
    if (!can('rooms')) return accessDenied();
    const result = createRoom(rooms, input, createId('room'));
    if (!result.ok) return result;
    const saved = persistRoomRegistry([...rooms, result.room]);
    if (!saved.ok) return saved;
    registerAuditLog(result.room, 'Ambiente', 'Cadastrar sala');
    showToast(`${result.room.name} cadastrada com sucesso.`, 'success');
    return result;
  };

  const setRoomActive = (roomId, active) => {
    if (!can('rooms')) return accessDenied();
    if (loadingAction) return { ok: false, error: 'Aguarde o comando em andamento antes de alterar a sala.' };
    const room = rooms.find((item) => item.id === roomId);
    if (!room) return { ok: false, error: 'Sala não encontrada.' };
    if ((room.active !== false) === active) return { ok: true };
    const saved = persistRoomRegistry(rooms.map((item) => item.id === roomId ? { ...item, active } : item));
    if (!saved.ok) return saved;
    registerAuditLog(room, 'Ambiente', active ? 'Ativar sala' : 'Desativar sala');
    showToast(`${room.name} ${active ? 'ativada' : 'desativada'}.`, 'success');
    return { ok: true };
  };

  const refreshReservations = () => setReservationStore(loadReservationStore());

  const reserveRoom = (input) => {
    if (!can('reservations')) return accessDenied();
    try {
      const latest = readReservations(window.localStorage);
      const user = registeredUsers.find((item) => item.id === userProfile.id);
      const id = createId('reservation');
      const result = createReservation(latest, rooms, user, input, id);
      if (!result.ok) { setReservationStore({ items: latest, error: '' }); return result; }
      saveReservations(window.localStorage, result.reservations);
      setReservationStore({ items: result.reservations, error: '' });
      showToast('Reserva confirmada. Ela já aparece na sua tela inicial.', 'success');
      return result;
    } catch {
      const error = 'Não foi possível consultar ou salvar as reservas. Verifique o armazenamento deste navegador e tente novamente.';
      setReservationStore((prev) => ({ ...prev, error }));
      return { ok: false, error };
    }
  };

  const cancelMyReservation = (id) => {
    if (!can('reservations')) return accessDenied();
    try {
      const latest = readReservations(window.localStorage);
      const result = cancelReservation(latest, id, userProfile.id);
      if (!result.ok) { setReservationStore({ items: latest, error: '' }); return result; }
      saveReservations(window.localStorage, result.reservations);
      setReservationStore({ items: result.reservations, error: '' });
      showToast('Reserva cancelada. O intervalo está disponível novamente.', 'success');
      return result;
    } catch {
      return { ok: false, error: 'Não foi possível salvar o cancelamento neste navegador.' };
    }
  };

  const executeReservationCommand = (reservationId, command, enabled) => {
    if (!can('reservations')) { showToast(accessDenied().error, 'error'); return; }
    try {
      const latest = readReservations(window.localStorage);
      const reservation = latest.find((item) => item.id === reservationId);
      const room = rooms.find((item) => item.id === reservation?.roomId);
      const user = registeredUsers.find((item) => item.id === userProfile.id);
      if (!user || user.active === false || !canControlReservation(reservation, userProfile.id, room)) {
        setReservationStore({ items: latest, error: '' });
        showToast('O controle só está disponível para o titular durante o horário de uma reserva válida, em uma sala ativa.', 'error');
        return;
      }
      applyRoomCommands([room.id], command, enabled);
    } catch {
      showToast('Não foi possível validar sua reserva. Atualize a consulta e tente novamente.', 'error');
    }
  };

  // Solicitação de Logout com confirmação
  const requestLogout = () => {
    setMobileMenuOpen(false);
    setConfirmModal({
      title: 'Sair do sistema AUTOCET?',
      description:
        'Sua sessão administrativa da equipe de TI será encerrada e você retornará para a tela de login.',
      confirmLabel: 'Confirmar saída',
      danger: true,
      onConfirm: () => {
        setConfirmModal(null);
        setCurrentScreen('login');
        setAuthenticatedUserId(null);
        setPasswordModalOpen(false);
        setArchitectureModalOpen(false);
        showToast('Sessão encerrada com segurança.', 'info');
      }
    });
  };

  // Navegação rápida para um andar específico (Dashboard -> Tela 4)
  const openFloorEnvironments = (floorName) => {
    if (!can('controls')) return;
    setSelectedFloor(floorName);
    setRoomSearchQuery('');
    setCurrentScreen('floors');
  };

  // Navegação rápida para controle de um ambiente (Tela 4 -> Tela 5)
  const openRoomControl = (room) => {
    if (!can('controls')) return;
    if (!room || room.active === false) return;
    setSelectedRoomId(room.id);
    setSelectedFloor(room.floor);
    setCurrentScreen('room-control');
    syncRoomDoorStatus(room.id);
  };

  const value = {
    currentScreen,
    setCurrentScreen,
    can,
    canAccessScreen,
    homeScreen,
    selectedFloor,
    setSelectedFloor,
    selectedRoomId,
    setSelectedRoomId,
    selectedRoom,
    mobileMenuOpen,
    setMobileMenuOpen,
    reservations: reservationStore.items,
    reservationsError: reservationStore.error,
    refreshReservations,
    reserveRoom,
    cancelMyReservation,
    executeReservationCommand,
    rooms: activeRooms,
    allRooms: rooms,
    registerRoom,
    setRoomActive,
    setRooms,
    logs,
    setLogs,
    lastSync,
    setLastSync,
    loadingAction,
    setLoadingAction,
    roomSearchQuery,
    setRoomSearchQuery,
    registeredUsers,
    userProfile: currentUser ? toPublicProfile(currentUser) : userProfile,
    setUserProfile,
    metrics,
    toast,
    setToast,
    confirmModal,
    setConfirmModal,
    passwordModalOpen,
    setPasswordModalOpen,
    architectureModalOpen,
    setArchitectureModalOpen,
    authenticateUser,
    resetUserPassword,
    changeCurrentUserPassword,
    registerTiMember,
    editManagedUser,
    setUserActive,
    updateCurrentUserProfile,
    updateCurrentUserPhoto,
    showToast,
    registerAuditLog,
    syncRoomDoorStatus,
    bindTuyaDoorDevice,
    syncRoomLightStatus,
    bindTuyaLightDevice,
    executeRoomCommand,
    executeRoomCommands,
    requestLogout,
    openFloorEnvironments,
    openRoomControl
  };

  return (
    <AutomationContext.Provider value={value}>
      {children}
    </AutomationContext.Provider>
  );
}