import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
const Minio = require('../../apps/backend/node_modules/minio');

const baseUrl = process.env.E2E_BASE_URL || 'http://127.0.0.1:3001';
const mailhogUrl = process.env.E2E_MAILHOG_URL || 'http://127.0.0.1:8025';
const timeoutMs = Number(process.env.E2E_TIMEOUT_MS || 120000);
const execFileAsync = promisify(execFile);

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestJson(path, options = {}, expectedStatuses) {
  const allowedStatuses = expectedStatuses || (options.method === 'POST' ? [200, 201] : [200]);
  const headers = new Headers(options.headers || {});
  if (options.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  assert(
    allowedStatuses.includes(response.status),
    `${options.method || 'GET'} ${path} expected ${allowedStatuses.join(', ')}, got ${response.status}: ${text}`,
  );

  return { response, data, text };
}

async function waitFor(name, callback, deadline = Date.now() + timeoutMs) {
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await callback();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(1000);
  }

  throw new Error(`Timed out waiting for ${name}${lastError ? `: ${lastError.message}` : ''}`);
}

async function ensureTestBucket() {
  const client = new Minio.Client({
    endPoint: process.env.E2E_MINIO_ENDPOINT || '127.0.0.1',
    port: Number(process.env.E2E_MINIO_PORT || 9000),
    useSSL: false,
    accessKey: process.env.E2E_MINIO_ACCESS_KEY || 'lumina_e2e_minio',
    secretKey: process.env.E2E_MINIO_SECRET_KEY || 'lumina_e2e_minio_secret',
    pathStyle: true,
  });
  const bucket = process.env.E2E_MINIO_BUCKET || 'lumina-images';

  await waitFor(`E2E object storage bucket ${bucket}`, async () => {
    if (!(await client.bucketExists(bucket))) {
      await client.makeBucket(bucket, 'us-east-1');
    }
    return true;
  });
}

async function waitForMailCode(email, afterTimestamp) {
  return waitFor(`verification mail for ${email}`, async () => {
    const response = await fetch(`${mailhogUrl}/api/v2/messages?limit=100`);
    if (!response.ok) return null;

    const payload = await response.json();
    const messages = Array.isArray(payload.items) ? payload.items : [];
    const candidates = messages
      .filter((message) => {
        const serialized = JSON.stringify(message).toLowerCase();
        const createdAt = Date.parse(message.Created || message.created || '') || 0;
        return (
          serialized.includes(email.toLowerCase()) &&
          (createdAt === 0 || createdAt >= afterTimestamp)
        );
      })
      .sort((left, right) => {
        const leftTime = Date.parse(left.Created || left.created || '') || 0;
        const rightTime = Date.parse(right.Created || right.created || '') || 0;
        return rightTime - leftTime;
      });

    for (const message of candidates) {
      const body = message.Content?.Body || message.content?.body || JSON.stringify(message);
      const matches = [...String(body).matchAll(/(?<!\d)\d{6}(?!\d)/g)];
      const code = matches.at(-1)?.[0];
      if (code) return code;
    }
    return null;
  });
}

async function waitForMockSmsCode(phone) {
  return waitFor(`mock SMS for ${phone}`, async () => {
    const { stdout } = await execFileAsync(
      process.env.E2E_DOCKER_BIN || 'docker',
      ['compose', '-f', 'docker-compose.e2e.yml', '-p', 'lumina-e2e', 'exec', '-T', 'redis', 'redis-cli', 'GET', `sms:mock:last-code:${phone}`],
      { maxBuffer: 1024 * 1024 },
    );
    const code = String(stdout).trim();
    return /^\d{6}$/.test(code) ? code : null;
  });
}

async function sendCodeAndLogin(email) {
  const sentAt = Date.now() - 1000;
  await requestJson('/auth/send-code', {
    method: 'POST',
    body: { email },
  });
  const code = await waitForMailCode(email, sentAt);
  return requestJson('/auth/login', {
    method: 'POST',
    body: { email, code },
  });
}

async function registerAndLogin(email, nickname) {
  const sentAt = Date.now() - 1000;
  await requestJson('/auth/register/send-code', {
    method: 'POST',
    body: { email },
  });
  const code = await waitForMailCode(email, sentAt);
  return requestJson('/auth/register', {
    method: 'POST',
    body: {
      email,
      code,
      nickname,
      password: 'E2ePassword1',
      confirmPassword: 'E2ePassword1',
    },
  });
}

function authHeaders(token) {
  return { authorization: `Bearer ${token}` };
}

async function requestAuth(token, path, options = {}, expectedStatuses) {
  return requestJson(
    path,
    {
      ...options,
      headers: { ...authHeaders(token), ...(options.headers || {}) },
    },
    expectedStatuses,
  );
}

async function waitForSseEvent(response, predicate, deadline = Date.now() + timeoutMs) {
  assert(response.ok, `SSE connection returned ${response.status}`);
  assert(response.body, 'SSE connection did not return a body');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (Date.now() < deadline) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data: ')) continue;
        const payload = trimmed.slice(6);
        if (!payload) continue;
        const event = JSON.parse(payload);
        if (predicate(event)) return event;
      }
    }
  } finally {
    await reader.cancel();
  }

  throw new Error('Timed out waiting for SSE event');
}

async function pollImageTask(token, taskId) {
  return waitFor(`image task ${taskId}`, async () => {
    const result = await requestAuth(token, `/image/tasks/${taskId}`);
    if (result.data?.status === 'FAILED') {
      throw new Error(`image task failed: ${result.data.errorMessage || 'unknown error'}`);
    }
    return result.data?.status === 'SUCCESS' ? result.data : null;
  });
}

async function main() {
  await waitFor('backend health', async () => {
    const response = await fetch(`${baseUrl}/health`);
    return response.ok;
  });
  await ensureTestBucket();

  const frontend = await fetch('http://127.0.0.1:3000/login');
  assert(frontend.ok, `frontend /login returned ${frontend.status}`);

  const adminEmail = 'e2e-admin@example.com';
  const userEmail = `e2e-user-${Date.now()}@example.com`;
  const unregisteredEmail = `e2e-unregistered-${Date.now()}@example.com`;
  await requestJson(
    '/auth/send-code',
    {
      method: 'POST',
      body: { email: unregisteredEmail },
    },
    [200],
  );
  const adminLogin = await sendCodeAndLogin(adminEmail);
  const userLogin = await registerAndLogin(userEmail, 'E2E User');
  const adminToken = adminLogin.data.accessToken;
  let userToken = userLogin.data.accessToken;

  assert(adminToken && userToken, 'login did not return access tokens');
  assert(adminLogin.data.user.role === 'ADMIN', 'configured admin did not receive ADMIN role');
  assert(userLogin.data.user.role === 'USER', 'registered user did not receive USER role');
  assert(userLogin.data.user.nickname === 'E2E User', 'registered nickname was not persisted');

  const smsAdapterList = await requestAuth(adminToken, '/admin/sms-channels/adapters');
  assert(smsAdapterList.data.some((adapter) => adapter.type === 'MOCK'), 'Mock SMS adapter is not registered');
  assert(smsAdapterList.data.some((adapter) => adapter.type === 'CHUANGLAN'), 'Chuanglan SMS adapter is not registered');
  const smsChannel = await requestAuth(adminToken, '/admin/sms-channels', {
    method: 'POST',
    body: { name: 'E2E Mock SMS', type: 'MOCK', config: {}, isActive: true },
  });
  assert(smsChannel.data.type === 'MOCK', 'Mock SMS channel was not created');
  const smsChannelTest = await requestAuth(adminToken, `/admin/sms-channels/${smsChannel.data.id}/test`, { method: 'POST' });
  assert(smsChannelTest.data.ok === true, 'Mock SMS channel test failed');
  const chuanglanSmsChannel = await requestAuth(adminToken, '/admin/sms-channels', {
    method: 'POST',
    body: {
      name: 'E2E Chuanglan SMS',
      type: 'CHUANGLAN',
      config: { appId: 'e2e-chuanglan-appid', appSecret: 'e2e-chuanglan-secret', templateCode: 'e2e-template' },
      isActive: false,
    },
  });
  assert(chuanglanSmsChannel.data.type === 'CHUANGLAN', 'Chuanglan SMS channel was not created');
  assert(!JSON.stringify(chuanglanSmsChannel.data).includes('e2e-chuanglan-secret'), 'Chuanglan app secret leaked in admin response');

  const phone = `+86138${String(Date.now()).slice(-8)}`;
  await requestJson('/auth/register/send-code', { method: 'POST', body: { phone } });
  const phoneRegisterCode = await waitForMockSmsCode(phone);
  const phoneLogin = await requestJson('/auth/register', {
    method: 'POST',
    body: {
      phone,
      verificationMethod: 'sms',
      code: phoneRegisterCode,
      password: 'E2ePhone1',
      confirmPassword: 'E2ePhone1',
    },
  });
  assert(phoneLogin.data.user.email === null, 'phone-only registration unexpectedly has an email');
  assert(phoneLogin.data.user.phone === '138****' + phone.slice(-4), 'phone registration did not return a masked phone');
  const phonePasswordLogin = await requestJson('/auth/password-login', { method: 'POST', body: { phone, password: 'E2ePhone1' } });
  assert(phonePasswordLogin.data.user.id === phoneLogin.data.user.id, 'phone password login failed');
  await requestJson('/auth/send-code', { method: 'POST', body: { phone } });
  const phoneCode = await waitForMockSmsCode(phone);
  const phoneCodeLogin = await requestJson('/auth/login', { method: 'POST', body: { phone, code: phoneCode } });
  assert(phoneCodeLogin.data.user.id === phoneLogin.data.user.id, 'phone SMS login failed');

  const bindPhone = `+86139${String(Date.now()).slice(-8)}`;
  await requestAuth(userToken, '/auth/phone/send-code', { method: 'POST', body: { phone: bindPhone } });
  const bindCode = await waitForMockSmsCode(bindPhone);
  const boundUser = await requestAuth(userToken, '/auth/me/phone', {
    method: 'PATCH',
    body: { phone: bindPhone, code: bindCode, reauthMethod: 'password', currentPassword: 'E2ePassword1' },
  });
  assert(boundUser.data.phone === '139****' + bindPhone.slice(-4), 'legacy user phone binding failed');
  await requestAuth(userToken, '/auth/me', {}, [401]);

  const passwordLogin = await requestJson('/auth/password-login', {
    method: 'POST',
    body: { email: userEmail, password: 'E2ePassword1' },
  });
  assert(
    passwordLogin.data.user.id === userLogin.data.user.id,
    'password login returned a different user',
  );
  userToken = passwordLogin.data.accessToken;

  await requestJson(
    '/users/me/password',
    {
      method: 'PATCH',
      body: {
        currentPassword: 'E2ePassword1',
        newPassword: 'E2ePassword2',
        confirmPassword: 'E2ePassword2',
      },
    },
    [401],
  );
  await requestAuth(
    userToken,
    '/users/me/password',
    {
      method: 'PATCH',
      body: {
        currentPassword: 'WrongPassword1',
        newPassword: 'E2ePassword2',
        confirmPassword: 'E2ePassword2',
      },
    },
    [400],
  );
  const changedPassword = await requestAuth(userToken, '/users/me/password', {
    method: 'PATCH',
    body: {
      currentPassword: 'E2ePassword1',
      newPassword: 'E2ePassword2',
      confirmPassword: 'E2ePassword2',
    },
  });
  assert(changedPassword.data.message === '密码修改成功', 'password change did not succeed');
  await requestAuth(userToken, '/auth/me', {}, [401]);
  await requestJson(
    '/auth/password-login',
    {
      method: 'POST',
      body: { email: userEmail, password: 'E2ePassword1' },
    },
    [401],
  );
  const changedPasswordLogin = await requestJson('/auth/password-login', {
    method: 'POST',
    body: { email: userEmail, password: 'E2ePassword2' },
  });
  assert(changedPasswordLogin.data.user.id === userLogin.data.user.id, 'new password login failed');
  userToken = changedPasswordLogin.data.accessToken;

  const codeLogin = await sendCodeAndLogin(userEmail);
  assert(codeLogin.data.user.id === userLogin.data.user.id, 'code login returned a different user');

  const adminMe = await requestAuth(adminToken, '/auth/me');
  const userMe = await requestAuth(userToken, '/auth/me');
  assert(adminMe.data.role === 'ADMIN', 'admin /auth/me role mismatch');
  assert(userMe.data.email === userEmail, 'user /auth/me email mismatch');

  const userBalance = await requestAuth(userToken, '/wallet/balance');
  assert(Number(userBalance.data.balance) === 10, 'new user initial balance mismatch');
  await requestAuth(userToken, '/providers', {}, [403]);
  await requestAuth(userToken, '/admin/users', {}, [403]);

  const userId = userLogin.data.user.id;
  const adminUsers = await requestAuth(
    adminToken,
    `/admin/users?search=${encodeURIComponent(userEmail)}&limit=10`,
  );
  assert(
    adminUsers.data.items.some((item) => item.id === userId && item.email === userEmail),
    'admin user search did not return the new user',
  );

  const adminUserBefore = await requestAuth(adminToken, `/admin/users/${userId}`);
  assert(adminUserBefore.data.status === 'ACTIVE', 'new user admin status mismatch');
  assert(Number(adminUserBefore.data.wallet?.balance) === 10, 'admin user wallet balance mismatch');

  const suspendedUser = await requestAuth(adminToken, `/admin/users/${userId}/status`, {
    method: 'PATCH',
    body: { status: 'SUSPENDED' },
  });
  assert(suspendedUser.data.status === 'SUSPENDED', 'admin user suspension did not take effect');
  await requestAuth(userToken, '/wallet/balance', {}, [401]);

  const reactivatedUser = await requestAuth(adminToken, `/admin/users/${userId}/status`, {
    method: 'PATCH',
    body: { status: 'ACTIVE' },
  });
  assert(reactivatedUser.data.status === 'ACTIVE', 'admin user reactivation did not take effect');
  const reactivatedBalance = await requestAuth(userToken, '/wallet/balance');
  assert(Number(reactivatedBalance.data.balance) === 10, 'reactivated user wallet access mismatch');

  const supportConversation = await requestAuth(userToken, '/support/conversation');
  assert(
    supportConversation.data.conversation?.userId === userId,
    'support conversation was not created for the current user',
  );
  const supportConversationId = supportConversation.data.conversation.id;
  await requestAuth(userToken, '/support/admin/conversations', {}, [403]);

  const supportUserMessage = await requestAuth(userToken, '/support/conversation/messages', {
    method: 'POST',
    body: { content: 'E2E 客服咨询：如何使用客服功能？' },
  });
  assert(
    supportUserMessage.data.message.senderType === 'USER',
    'support user message sender type mismatch',
  );
  assert(
    supportUserMessage.data.conversation.adminUnreadCount === 1,
    'support admin unread count did not increase',
  );

  const supportQueue = await requestAuth(
    adminToken,
    '/support/admin/conversations?unread=ADMIN&limit=100',
  );
  const queuedSupportConversation = supportQueue.data.items.find(
    (item) => item.id === supportConversationId,
  );
  assert(queuedSupportConversation, 'admin support queue did not contain the user conversation');
  assert(
    queuedSupportConversation.adminUnreadCount === 1,
    'admin support queue unread count mismatch',
  );
  const supportUnread = await requestAuth(adminToken, '/support/admin/unread-count');
  assert(Number(supportUnread.data.unreadCount) >= 1, 'admin support unread total did not increase');

  const supportAdminMessages = await requestAuth(
    adminToken,
    `/support/admin/conversations/${supportConversationId}/messages`,
  );
  assert(
    supportAdminMessages.data.items === undefined &&
      supportAdminMessages.data.messages.some((item) => item.id === supportUserMessage.data.message.id),
    'admin support messages did not contain the user message',
  );
  const markedSupportRead = await requestAuth(
    adminToken,
    `/support/admin/conversations/${supportConversationId}/read`,
    { method: 'POST' },
  );
  assert(
    markedSupportRead.data.conversation.adminUnreadCount === 0,
    'admin support read marker did not clear unread count',
  );

  const supportEventsResponse = await fetch(`${baseUrl}/support/conversation/events`, {
    headers: authHeaders(userToken),
  });
  const supportEventPromise = waitForSseEvent(
    supportEventsResponse,
    (event) => event.type === 'message' && event.message?.conversationId === supportConversationId,
  );

  const supportAdminReply = await requestAuth(
    adminToken,
    `/support/admin/conversations/${supportConversationId}/messages`,
    {
      method: 'POST',
      body: { content: 'E2E 客服回复：请在客服页面直接发送消息。' },
    },
  );
  assert(
    supportAdminReply.data.message.senderType === 'ADMIN' &&
      supportAdminReply.data.conversation.status === 'WAITING_FOR_USER',
    'admin support reply did not update sender or status',
  );
  const supportEvent = await supportEventPromise;
  assert(
    supportEvent.message.id === supportAdminReply.data.message.id,
    'user support SSE did not contain the admin reply',
  );
  const supportUserMessages = await requestAuth(userToken, '/support/conversation/messages');
  assert(
    supportUserMessages.data.messages.some((item) => item.id === supportAdminReply.data.message.id),
    'user support messages did not contain the admin reply',
  );

  const closedSupport = await requestAuth(
    adminToken,
    `/support/admin/conversations/${supportConversationId}/status`,
    { method: 'PATCH', body: { status: 'CLOSED' } },
  );
  assert(
    closedSupport.data.conversation.status === 'CLOSED',
    'support conversation did not close',
  );
  await requestAuth(
    adminToken,
    `/support/admin/conversations/${supportConversationId}/messages`,
    { method: 'POST', body: { content: 'closed message' } },
    [400],
  );
  const reopenedSupport = await requestAuth(
    adminToken,
    `/support/admin/conversations/${supportConversationId}/status`,
    { method: 'PATCH', body: { status: 'WAITING_FOR_AGENT' } },
  );
  assert(
    reopenedSupport.data.conversation.status === 'WAITING_FOR_AGENT',
    'support conversation did not reopen',
  );

  const adjustmentReason = 'E2E balance adjustment';
  const balanceAdjustment = await requestAuth(adminToken, '/admin/wallet/adjustments', {
    method: 'POST',
    body: { userId, amount: 2.5, reason: adjustmentReason },
  });
  assert(balanceAdjustment.data.type === 'ADMIN_ADJUST', 'admin wallet adjustment type mismatch');
  assert(Number(balanceAdjustment.data.amount) === 2.5, 'admin wallet adjustment amount mismatch');
  assert(
    Number(balanceAdjustment.data.balance) === 12.5,
    'admin wallet adjustment balance mismatch',
  );
  assert(
    balanceAdjustment.data.reason === adjustmentReason,
    'admin wallet adjustment reason mismatch',
  );

  const userTransactions = await requestAuth(
    userToken,
    `/wallet/transactions?type=ADMIN_ADJUST&limit=10`,
  );
  assert(
    userTransactions.data.items.some(
      (item) =>
        item.type === 'ADMIN_ADJUST' &&
        item.reason === adjustmentReason &&
        Number(item.balance) === 12.5,
    ),
    'user wallet ledger did not expose the administrator balance adjustment',
  );

  const adminUserAfter = await requestAuth(adminToken, `/admin/users/${userId}`);
  assert(
    Number(adminUserAfter.data.wallet?.balance) === 12.5,
    'admin user balance was not persisted',
  );
  const adminTransactions = await requestAuth(
    adminToken,
    `/admin/users/${userId}/transactions?limit=10`,
  );
  assert(
    adminTransactions.data.items.some(
      (item) =>
        item.type === 'ADMIN_ADJUST' &&
        item.reason === adjustmentReason &&
        Number(item.balance) === 12.5,
    ),
    'admin user ledger did not contain the balance adjustment',
  );

  const provider = await requestAuth(adminToken, '/providers', {
    method: 'POST',
    body: {
      name: `mock-provider-${Date.now()}`,
      apiFormat: 'openai_compatible',
      supportsStreaming: true,
      config: {
        apiKey: 'e2e-key',
        baseUrl: 'http://mock-provider:8080/v1',
        timeout: 5000,
        rateLimit: 2,
      },
    },
  });
  const providerId = provider.data.id;
  const imageProvider = await requestAuth(adminToken, '/providers', {
    method: 'POST',
    body: {
      name: `mock-image-provider-${Date.now()}`,
      apiFormat: 'openai_compatible',
      supportsStreaming: false,
      config: {
        apiKey: 'e2e-image-key',
        baseUrl: 'http://mock-provider:8080/v1',
        timeout: 5000,
        rateLimit: 10,
      },
    },
  });
  const imageProviderId = imageProvider.data.id;
  const contextProvider = await requestAuth(adminToken, '/providers', {
    method: 'POST',
    body: {
      name: `mock-context-provider-${Date.now()}`,
      apiFormat: 'openai_compatible',
      supportsStreaming: true,
      config: {
        apiKey: 'e2e-context-key',
        baseUrl: 'http://mock-provider:8080/v1',
        timeout: 5000,
        rateLimit: 100,
      },
    },
  });

  const chatModel = await requestAuth(adminToken, '/providers/models', {
    method: 'POST',
    body: {
      name: `e2e-chat-${Date.now()}`,
      displayName: 'E2E Chat',
      type: 'CHAT',
      pricing: { input: 1, output: 1 },
      maxTokens: 100,
      contextWindowTokens: 8192,
    },
  });
  const contextModel = await requestAuth(adminToken, '/providers/models', {
    method: 'POST',
    body: {
      name: `e2e-context-${Date.now()}`,
      displayName: 'E2E Context',
      type: 'CHAT',
      pricing: { input: 1, output: 1 },
      maxTokens: 128,
      contextWindowTokens: 4096,
    },
  });
  const imageModel = await requestAuth(adminToken, '/providers/models', {
    method: 'POST',
    body: {
      name: `e2e-image-${Date.now()}`,
      displayName: 'E2E Image',
      type: 'IMAGE',
      pricing: { perImage: 0.01 },
    },
  });

  await requestAuth(adminToken, `/providers/models/${chatModel.data.id}/upstreams`, {
    method: 'POST',
    body: {
      providerId,
      upstreamModelId: 'mock-chat-model',
      priority: 1,
      weight: 1,
    },
  });
  await requestAuth(adminToken, `/providers/models/${contextModel.data.id}/upstreams`, {
    method: 'POST',
    body: {
      providerId: contextProvider.data.id,
      upstreamModelId: 'mock-context-model',
      priority: 1,
      weight: 1,
    },
  });
  await requestAuth(adminToken, `/providers/models/${imageModel.data.id}/upstreams`, {
    method: 'POST',
    body: {
      providerId: imageProviderId,
      upstreamModelId: 'mock-image-model',
      priority: 1,
      weight: 1,
    },
  });

  const promptOptimizerBefore = await requestAuth(adminToken, '/admin/settings/prompt-optimizer');
  assert(
    promptOptimizerBefore.data && Object.hasOwn(promptOptimizerBefore.data, 'modelId'),
    'prompt optimizer setting response is missing modelId',
  );
  const promptOptimizerSetting = await requestAuth(adminToken, '/admin/settings/prompt-optimizer', {
    method: 'PATCH',
    body: { modelId: chatModel.data.id },
  });
  assert(
    promptOptimizerSetting.data.modelId === chatModel.data.id,
    'admin prompt optimizer model setting did not persist',
  );

  const currencyBefore = await requestAuth(adminToken, '/admin/settings/currency');
  assert(currencyBefore.data.code === 'PHOTON', 'currency code is not PHOTON');
  const currencySetting = await requestAuth(adminToken, '/admin/settings/currency', {
    method: 'PATCH',
    body: { photonPerCny: 100 },
  });
  assert(Number(currencySetting.data.photonPerCny) === 100, 'photon recharge rate did not persist');
  await requestAuth(userToken, '/admin/settings/currency', {}, [403]);

  await requestAuth(
    adminToken,
    '/admin/settings/object-storage/test',
    {
      method: 'POST',
      body: {
        endpoint: 'http://minio:9000',
        publicEndpoint: 'http://127.0.0.1:9000',
        region: 'us-east-1',
        bucket: 'lumina-images',
        forcePathStyle: true,
        accessKey: 'wrong-access-key',
        secretKey: 'wrong-secret-key',
        isActive: true,
      },
    },
    [400],
  );

  const objectStorageTest = await requestAuth(adminToken, '/admin/settings/object-storage/test', {
    method: 'POST',
    body: {
      endpoint: 'http://minio:9000',
      publicEndpoint: 'http://127.0.0.1:9000',
      region: 'us-east-1',
      bucket: 'lumina-images',
      forcePathStyle: true,
      accessKey: 'lumina_e2e_minio',
      secretKey: 'lumina_e2e_minio_secret',
      isActive: true,
    },
  });
  assert(objectStorageTest.data.ok === true, 'object storage connection test did not succeed');
  const objectStorageConfig = await requestAuth(adminToken, '/admin/settings/object-storage', {
    method: 'PATCH',
    body: {
      endpoint: 'http://minio:9000',
      publicEndpoint: 'http://127.0.0.1:9000',
      region: 'us-east-1',
      bucket: 'lumina-images',
      forcePathStyle: true,
      accessKey: 'lumina_e2e_minio',
      secretKey: 'lumina_e2e_minio_secret',
      isActive: true,
    },
  });
  assert(objectStorageConfig.data.enabled === true, 'object storage configuration was not enabled');
  assert(
    objectStorageConfig.data.secretKeyMasked &&
      !JSON.stringify(objectStorageConfig.data).includes('lumina_e2e_minio_secret'),
    'object storage secret key leaked from admin response',
  );
  await requestAuth(userToken, '/admin/settings/object-storage', {}, [403]);
  const optimizedPrompt = await requestAuth(userToken, '/image/optimize-prompt', {
    method: 'POST',
    body: { prompt: 'a tiny e2e test image' },
  });
  assert(
    optimizedPrompt.data.optimizedPrompt === 'E2E mock reply: a tiny e2e test image',
    'prompt optimizer did not call the configured chat model',
  );
  assert(Number.isFinite(Number(optimizedPrompt.data.cost)), 'prompt optimizer cost is invalid');
  await requestAuth(userToken, '/admin/settings/prompt-optimizer', {}, [403]);

  const visibleModels = await requestAuth(userToken, '/providers/models?type=CHAT');
  assert(
    visibleModels.data.some((model) => model.name === chatModel.data.name),
    'active chat model is not visible to regular user',
  );
  assert(
    visibleModels.data.some((model) => model.displayName === chatModel.data.displayName),
    'chat model display name is not visible to regular user',
  );
  assert(
    visibleModels.data.find((model) => model.id === contextModel.data.id)?.contextWindowTokens === 4096,
    'chat model context window was not returned to regular users',
  );

  const providerList = await requestAuth(adminToken, '/providers');
  const visibleProvider = providerList.data.find((item) => item.id === providerId);
  assert(visibleProvider, 'created provider is missing from admin list');
  assert(
    !Object.hasOwn(visibleProvider.config || {}, 'apiKey'),
    'provider API key leaked in admin list',
  );

  const upstreamList = await requestAuth(
    adminToken,
    `/providers/models/${chatModel.data.id}/upstreams`,
  );
  assert(
    upstreamList.data.every((item) => !Object.hasOwn(item.provider?.config || {}, 'apiKey')),
    'provider API key leaked through upstream management response',
  );

  const session = await requestAuth(userToken, '/chat/sessions', {
    method: 'POST',
    body: { title: 'E2E chat' },
  });
  const unsupportedImageForm = new FormData();
  unsupportedImageForm.append('sessionId', session.data.id);
  unsupportedImageForm.append('content', '不支持识图的模型');
  unsupportedImageForm.append('model', chatModel.data.name);
  unsupportedImageForm.append('images', new Blob(['not an image'], { type: 'image/png' }), 'bad.png');
  const invalidImageResponse = await fetch(`${baseUrl}/chat/messages`, {
    method: 'POST',
    headers: authHeaders(userToken),
    body: unsupportedImageForm,
  });
  assert(invalidImageResponse.status === 400, `invalid image type returned ${invalidImageResponse.status}`);

  const validPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const unsupportedModelForm = new FormData();
  unsupportedModelForm.append('sessionId', session.data.id);
  unsupportedModelForm.append('content', '未启用识图的模型');
  unsupportedModelForm.append('model', chatModel.data.name);
  unsupportedModelForm.append('images', new Blob([validPng], { type: 'image/png' }), 'valid.png');
  const unsupportedModelResponse = await fetch(`${baseUrl}/chat/messages`, {
    method: 'POST',
    headers: authHeaders(userToken),
    body: unsupportedModelForm,
  });
  assert(unsupportedModelResponse.status === 400, `model without vision returned ${unsupportedModelResponse.status}`);

  await requestAuth(adminToken, `/providers/models/${chatModel.data.id}`, {
    method: 'PATCH',
    body: { supportsVision: true },
  });

  const oversizedForm = new FormData();
  oversizedForm.append('sessionId', session.data.id);
  oversizedForm.append('content', '图片尺寸校验');
  oversizedForm.append('model', chatModel.data.name);
  const oversizedPng = Buffer.alloc(5 * 1024 * 1024 + 1);
  validPng.copy(oversizedPng);
  oversizedForm.append('images', new Blob([oversizedPng], { type: 'image/png' }), 'oversized.png');
  const oversizedResponse = await fetch(`${baseUrl}/chat/messages`, {
    method: 'POST',
    headers: authHeaders(userToken),
    body: oversizedForm,
  });
  assert([400, 413].includes(oversizedResponse.status), `oversized image returned unexpected status ${oversizedResponse.status}`);

  const streamForm = new FormData();
  streamForm.append('sessionId', session.data.id);
  streamForm.append('content', '请描述这张 E2E 图片');
  streamForm.append('model', chatModel.data.name);
  streamForm.append('maxTokens', '40');
  const testPng = Buffer.concat([validPng, Buffer.alloc(5 * 1024 * 1024 - validPng.length)]);
  streamForm.append('images', new Blob([testPng], { type: 'image/png' }), 'e2e.png');
  const streamResponse = await fetch(`${baseUrl}/chat/messages`, {
    method: 'POST',
    headers: authHeaders(userToken),
    body: streamForm,
  });
  const streamText = await streamResponse.text();
  assert(streamResponse.ok, `chat stream returned ${streamResponse.status}: ${streamText}`);
  const streamEvents = [...streamText.matchAll(/^data:\s*(\{.*\})$/gm)].map((match) =>
    JSON.parse(match[1]),
  );
  const streamedContent = streamEvents
    .filter((event) => event.type === 'content')
    .map((event) => event.content)
    .join('');
  assert(streamedContent.includes('E2E mock reply with image'), 'chat SSE did not forward the uploaded image to the provider');
  assert(
    streamEvents.some((event) => event.type === 'done'),
    'chat SSE did not finish with done event',
  );
  assert(streamEvents.some((event) => event.type === 'accepted' && event.attachments?.length === 1), 'chat SSE did not return the uploaded image');

  const messages = await requestAuth(userToken, `/chat/sessions/${session.data.id}/messages`);
  assert(messages.data.total === 2, `expected two chat messages, got ${messages.data.total}`);
  const userMessageWithImage = messages.data.messages.find((message) => message.role === 'USER');
  assert(userMessageWithImage?.attachments?.length === 1, 'chat history did not preserve the uploaded image');
  const storedChatImage = await fetch(userMessageWithImage.attachments[0].url);
  assert(storedChatImage.ok, `stored chat image was not accessible: ${storedChatImage.status}`);

  const rateLimitedChat = await requestAuth(
    userToken,
    '/chat/messages',
    {
      method: 'POST',
      body: {
        sessionId: session.data.id,
        content: '请再次回复 E2E',
        model: chatModel.data.name,
        maxTokens: 40,
      },
    },
    [503],
  );
  assert(
    rateLimitedChat.data.message === '所有上游均不可用',
    'provider sliding-window rate limit did not reject the second request',
  );

  const contextSession = await requestAuth(userToken, '/chat/sessions', {
    method: 'POST',
    body: { title: 'E2E context chat' },
  });
  const initialContext = await requestAuth(
    userToken,
    `/chat/context?model=${encodeURIComponent(contextModel.data.name)}&sessionId=${encodeURIComponent(contextSession.data.id)}`,
  );
  assert(initialContext.data.contextWindowTokens === 4096, 'context usage returned the wrong window size');
  assert(initialContext.data.reservedOutputTokens === 128, 'context usage did not reserve output tokens');
  assert(initialContext.data.inputBudgetTokens === 3968, 'context usage returned the wrong input budget');
  assert(initialContext.data.estimatedInputTokens === 0, 'new session context usage was not empty');

  for (const content of ['第一轮上下文消息', '第二轮上下文消息', '第三轮上下文消息']) {
    const form = new FormData();
    form.append('sessionId', contextSession.data.id);
    form.append('content', content);
    form.append('model', contextModel.data.name);
    const response = await fetch(`${baseUrl}/chat/messages`, {
      method: 'POST',
      headers: authHeaders(userToken),
      body: form,
    });
    const body = await response.text();
    assert(response.ok && body.includes('"type":"done"'), `context chat stream failed: ${response.status} ${body}`);
  }
  const compactedContext = await requestAuth(
    userToken,
    `/chat/sessions/${contextSession.data.id}/context/compact`,
    { method: 'POST', body: { model: contextModel.data.name } },
  );
  assert(compactedContext.data.compactedMessages === 2, 'context compaction did not summarize the oldest complete turn');
  assert(compactedContext.data.contextUsage.hasSummary, 'context compaction did not persist a summary');
  assert(compactedContext.data.contextUsage.compactedMessageCount === 2, 'context compaction count was not returned');
  const contextHistory = await requestAuth(userToken, `/chat/sessions/${contextSession.data.id}/messages`);
  assert(contextHistory.data.total === 6, 'context compaction removed original chat history');
  const compactLedger = await requestAuth(userToken, '/wallet/transactions?limit=100');
  assert(
    compactLedger.data.items.some((item) => item.reason === '聊天上下文压缩: E2E Context'),
    'context compaction charge did not use the user-facing model name',
  );

  function referenceForm(bytes = validPng, mimeType = 'image/png') {
    const form = new FormData();
    form.append('model', imageModel.data.name);
    form.append('prompt', 'edit the reference image');
    form.append('originalPrompt', 'original edit request');
    form.append('negativePrompt', 'blurry');
    form.append('aspectRatio', '1:1');
    form.append('imageCount', '2');
    form.append('referenceImage', new Blob([bytes], { type: mimeType }), 'reference.png');
    return form;
  }
  async function postReference(form, expectedStatus, token = userToken, requestKey) {
    const response = await fetch(`${baseUrl}/image/generate`, {
      method: 'POST', headers: { ...authHeaders(token), ...(requestKey ? { 'Idempotency-Key': requestKey } : {}) }, body: form,
    });
    const body = await response.json();
    assert(response.status === expectedStatus, `reference upload expected ${expectedStatus}, got ${response.status}: ${JSON.stringify(body)}`);
    return body;
  }

  assert(imageModel.data.supportsReferenceImage === false, 'reference capability should default off');
  await postReference(referenceForm(), 400);
  const enabledReferenceModel = await requestAuth(adminToken, `/providers/models/${imageModel.data.id}`, {
    method: 'PATCH', body: { supportsReferenceImage: true },
  });
  assert(enabledReferenceModel.data.supportsReferenceImage === true, 'reference capability was not saved');
  const referenceModels = await requestAuth(userToken, '/providers/models?type=IMAGE');
  assert(referenceModels.data.some((model) => model.id === imageModel.data.id && model.supportsReferenceImage), 'public models did not expose reference capability');
  await postReference(referenceForm(Buffer.from('not an image')), 400);
  await postReference(referenceForm(validPng, 'image/jpeg'), 400);
  await postReference(referenceForm(Buffer.concat([validPng, Buffer.alloc(5 * 1024 * 1024)])), 413);
  const duplicateReference = referenceForm();
  duplicateReference.append('referenceImage', new Blob([validPng], { type: 'image/png' }), 'second.png');
  await postReference(duplicateReference, 400);
  const referenceRequestKey = 'e2e_reference_request_0123456789';
  const referenceTask = await postReference(referenceForm(), 201, userToken, referenceRequestKey);
  const replayedReference = await postReference(referenceForm(), 201, userToken, referenceRequestKey);
  assert(replayedReference.id === referenceTask.id, 'repeated multipart request created another task');
  const recoveredReference = await requestAuth(userToken, `/image/requests/${referenceRequestKey}`);
  assert(recoveredReference.data.id === referenceTask.id, 'request lookup did not recover the original task');
  await requestAuth(adminToken, `/image/requests/${referenceRequestKey}`, {}, [404]);
  const conflictingReference = referenceForm();
  conflictingReference.set('prompt', 'a different request');
  await postReference(conflictingReference, 409, userToken, referenceRequestKey);
  const completedReference = await pollImageTask(userToken, referenceTask.id);
  assert(completedReference.originalPrompt === 'original edit request' && completedReference.negativePrompt === 'blurry', 'multipart optional prompts were not preserved');
  assert(completedReference.referenceImage?.mimeType === 'image/png', 'reference MIME type missing from task');
  assert(completedReference.referenceImage?.size === validPng.length, 'reference size missing from task');
  assert(completedReference.images?.length === 2 && Number(completedReference.cost) === 0.02, 'reference images were not generated and billed per output');
  const storedReference = await fetch(completedReference.referenceImage.url);
  assert(storedReference.ok && Buffer.from(await storedReference.arrayBuffer()).equals(validPng), 'reference object contents were not preserved');
  const referenceHistory = await requestAuth(userToken, '/image/history');
  assert(referenceHistory.data.items.some((item) => item.id === referenceTask.id && item.referenceImage?.url), 'history did not return reference image');
  await requestAuth(adminToken, `/image/tasks/${referenceTask.id}`, {}, [400]);

  const imageTask = await requestAuth(userToken, '/image/generate', {
    method: 'POST',
    body: {
      prompt: 'a tiny e2e test image',
      negativePrompt: 'blurry, watermark',
      model: imageModel.data.name,
      aspectRatio: '1:1',
      imageCount: 4,
    },
  });
  assert(
    imageTask.data.modelDisplayName === imageModel.data.displayName,
    'image task did not return the user-facing model display name',
  );
  assert(!Object.hasOwn(imageTask.data, 'model'), 'image task leaked the platform model name');
  const completedImage = await pollImageTask(userToken, imageTask.data.id);
  assert(completedImage.imageKey, 'successful image task did not store an object key');
  assert(completedImage.imageUrl, 'successful image task did not return a signed URL');
  assert(completedImage.images?.length === 4, 'four-image task did not return four image records');
  assert(
    Number(completedImage.cost) === 0.04,
    'four-image task was not charged per successful image',
  );

  const imageHistory = await requestAuth(userToken, '/image/history');
  assert(imageHistory.data.total >= 1, 'image history did not contain generated task');
  const historyImage = imageHistory.data.items.find((item) => item.id === imageTask.data.id);
  assert(historyImage, 'generated image task was missing from history');
  assert(historyImage.prompt === 'a tiny e2e test image', 'positive prompt was not preserved');
  assert(historyImage.negativePrompt === 'blurry, watermark', 'negative prompt was not preserved');
  assert(historyImage.images?.length === 4, 'image history did not include all four images');
  assert(
    historyImage.modelDisplayName === imageModel.data.displayName,
    'image history did not return the user-facing model display name',
  );
  assert(!Object.hasOwn(historyImage, 'model'), 'image history leaked the platform model name');
  for (const [index, image] of historyImage.images.entries()) {
    assert(image.imageUrl, `history image ${index} did not include a signed URL`);
    const imageResponse = await fetch(image.imageUrl);
    assert(
      imageResponse.ok,
      `history image ${index} URL was not accessible: ${imageResponse.status}`,
    );
    const imageBody = await imageResponse.arrayBuffer();
    assert(
      imageBody.byteLength > 0,
      `history image ${index} URL returned an empty response`,
    );
  }

  // Include a completed upload whose database row has not yet been written.
  const storageClient = new Minio.Client({
    endPoint: process.env.E2E_MINIO_ENDPOINT || '127.0.0.1',
    port: Number(process.env.E2E_MINIO_PORT || 9000),
    useSSL: false,
    accessKey: process.env.E2E_MINIO_ACCESS_KEY || 'lumina_e2e_minio',
    secretKey: process.env.E2E_MINIO_SECRET_KEY || 'lumina_e2e_minio_secret',
    pathStyle: true,
  });
  const migrationBucket = 'lumina-images-migrated';
  if (!(await storageClient.bucketExists(migrationBucket))) await storageClient.makeBucket(migrationBucket, 'us-east-1');
  const unreferencedKey = `chat/e2e-unreferenced-${Date.now()}`;
  await storageClient.putObject('lumina-images', unreferencedKey, validPng, validPng.length, { 'Content-Type': 'image/png' });
  await requestAuth(adminToken, '/admin/settings/object-storage', {
    method: 'PATCH',
    body: {
      endpoint: 'http://minio:9000', publicEndpoint: 'http://127.0.0.1:9000', region: 'us-east-1',
      bucket: migrationBucket, forcePathStyle: true, accessKey: 'lumina_e2e_minio',
      secretKey: 'lumina_e2e_minio_secret', isActive: true,
    },
  });
  const migrated = await storageClient.statObject(migrationBucket, unreferencedKey);
  const retained = await storageClient.statObject('lumina-images', unreferencedKey);
  assert(migrated.size === validPng.length && retained.size === validPng.length, 'migration lost an unreferenced or source object');
  assert(migrated.metaData?.['content-type'] === 'image/png', 'migration lost object content type');
  const migratedHistory = await requestAuth(userToken, '/image/history');
  const migratedImage = migratedHistory.data.items.find((item) => item.id === imageTask.data.id);
  assert(migratedImage?.images?.[0]?.imageUrl, 'migrated image URL missing');
  assert((await fetch(migratedImage.images[0].imageUrl)).ok, 'migrated image URL is inaccessible');

  const userLedgerAfterUsage = await requestAuth(userToken, '/wallet/transactions?limit=50');
  assert(
    userLedgerAfterUsage.data.items.some(
      (item) => item.type === 'CONSUME' && Number(item.amount) > 0,
    ),
    'user wallet ledger did not contain the chat/image consumption record',
  );
  assert(
    userLedgerAfterUsage.data.items.some(
      (item) => item.reason === `聊天: ${chatModel.data.displayName}`,
    ),
    'user wallet ledger did not use the chat model display name',
  );
  assert(
    userLedgerAfterUsage.data.items.some(
      (item) => item.reason === `生图: ${imageModel.data.displayName}`,
    ),
    'user wallet ledger did not use the image model display name',
  );
  const chatLedgerItem = userLedgerAfterUsage.data.items.find(
    (item) => item.reason === `聊天: ${chatModel.data.displayName}`,
  );
  assert(chatLedgerItem, 'chat consumption ledger item was missing for detail lookup');
  const chatLedgerDetail = await requestAuth(
    userToken,
    `/wallet/transactions/${chatLedgerItem.id}`,
  );
  assert(chatLedgerDetail.data.kind === 'CHAT', 'chat ledger detail kind mismatch');
  assert(
    Number(chatLedgerDetail.data.inputTokens) > 0 &&
      Number(chatLedgerDetail.data.outputTokens) > 0,
    'chat ledger detail did not expose token usage',
  );
  assert(
    chatLedgerDetail.data.model === chatModel.data.displayName,
    'chat ledger detail did not use the display model name',
  );

  const imageLedgerItem = userLedgerAfterUsage.data.items.find(
    (item) => item.reason === `生图: ${imageModel.data.displayName}`,
  );
  assert(imageLedgerItem, 'image consumption ledger item was missing for detail lookup');
  const imageLedgerDetail = await requestAuth(
    userToken,
    `/wallet/transactions/${imageLedgerItem.id}`,
  );
  assert(imageLedgerDetail.data.kind === 'IMAGE', 'image ledger detail kind mismatch');
  assert(
    Number(imageLedgerDetail.data.requestedImageCount) === 4 &&
      Number(imageLedgerDetail.data.chargedImageCount) === 1,
    'image ledger detail did not expose image counts',
  );
  assert(
    Number(imageLedgerDetail.data.taskCost) === 0.04,
    'image ledger detail did not expose the task total cost',
  );
  for (const item of userLedgerAfterUsage.data.items) {
    const serializedItem = JSON.stringify(item);
    assert(
      !serializedItem.includes(chatModel.data.name) && !serializedItem.includes(imageModel.data.name),
      'user wallet ledger leaked a platform model name',
    );
  }

  const adminUsageLedger = await requestAuth(
    adminToken,
    `/admin/users/${userId}/transactions?limit=50`,
  );
  assert(
    adminUsageLedger.data.items.some(
      (item) => item.reason === `聊天: ${chatModel.data.name}`,
    ),
    'admin wallet ledger no longer contains the platform model name',
  );

  const auditLogs = await requestAuth(adminToken, '/admin/audit-logs?limit=100');
  const actions = auditLogs.data.items.map((item) => item.action);
  assert(actions.includes('provider.created'), 'provider creation was not audited');
  assert(actions.includes('platform_model.created'), 'model creation was not audited');
  assert(actions.includes('upstream_model.created'), 'upstream creation was not audited');
  assert(
    actions.includes('prompt_optimizer_model.updated'),
    'prompt optimizer setting was not audited',
  );
  assert(actions.includes('currency_settings.updated'), 'currency setting was not audited');
  assert(actions.includes('support.message.created'), 'support admin reply was not audited');
  assert(
    actions.includes('support.conversation.status.updated'),
    'support status update was not audited',
  );
  const statusAudits = auditLogs.data.items.filter(
    (item) => item.action === 'user.status.updated' && item.details?.targetId === userId,
  );
  assert(
    statusAudits.some(
      (item) =>
        item.details?.before?.status === 'ACTIVE' && item.details?.after?.status === 'SUSPENDED',
    ),
    'user suspension audit did not preserve before/after status',
  );
  const balanceAudit = auditLogs.data.items.find(
    (item) =>
      item.action === 'wallet.balance.adjusted' &&
      item.details?.targetId === userId &&
      item.details?.reason === adjustmentReason,
  );
  assert(balanceAudit, 'wallet balance adjustment was not audited');
  assert(
    Number(balanceAudit.details.before?.balance) === 10,
    'wallet audit before balance mismatch',
  );
  assert(
    Number(balanceAudit.details.after?.balance) === 12.5,
    'wallet audit after balance mismatch',
  );

  console.log(
    'Lumina E2E smoke passed: registration, password/code auth, RBAC, admin users/status, wallet adjustment, admin config, customer support, chat SSE/context compaction, image queue, S3 object storage, history, audit',
  );
}

main().catch((error) => {
  console.error(`Lumina E2E smoke failed: ${error.stack || error.message}`);
  process.exitCode = 1;
});
