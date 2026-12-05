'use strict';

// Shared by the file picker, drop target and main-process validator.
(function (root) {
  const types = {
    images: ['png', 'jpg', 'jpeg', 'webp', 'gif'],
    text: ['txt', 'md', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'bib', 'tex', 'xml', 'log', 'html', 'css', 'js', 'ts', 'py'],
    documents: ['pdf', 'docx', 'xlsx', 'pptx'],
    maxFiles: 4,
    maxBytes: 5 * 1024 * 1024,
  };
  types.extensions = [...types.images, ...types.text, ...types.documents];
  types.accept = types.extensions.map(ext => '.' + ext).join(',');
  types.extension = name => String(name || '').split('.').pop().toLowerCase();
  if (typeof module === 'object') module.exports = types;
  else root.AttachmentTypes = types;
})(globalThis);
