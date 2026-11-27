'use strict';
// Paths and single-file sizes shared by inventory, work copies, training and Git.
const { isSensitivePath } = require('./risk-classifier');

const assetPath = (rel) =>
  /(?:^|\/)(?:datasets?|checkpoints?|weights|recordings|videos)(?:\/|$)|\.(?:pt|pth|ckpt|safetensors|onnx|h5|hdf5|npy|npz|parquet|bin|bag|mp4|mov|avi|mkv|webm|zip|tar|gz)$/i.test(
    rel
  );

const largeProjectFile = (bytes) => bytes > 8 * 1024 * 1024;

const safeInventoryPath = (rel) =>
  typeof rel === 'string' &&
  rel.length <= 400 &&
  !/[\x00-\x1f\\:*?"<>|]/.test(rel) &&
  rel.split('/').every((p) => p && p !== '.' && p !== '..' && !p.startsWith('.')) &&
  !isSensitivePath(rel) &&
  !/(?:gh[pousr]_[A-Za-z0-9]{15,}|sk-[A-Za-z0-9_-]{16,}|AKIA[A-Z0-9]{16})/.test(rel);

module.exports = { assetPath, largeProjectFile, safeInventoryPath };
