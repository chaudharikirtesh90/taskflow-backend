const fs = require('fs/promises');
const path = require('path');
const FileAsset = require('../models/FileAsset');
const UPLOADS = path.resolve(__dirname, '../../data/uploads');
module.exports = async (filter) => {
  const assets = await FileAsset.find(filter).select('_id storageKey');
  await Promise.all(assets.map(async (asset) => {
    if (/^[a-f0-9-]{36}\.upload$/.test(asset.storageKey)) {
      const target = path.resolve(UPLOADS, asset.storageKey);
      if (target.startsWith(UPLOADS + path.sep)) await fs.unlink(target).catch(() => {});
    }
  }));
  if (assets.length) await FileAsset.deleteMany({ _id: { $in: assets.map((a) => a._id) } });
};
