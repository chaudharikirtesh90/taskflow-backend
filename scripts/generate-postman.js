const fs = require('node:fs');
const path = require('node:path');

const spec = require('../src/openapi.json');
const methodOrder = ['get', 'post', 'put', 'patch', 'delete'];
const folders = new Map();
const variableNames = new Set(['baseUrl', 'accessToken', 'organizationCode', 'resetToken', 'projectId', 'otherProjectId', 'taskId', 'commentId', 'userId', 'notificationId', 'webhookId', 'fileId']);

function requestBody(method, route) {
  if (route === '/auth/register') return { name: 'New Employee', email: 'new.employee@cobalt.local', password: 'PracticePass123', organizationCode: '{{organizationCode}}', role: 'ADMIN' };
  if (route === '/auth/login') return { email: 'manager@cobalt.local', password: 'ManagerPass123' };
  if (route === '/auth/forgot-password') return { email: 'alice@cobalt.local' };
  if (route === '/auth/reset-password') return { token: '{{resetToken}}', password: 'ResetPractice123' };
  if (route === '/auth/sessions' && method === 'DELETE') return { sessionId: '{{sessionId}}' };
  if (route === '/users/me') return { name: 'Updated Employee Name' };
  if (route === '/users/me/password') return { currentPassword: 'EmployeePass123', newPassword: 'ChangedPractice123' };
  if (route === '/projects') return { name: 'Postman Practice Project', description: 'Created against the local TaskFlow API.', status: 'PLANNING', priority: 'MEDIUM' };
  if (route === '/projects/{projectId}') return { name: 'Updated Practice Project', description: 'Changed through the API.' };
  if (route === '/projects/{projectId}/members') return { userId: '{{userId}}', role: 'MEMBER' };
  if (route === '/projects/{projectId}/members/{userId}') return { role: 'VIEWER' };
  if (route === '/projects/{projectId}/tasks') return { title: 'Postman Practice Task', description: 'Created through the local API.', priority: 'HIGH' };
  if (route === '/projects/{projectId}/tasks/{taskId}') return method === 'PATCH' ? { title: 'Updated Practice Task' } : undefined;
  if (route.endsWith('/comments') && method === 'POST') return { body: 'Practice comment from Postman.' };
  if (route.endsWith('/comments/{commentId}')) return { body: 'Updated practice comment from Postman.' };
  if (route === '/approvals/{taskId}/decision') return { decision: 'APPROVE', feedback: 'Reviewed through Postman.' };
  if (route === '/notifications/read') return { notificationId: '{{notificationId}}' };
  if (route === '/admin/users/{userId}') return { role: 'MANAGER' };
  if (route === '/webhooks') return { name: 'Local task workflow', event: 'task.submitted' };
  if (route === '/webhooks/{webhookId}') return { test: true };
  return undefined;
}

function queryFor(route) {
  if (route === '/users') return [{ key: 'scope', value: 'organization', description: 'Manager or Admin only' }];
  if (route === '/projects') return [{ key: 'page', value: '1' }, { key: 'limit', value: '20' }, { key: 'search', value: '' }];
  if (route === '/projects/{projectId}/tasks') return [{ key: 'page', value: '1' }, { key: 'limit', value: '20' }, { key: 'status', value: 'TODO' }];
  if (route === '/approvals') return [{ key: 'page', value: '1' }, { key: 'limit', value: '20' }];
  if (route === '/activity') return [{ key: 'scope', value: 'organization' }, { key: 'page', value: '1' }];
  if (route === '/files/{fileId}') return [{ key: 'view', value: '1', description: 'Only images can be viewed inline; other files download.' }];
  return [];
}

function urlParts(route) {
  const localPath = route.replace(/\{([^}]+)\}/g, (_, name) => `{{${name}}}`);
  const segments = ['api', 'v1', ...localPath.split('/').filter(Boolean)];
  for (const variable of localPath.matchAll(/\{\{([^}]+)\}\}/g)) variableNames.add(variable[1]);
  return { raw: `{{baseUrl}}${localPath}`, host: ['localhost'], port: '5000', path: segments };
}

function toItem(route, method, operation, extra = {}) {
  const methodUpper = method.toUpperCase();
  const title = extra.name || operation.summary || `${methodUpper} ${route}`;
  const item = {
    name: title,
    request: {
      method: methodUpper,
      header: [],
      url: { ...urlParts(route), query: queryFor(route) },
      description: operation.summary || '',
    },
    response: [],
  };
  if (operation.security?.length === 0) item.request.auth = { type: 'noauth' };
  const body = extra.body ?? requestBody(methodUpper, route);
  if (extra.formData) {
    item.request.body = { mode: 'formdata', formdata: [{ key: 'file', type: 'file', src: '' }] };
  } else if (body !== undefined) {
    item.request.header.push({ key: 'Content-Type', value: 'application/json' });
    item.request.body = { mode: 'raw', raw: JSON.stringify(body, null, 2), options: { raw: { language: 'json' } } };
  }
  if (route === '/files' || route.endsWith('/attachments') && methodUpper === 'POST') item.request.body = { mode: 'formdata', formdata: [{ key: 'file', type: 'file', src: '' }] };
  if (route === '/auth/sessions' && methodUpper === 'DELETE') variableNames.add('sessionId');
  item.event = [{ listen: 'test', script: { type: 'text/javascript', exec: [
    'if (pm.response.code < 400) {',
    '  let data = {}; try { data = pm.response.json(); } catch (_) {}',
    "  if (data.accessToken) pm.collectionVariables.set('accessToken', data.accessToken);",
    "  if (data.project) pm.collectionVariables.set('projectId', data.project._id);",
    "  if (data.projects && data.projects.length && !pm.collectionVariables.get('projectId')) pm.collectionVariables.set('projectId', data.projects[0]._id);",
    "  if (data.task) pm.collectionVariables.set('taskId', data.task._id);",
    "  if (data.comment) pm.collectionVariables.set('commentId', data.comment._id);",
    "  if (data.webhook) pm.collectionVariables.set('webhookId', data.webhook._id);",
    "  if (data.file) pm.collectionVariables.set('fileId', data.file._id);",
    "  if (data.user) pm.collectionVariables.set('userId', data.user._id);",
    '}',
  ] } }];
  return item;
}

for (const [route, operations] of Object.entries(spec.paths)) {
  for (const method of methodOrder) {
    const operation = operations[method];
    if (!operation) continue;
    const folderName = operation.tags?.[0] || 'API';
    if (!folders.has(folderName)) folders.set(folderName, []);
    const isUpload = route === '/files' || route.endsWith('/attachments') && method === 'post';
    folders.get(folderName).push(toItem(route, method, operation, { formData: isUpload }));
  }
}

folders.get('Tasks').push(toItem('/projects/{projectId}/tasks/{taskId}', 'patch', { summary: 'Submit assigned task for approval' }, { name: 'Submit Task for Approval', body: { transition: 'SUBMIT' } }));
folders.get('Notifications').push(toItem('/notifications/read', 'patch', { summary: 'Mark all notifications read' }, { name: 'Mark All Notifications Read', body: {} }));
folders.set('Local reference', [
  { name: 'Health Check', request: { method: 'GET', header: [], url: { raw: 'http://127.0.0.1:5000/healthz', protocol: 'http', host: ['127.0.0.1'], port: '5000', path: ['healthz'] } }, response: [] },
  { name: 'Swagger UI', request: { method: 'GET', header: [], url: { raw: 'http://127.0.0.1:5000/api/v1/docs/', protocol: 'http', host: ['127.0.0.1'], port: '5000', path: ['api', 'v1', 'docs', ''] } }, response: [] },
  { name: 'OpenAPI JSON', request: { method: 'GET', header: [], url: { raw: 'http://127.0.0.1:5000/api/v1/openapi.json', protocol: 'http', host: ['127.0.0.1'], port: '5000', path: ['api', 'v1', 'openapi.json'] } }, response: [] },
]);

const collection = {
  info: { name: 'TaskFlow Local VAPT API', description: '45 versioned TaskFlow API operations plus local workflow helpers. Import the accompanying environment or set the collection variables. Use only against your local disposable database.', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
  auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }] },
  variable: [...variableNames].sort().map((key) => ({ key, value: key === 'baseUrl' ? 'http://127.0.0.1:5000/api/v1' : key === 'organizationCode' ? 'COBALT-LOCAL-2026' : '', type: 'string' })),
  item: [...folders.entries()].map(([name, item]) => ({ name, item })),
};

const output = path.resolve(__dirname, '../../docs/TaskFlow.postman_collection.json');
fs.writeFileSync(output, `${JSON.stringify(collection, null, 2)}\n`, 'utf8');
console.log(`Wrote ${output} (${Object.values(spec.paths).reduce((n, pathOperations) => n + Object.keys(pathOperations).length, 0)} API operations).`);
