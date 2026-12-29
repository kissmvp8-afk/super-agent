'use strict';
const { createZip } = require('./zip');
const { reviewed, publish, pngFor } = require('./paper-export');
const { tex } = require('./paper');

// Overleaf's upload is a separate compile-only package. Never copy arbitrary files from the project.
async function exportOverleaf(root, state, { rasterize } = {}) {
  const approved = reviewed(root, state);
  const { files, dir, revision } = approved;
  if (!files.has('main.tex')) throw Error('请先选择 LaTeX 论文模板并重新生成');
  const flat = new Map();
  function add(name, data) {
    if (!/^[\w.-]+$/.test(name) || name.includes('..') || flat.has(name)) throw Error('Overleaf 文件名冲突或不安全');
    flat.set(name, data);
  }
  function rewrite(source) {
    return source.replace(/(\\(?:input|includegraphics)(?:\[[^\]]*\])?\{)((?:chapters|figures)\/([\w.-]+))\}/g,
      (_, command, path, name) => {
        if (!files.has(path)) throw Error('论文引用了缺失的文件 ' + path);
        if (!flat.has(name)) add(name, path.startsWith('chapters/') ? rewrite(files.get(path).toString()) : files.get(path));
        return command + name + '}';
      });
  }
  let main = rewrite(files.get('main.tex').toString());
  // The standard project keeps user SVGs for Markdown. XeLaTeX needs their raster equivalent.
  const extra = [];
  for (const match of files.get('paper.md').toString().matchAll(/^!\[(.*)\]\(figures\/(custom-\d+)\.svg\)$/gm)) {
    const [, caption, stem] = match;
    const svg = files.get('figures/' + stem + '.svg');
    if (!svg) continue;
    add(stem + '.png', await pngFor(svg, rasterize));
    extra.push('\\begin{figure}[ht]\\centering\\includegraphics[width=\\linewidth]{' + stem + '.png}\\caption{' + tex(caption) + '}\\end{figure}');
  }
  if (extra.length) main = main.replace(/\\bibliographystyle\{|\\end\{document\}/, marker => extra.join('\n') + '\n' + marker);
  if (main.includes('\\XeTeXlinebreaklocale')) {
    main = main.replace('\\usepackage{fontspec}', '\\usepackage{fontspec}\n\\IfFileExists{ctex.sty}{\\usepackage[UTF8,scheme=plain,fontset=fandol]{ctex}}{}');
  }
  add('main.tex', '% !TeX program = xelatex\n' + main);
  add('latexmkrc', '$pdf_mode = 5;\n');
  for (const name of ['references.bib', 'main.bbl']) if (files.has(name)) add(name, files.get(name));
  const bytes = createZip([...flat].map(([name, data]) => ({ name, data })));
  reviewed(root, state, approved);
  return { ...publish(dir, 'overleaf-flat-' + revision + '.zip', bytes), files: [...flat.keys()] };
}
module.exports = { exportOverleaf };
