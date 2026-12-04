const { body } = require('express-validator');
const Task = require('../models/Task');
const Comment = require('../models/Comment');
const asyncHandler = require('../utils/asyncHandler');
const notify = require('../utils/notification');
const audit = require('../utils/audit');
const escapeRegex = require('../utils/escapeRegex');
const { emitProject } = require('../socket');

exports.rules = [body('title').optional().trim().isLength({ min: 1, max: 200 }), body('description').optional().isString().trim().isLength({ max: 10000 }), body('status').optional().isIn(['TODO', 'IN_PROGRESS']), body('priority').optional().isIn(['LOW', 'MEDIUM', 'HIGH']), body('assignee').optional({ nullable: true }).isMongoId(), body('dueDate').optional({ nullable: true }).isISO8601().toDate(), body('transition').optional().isIn(['SUBMIT']), body().custom((value) => !value?.transition || Object.keys(value).every((key) => key === 'transition')).withMessage('Task submission must be sent by itself')];
const validAssignee = (p, id) => !id || p.members.some((m) => m.user.equals(id));

// Query filters are allow-listed or regex-escaped: no operator injection, no ReDoS.
const applyFilters = (req, base) => {
  const filter = { ...base };
  if (['TODO', 'IN_PROGRESS', 'IN_REVIEW', 'SUBMITTED', 'DONE'].includes(req.query.status)) filter.status = req.query.status;
  if (['LOW', 'MEDIUM', 'HIGH'].includes(req.query.priority)) filter.priority = req.query.priority;
  if (typeof req.query.search === 'string' && req.query.search) filter.title = new RegExp(escapeRegex(req.query.search), 'i');
  return filter;
};

exports.list = asyncHandler(async (req, res) => {
  const filter = applyFilters(req, { project: req.project._id });
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 100));
  const [tasks, total] = await Promise.all([
    Task.find(filter).populate('assignee', 'name email avatar').populate('createdBy', 'name email').sort('-updatedAt').skip((page - 1) * limit).limit(limit),
    Task.countDocuments(filter),
  ]);
  res.json({ success: true, tasks, pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } });
});

exports.create = asyncHandler(async (req, res) => {
  const { title, description, status, priority, assignee, dueDate } = req.body;
  if (!validAssignee(req.project, assignee)) return res.status(422).json({ success: false, message: 'Assignee must be a project member' });
  const task = await Task.create({ project: req.project._id, title, description, status, priority, assignee, dueDate, createdBy: req.user._id });
  if (assignee && assignee !== req.user._id.toString()) await notify(assignee, 'New task assigned', title, `/projects/${req.project._id}`, 'TASK_ASSIGNED');
  await audit(req, 'TASK_CREATE', 'Task', task._id);
  await emitProject(req.project._id, 'task:created', task);
  res.status(201).json({ success: true, task });
});

exports.get = asyncHandler(async (req, res) => {
  const task = await Task.findOne({ _id: req.params.taskId, project: req.project._id }).populate('assignee createdBy', 'name email avatar');
  if (!task) return res.status(404).json({ success: false, message: 'Task not found' });
  res.json({ success: true, task });
});

exports.update = asyncHandler(async (req, res) => {
  if (req.body.transition === 'SUBMIT') return exports.submit(req, res);
  const task = await Task.findOne({ _id: req.params.taskId, project: req.project._id });
  if (!task) return res.status(404).json({ success: false, message: 'Task not found' });
  if (req.user.role === 'EMPLOYEE' && !task.assignee?.equals(req.user._id) && !task.createdBy.equals(req.user._id) && !['OWNER', 'ADMIN'].includes(req.projectRole)) return res.status(403).json({ success: false, message: 'You may only update your own tasks' });
  if (Object.hasOwn(req.body, 'assignee') && !validAssignee(req.project, req.body.assignee)) return res.status(422).json({ success: false, message: 'Assignee must be a project member' });
  const old = task.assignee?.toString();
  ['title', 'description', 'status', 'priority', 'assignee', 'dueDate'].forEach((k) => { if (Object.hasOwn(req.body, k)) task[k] = req.body[k]; });
  await task.save();
  if (req.body.assignee && req.body.assignee !== old && req.body.assignee !== req.user._id.toString()) await notify(req.body.assignee, 'Task assigned to you', task.title, `/projects/${req.project._id}`, 'TASK_ASSIGNED');
  await audit(req, 'TASK_UPDATE', 'Task', task._id);
  await emitProject(req.project._id, 'task:updated', task);
  res.json({ success: true, task });
});

exports.remove = asyncHandler(async (req, res) => {
  const task = await Task.findOneAndDelete({ _id: req.params.taskId, project: req.project._id });
  if (!task) return res.status(404).json({ success: false, message: 'Task not found' });
  await Comment.deleteMany({ task: task._id });
  await require('../utils/deleteStoredFiles')({ task: task._id });
  await audit(req, 'TASK_DELETE', 'Task', task._id);
  await emitProject(req.project._id, 'task:deleted', { _id: task._id, project: req.project._id });
  res.status(204).send();
});

const findOrgTask = (id, organization) => Task.findById(id).populate({ path: 'project', match: { organization }, select: 'name organization members' });
exports.submit = asyncHandler(async (req, res) => {
  const task = await findOrgTask(req.params.taskId, req.user.organization);
  if (!task || !task.project) return res.status(404).json({ success: false, message: 'Task not found' });
  if (req.user.role === 'EMPLOYEE' && !task.assignee?.equals(req.user._id)) return res.status(403).json({ success: false, message: 'Only the assigned employee can submit this task' });
  if (!['TODO', 'IN_PROGRESS'].includes(task.status)) return res.status(409).json({ success: false, message: 'Task is not ready for submission' });
  task.status = 'SUBMITTED';
  task.approval = { submittedBy: req.user._id, submittedAt: new Date(), decidedBy: null, decidedAt: null, decision: 'PENDING', feedback: '' };
  await task.save();
  const managers = await require('../models/User').find({ organization: req.user.organization, role: { $in: ['ADMIN', 'MANAGER'] }, isActive: true }).select('_id');
  await Promise.all(managers.map((m) => notify(m._id, 'Task submitted for approval', task.title, '/approvals', 'TASK_SUBMITTED', req.user.organization)));
  await audit(req, 'TASK_SUBMIT', 'Task', task._id);
  require('../services/webhooks').deliver(req.user.organization, 'task.submitted', { taskId: task._id.toString(), projectId: task.project._id.toString(), title: task.title }).catch(() => {});
  await emitProject(task.project._id, 'task:updated', task);
  res.json({ success: true, task });
});

exports.approvalQueue = asyncHandler(async (req, res) => {
  const projects = await require('../models/Project').find({ organization: req.user.organization }).select('_id');
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
  const filter = { project: { $in: projects.map((p) => p._id) }, status: 'SUBMITTED', 'approval.decision': 'PENDING' };
  const [tasks, total] = await Promise.all([Task.find(filter).populate('assignee', 'name email').populate('createdBy', 'name email').populate('project', 'name').sort('-approval.submittedAt').skip((page - 1) * limit).limit(limit), Task.countDocuments(filter)]);
  res.json({ success: true, tasks, pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } });
});

exports.decide = asyncHandler(async (req, res) => {
  const { decision, feedback = '' } = req.body;
  const projectIds = (await require('../models/Project').find({ organization: req.user.organization }).select('_id')).map((p) => p._id);
  const task = await Task.findOneAndUpdate({ _id: req.params.taskId, project: { $in: projectIds }, status: 'SUBMITTED', 'approval.decision': 'PENDING' }, { $set: { status: decision === 'APPROVE' ? 'DONE' : 'IN_PROGRESS', 'approval.decision': decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', 'approval.decidedBy': req.user._id, 'approval.decidedAt': new Date(), 'approval.feedback': feedback } }, { new: true, runValidators: true }).populate('assignee', 'name email').populate('project', 'name');
  if (!task) return res.status(409).json({ success: false, message: 'Task is no longer awaiting approval' });
  await audit(req, decision === 'APPROVE' ? 'TASK_APPROVE' : 'TASK_REJECT', 'Task', task._id, { feedback });
  if (task.assignee) await notify(task.assignee._id, decision === 'APPROVE' ? 'Task approved' : 'Task needs changes', task.title + (feedback ? ': ' + feedback : ''), '/projects/' + task.project._id, decision === 'APPROVE' ? 'TASK_APPROVED' : 'TASK_REJECTED', req.user.organization);
  require('../services/webhooks').deliver(req.user.organization, decision === 'APPROVE' ? 'task.approved' : 'task.rejected', { taskId: task._id.toString(), projectId: task.project._id.toString(), decision, feedback }).catch(() => {});
  await emitProject(task.project._id, 'task:updated', task);
  res.json({ success: true, task });
});
