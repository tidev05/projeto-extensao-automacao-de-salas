# Integração de Portas — API Cloud Tuya (Equipe 4)

## 1. Configuração pela Equipe de TI
1. Copie `.env.example` para `.env` na raiz do projeto.
2. Preencha as credenciais da **Tuya IoT Platform**:
   - `TUYA_BASE_URL=https://openapi.tuyaus.com`
   - `TUYA_CLIENT_ID=<Access ID>`
   - `TUYA_CLIENT_SECRET=<Access Secret>`
   - `TUYA_DOOR_DP_CODE=switch_1`
3. Execute em dois terminais:
   - Terminal 1: `node server/tuya-proxy.js`
   - Terminal 2: `npm run dev`
4. Valide em `http://localhost:3001/api/tuya/health`.

## 2. Integração com a Equipe 5 (Cadastro/Exclusão de Dispositivos)
- **Ao cadastrar sala (`registerRoom`):** envie os campos opcionais `tuyaDoorDeviceId` e `tuyaDoorDpCode`.
- **Ao vincular ou remover porta em sala existente:** chame `bindTuyaDoorDevice(roomId, deviceId, dpCode)` pelo `useAutomation()` (passar `deviceId = ''` remove o vínculo).