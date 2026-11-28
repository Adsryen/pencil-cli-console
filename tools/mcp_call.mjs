// 一次性驱动脚本：node mcp_call.mjs <tool> [jsonArgsFile|jsonInline] ；tool=__list__ 列工具
import { callTool, textOf, imagesOf, printOf } from '../src/mcp.mjs';
import fs from 'node:fs';

const [tool, argRaw] = process.argv.slice(2);
let args = {};
if (argRaw) {
  const src = argRaw.startsWith('@') ? fs.readFileSync(argRaw.slice(1), 'utf8') : argRaw;
  args = JSON.parse(src);
}
const out = await callTool(tool, args);
if (tool === '__list__') {
  const list = out?.result?.tools || [];
  console.log('TOOLS:', list.map((t) => t.name).join(', '));
  for (const t of list) if (['open_canvas', 'start_task'].includes(t.name)) console.log(`\n== ${t.name} ==\n` + JSON.stringify(t.inputSchema, null, 2) + '\n' + t.description);
} else {
  console.log(textOf(out));
  const imgs = imagesOf(out);
  if (imgs.length) console.log(`\n[images: ${imgs.length}]`);
  if (imgs.length && process.env.SAVE_IMGS === '1') {
    imgs.forEach((u, i) => fs.writeFileSync(`shot_${i + 1}.png`, Buffer.from(u.split(',')[1], 'base64')));
    console.log('saved shot_1..n.png');
  }
  void printOf;
}
