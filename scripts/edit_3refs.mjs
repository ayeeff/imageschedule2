import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
const MODEL = '@cf/black-forest-labs/flux-2-klein-4b';

const EDITS = [
  {
    file: 'cyberpunk_ref_65_75.jpg',
    base: 'cyber_ref_65_75.jpg',
    styleRef: 'cyber_ref_16x9.jpg',
    prompt:
      'Keep the exact 65-to-75-degree high-angle 2.5D axonometric city layout, varied building heights (low-rise, mid-rise, and tall towers), slate-blue/gunmetal roofs, dark asphalt streets, and calm steel-teal waterfront of input_image_0, while adding vibrant glowing neon lights matching input_image_1: bright neon cyan (#00e5ff), hot magenta (#ff3385), electric purple (#a855f7), and warm amber (#ffaa2b) rooftop neon signs, vertical facade light strips, glowing storefronts, and lit windows across the buildings. Glare-free twilight, zero text, zero borders.',
  },
];

fs.mkdirSync('edited_refs', { recursive: true });

for (const item of EDITS) {
  const baseBuf = fs.readFileSync(item.base);
  const styleBuf = fs.readFileSync(item.styleRef);
  const form = new FormData();
  form.append('prompt', item.prompt);
  form.append('width', '1024');
  form.append('height', '1024');
  form.append('steps', '4');
  form.append('guidance', '1.0');
  form.append('seed', '42');
  form.append('input_image_0', new Blob([baseBuf], { type: 'image/jpeg' }), item.base);
  form.append('input_image_1', new Blob([styleBuf], { type: 'image/jpeg' }), item.styleRef);

  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/${MODEL}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}` },
    body: form,
  });
  if (!res.ok) throw new Error(`API ${res.status} for ${item.file}: ${await res.text()}`);
  const ct = res.headers.get('content-type') || '';
  let outBuf;
  if (ct.includes('application/json')) {
    const json = await res.json();
    outBuf = Buffer.from(json.result.image, 'base64');
  } else {
    outBuf = Buffer.from(await res.arrayBuffer());
  }
  await sharp(outBuf).resize(1024, 1024).jpeg({ quality: 94, mozjpeg: true }).toFile(path.join('edited_refs', item.file));
  console.log('Generated', item.file);
}
