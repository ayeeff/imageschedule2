import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
const MODEL = '@cf/black-forest-labs/flux-2-klein-4b';

const EDITS = [
  {
    file: 'isometric_ref_65_75.jpg',
    base: 'isometric_nyc_base.jpg',
    styleRef: 'isometric_ref_65_75.jpg',
    prompt:
      'Restyle input_image_0 into crisp SimCity / isometric.nyc pixel-art cel-shaded style matching input_image_1 palette, preserving the exact 65-to-75-degree high-angle 2.5D top-down extrusion and varied building heights (low-rise townhouses, mid-rise blocks, and tall high-rise towers), sunlit rooftops, short shaded side facades, sandy-beige streets (#d8c398), dark ink outlines (#202830), green park trees, and calm teal-blue water (#4084a8). Zero text, zero borders.',
  },
  {
    file: 'ghibli_ref_65_75.jpg',
    base: 'isometric_nyc_base.jpg',
    styleRef: 'ghibli_ref_65_75.jpg',
    prompt:
      'Restyle input_image_0 into hand-drawn Studio Ghibli cel-shaded style matching input_image_1 palette, preserving the exact 65-to-75-degree high-angle 2.5D top-down extrusion and varied building heights (low-rise cottages, mid-rise apartment blocks, and taller towers): cream-white stucco (#f5f2e1) and warm terracotta (#cc6b47) rooftops, dark slate-teal outlines (#1e313d), sandy-beige streets (#d6b68b), mossy meadow-green trees, and calm flat mint-teal water (#4db3a2). Zero text, zero borders.',
  },
  {
    file: 'cyber_ref_65_75.jpg',
    base: 'isometric_nyc_base.jpg',
    styleRef: 'cyber_ref_65_75.jpg',
    prompt:
      'Restyle input_image_0 into glare-free twilight Cyberpunk pixel-art style matching input_image_1 palette, preserving the exact 65-to-75-degree high-angle 2.5D top-down extrusion and varied building heights (low-rise shops, mid-rise blocks, and tall megatowers): slate-blue and gunmetal rooftops (#3b4c5e, #54687a), dark outlines (#18212b), subtle cyan (#00e5ff), magenta (#ff3385), and amber (#ffaa2b) accents, dark asphalt streets (#2f3844), slate-teal trees (#2a4c54), and calm deep steel-teal water (#2b5769). Zero text, zero borders.',
  },
  {
    file: 'sinosphere_ref_65_75.jpg',
    base: 'isometric_nyc_base.jpg',
    styleRef: 'sinosphere_ref_65_75.jpg',
    prompt:
      'Restyle input_image_0 into bright daylight East Asian Sinosphere cel-shaded style matching input_image_1 palette, preserving the exact 65-to-75-degree high-angle 2.5D top-down extrusion and varied building heights (low-rise courtyard houses, mid-rise glazed-roof blocks, and tall stepped towers): dark-slate, lapis-teal, and imperial-gold glazed roofs, warm stone and grey asphalt streets, jade-green round tree canopies, and calm clear jade-teal water (#327e7c). Zero text, zero borders.',
  },
  {
    file: 'rainforest_ref_65_75.jpg',
    base: 'isometric_nyc_base.jpg',
    styleRef: 'rainforest_ref_65_75.jpg',
    prompt:
      'Restyle input_image_0 into tropical solarpunk Rainforest cel-shaded style matching input_image_1 palette, preserving the exact 65-to-75-degree high-angle 2.5D top-down extrusion and varied building heights (low-rise timber houses, mid-rise terracotta blocks, and tall vine-draped towers): warm timber and terracotta roofs, cascading emerald vines, lush tropical canopy with tiny coral-red blossoms, warm stone streets, and calm turquoise-jade water (#38988a). Zero text, zero borders.',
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
