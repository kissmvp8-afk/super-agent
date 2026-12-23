'use strict';

// Shared by the file picker, drop target and main-process validator.
(function (root) {
  const types = {
    images: ['png', 'jpg', 'jpeg', 'webp', 'gif'],
    text: ['txt', 'md', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'bib', 'tex', 'xml', 'log', 'html', 'css', 'js', 'ts', 'py'],
    documents: ['pdf', 'docx', 'xlsx', 'pptx'],
    videos: ['mp4', 'mov', 'm4v', 'webm'],   // never sent whole: renderer/video-frames.js keeps the moments that matter
    maxFiles: 4,
    maxBytes: 5 * 1024 * 1024,   // one file, or all the kept pictures of one video
    maxFrames: 12,
    maxVideoSeconds: 10 * 60,
  };
  types.extensions = [...types.images, ...types.text, ...types.documents, ...types.videos];
  types.accept = types.extensions.map(ext => '.' + ext).join(',');
  types.extension = name => String(name || '').split('.').pop().toLowerCase();
  if (typeof module === 'object') module.exports = types;
  else root.AttachmentTypes = types;
})(globalThis);
