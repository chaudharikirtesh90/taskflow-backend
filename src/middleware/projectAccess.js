const Project = require('../models/Project'); const asyncHandler = require('../utils/asyncHandler'); const rank = { VIEWER: 1, MEMBER: 2, ADMIN: 3, OWNER: 4 };
exports.projectAccess = min => asyncHandler(async (req, res, next) => {
  const project = await Project.findOne({ _id: req.params.projectId, organization: req.user.organization });
  if (!project) return res.status(404).json({ success: false, message: 'Project not found' });
  const membership = project.members.find((m) => m.user.equals(req.user._id));
  const orgAdmin = req.user.role === 'ADMIN';
  const orgManager = req.user.role === 'MANAGER';
  const isOwner = project.owner.equals(req.user._id);
  const projectRole = orgAdmin ? (isOwner ? 'OWNER' : 'ADMIN') : orgManager ? (isOwner ? 'OWNER' : 'ADMIN') : membership?.role;
  if (!orgAdmin && (!projectRole || rank[projectRole] < rank[min])) return res.status(403).json({ success: false, message: 'Insufficient project permissions' });
  req.project = project;
  req.projectRole = projectRole;
  next();
});
