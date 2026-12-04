const crypto = require('crypto');
const { body } = require('express-validator');
const Webhook = require('../models/Webhook');
const WebhookDelivery = require('../models/WebhookDelivery');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../utils/audit');
const service = require('../services/webhooks');

exports.rules = [body('name').trim().isLength({ min: 2, max: 80 }), body('event').isIn(['task.submitted', 'task.approved', 'task.rejected'])];
exports.list = asyncHandler(async (req, res) => {
  const webhooks = await Webhook.find({ organization: req.user.organization }).select('-secret').sort('-createdAt');
  const recent = await WebhookDelivery.find({ organization: req.user.organization }).select('webhook status statusCode attemptedAt').sort('-attemptedAt').limit(200).lean();
  const latest = new Map();
  for (const delivery of recent) if (!latest.has(delivery.webhook.toString())) latest.set(delivery.webhook.toString(), delivery);
  res.json({ success: true, webhooks: webhooks.map((hook) => ({ ...hook.toJSON(), latestDelivery: latest.get(hook._id.toString()) || null })) });
});
exports.create = asyncHandler(async (req, res) => {
  const hook = await Webhook.create({ organization: req.user.organization, createdBy: req.user._id, name: req.body.name, event: req.body.event, secret: crypto.randomBytes(32).toString('hex') });
  await audit(req, 'WEBHOOK_CREATE', 'Webhook', hook._id, { event: hook.event });
  res.status(201).json({ success: true, webhook: { _id: hook._id, name: hook.name, event: hook.event, enabled: hook.enabled, createdAt: hook.createdAt }, secret: hook.secret });
});
exports.update = asyncHandler(async (req, res) => {
  const hook = await Webhook.findOne({ _id: req.params.webhookId, organization: req.user.organization }).select('+secret');
  if (!hook) return res.status(404).json({ success: false, message: 'Webhook not found' });
  if (req.body.test === true) {
    await service.deliver(req.user.organization, hook.event, { test: true, sentAt: new Date().toISOString(), actorId: req.user._id.toString() }, hook._id);
    return res.status(202).json({ success: true, message: 'Test event sent to the isolated local receiver' });
  }
  if (Object.hasOwn(req.body, 'name')) hook.name = req.body.name;
  if (Object.hasOwn(req.body, 'enabled')) hook.enabled = req.body.enabled;
  await hook.save();
  await audit(req, 'WEBHOOK_UPDATE', 'Webhook', hook._id);
  res.json({ success: true, webhook: { _id: hook._id, name: hook.name, event: hook.event, enabled: hook.enabled, createdAt: hook.createdAt } });
});
exports.remove = asyncHandler(async (req, res) => {
  const hook = await Webhook.findOneAndDelete({ _id: req.params.webhookId, organization: req.user.organization });
  if (!hook) return res.status(404).json({ success: false, message: 'Webhook not found' });
  await WebhookDelivery.deleteMany({ webhook: hook._id, organization: req.user.organization });
  await audit(req, 'WEBHOOK_DELETE', 'Webhook', hook._id);
  res.status(204).send();
});
exports.deliveries = asyncHandler(async (req, res) => {
  const hook = await Webhook.exists({ _id: req.params.webhookId, organization: req.user.organization });
  if (!hook) return res.status(404).json({ success: false, message: 'Webhook not found' });
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
  const filter = { webhook: req.params.webhookId, organization: req.user.organization };
  const [deliveries, total] = await Promise.all([WebhookDelivery.find(filter).select('-payload').sort('-createdAt').skip((page - 1) * limit).limit(limit), WebhookDelivery.countDocuments(filter)]);
  res.json({ success: true, deliveries, pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } });
});
exports.test = asyncHandler(async (req, res) => {
  const hook = await Webhook.findOne({ _id: req.params.webhookId, organization: req.user.organization }).select('+secret');
  if (!hook) return res.status(404).json({ success: false, message: 'Webhook not found' });
  await service.deliver(req.user.organization, hook.event, { test: true, sentAt: new Date().toISOString(), actorId: req.user._id.toString() }, hook._id);
  res.status(202).json({ success: true, message: 'Test event queued for the isolated local receiver' });
});
exports.receiver = asyncHandler(async (req, res) => {
  if (!service.isLocalRequest(req) || !service.constantTimeKeyCheck(req.get('x-taskflow-receiver-key'))) return res.status(403).json({ success: false, message: 'Local receiver access denied' });
  const { webhookId, organizationId, requestId, event, data } = req.body || {};
  if (!require('mongoose').isValidObjectId(webhookId) || !require('mongoose').isValidObjectId(organizationId) || typeof requestId !== 'string' || typeof event !== 'string') return res.status(400).json({ success: false, message: 'Invalid webhook event' });
  const hook = await Webhook.findOne({ _id: webhookId, organization: organizationId, event }).select('+secret');
  const raw = JSON.stringify(req.body);
  if (!hook || !service.verifySignature(hook.secret, raw, req.get('x-taskflow-signature'))) return res.status(401).json({ success: false, message: 'Webhook signature is invalid' });
  const item = await WebhookDelivery.findOneAndUpdate({ webhook: hook._id, organization: organizationId, requestId, status: 'PENDING' }, { status: 'RECEIVED', statusCode: 202, responseSummary: 'Accepted by isolated local receiver' }, { new: true });
  if (!item) return res.status(409).json({ success: false, message: 'Webhook delivery is unknown or already received' });
  res.status(202).json({ success: true, accepted: true });
});
