'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
function read(file) {
  return fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
}
// Only the two public, fictional sample readings are embedded. This
// demonstration runs without adding records to the reader's workspace.
function offlineExample() {
  const resource = (name) => fs.readFileSync(path.join(root, 'examples', name));
  const pdf = resource('OCR-Decimal.pdf');
  const digest = require('node:crypto').createHash('sha256').update(pdf).digest('hex');
  const lines = read('examples/decimal-passages.jsonl');
  const rows = lines.trim().split('\n').map((line) => JSON.parse(line));
  if (rows.length !== 2 || rows.some((row) => row.pdf.sha256 !== digest || row.pdf.ocr.disagreement !== 'numbers'))
    throw new Error('Check the recorded readings and sample PDF');
  return JSON.stringify({
    lines,
    image: 'data:image/png;base64,' + resource('decimal-detail.png').toString('base64'),
    pdf: 'data:application/pdf;base64,' + pdf.toString('base64'),
  }).replace(/</g, '\\u003c');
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
  const placeholder = '<!-- packaged OCR example -->';
  if (html.split(placeholder).length !== 2) throw new Error('Check the OCR example slot');
  html = html.replace(placeholder, () =>
    '<script type="application/json" id="ocr-example-data">' + offlineExample() + '</script>');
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
