export interface HandoffDocument {
  title: string;
  sections: readonly { heading: string; lines: readonly string[] }[];
  footer: string;
}

export function printHandoff({ title, sections, footer }: HandoffDocument): void {
  const frame = document.createElement('iframe');
  frame.title = '就医沟通一页纸打印视图';
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;';
  document.body.append(frame);

  try {
    const target = frame.contentWindow;
    const page = frame.contentDocument;
    if (!target || !page) throw new Error('Print view unavailable');
    page.documentElement.lang = 'zh-CN';
    page.title = title;
    const style = page.createElement('style');
    style.textContent = 'body{margin:12mm;color:#111;font:12pt/1.55 sans-serif;overflow-wrap:anywhere} h1,h2{break-after:avoid} h1{font-size:19pt} h2{font-size:14pt} p{margin:0 0 5pt;white-space:pre-wrap} footer{margin-top:12pt}';
    page.head.append(style);
    const appendText = (parent: HTMLElement, tag: string, text: string) => {
      const node = page.createElement(tag);
      node.textContent = text;
      parent.append(node);
    };
    appendText(page.body, 'h1', title);
    for (const { heading, lines } of sections) {
      appendText(page.body, 'h2', heading);
      for (const line of lines) appendText(page.body, 'p', line);
    }
    appendText(page.body, 'footer', footer);
    target.addEventListener('afterprint', () => frame.remove(), { once: true });
    target.print();
  } catch (error) {
    frame.remove();
    throw error;
  }
}

function wrapText(context: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  return text.split(/\r?\n/).flatMap((paragraph) => {
    const lines: string[] = [];
    let line = '';
    for (const character of paragraph) {
      const next = line + character;
      if (line && context.measureText(next).width > maxWidth) {
        lines.push(line.trimEnd());
        line = character.trimStart();
      } else {
        line = next;
      }
    }
    lines.push(line);
    return lines;
  });
}

export async function downloadHandoffPng({ title, sections, footer }: HandoffDocument): Promise<void> {
  const width = 1080;
  const padding = 44;
  const heightLimit = 12000;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas unavailable');

  const rows: { text: string; font: string; y: number }[] = [];
  let y = padding;
  const add = (text: string, size: number, bold = false) => {
    const font = `${bold ? 'bold ' : ''}${size}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    context.font = font;
    for (const line of wrapText(context, text, width - 2 * padding)) {
      y += Math.ceil(size * 1.5);
      if (y + padding > heightLimit) throw new Error('PNG exceeds supported canvas height');
      rows.push({ text: line, font, y });
    }
  };
  add(title, 36, true);
  for (const { heading, lines } of sections) {
    y += 20;
    add(heading, 28, true);
    for (const line of lines) add(line, 24);
  }
  y += 20;
  add(footer, 22);

  canvas.height = y + padding;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#111';
  for (const row of rows) {
    context.font = row.font;
    context.fillText(row.text, padding, row.y);
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((image) => image ? resolve(image) : reject(new Error('PNG encoding failed')), 'image/png');
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pillclear-handoff.png';
  try {
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    // Give the browser time to start the download before releasing the URL.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
