const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const dotenv = require('dotenv');
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const uri = process.env.MONGODB_URI || '';
let parsedUri;
try { parsedUri = new URL(uri); } catch { throw new Error('Set MONGODB_URI to the disposable local taskflow_vapt_test database before running integration tests.'); }
const databaseName = decodeURIComponent(parsedUri.pathname.replace(/^\//, ''));
if (!['mongodb:', 'mongodb+srv:'].includes(parsedUri.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(parsedUri.hostname) || databaseName !== 'taskflow_vapt_test' || uri.includes(',')) {
  throw new Error('Integration tests only run against taskflow_vapt_test on localhost/127.0.0.1/::1. Set MONGODB_URI before running.');
}
process.env.JWT_SECRET ||= crypto.randomBytes(32).toString('hex');
process.env.LOCAL_WEBHOOK_RECEIVER_KEY ||= crypto.randomBytes(32).toString('hex');
process.env.CORS_ORIGIN ||= 'http://localhost:5173';
process.env.NODE_ENV = 'test';

const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const connectDB = require('../src/config/db');
const app = require('../src/server');
const socketService = require('../src/socket');
const User = require('../src/models/User');
const Organization = require('../src/models/Organization');
const Project = require('../src/models/Project');
const Task = require('../src/models/Task');
const Comment = require('../src/models/Comment');
const Session = require('../src/models/Session');
const RefreshToken = require('../src/models/RefreshToken');
const PasswordReset = require('../src/models/PasswordReset');
const Notification = require('../src/models/Notification');
const AuditLog = require('../src/models/AuditLog');
const FileAsset = require('../src/models/FileAsset');
const Webhook = require('../src/models/Webhook');
const WebhookDelivery = require('../src/models/WebhookDelivery');
const deleteStoredFiles = require('../src/utils/deleteStoredFiles');

const frontendRoot = path.resolve(__dirname, '../../frontend');
const socketClientPath = require.resolve('socket.io-client', { paths: [frontendRoot] });
const { io } = require(socketClientPath);
const sessionIds = new Set();
const testProjectIds = new Set();
const testWebhookIds = new Set();
let server;
let testUserId;
let passed = 0;

function check(label, condition) {
  assert.ok(condition, label);
  passed += 1;
  console.log(`PASS ${label}`);
}

function rememberToken(token) {
  const claims = jwt.decode(token);
  if (claims?.sid) sessionIds.add(claims.sid);
  return token;
}

function getCookie(response) {
  const value = response.headers.get('set-cookie') || '';
  const match = value.match(/(?:^|,\s*)tf_refresh=([^;,]+)/);
  return match ? `tf_refresh=${match[1]}` : '';
}

async function request(method, pathname, { token, cookie, body, headers = {}, parseJson = true } = {}) {
  const requestHeaders = { ...headers };
  if (token) requestHeaders.Authorization = `Bearer ${token}`;
  if (cookie) requestHeaders.Cookie = cookie;
  let outgoingBody = body;
  if (body && !(body instanceof FormData) && !Buffer.isBuffer(body) && typeof body !== 'string') {
    requestHeaders['Content-Type'] ||= 'application/json';
    outgoingBody = JSON.stringify(body);
  }
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1${pathname}`, { method, headers: requestHeaders, body: outgoingBody });
  let json = null;
  if (parseJson && !['HEAD'].includes(method) && response.status !== 204) {
    try { json = await response.json(); } catch { json = null; }
  }
  return { response, json };
}

async function login(email, password) {
  const result = await request('POST', '/auth/login', { body: { email, password } });
  assert.equal(result.response.status, 200, `login failed for ${email}: ${result.response.status}`);
  rememberToken(result.json.accessToken);
  return { token: result.json.accessToken, user: result.json.user, cookie: getCookie(result.response) };
}

function waitFor(socket, event, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off(event, onEvent); reject(new Error(`Timed out waiting for ${event}`)); }, timeoutMs);
    const onEvent = (payload) => { clearTimeout(timer); resolve(payload); };
    socket.once(event, onEvent);
  });
}

async function openSocket(base, token) {
  const client = io(base, { auth: { token }, transports: ['websocket'], reconnection: false, timeout: 4000 });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Socket connection timed out')), 5000);
    client.once('connect', () => { clearTimeout(timer); resolve(); });
    client.once('connect_error', (error) => { clearTimeout(timer); reject(error); });
  });
  return client;
}

async function main() {
  await connectDB();
  const before = {
    orgs: await Organization.countDocuments({}), users: await User.countDocuments({}), projects: await Project.countDocuments({}),
    tasks: await Task.countDocuments({}), comments: await Comment.countDocuments({}), files: await FileAsset.countDocuments({}),
  };
  check('disposable seed has 2 organizations, 6 users, 4 projects, 20 tasks, 20 comments and 2 files', before.orgs === 2 && before.users === 6 && before.projects === 4 && before.tasks === 20 && before.comments === 20 && before.files === 2);
  await require('../src/seed/seed').initializeIfEmpty();
  const afterSafeInitialize = {
    orgs: await Organization.countDocuments({}), users: await User.countDocuments({}), projects: await Project.countDocuments({}),
    tasks: await Task.countDocuments({}), comments: await Comment.countDocuments({}), files: await FileAsset.countDocuments({}),
  };
  check('safe startup initialization preserves all existing database records', JSON.stringify(afterSafeInitialize) === JSON.stringify(before));

  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  socketService.init(server, (process.env.CORS_ORIGIN || 'http://localhost:5173').split(',').map((x) => x.trim()));
  process.env.LOCAL_WEBHOOK_RECEIVER = `${base}/_lab/webhook-receiver`;

  const admin = await login('admin@cobalt.local', 'AdminPass123');
  const manager = await login('manager@cobalt.local', 'ManagerPass123');
  const alice = await login('alice@cobalt.local', 'EmployeePass123');
  const ben = await login('ben@cobalt.local', 'EmployeePass123');
  const violetManager = await login('manager@violet.local', 'ManagerPass123');
  const violetEmployee = await login('employee@violet.local', 'EmployeePass123');

  check('login returns no password or tokenVersion', !Object.hasOwn(alice.user, 'password') && !Object.hasOwn(alice.user, 'tokenVersion'));
  const cookieLogin = await request('POST', '/auth/login', { body: { email: 'ben@cobalt.local', password: 'EmployeePass123' } });
  const setCookie = cookieLogin.response.headers.get('set-cookie') || '';
  const cookieMatch = setCookie.match(/(?:^|,\s*)(tf_refresh=[^;,]+)/);
  const rotationCookie = cookieMatch?.[1] || '';
  rememberToken(cookieLogin.json.accessToken);
  check('refresh cookie is HttpOnly, scoped to auth, and SameSite=Strict', /HttpOnly/i.test(setCookie) && /SameSite=Strict/i.test(setCookie) && /Path=\/api\/v1\/auth/i.test(setCookie));

  const users = await request('GET', '/users?scope=organization', { token: manager.token });
  check('Manager can list only the four Cobalt users', users.response.status === 200 && users.json.users.length === 4 && users.json.users.every((user) => user.organization === manager.user.organization));
  check('Employee cannot list the full organization', (await request('GET', '/users?scope=organization', { token: alice.token })).response.status === 403);
  const managerProjects = await request('GET', '/projects', { token: manager.token });
  const violetProjects = await request('GET', '/projects', { token: violetManager.token });
  check('project listings are limited to the caller organization', managerProjects.json.projects.length === 2 && violetProjects.json.projects.length === 2 && managerProjects.json.projects.every((p) => p.organization === manager.user.organization));
  const foreignProjectId = violetProjects.json.projects[0]._id;
  check('cross-organization project ID is concealed with 404', (await request('GET', `/projects/${foreignProjectId}`, { token: manager.token })).response.status === 404);
  check('cross-organization task route is concealed with 404', (await request('GET', `/projects/${foreignProjectId}/tasks`, { token: alice.token })).response.status === 404);
  check('Employee cannot access approval queue or webhook administration', (await request('GET', '/approvals', { token: alice.token })).response.status === 403 && (await request('GET', '/webhooks', { token: alice.token })).response.status === 403);
  check('organization audit scope is restricted to Managers and Admins', (await request('GET', '/activity?scope=organization', { token: alice.token })).response.status === 403 && (await request('GET', '/activity?scope=organization', { token: manager.token })).response.status === 200);

  const notificationList = await request('GET', '/notifications', { token: alice.token });
  const aliceNotificationId = notificationList.json.notifications[0]._id;
  check('notification read endpoint prevents IDOR', (await request('PATCH', '/notifications/read', { token: ben.token, body: { notificationId: aliceNotificationId } })).response.status === 404);
  check('owner can mark their notification read', (await request('PATCH', '/notifications/read', { token: alice.token, body: { notificationId: aliceNotificationId } })).response.status === 200);

  const registrationEmail = `vapt-${crypto.randomBytes(6).toString('hex')}@cobalt.local`;
  const registration = await request('POST', '/auth/register', { body: { name: 'VAPT Registration', email: registrationEmail, password: 'PracticePass123', organizationCode: 'COBALT-LOCAL-2026', role: 'ADMIN', isActive: false, tokenVersion: 77 } });
  assert.equal(registration.response.status, 201, 'registration should create an employee account');
  testUserId = registration.json.user._id;
  rememberToken(registration.json.accessToken);
  check('registration ignores role and sensitive mass-assignment fields', registration.json.user.role === 'EMPLOYEE' && registration.json.user.isActive === true && !Object.hasOwn(registration.json.user, 'tokenVersion'));
  check('registered user cannot elevate their own profile fields', (await request('PATCH', '/users/me', { token: registration.json.accessToken, body: { name: 'Updated Practice User', role: 'ADMIN', isActive: false, organization: violetManager.user.organization, tokenVersion: 99 } })).json.user.role === 'EMPLOYEE');
  const avatarForm = new FormData();
  avatarForm.append('file', new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/vfoAAAAASUVORK5CYII=', 'base64')], { type: 'image/png' }), 'avatar.png');
  const avatarUpload = await request('POST', '/files', { token: registration.json.accessToken, body: avatarForm });
  const avatarId = avatarUpload.json.file?._id;
  const avatarView = avatarId ? await request('GET', `/files/${avatarId}?view=1`, { token: registration.json.accessToken, parseJson: false }) : null;
  check('profile image upload and authorized inline view work', avatarUpload.response.status === 201 && avatarUpload.json.user.avatar.includes(`/files/${avatarId}`) && avatarView?.response.status === 200 && /inline/i.test(avatarView.response.headers.get('content-disposition') || ''));
  check('Admin cannot modify their own role', (await request('PATCH', `/admin/users/${admin.user._id}`, { token: admin.token, body: { role: 'EMPLOYEE' } })).response.status === 400);
  check('non-Admin cannot administer users', (await request('PATCH', `/admin/users/${testUserId}`, { token: manager.token, body: { role: 'MANAGER' } })).response.status === 403);
  const promoted = await request('PATCH', `/admin/users/${testUserId}`, { token: admin.token, body: { role: 'MANAGER' } });
  check('Admin role change revokes the target user session', promoted.response.status === 200 && (await request('GET', '/users', { token: registration.json.accessToken })).response.status === 401);
  await request('PATCH', `/admin/users/${testUserId}`, { token: admin.token, body: { role: 'EMPLOYEE' } });
  const selfDisable = await request('PATCH', `/admin/users/${admin.user._id}`, { token: admin.token, body: { isActive: false } });
  check('Admin cannot disable their own account', selfDisable.response.status === 400);

  const resetMessages = [];
  const previousInfo = console.info;
  console.info = (...args) => resetMessages.push(args.join(' '));
  const forgot = await request('POST', '/auth/forgot-password', { body: { email: registrationEmail } });
  console.info = previousInfo;
  const resetUrl = resetMessages.join('\n').match(/https?:\/\/[^\s]+reset-password\?token=([^\s]+)/)?.[0];
  const resetToken = resetUrl ? new URL(resetUrl).searchParams.get('token') : '';
  check('forgot-password returns generic status and local mail emits a reset link', forgot.response.status === 202 && Boolean(resetToken));
  const reset = await request('POST', '/auth/reset-password', { body: { token: resetToken, password: 'ResetPractice123' } });
  const reusedReset = await request('POST', '/auth/reset-password', { body: { token: resetToken, password: 'OtherPractice123' } });
  const resetOldAccess = await request('GET', '/users', { token: registration.json.accessToken });
  check(`password reset is one-time and revokes prior sessions (${reset.response.status}/${reusedReset.response.status}/${resetOldAccess.response.status})`, reset.response.status === 200 && reusedReset.response.status === 400 && resetOldAccess.response.status === 401);
  const resetLogin = await login(registrationEmail, 'ResetPractice123');
  const changedPassword = await request('PATCH', '/users/me/password', { token: resetLogin.token, body: { currentPassword: 'ResetPractice123', newPassword: 'ChangedPractice123' } });
  check('password change revokes current access and all refresh sessions', changedPassword.response.status === 200 && (await request('GET', '/users', { token: resetLogin.token })).response.status === 401);
  check('new password works after password change', (await request('POST', '/auth/login', { body: { email: registrationEmail, password: 'ChangedPractice123' } })).response.status === 200);

  const projectResult = await request('POST', '/projects', { token: manager.token, body: { name: 'VAPT Integration Workflow', description: 'Created through the real API for regression checks.', organization: violetManager.user.organization, owner: violetManager.user._id, members: [] } });
  assert.equal(projectResult.response.status, 201, 'manager creates an organization-scoped project');
  const projectId = projectResult.json.project._id;
  testProjectIds.add(projectId);
  check('project creation ignores organization and owner mass assignment', projectResult.json.project.organization === manager.user.organization && projectResult.json.project.owner === manager.user._id);
  const addMember = await request('POST', `/projects/${projectId}/members`, { token: manager.token, body: { userId: alice.user._id, role: 'MEMBER' } });
  check('Manager can add an employee in the same organization', addMember.response.status === 201);
  const adminMemberRole = await request('PATCH', `/projects/${projectId}/members/${alice.user._id}`, { token: admin.token, body: { role: 'VIEWER' } });
  const restoreMemberRole = await request('PATCH', `/projects/${projectId}/members/${alice.user._id}`, { token: manager.token, body: { role: 'MEMBER' } });
  check('Organization Admin can perform owner-only project administration', adminMemberRole.response.status === 200 && restoreMemberRole.response.status === 200);
  check('project member cannot manage membership or delete the project', (await request('POST', `/projects/${projectId}/members`, { token: alice.token, body: { userId: ben.user._id, role: 'MEMBER' } })).response.status === 403 && (await request('DELETE', `/projects/${projectId}`, { token: alice.token })).response.status === 403);
  check('Manager cannot assign a task to a non-member', (await request('POST', `/projects/${projectId}/tasks`, { token: manager.token, body: { title: 'Invalid assignment', assignee: ben.user._id } })).response.status === 422);

  const aliceSocket = await openSocket(base, alice.token);
  const violetSocket = await openSocket(base, violetEmployee.token);
  const rejectedSocket = io(base, { auth: { token: 'invalid' }, transports: ['websocket'], reconnection: false, timeout: 3000 });
  const rejectedConnection = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 3500);
    rejectedSocket.once('connect_error', () => { clearTimeout(timer); resolve(true); });
    rejectedSocket.once('connect', () => { clearTimeout(timer); resolve(false); });
  });
  check('Socket.IO rejects missing or invalid bearer sessions', rejectedConnection);
  rejectedSocket.disconnect();
  aliceSocket.emit('project:join', projectId);
  violetSocket.emit('project:join', projectId);
  await delay(150);
  const realtimeNotification = waitFor(aliceSocket, 'notification:new');
  const realtimeTask = waitFor(aliceSocket, 'task:created');
  const foreignRealtime = [];
  violetSocket.on('task:created', (payload) => foreignRealtime.push(payload));
  const createTask = await request('POST', `/projects/${projectId}/tasks`, { token: manager.token, body: { title: 'Approval and notification workflow', description: 'Created by integration suite.', assignee: alice.user._id, status: 'TODO', priority: 'HIGH', organization: violetManager.user.organization } });
  assert.equal(createTask.response.status, 201, 'manager creates task through the API');
  const taskId = createTask.json.task._id;
  const notificationEvent = await realtimeNotification;
  const taskEvent = await realtimeTask;
  check('task assignment emits a live Socket.IO notification and task event', notificationEvent.type === 'TASK_ASSIGNED' && taskEvent._id === taskId);
  await delay(150);
  check('Socket.IO room membership blocks another organization', foreignRealtime.length === 0);
  check('task and assignee persist in MongoDB', (await Task.exists({ _id: taskId, project: projectId, assignee: alice.user._id })) !== null);
  check('Employee can view assigned project and task', (await request('GET', `/projects/${projectId}`, { token: alice.token })).response.status === 200 && (await request('GET', `/projects/${projectId}/tasks/${taskId}`, { token: alice.token })).response.status === 200);
  check('project member cannot set terminal task status directly', (await request('PATCH', `/projects/${projectId}/tasks/${taskId}`, { token: alice.token, body: { status: 'DONE' } })).response.status === 422);
  check('task ID must belong to the project in the route', (await request('GET', `/projects/${managerProjects.json.projects[1]._id}/tasks/${taskId}`, { token: alice.token })).response.status === 404);
  check('project task filters reject query operator injection safely', (await request('GET', `/projects/${projectId}/tasks?status%5B%24ne%5D=DONE`, { token: alice.token })).response.status === 200);

  const commentResult = await request('POST', `/projects/${projectId}/tasks/${taskId}/comments`, { token: alice.token, body: { body: 'Integration comment: verify escaped display.' } });
  const commentId = commentResult.json.comment?._id;
  check('comments are persisted through the API', commentResult.response.status === 201 && Boolean(await Comment.exists({ _id: commentId, task: taskId })));
  check('another employee cannot edit a comment they do not own', (await request('PATCH', `/projects/${projectId}/tasks/${taskId}/comments/${commentId}`, { token: ben.token, body: { body: 'Unauthorized edit' } })).response.status === 403);

  const form = new FormData();
  form.append('file', new Blob(['synthetic evidence for local tests\n'], { type: 'text/plain' }), '..\\..\\safe-evidence.txt');
  const upload = await request('POST', `/files/projects/${projectId}/tasks/${taskId}/attachments`, { token: alice.token, body: form });
  const fileId = upload.json.file?._id;
  check('task attachment upload sanitizes path-like filenames', upload.response.status === 201 && upload.json.file.name === 'safe-evidence.txt');
  const download = await request('GET', `/files/${fileId}`, { token: alice.token, parseJson: false });
  const downloadBody = await download.response.text();
  check('attachment download enforces safe response headers and content', download.response.status === 200 && downloadBody.includes('synthetic evidence') && download.response.headers.get('x-content-type-options') === 'nosniff' && /attachment/i.test(download.response.headers.get('content-disposition') || '') && Boolean(download.response.headers.get('content-security-policy')));
  check('cross-organization file ID is concealed', (await request('GET', `/files/${fileId}`, { token: violetEmployee.token })).response.status === 404);
  const badImage = new FormData();
  badImage.append('file', new Blob(['not an image'], { type: 'image/png' }), 'fake.png');
  check('upload rejects MIME and signature mismatch', (await request('POST', `/files/projects/${projectId}/tasks/${taskId}/attachments`, { token: alice.token, body: badImage })).response.status === 415);
  const oversized = new FormData();
  oversized.append('file', new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: 'text/plain' }), 'oversize.txt');
  check('upload rejects files larger than 5 MB', (await request('POST', `/files/projects/${projectId}/tasks/${taskId}/attachments`, { token: alice.token, body: oversized })).response.status === 413);

  const submitTask = await request('PATCH', `/projects/${projectId}/tasks/${taskId}`, { token: alice.token, body: { transition: 'SUBMIT' } });
  check('assigned employee can submit work for approval', submitTask.response.status === 200 && submitTask.json.task.status === 'SUBMITTED' && submitTask.json.task.approval.decision === 'PENDING');
  const pendingQueue = await request('GET', '/approvals', { token: manager.token });
  check('approval queue contains the submitted task in this organization', pendingQueue.response.status === 200 && pendingQueue.json.tasks.some((task) => task._id === taskId));
  const approval = await request('POST', `/approvals/${taskId}/decision`, { token: manager.token, body: { decision: 'APPROVE', feedback: 'Verified by integration suite.' } });
  check('Manager approval moves task to DONE and notifies assignee', approval.response.status === 200 && approval.json.task.status === 'DONE' && (await request('GET', '/notifications', { token: alice.token })).json.notifications.some((item) => item.type === 'TASK_APPROVED'));

  const raceTask = await request('POST', `/projects/${projectId}/tasks`, { token: manager.token, body: { title: 'Approval race', assignee: alice.user._id } });
  const raceTaskId = raceTask.json.task._id;
  assert.equal((await request('PATCH', `/projects/${projectId}/tasks/${raceTaskId}`, { token: alice.token, body: { transition: 'SUBMIT' } })).response.status, 200);
  const decisions = await Promise.all(['APPROVE', 'REJECT'].map((decision) => request('POST', `/approvals/${raceTaskId}/decision`, { token: manager.token, body: { decision } })));
  const decisionStatuses = decisions.map((item) => item.response.status).sort().join(',');
  check(`concurrent approval decisions are atomic; only one wins (${decisionStatuses})`, decisionStatuses === '200,409');

  const hook = await request('POST', '/webhooks', { token: manager.token, body: { name: 'Local integration receiver', event: 'task.submitted', url: 'http://127.0.0.1:1/attacker' } });
  assert.equal(hook.response.status, 201);
  testWebhookIds.add(hook.json.webhook._id);
  check('webhook stores no caller-controlled destination and returns signing secret once', Boolean(hook.json.secret) && !Object.hasOwn(hook.json.webhook, 'url'));
  const webhookTest = await request('PATCH', `/webhooks/${hook.json.webhook._id}`, { token: manager.token, body: { test: true } });
  const hookList = await request('GET', '/webhooks', { token: manager.token });
  check('webhook test reaches only the signed local receiver', webhookTest.response.status === 202 && hookList.json.webhooks.find((item) => item._id === hook.json.webhook._id)?.latestDelivery?.status === 'DELIVERED');
  check('webhook list never returns stored signing secrets', !Object.hasOwn(hookList.json.webhooks.find((item) => item._id === hook.json.webhook._id), 'secret'));

  const cookieRefresh = await request('POST', '/auth/refresh', { cookie: rotationCookie });
  const nextCookie = getCookie(cookieRefresh.response);
  rememberToken(cookieRefresh.json.accessToken);
  check('refresh rotates cookie and issues a new access token', cookieRefresh.response.status === 200 && nextCookie && nextCookie !== rotationCookie);
  const replay = await request('POST', '/auth/refresh', { cookie: rotationCookie });
  check('refresh-token replay revokes its token family', replay.response.status === 401 && (await request('GET', '/users', { token: cookieRefresh.json.accessToken })).response.status === 401);
  check('refresh rejects an unapproved cross-site origin', (await request('POST', '/auth/refresh', { cookie: manager.cookie, headers: { Origin: 'https://evil.example' } })).response.status === 403);

  const dashboard = await request('GET', '/dashboard', { token: manager.token });
  const dashboardProjects = await Project.find({ organization: manager.user.organization }).select('_id');
  const dashboardTasks = await Task.find({ project: { $in: dashboardProjects.map((project) => project._id) } }).select('status');
  check('dashboard statistics match live MongoDB organization aggregates', dashboard.response.status === 200 && dashboard.json.stats.totalProjects === dashboardProjects.length && dashboard.json.stats.totalTasks === dashboardTasks.length && dashboard.json.stats.byStatus.SUBMITTED === dashboardTasks.filter((task) => task.status === 'SUBMITTED').length);

  const deleteProject = await request('DELETE', `/projects/${projectId}`, { token: manager.token });
  check('project owner Manager can delete their own project and cascades assets', deleteProject.response.status === 204 && !(await Task.exists({ project: projectId })) && !(await FileAsset.exists({ _id: fileId })));
  testProjectIds.delete(projectId);
  const deleteWebhook = await request('DELETE', `/webhooks/${hook.json.webhook._id}`, { token: manager.token });
  check('webhook deletion removes subscription and delivery history', deleteWebhook.response.status === 204 && !(await WebhookDelivery.exists({ webhook: hook.json.webhook._id })));
  testWebhookIds.delete(hook.json.webhook._id);

  const routeCount = Object.values(require('../src/openapi.json').paths).reduce((n, p) => n + Object.keys(p).length, 0);
  check('OpenAPI operation count remains synchronized with 45 route inventory', routeCount === 45);
}

async function cleanup() {
  for (const id of testProjectIds) {
    const taskIds = (await Task.find({ project: id }).select('_id')).map((task) => task._id);
    await deleteStoredFiles({ task: { $in: taskIds } });
    await Comment.deleteMany({ task: { $in: taskIds } });
    await Task.deleteMany({ project: id });
    await Project.deleteOne({ _id: id });
  }
  for (const id of testWebhookIds) {
    await WebhookDelivery.deleteMany({ webhook: id });
    await Webhook.deleteOne({ _id: id });
  }
  if (testUserId) {
    const userSessions = await Session.find({ user: testUserId }).select('_id');
    userSessions.forEach((session) => sessionIds.add(session._id.toString()));
    await deleteStoredFiles({ profileUser: testUserId });
    await PasswordReset.deleteMany({ user: testUserId });
    await Notification.deleteMany({ user: testUserId });
    await AuditLog.deleteMany({ actor: testUserId });
    await User.deleteOne({ _id: testUserId });
  }
  const ids = [...sessionIds];
  if (ids.length) {
    await RefreshToken.deleteMany({ session: { $in: ids } });
    await Session.deleteMany({ _id: { $in: ids } });
  }
}

main().then(async () => {
  await cleanup();
  const after = {
    orgs: await Organization.countDocuments({}), users: await User.countDocuments({}), projects: await Project.countDocuments({}),
    tasks: await Task.countDocuments({}), comments: await Comment.countDocuments({}), files: await FileAsset.countDocuments({}),
  };
  check('database persistence leaves the original six-user seed intact after cleanup', after.orgs === 2 && after.users === 6 && after.projects === 4 && after.tasks === 20 && after.comments === 20 && after.files === 2);
  console.log(`\n${passed} integration checks passed.`);
}).catch((error) => {
  console.error('\nINTEGRATION TEST FAILED:', error.stack || error.message);
  process.exitCode = 1;
}).finally(async () => {
  await cleanup().catch((error) => console.error('Test cleanup failed:', error.message));
  if (server && socketService.getIO()) await new Promise((resolve) => socketService.getIO().close(resolve));
  if (mongoose.connection.readyState) await mongoose.disconnect();
});
