const { body } = require('express-validator');
const Project = require('../models/Project');
const Task = require('../models/Task');
const Comment = require('../models/Comment');
const User = require('../models/User');
const asyncHandler = require('../utils/asyncHandler');
const notify = require('../utils/notification');
const audit = require('../utils/audit');
const escapeRegex = require('../utils/escapeRegex');
const { emitProject } = require('../socket');

exports.projectRules = [body('name').optional().trim().isLength({ min: 1, max: 120 }), body('description').optional().isString().trim().isLength({ max: 4000 }), body('status').optional().isIn(['PLANNING', 'IN_PROGRESS', 'COMPLETED']), body('priority').optional().isIn(['LOW', 'MEDIUM', 'HIGH']), body('dueDate').optional({ nullable: true }).isISO8601().toDate()];

const format = async (p) => {
  const project = p.toObject ? p.toObject() : p;
  const counts = await Task.aggregate([{ $match: { project: p._id } }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
  const total = counts.reduce((n, x) => n + x.n, 0);
  project.progress = total ? Math.round(((counts.find((x) => x._id === 'DONE')?.n || 0) / total) * 100) : 0;
  return project;
};

exports.list = asyncHandler(async (req, res) => {
  const filter = { organization: req.user.organization };
  if (!['ADMIN', 'MANAGER'].includes(req.user.role)) filter['members.user'] = req.user._id;
  if (['PLANNING', 'IN_PROGRESS', 'COMPLETED'].includes(req.query.status)) filter.status = req.query.status;
  if (typeof req.query.search === 'string' && req.query.search) filter.name = new RegExp(escapeRegex(req.query.search), 'i');
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
  const [projects, total] = await Promise.all([
    Project.find(filter).populate('members.user', 'name email avatar').sort('-updatedAt').skip((page - 1) * limit).limit(limit),
    Project.countDocuments(filter),
  ]);
  res.json({ success: true, projects: await Promise.all(projects.map(format)), pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } });
});

exports.create = asyncHandler(async (req, res) => {
  const { name, description, status, priority, dueDate } = req.body;
  const project = await Project.create({ organization: req.user.organization, name, description, status, priority, dueDate, owner: req.user._id, members: [{ user: req.user._id, role: 'OWNER' }] });
  await audit(req, 'PROJECT_CREATE', 'Project', project._id);
  await project.populate('members.user', 'name email avatar');
  res.status(201).json({ success: true, project: await format(project) });
});

exports.get = asyncHandler(async (req, res) => res.json({ success: true, project: await format(await req.project.populate('members.user', 'name email avatar')), viewerRole: req.projectRole }));

exports.update = asyncHandler(async (req, res) => {
  ['name', 'description', 'status', 'priority', 'dueDate'].forEach((k) => { if (Object.hasOwn(req.body, k)) req.project[k] = req.body[k]; });
  await req.project.save();
  await audit(req, 'PROJECT_UPDATE', 'Project', req.project._id);
  await emitProject(req.project._id, 'project:updated', { _id: req.project._id });
  res.json({ success: true, project: await format(await req.project.populate('members.user', 'name email avatar')) });
});

exports.remove = asyncHandler(async (req, res) => {
  await emitProject(req.project._id, 'project:deleted', { _id: req.project._id });
  const taskIds = (await Task.find({ project: req.project._id }).select('_id')).map((t) => t._id);
  await require('../utils/deleteStoredFiles')({ task: { $in: taskIds }, organization: req.user.organization });
  await Comment.deleteMany({ task: { $in: taskIds } });
  await Task.deleteMany({ project: req.project._id });
  await req.project.deleteOne();
  await audit(req, 'PROJECT_DELETE', 'Project', req.project._id);
  res.status(204).send();
});

exports.addMember = asyncHandler(async (req, res) => {
  const user = await User.findOne({ _id: req.body.userId, organization: req.user.organization });
  if (!user) return res.status(404).json({ success: false, message: 'User not found' });
  if (req.project.members.some((m) => m.user.equals(user._id))) return res.status(409).json({ success: false, message: 'User is already a project member' });
  req.project.members.push({ user: user._id, role: req.body.role });
  await req.project.save();
  await audit(req, 'PROJECT_MEMBER_ADD', 'Project', req.project._id, { member: user._id, role: req.body.role });
  await notify(user._id, 'Added to a project', req.project.name, `/projects/${req.project._id}`, 'PROJECT_MEMBER_ADDED');
  await emitProject(req.project._id, 'project:updated', { _id: req.project._id });
  res.status(201).json({ success: true, project: await req.project.populate('members.user', 'name email avatar') });
});

exports.updateMember = asyncHandler(async (req, res) => {
  const member = req.project.members.find((m) => m.user.equals(req.params.userId));
  if (!member || member.role === 'OWNER') return res.status(404).json({ success: false, message: 'Project member not found' });
  member.role = req.body.role;
  await req.project.save();
  await audit(req, 'PROJECT_MEMBER_ROLE_CHANGE', 'Project', req.project._id, { member: req.params.userId, role: req.body.role });
  await notify(req.params.userId, 'Your project role changed', `${req.project.name}: ${req.body.role}`, `/projects/${req.project._id}`, 'PROJECT_ROLE_CHANGED');
  await emitProject(req.project._id, 'project:updated', { _id: req.project._id });
  res.json({ success: true, project: await req.project.populate('members.user', 'name email avatar') });
});

exports.removeMember = asyncHandler(async (req, res) => {
  const member = req.project.members.find((m) => m.user.equals(req.params.userId));
  if (!member) return res.status(404).json({ success: false, message: 'Project member not found' });
  if (member.role === 'OWNER') return res.status(400).json({ success: false, message: 'Owner cannot be removed' });
  req.project.members = req.project.members.filter((m) => !m.user.equals(req.params.userId));
  await req.project.save();
  await audit(req, 'PROJECT_MEMBER_REMOVE', 'Project', req.project._id, { member: req.params.userId });
  await emitProject(req.project._id, 'project:updated', { _id: req.project._id });
  res.status(204).send();
});
