const crypto = require('crypto');
const axios = require('axios');
const Webhook = require('../models/Webhook');
const WebhookDelivery = require('../models/WebhookDelivery');
const RECEIVER_KEY = process.env.LOCAL_WEBHOOK_RECEIVER_KEY && !process.env.LOCAL_WEBHOOK_RECEIVER_KEY.includes('replace-with')
  ? process.env.LOCAL_WEBHOOK_RECEIVER_KEY
  : crypto.randomBytes(32).toString('hex');

const targetUrl = () => {
  const url = new URL(process.env.LOCAL_WEBHOOK_RECEIVER || 'http://127.0.0.1:' + (process.env.PORT || '5000') + '/_lab/webhook-receiver');
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(url.hostname) || url.username || url.password || url.pathname !== '/_lab/webhook-receiver' || url.search || url.hash) throw new Error('The webhook receiver must be a loopback URL at the fixed local receiver path');
  return url.toString();
};
const signature = (secret, body) => crypto.createHmac('sha256', secret).update(body).digest('hex');

exports.deliver = async (organization, event, data, onlyWebhookId = null) => {
  const filter = { organization, event, enabled: true };
  if (onlyWebhookId) filter._id = onlyWebhookId;
  const hooks = await Webhook.find(filter).select('+secret');
  for (const hook of hooks) {
    const requestId = crypto.randomUUID();
    const body = JSON.stringify({ webhookId: hook._id.toString(), organizationId: organization.toString(), requestId, event, data });
    const delivery = await WebhookDelivery.create({ organization, webhook: hook._id, event, requestId, status: 'PENDING', payload: JSON.parse(body), payloadHash: crypto.createHash('sha256').update(body).digest('hex') });
    try {
      const response = await axios.post(targetUrl(), body, { timeout: 2500, maxRedirects: 0, proxy: false, headers: { 'Content-Type': 'application/json', 'X-TaskFlow-Receiver-Key': RECEIVER_KEY, 'X-TaskFlow-Signature': signature(hook.secret, body) } });
      delivery.status = 'DELIVERED';
      delivery.statusCode = response.status;
      delivery.responseSummary = 'Local receiver accepted the event';
    } catch (error) {
      delivery.status = 'FAILED';
      delivery.statusCode = error.response?.status || null;
      delivery.responseSummary = error.response ? 'Local receiver rejected the event' : 'Local receiver unavailable';
    }
    await delivery.save();
  }
};

exports.isLocalRequest = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
exports.constantTimeKeyCheck = (value) => {
  const expected = Buffer.from(RECEIVER_KEY);
  const supplied = Buffer.from(String(value || ''));
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
};
exports.verifySignature = (secret, body, provided) => {
  const expected = Buffer.from(signature(secret, body));
  const actual = Buffer.from(String(provided || ''));
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
};
exports.targetUrl = targetUrl;
