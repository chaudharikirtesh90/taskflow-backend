const Notification = require('../models/Notification');
module.exports = async (user, title, message, resource = '', type = 'SYSTEM', organization = null) => {
  try {
    const org = organization || (await require('../models/User').findById(user).select('organization'))?.organization;
    if (!org) return null;
    const n = await Notification.create({ organization: org, user, title, message, resource, type });
    await require('../socket').emitUser(user, 'notification:new', n);
    return n;
  } catch { /* best-effort; must never break the calling request */ }
};
