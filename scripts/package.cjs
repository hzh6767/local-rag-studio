'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
function read(file) {
  return fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
}
function portable() {
  const scripts = ['rag-core.js', 'web-sources.js', 'workspace-store.js', 'app.js'];
  const license = read('LICENSE');
  if (license.includes('-->')) throw new Error('Unexpected license delimiter');
  let html = read('index.html').replace('<head>', () =>
    [
      '<head>',
      "    <meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'\" />",
      '    <link rel="icon" href="data:," />',
    ].join('\n'),
  );
  for (const file of scripts) {
    const source = read(file);
    const reference = '<script src="' + file + '"></script>';
    if (/<\/script\b/iu.test(source) || html.split(reference).length !== 2)
      throw new Error('Check script reference: ' + file);
    // A function replacement preserves literal dollar signs in the JavaScript.
    html = html.replace(reference, () => '<script>\n' + source + '\n</script>');
  }
  if (/<script\b[^>]*\bsrc\s*=/iu.test(html)) throw new Error('Unexpected external script');
  return html + '\n<!--\n' + license + '\n-->\n';
}
module.exports = portable;
if (require.main === module) {
  const dest = path.join(root, 'dist', 'Local-RAG-Studio.html');
  const html = portable();
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, html);
  console.log('Created ' + path.relative(root, dest));
}
