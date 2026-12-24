import { HandoffDocumentIpcSchema, type HandoffDocumentIpc } from '../shared/ipc';

const SAFE_TEL_RE = /^[\d+*#-]{3,32}$/;

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function validateDialerNumber(raw: string): string {
  const cleaned = raw.replace(/[\s()-]+/g, '');
  if (!SAFE_TEL_RE.test(cleaned)) {
    throw new Error('无效的拨号号码格式，已拒绝唤起拨号盘。');
  }
  return cleaned;
}

export function renderSafeHandoffPrintHtml(rawDoc: HandoffDocumentIpc): string {
  const doc = HandoffDocumentIpcSchema.parse(rawDoc);
  const sectionsHtml = doc.sections
    .map((section) => {
      const linesHtml = section.lines
        .map((line) => `<p>${escapeHtml(line)}</p>`)
        .join('\n');
      return `<section><h2>${escapeHtml(section.heading)}</h2>\n${linesHtml}</section>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'" />
  <title>${escapeHtml(doc.title)}</title>
  <style>
    body { margin: 12mm; color: #111; font: 11.5pt/1.55 "Microsoft YaHei", "PingFang SC", sans-serif; overflow-wrap: anywhere; }
    h1, h2 { break-after: avoid; color: #111; }
    h1 { font-size: 18pt; margin: 0 0 10pt; border-bottom: 1px solid #cbd5e1; padding-bottom: 6pt; }
    h2 { font-size: 13pt; margin: 12pt 0 5pt; }
    p { margin: 0 0 4pt; white-space: pre-wrap; }
    footer { margin-top: 14pt; padding-top: 6pt; border-top: 1px solid #e2e8f0; color: #475569; font-size: 9.5pt; }
  </style>
</head>
<body>
  <h1>${escapeHtml(doc.title)}</h1>
  ${sectionsHtml}
  <footer>${escapeHtml(doc.footer)}</footer>
</body>
</html>`;
}

export interface PrintWindowLike {
  loadURL(url: string): Promise<void>;
  webContents: {
    print(options: { silent: boolean; printBackground: boolean }, callback: (success: boolean, failureReason: string) => void): void;
  };
  destroy(): void;
}

export async function printHandoffDocument(
  rawDoc: unknown,
  createWindow: () => PrintWindowLike,
): Promise<void> {
  const doc = HandoffDocumentIpcSchema.parse(rawDoc);
  const html = renderSafeHandoffPrintHtml(doc);
  const printWindow = createWindow();
  try {
    await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    await new Promise<void>((resolve, reject) => {
      printWindow.webContents.print(
        { silent: false, printBackground: true },
        (success, failureReason) => {
          if (success || failureReason === 'cancelled') {
            resolve();
          } else {
            reject(new Error(failureReason || '桌面端打印失败。'));
          }
        },
      );
    });
  } finally {
    printWindow.destroy();
  }
}
