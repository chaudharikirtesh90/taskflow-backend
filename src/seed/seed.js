require('dotenv').config();
const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');
const mongoose = require('mongoose');
const connectDB = require('../config/db');
const User = require('../models/User');
const Organization = require('../models/Organization');
const Project = require('../models/Project');
const Task = require('../models/Task');
const Comment = require('../models/Comment');
const Notification = require('../models/Notification');
const AuditLog = require('../models/AuditLog');
const Session = require('../models/Session');
const RefreshToken = require('../models/RefreshToken');
const PasswordReset = require('../models/PasswordReset');
const FileAsset = require('../models/FileAsset');
const Webhook = require('../models/Webhook');
const WebhookDelivery = require('../models/WebhookDelivery');
const { uploadDirectory } = require('../middleware/upload');
const deleteStoredFiles = require('../utils/deleteStoredFiles');

function assertDisposableDatabase(uri, requireConfirmation = true) {
  if (!uri || (requireConfirmation && !process.argv.includes('--confirm-disposable-db'))) throw new Error('Use the explicit reset command only with --confirm-disposable-db.');
  let parsed;
  try { parsed = new URL(uri); } catch { throw new Error('MONGODB_URI must be a local MongoDB URL.'); }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!['mongodb:', 'mongodb+srv:'].includes(parsed.protocol) || !local || database !== 'taskflow_vapt_test' || uri.includes(',')) {
    throw new Error('Refusing to reset: the database must be taskflow_vapt_test on localhost/127.0.0.1/::1.');
  }
}

async function resetAndSeed() {
  assertDisposableDatabase(process.env.MONGODB_URI);
  await connectDB();
  await deleteStoredFiles({});
  const models = [User, Organization, Project, Task, Comment, Notification, AuditLog, Session, RefreshToken, PasswordReset, FileAsset, Webhook, WebhookDelivery];
  await Promise.all(models.map((model) => model.deleteMany({})));
  await createSeedData();
}

async function createSeedData() {
  const hashCode = (value) => crypto.createHash('sha256').update(value.toUpperCase()).digest('hex');
  const [cobalt, violet] = await Organization.create([
    { name: 'Cobalt Labs', codeHash: hashCode('COBALT-LOCAL-2026') },
    { name: 'Violet Works', codeHash: hashCode('VIOLET-LOCAL-2026') },
  ]);
  const [admin, manager, alice, bob, manager2, employee2] = await User.create([
    { name: 'Cobalt Admin', email: 'admin@cobalt.local', password: 'AdminPass123', role: 'ADMIN', organization: cobalt._id },
    { name: 'Cobalt Manager', email: 'manager@cobalt.local', password: 'ManagerPass123', role: 'MANAGER', organization: cobalt._id },
    { name: 'Alice Morgan', email: 'alice@cobalt.local', password: 'EmployeePass123', role: 'EMPLOYEE', organization: cobalt._id },
    { name: 'Ben Carter', email: 'ben@cobalt.local', password: 'EmployeePass123', role: 'EMPLOYEE', organization: cobalt._id },
    { name: 'Violet Manager', email: 'manager@violet.local', password: 'ManagerPass123', role: 'MANAGER', organization: violet._id },
    { name: 'Violet Employee', email: 'employee@violet.local', password: 'EmployeePass123', role: 'EMPLOYEE', organization: violet._id },
  ]);

  const projects = await Project.create([
    { organization: cobalt._id, name: 'TaskFlow Core', description: 'Core task workflow and approval practice.', status: 'IN_PROGRESS', priority: 'HIGH', owner: manager._id, members: [{ user: manager._id, role: 'OWNER' }, { user: alice._id, role: 'MEMBER' }, { user: bob._id, role: 'MEMBER' }, { user: admin._id, role: 'ADMIN' }] },
    { organization: cobalt._id, name: 'Security Review', description: 'Practice organization boundaries and authorization checks.', status: 'PLANNING', priority: 'HIGH', owner: alice._id, members: [{ user: alice._id, role: 'OWNER' }, { user: manager._id, role: 'ADMIN' }, { user: bob._id, role: 'MEMBER' }] },
    { organization: violet._id, name: 'Onboarding Workspace', description: 'Synthetic second-tenant project for BOLA practice.', status: 'IN_PROGRESS', priority: 'MEDIUM', owner: manager2._id, members: [{ user: manager2._id, role: 'OWNER' }, { user: employee2._id, role: 'MEMBER' }] },
    { organization: violet._id, name: 'Release Readiness', description: 'Separate-tenant project and task workflow.', status: 'PLANNING', priority: 'LOW', owner: employee2._id, members: [{ user: employee2._id, role: 'OWNER' }, { user: manager2._id, role: 'ADMIN' }] },
  ]);

  const taskTemplates = [
    ['Map the project workflow', 'Confirm the happy path from creation to completion.'],
    ['Review task assignment rules', 'Check assignee membership and visibility.'],
    ['Submit a completed work sample', 'Pending manager approval in the test dataset.'],
    ['Check notification delivery', 'Completed approval sample.'],
    ['Collect feedback on the board', 'Rejected sample with feedback for another pass.'],
  ];
  const taskRows = [];
  for (let p = 0; p < projects.length; p += 1) {
    for (let i = 0; i < taskTemplates.length; i += 1) {
      const [title, description] = taskTemplates[i];
      const assignedUser = p < 2 ? (i % 2 ? bob : alice) : employee2;
      const managerUser = p < 2 ? manager : manager2;
      const status = (p === 0 && i === 2) || (p === 2 && i === 1) ? 'SUBMITTED' : (p === 1 && i === 3) ? 'DONE' : (p === 3 && i === 4) ? 'IN_PROGRESS' : (i === 1 ? 'IN_PROGRESS' : 'TODO');
      const approval = status === 'SUBMITTED'
        ? { submittedBy: assignedUser._id, submittedAt: new Date(Date.now() - 60 * 60 * 1000), decision: 'PENDING' }
        : (p === 1 && i === 3)
          ? { submittedBy: assignedUser._id, submittedAt: new Date(Date.now() - 3 * 60 * 60 * 1000), decidedBy: managerUser._id, decidedAt: new Date(Date.now() - 2 * 60 * 60 * 1000), decision: 'APPROVED', feedback: 'Accepted.' }
          : (p === 3 && i === 4)
            ? { submittedBy: assignedUser._id, submittedAt: new Date(Date.now() - 4 * 60 * 60 * 1000), decidedBy: managerUser._id, decidedAt: new Date(Date.now() - 3 * 60 * 60 * 1000), decision: 'REJECTED', feedback: 'Please add the missing test evidence.' }
            : {};
      taskRows.push({ project: projects[p]._id, title: projects[p].name + ': ' + title, description, status, priority: ['LOW', 'MEDIUM', 'HIGH'][i % 3], assignee: assignedUser._id, createdBy: managerUser._id, dueDate: new Date(Date.now() + (i - 2) * 24 * 60 * 60 * 1000), approval });
    }
  }
  const tasks = await Task.insertMany(taskRows);
  const comments = tasks.map((task, i) => ({ task: task._id, author: i % 2 ? task.createdBy : task.assignee, body: 'Seed comment ' + (i + 1) + ': record progress and test notes for this work item.' }));
  await Comment.insertMany(comments);
  await Notification.insertMany([
    { organization: cobalt._id, user: alice._id, type: 'TASK_SUBMITTED', title: 'Welcome to TaskFlow', message: 'Your synthetic practice workspace is ready.', resource: '/projects/' + projects[0]._id },
    { organization: cobalt._id, user: manager._id, type: 'TASK_SUBMITTED', title: 'Approval queue has samples', message: 'Review the submitted test tasks.', resource: '/approvals' },
    { organization: violet._id, user: employee2._id, type: 'PROJECT_MEMBER_ADDED', title: 'Violet workspace ready', message: 'This is a separate synthetic organization.', resource: '/projects/' + projects[2]._id },
  ]);
  await AuditLog.insertMany([
    { organization: cobalt._id, actor: manager._id, action: 'TASK_APPROVE', targetType: 'Task', targetId: tasks[8]._id.toString(), metadata: { seeded: true } },
    { organization: violet._id, actor: manager2._id, action: 'TASK_REJECT', targetType: 'Task', targetId: tasks[19]._id.toString(), metadata: { seeded: true } },
  ]);

  await fs.mkdir(uploadDirectory, { recursive: true });
  for (const [idx, task, organization] of [[0, tasks[0], cobalt._id], [1, tasks[10], violet._id]]) {
    const storageKey = crypto.randomUUID() + '.upload';
    const body = Buffer.from('Synthetic TaskFlow attachment ' + (idx + 1) + '. Local VAPT training file.\n', 'utf8');
    await fs.writeFile(path.join(uploadDirectory, storageKey), body, { flag: 'wx' });
    await FileAsset.create({ organization, kind: 'ATTACHMENT', storageKey, originalName: 'sample-evidence-' + (idx + 1) + '.txt', mimeType: 'text/plain', size: body.length, uploader: task.assignee, task: task._id });
  }

  console.log('Seeded 2 organizations, 6 users, 4 projects, 20 tasks, 20 comments, and 2 sample attachments.');
  console.log('Invite codes: COBALT-LOCAL-2026 / VIOLET-LOCAL-2026');
  console.log('Development accounts:');
  console.log('  admin@cobalt.local / AdminPass123 (ADMIN)');
  console.log('  manager@cobalt.local / ManagerPass123 (MANAGER)');
  console.log('  alice@cobalt.local / EmployeePass123 (EMPLOYEE)');
  console.log('  ben@cobalt.local / EmployeePass123 (EMPLOYEE)');
  console.log('  manager@violet.local / ManagerPass123 (MANAGER)');
  console.log('  employee@violet.local / EmployeePass123 (EMPLOYEE)');
  console.log('Use these only with the disposable local database.');
}

async function initializeIfEmpty() {
  assertDisposableDatabase(process.env.MONGODB_URI, false);
  await connectDB();
  const models = [User, Organization, Project, Task, Comment, Notification, AuditLog, Session, RefreshToken, PasswordReset, FileAsset, Webhook, WebhookDelivery];
  const counts = await Promise.all(models.map((model) => model.countDocuments({})));
  const existingRecords = counts.reduce((sum, count) => sum + count, 0);
  if (existingRecords > 0) {
    console.log(`Development initialization skipped: ${existingRecords} existing records found; no database records or files were changed.`);
    return;
  }
  await createSeedData();
}

if (require.main === module) {
  const task = process.argv.includes('--initialize-if-empty') ? initializeIfEmpty : resetAndSeed;
  task().catch((error) => { console.error('Seed refused or failed:', error.message); process.exitCode = 1; }).finally(async () => { if (mongoose.connection.readyState) await mongoose.disconnect(); });
}

module.exports = { assertDisposableDatabase, createSeedData, initializeIfEmpty, resetAndSeed };
