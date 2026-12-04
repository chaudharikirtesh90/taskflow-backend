const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const FileAsset = require('../models/FileAsset');
const Task = require('../models/Task');
const Project = require('../models/Project');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../utils/audit');
const { uploadDirectory, allowedMime } = require('../middleware/upload');

const signatureType = async (file) => {
  const b = await fs.readFile(file.path);
  if (file.mimetype === 'image/png' && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (file.mimetype === 'image/jpeg' && b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (file.mimetype === 'application/pdf' && b.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  if (file.mimetype === 'text/plain') {
    try { const text = new TextDecoder('utf-8', { fatal: true }).decode(b); if (!text.includes('\u0000')) return 'text/plain'; } catch {}
  }
  return null;
};
const cleanName = (name) => path.basename(String(name || 'file').replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 255) || 'file';
const removeTemp = (file) => file && fs.unlink(file.path).catch(() => {});
const diskPath = (key) => {
  if (!/^[a-f0-9-]{36}\.upload$/.test(key)) throw new Error('Invalid storage key');
  const resolved = path.resolve(uploadDirectory, key);
  if (!resolved.startsWith(uploadDirectory + path.sep)) throw new Error('Invalid storage path');
  return resolved;
};
const validateIncoming = async (req, res) => {
  const file = req.file;
  if (!file) { res.status(422).json({ success: false, message: 'Upload a file of type PNG, JPEG, PDF, or plain text' }); return null; }
  const mimeType = await signatureType(file);
  if (!mimeType || !allowedMime.has(mimeType) || (req.uploadKind === 'AVATAR' && !mimeType.startsWith('image/'))) {
    await removeTemp(file);
    res.status(415).json({ success: false, message: 'File content does not match an allowed file type' });
    return null;
  }
  const originalName = cleanName(file.originalname);
  if (!originalName || !file.size) { await removeTemp(file); res.status(422).json({ success: false, message: 'Empty files are not supported' }); return null; }
  return { mimeType, originalName, size: file.size, storageKey: path.basename(file.filename) };
};
const saveAsset = async ({ req, file, kind, task = null, profileUser = null }) => FileAsset.create({ organization: req.user.organization, kind, ...file, uploader: req.user._id, task, profileUser });

exports.uploadAvatar = asyncHandler(async (req, res) => {
  req.uploadKind = 'AVATAR';
  const file = await validateIncoming(req, res);
  if (!file) return;
  const old = await FileAsset.findOne({ kind: 'AVATAR', profileUser: req.user._id, organization: req.user.organization });
  let asset;
  try {
    asset = await saveAsset({ req, file, kind: 'AVATAR', profileUser: req.user._id });
    req.user.avatar = '/api/v1/files/' + asset._id;
    await req.user.save();
  } catch (error) { await removeTemp(req.file); throw error; }
  if (old) { await fs.unlink(diskPath(old.storageKey)).catch(() => {}); await old.deleteOne(); }
  await audit(req, 'PROFILE_AVATAR_UPLOAD', 'File', asset._id);
  res.status(201).json({ success: true, file: { _id: asset._id, name: asset.originalName, mimeType: asset.mimeType, size: asset.size, url: req.user.avatar }, user: req.user });
});

exports.uploadAttachment = asyncHandler(async (req, res) => {
  const task = await Task.findOne({ _id: req.params.taskId, project: req.project._id });
  if (!task) { await removeTemp(req.file); return res.status(404).json({ success: false, message: 'Task not found' }); }
  if (req.user.role === 'EMPLOYEE' && !task.assignee?.equals(req.user._id) && !task.createdBy.equals(req.user._id) && !['OWNER', 'ADMIN'].includes(req.projectRole)) { await removeTemp(req.file); return res.status(403).json({ success: false, message: 'You may only attach files to your tasks' }); }
  const file = await validateIncoming(req, res);
  if (!file) return;
  const asset = await saveAsset({ req, file, kind: 'ATTACHMENT', task: task._id });
  await audit(req, 'FILE_UPLOAD', 'File', asset._id, { task: task._id.toString(), mimeType: asset.mimeType, size: asset.size });
  res.status(201).json({ success: true, file: { _id: asset._id, name: asset.originalName, mimeType: asset.mimeType, size: asset.size, createdAt: asset.createdAt } });
});

const canReadAttachment = async (asset, user) => {
  const task = await Task.findOne({ _id: asset.task }).select('project');
  if (!task) return false;
  const project = await Project.findOne({ _id: task.project, organization: user.organization }).select('members');
  return Boolean(project && (['ADMIN', 'MANAGER'].includes(user.role) || project.members.some((m) => m.user.equals(user._id))));
};
const accessible = async (asset, user) => asset.organization.equals(user.organization) && (asset.kind === 'AVATAR' || await canReadAttachment(asset, user));

exports.listAttachments = asyncHandler(async (req, res) => {
  const task = await Task.findOne({ _id: req.params.taskId, project: req.project._id }).select('_id');
  if (!task) return res.status(404).json({ success: false, message: 'Task not found' });
  const files = await FileAsset.find({ organization: req.user.organization, task: task._id, kind: 'ATTACHMENT' }).select('originalName mimeType size uploader createdAt').sort('createdAt');
  res.json({ success: true, files: files.map((f) => ({ _id: f._id, name: f.originalName, mimeType: f.mimeType, size: f.size, uploader: f.uploader, createdAt: f.createdAt })) });
});

exports.getFile = asyncHandler(async (req, res) => {
  const asset = await FileAsset.findOne({ _id: req.params.fileId, organization: req.user.organization });
  if (!asset || !(await accessible(asset, req.user))) return res.status(404).json({ success: false, message: 'File not found' });
  const filename = diskPath(asset.storageKey);
  try { await fs.access(filename); } catch { return res.status(404).json({ success: false, message: 'File not found' }); }
  const encodedName = encodeURIComponent(asset.originalName).replace(/['()]/g, escape);
  res.setHeader('Content-Type', asset.mimeType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  const inline = req.query.view === '1' && ['image/png', 'image/jpeg'].includes(asset.mimeType);
  res.setHeader('Content-Disposition', (inline ? 'inline' : 'attachment') + "; filename=\"file\"; filename*=UTF-8''" + encodedName);
  res.sendFile(filename);
});

exports.deleteFile = asyncHandler(async (req, res) => {
  const asset = await FileAsset.findOne({ _id: req.params.fileId, organization: req.user.organization });
  if (!asset) return res.status(404).json({ success: false, message: 'File not found' });
  let allowed = asset.uploader.equals(req.user._id) || (asset.kind === 'AVATAR' && asset.profileUser?.equals(req.user._id));
  if (['ADMIN', 'MANAGER'].includes(req.user.role)) allowed = true;
  if (asset.kind === 'ATTACHMENT' && asset.task) {
    const task = await Task.findById(asset.task).select('project');
    const project = task && await Project.findOne({ _id: task.project, organization: req.user.organization }).select('members');
    const membership = project?.members.find((m) => m.user.equals(req.user._id));
    if (membership && ['OWNER', 'ADMIN'].includes(membership.role)) allowed = true;
  }
  if (!allowed) return res.status(403).json({ success: false, message: 'Insufficient file permissions' });
  if (asset.kind === 'AVATAR' && asset.profileUser) {
    if (asset.profileUser.equals(req.user._id)) { req.user.avatar = ''; await req.user.save(); }
    else await require('../models/User').updateOne({ _id: asset.profileUser, organization: req.user.organization }, { $set: { avatar: '' } });
  }
  await fs.unlink(diskPath(asset.storageKey)).catch(() => {});
  await asset.deleteOne();
  await audit(req, 'FILE_DELETE', 'File', asset._id, { kind: asset.kind });
  res.status(204).send();
});
